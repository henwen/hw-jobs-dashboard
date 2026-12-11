import { createPgDb, type Db } from "../lib/db.js";
import { COMPANY_BOARDS, enrichCompanyPost, fetchCompanyBoard, type CompanyBoard } from "../sources/company-boards.js";
import { applyEnrichment, finishRun, sourceId, startRun, upsertBoardPost } from "./store.js";

/** Poll every configured company ATS board; one request per company (+1 per new Greenhouse/Lever job). */
/** The hand-picked list plus boards found automatically (company_boards), without duplicates. */
export async function allBoards(db: Db): Promise<CompanyBoard[]> {
  const found = await db.query<{ name: string; domain: string | null; ats: CompanyBoard["ats"]; org: string; workday_host: string | null; workday_site: string | null }>(
    `select name, domain, ats, org, workday_host, workday_site from company_boards where enabled order by id`);
  const out = new Map(COMPANY_BOARDS.map((b) => [`${b.ats}:${b.org.toLowerCase()}`, b]));
  for (const f of found) {
    const key = `${f.ats}:${f.org.toLowerCase()}`;
    if (!out.has(key)) out.set(key, { name: f.name, domain: f.domain, ats: f.ats, org: f.org, workday: f.workday_host ? { host: f.workday_host, site: f.workday_site! } : undefined });
  }
  return [...out.values()];
}

export async function ingestCompanyBoards(db: Db, boards?: CompanyBoard[], fetchBoard = fetchCompanyBoard) {
  boards ??= await allBoards(db);
  const src = await sourceId(db, "company-ats-boards");
  const started = new Date();
  const run = await startRun(db, src);
  let seen = 0, created = 0, enriched = 0, closed = 0;
  const failed: string[] = [];
  for (const c of boards) {
    let posts;
    try { posts = await fetchBoard(db, c); } catch (e) { failed.push(`${c.name} (${(e as Error).message})`); continue; }
    for (const { post, enriched: pre } of posts) {
      seen++;
      const r = await upsertBoardPost(db, src, post, { seenAt: started });
      if (r.inserted) created++;
      if (pre) { await applyEnrichment(db, r.postingId, pre); if (r.needsEnrichment) enriched++; }
      else if (r.needsEnrichment) {
        const e = await enrichCompanyPost(db, c, String(post.raw.jobId), post.raw).catch(() => null);
        if (e) { await applyEnrichment(db, r.postingId, e); enriched++; }
        else await db.query(`update postings set description_fetched_at = now() where id = $1`, [r.postingId]);
      }
    }
    // Close this company's jobs that are no longer on its board (only for boards we fetched successfully).
    const rows = await db.query(
      `update postings p set is_active = false, closed_at = now()
       where p.is_active
         and exists (select 1 from posting_sightings s where s.posting_id = p.id and s.source_id = $1 and s.source_listing_id like $2)
         and not exists (select 1 from posting_sightings s where s.posting_id = p.id and s.last_seen_at >= $3)
         -- another source (e.g. designengineer.io) still listed it within the last 12h → keep open
         and not exists (select 1 from posting_sightings s where s.posting_id = p.id and s.source_id <> $1 and s.last_seen_at >= $3::timestamptz - interval '12 hours')
       returning p.id`, [src, `${c.ats}:${c.org}:%`, started.toISOString()]);
    closed += rows.length;
  }
  const status = failed.length === 0 ? "ok" : failed.length < boards.length ? "partial" : "failed";
  await finishRun(db, run, { status, seen, created, updated: seen - created, closed, error: failed.length ? failed.join("; ") : undefined });
  return { boards: boards.length, failed, seen, created, enriched, closed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const db = createPgDb();
  ingestCompanyBoards(db)
    .then((r) => {
      console.log(`company boards: ${r.boards - r.failed.length}/${r.boards} fetched, ${r.seen} in-scope jobs, ${r.created} new, ${r.enriched} enriched, ${r.closed} closed`);
      if (r.failed.length) console.warn(`failed: ${r.failed.join("; ")}`);
    })
    .catch((e) => { console.error(e); process.exitCode = 1; })
    .finally(() => db.close());
}
