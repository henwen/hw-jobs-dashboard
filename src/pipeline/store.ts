import type { Db } from "../lib/db.js";
import { sha256 } from "../lib/http.js";
import { parseEquity, parseSalaryText, toUsdAnnual } from "../extract/comp.js";
import { parseLocations } from "../extract/location.js";
import { normalizeTitle, roleFamilyFromTitle, seniorityFromTitle } from "../extract/title.js";
import { dedupeKey, detectAts } from "../enrich/detect.js";
import type { EnrichedJob } from "../enrich/types.js";
import type { BoardPost } from "../sources/designengineer.js";

export async function sourceId(db: Db, slug: string): Promise<number> {
  const [row] = await db.query<{ id: number }>(`select id from sources where slug = $1`, [slug]);
  if (!row) throw new Error(`unknown source ${slug}; did the migrations run?`);
  return row.id;
}

export async function startRun(db: Db, source: number): Promise<number> {
  const [row] = await db.query<{ id: number }>(`insert into scrape_runs (source_id, git_sha) values ($1, $2) returning id`, [source, process.env.GITHUB_SHA ?? null]);
  return Number(row!.id);
}

export async function finishRun(db: Db, run: number, s: { status: "ok" | "partial" | "failed"; seen: number; created: number; updated: number; closed: number; error?: string }) {
  await db.query(
    `update scrape_runs set finished_at = now(), status = $2, listings_seen = $3, listings_new = $4, listings_updated = $5, listings_closed = $6, error = $7 where id = $1`,
    [run, s.status, s.seen, s.created, s.updated, s.closed, s.error ?? null],
  );
}

export async function upsertCompany(db: Db, name: string, domain: string | null): Promise<number> {
  const d = domain?.toLowerCase().replace(/^www\./, "") || null;
  if (d) {
    const [row] = await db.query<{ id: number }>(
      `insert into companies (name, domain) values ($1, $2)
       on conflict (domain) do update set name = excluded.name returning id`, [name, d]);
    return Number(row!.id);
  }
  const [existing] = await db.query<{ id: number }>(`select id from companies where lower(name) = lower($1) order by domain nulls last limit 1`, [name]);
  if (existing) return Number(existing.id);
  const [row] = await db.query<{ id: number }>(`insert into companies (name) values ($1) returning id`, [name]);
  return Number(row!.id);
}

export interface UpsertResult { postingId: number; inserted: boolean; needsEnrichment: boolean }

/**
 * Upsert a board listing. `seenAt` is now for live polls, or the snapshot time for backfills.
 * Live polls (historical=false) mark the posting active; backfills never reactivate anything.
 */
export async function upsertBoardPost(db: Db, source: number, post: BoardPost, opts: { seenAt?: Date; historical?: boolean } = {}): Promise<UpsertResult> {
  const seenAt = (opts.seenAt ?? new Date()).toISOString();
  const historical = !!opts.historical;
  const companyId = await upsertCompany(db, post.company, post.companyDomain);
  const ref = detectAts(post.url);
  const key = post.dedupeKey ?? dedupeKey(post.url, post.company, post.title);

  const [p] = await db.query<{ id: number; inserted: boolean; description_fetched_at: string | null }>(
    `insert into postings (company_id, dedupe_key, ats, ats_org, ats_job_id, apply_url, title_raw, title_normalized,
                           role_family, seniority, posted_at, first_seen_at, last_seen_at, is_active, closed_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,$13,$14)
     on conflict (dedupe_key) do update set
       last_seen_at  = greatest(postings.last_seen_at, excluded.last_seen_at),
       first_seen_at = least(postings.first_seen_at, excluded.first_seen_at),
       posted_at     = coalesce(least(postings.posted_at, excluded.posted_at), postings.posted_at, excluded.posted_at),
       is_active     = case when $15 then postings.is_active else true end,
       closed_at     = case when $15 then postings.closed_at else null end
     returning id, (xmax = 0) as inserted, description_fetched_at`,
    [companyId, key, ref.ats, ref.org, ref.jobId, post.url, post.title, normalizeTitle(post.title),
     roleFamilyFromTitle(post.title), seniorityFromTitle(post.title), post.postedAt, seenAt,
     !historical, historical ? seenAt : null, historical],
  );
  const postingId = Number(p!.id);

  await db.query(
    `insert into posting_sightings (posting_id, source_id, source_listing_id, source_url, listing_raw, first_seen_at, last_seen_at)
     values ($1,$2,$3,$4,$5,$6,$6)
     on conflict (source_id, source_listing_id) do update set
       posting_id = excluded.posting_id, listing_raw = excluded.listing_raw,
       last_seen_at = greatest(posting_sightings.last_seen_at, excluded.last_seen_at),
       first_seen_at = least(posting_sightings.first_seen_at, excluded.first_seen_at)`,
    [postingId, source, post.sourceListingId, post.url, JSON.stringify(post.raw), seenAt],
  );

  // Board comp only fills in until a richer (ATS) source has written it.
  const sal = post.salaryLow || post.salaryHigh
    ? { min: post.salaryLow, max: post.salaryHigh, currency: "USD", period: "year" as const }
    : parseSalaryText(post.salaryText);
  const eq = parseEquity(post.equity);
  if (sal || eq.has) {
    await upsertComp(db, postingId, {
      min: sal?.min ?? null, max: sal?.max ?? null, currency: sal?.currency ?? null, period: sal?.period ?? null,
      hasEquity: eq.has, eqMin: eq.min, eqMax: eq.max, eqText: eq.text,
      compText: post.salaryText ?? (sal ? `${sal.min ?? ""}-${sal.max ?? ""} ${sal.currency}` : null),
    }, "board");
  }
  await addLocations(db, postingId, post.location ? [post.location] : []);

  return { postingId, inserted: !!p!.inserted, needsEnrichment: !p!.description_fetched_at };
}

interface CompInput { min: number | null; max: number | null; currency: string | null; period: string | null; hasEquity: boolean | null; eqMin: number | null; eqMax: number | null; eqText: string | null; compText: string | null }

const COMP_RANK = { board: 1, description: 2, llm: 2, ats: 3 } as const;

export async function upsertComp(db: Db, postingId: number, c: CompInput, source: keyof typeof COMP_RANK) {
  const cur = c.currency ?? "USD", per = c.period ?? "year";
  await db.query(
    `insert into compensation (posting_id, salary_min, salary_max, currency, period, salary_min_usd_annual, salary_max_usd_annual,
                               has_equity, equity_min_pct, equity_max_pct, equity_text, comp_text, source)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     on conflict (posting_id) do update set
       salary_min = coalesce(excluded.salary_min, compensation.salary_min),
       salary_max = coalesce(excluded.salary_max, compensation.salary_max),
       currency = coalesce(excluded.currency, compensation.currency),
       period = coalesce(excluded.period, compensation.period),
       salary_min_usd_annual = coalesce(excluded.salary_min_usd_annual, compensation.salary_min_usd_annual),
       salary_max_usd_annual = coalesce(excluded.salary_max_usd_annual, compensation.salary_max_usd_annual),
       has_equity = coalesce(compensation.has_equity, false) or coalesce(excluded.has_equity, false),
       equity_min_pct = coalesce(compensation.equity_min_pct, excluded.equity_min_pct),
       equity_max_pct = coalesce(compensation.equity_max_pct, excluded.equity_max_pct),
       equity_text = coalesce(compensation.equity_text, excluded.equity_text),
       comp_text = coalesce(excluded.comp_text, compensation.comp_text),
       source = excluded.source
     where $14 >= (case compensation.source when 'board' then 1 when 'ats' then 3 else 2 end)`,
    [postingId, c.min, c.max, c.min || c.max ? cur : null, c.min || c.max ? per : null,
     toUsdAnnual(c.min, cur, per), toUsdAnnual(c.max, cur, per),
     c.hasEquity, c.eqMin, c.eqMax, c.eqText, c.compText, source, COMP_RANK[source]],
  );
}

export async function addLocations(db: Db, postingId: number, raws: string[]) {
  for (const raw of raws) {
    for (const l of parseLocations(raw)) {
      await db.query(
        `insert into posting_locations (posting_id, raw, city, region, country, metro, workplace_type, remote_scope)
         values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict (posting_id, raw) do nothing`,
        [postingId, l.raw, l.city, l.region, l.country, l.metro, l.workplace_type, l.remote_scope],
      );
    }
  }
}

export async function applyEnrichment(db: Db, postingId: number, e: EnrichedJob) {
  const hash = e.descriptionText ? sha256(e.descriptionText) : null;
  await db.query(
    `update postings set
       description_text = coalesce($2, description_text),
       description_html = coalesce($3, description_html),
       description_hash = coalesce($4, description_hash),
       description_fetched_at = now(),
       employment_type = case when $5 = 'unknown' then employment_type else $5::employment_kind end,
       department = coalesce($6, department),
       posted_at = coalesce(least(posted_at, $7::timestamptz), posted_at, $7::timestamptz),
       -- a changed description means the old extraction is stale
       extracted_at = case when description_hash is distinct from $4 and $4 is not null then null else extracted_at end
     where id = $1`,
    [postingId, e.descriptionText, e.descriptionHtml ?? null, hash, e.employmentType ?? "unknown", e.department ?? null, e.publishedAt ?? null],
  );
  if (e.salary || e.equity) {
    await upsertComp(db, postingId, {
      min: e.salary?.min ?? null, max: e.salary?.max ?? null, currency: e.salary?.currency ?? null, period: e.salary?.period ?? null,
      hasEquity: e.equity?.has ?? null, eqMin: e.equity?.min ?? null, eqMax: e.equity?.max ?? null, eqText: e.equity?.text ?? null,
      compText: e.compText ?? null,
    }, "ats");
  }
  if (e.locations?.length) await addLocations(db, postingId, e.locations.map((l) => (e.workplaceType === "remote" && !/remote/i.test(l) ? l : l)));
  if (e.workplaceType === "remote" && !(e.locations ?? []).some((l) => /remote/i.test(l))) await addLocations(db, postingId, ["Remote"]);
  if (hash) {
    await db.query(
      `insert into posting_snapshots (posting_id, content_hash, title_raw, comp_text)
       select id, $2, title_raw, (select comp_text from compensation where posting_id = $1) from postings where id = $1
       on conflict do nothing`, [postingId, hash]);
  }
}

/** Anything this source listed before but not in this run is gone from the board. */
export async function markClosed(db: Db, source: number, runStartedAt: Date): Promise<number> {
  const rows = await db.query(
    `update postings p set is_active = false, closed_at = now()
     where p.is_active
       and exists (select 1 from posting_sightings s where s.posting_id = p.id and s.source_id = $1)
       and not exists (select 1 from posting_sightings s where s.posting_id = p.id and s.last_seen_at >= $2)
       and not exists (select 1 from posting_sightings s where s.posting_id = p.id and s.source_id <> $1 and s.last_seen_at >= $2::timestamptz - interval '12 hours')
     returning p.id`, [source, runStartedAt.toISOString()]);
  return rows.length;
}

/** Sources that only return recent jobs: a job missing from their results is not evidence that it closed. */
export const RECENT_ONLY_SOURCES = ["himalayas", "jobicy", "linkedin-alerts"];
export const STALE_DAYS = 30;

/**
 * Close postings known only from recent-only sources once none of them has listed the posting for STALE_DAYS.
 * (Postings also seen on a company board or a full board are closed by that source's own run.)
 */
export async function closeStale(db: Db, days = STALE_DAYS): Promise<number> {
  const rows = await db.query(
    `update postings p set is_active = false, closed_at = now()
     where p.is_active
       and not exists (select 1 from posting_sightings s join sources so on so.id = s.source_id
                       where s.posting_id = p.id and so.slug <> all($1::text[]))
       and not exists (select 1 from posting_sightings s where s.posting_id = p.id
                       and s.last_seen_at >= now() - make_interval(days => $2::int))
     returning p.id`, [RECENT_ONLY_SOURCES, days]);
  return rows.length;
}
