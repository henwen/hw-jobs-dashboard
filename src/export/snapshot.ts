import type { Db } from "../lib/db.js";

/**
 * Public, read-only snapshot of the analysis window for the dashboard.
 * Only postings listed in the last `analysis_window_months` (6) are included (project rule); dated rows are
 * counted in meta but never exported. No descriptions, raw listings or internal ids beyond the posting id.
 */
export interface SnapshotPosting {
  id: number;
  company: string;
  domain: string | null;
  stage: string | null;
  agency?: boolean;
  title: string;
  role: string;
  seniority: string;
  employment: string;
  posted: string; // ISO date (best known post date, else first seen)
  lastSeen: string;
  closed: string | null;
  active: boolean;
  url: string;
  sources: string[];
  salaryMin: number | null; // annual USD
  salaryMax: number | null;
  salaryMid: number | null;
  equity: boolean | null;
  equityMinPct: number | null;
  equityMaxPct: number | null;
  locations: { raw: string; metro: string | null; country: string | null; workplace: string; scope: string | null }[];
  yearsMin: number | null;
  focus: string | null;
  designSystem: boolean | null;
  portfolio: boolean | null;
  ai: boolean | null;
  extracted: boolean;
  skills: { slug: string; req: "required" | "preferred" | "mentioned" }[];
}

export interface Snapshot {
  meta: {
    generatedAt: string;
    windowMonths: number;
    windowStart: string;
    postings: number;
    datedExcluded: number;
    sources: { slug: string; name: string; url: string }[];
  };
  skills: Record<string, { name: string; category: string }>;
  postings: SnapshotPosting[];
}

const num = (v: unknown) => (v == null ? null : Number(v));
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());

export async function buildSnapshot(db: Db): Promise<Snapshot> {
  const [w] = await db.query<{ months: string; start: string; dated: string }>(`
    select coalesce((select value from app_settings where key = 'analysis_window_months'), '6') as months,
           analysis_window_start() as start,
           (select count(*) from postings where last_seen_at < analysis_window_start()) as dated`);

  const rows = await db.query<Record<string, unknown>>(`
    select p.id, c.name as company, c.domain, c.stage, c.is_agency, p.title_raw as title, p.role_family, p.seniority,
           p.employment_type, coalesce(p.posted_at, p.first_seen_at) as posted, p.last_seen_at, p.closed_at,
           p.is_active, p.apply_url, p.years_experience_min, p.focus_area, p.design_system_work,
           p.portfolio_required, p.ai_product, p.extracted_at is not null as extracted,
           comp.salary_min_usd_annual, comp.salary_max_usd_annual, comp.salary_mid_usd_annual,
           comp.has_equity, comp.equity_min_pct, comp.equity_max_pct,
           coalesce((select json_agg(json_build_object('raw', l.raw, 'metro', l.metro, 'country', l.country,
                       'workplace', l.workplace_type, 'scope', l.remote_scope) order by l.id)
                     from posting_locations l where l.posting_id = p.id), '[]'::json) as locations,
           coalesce((select json_agg(json_build_object('slug', s.slug, 'req', ps.requirement) order by s.slug)
                     from posting_skills ps join skills s on s.id = ps.skill_id where ps.posting_id = p.id), '[]'::json) as skills,
           coalesce((select json_agg(distinct so.slug) from posting_sightings si join sources so on so.id = si.source_id
                     where si.posting_id = p.id), '[]'::json) as sources
    from v_recent_postings p
    join companies c on c.id = p.company_id
    left join compensation comp on comp.posting_id = p.id
    order by coalesce(p.posted_at, p.first_seen_at) desc, p.id`);

  const parse = <T>(v: unknown): T => (typeof v === "string" ? JSON.parse(v) : v) as T;
  const postings: SnapshotPosting[] = rows.map((r) => ({
    id: Number(r.id),
    company: String(r.company),
    domain: (r.domain as string) ?? null,
    stage: (r.stage as string) ?? null,
    agency: Boolean(r.is_agency),
    title: String(r.title),
    role: String(r.role_family),
    seniority: String(r.seniority),
    employment: String(r.employment_type),
    posted: iso(r.posted)!,
    lastSeen: iso(r.last_seen_at)!,
    closed: iso(r.closed_at),
    active: Boolean(r.is_active),
    url: String(r.apply_url),
    sources: parse<string[]>(r.sources),
    salaryMin: num(r.salary_min_usd_annual),
    salaryMax: num(r.salary_max_usd_annual),
    salaryMid: num(r.salary_mid_usd_annual),
    equity: (r.has_equity as boolean) ?? null,
    equityMinPct: num(r.equity_min_pct),
    equityMaxPct: num(r.equity_max_pct),
    locations: parse(r.locations),
    yearsMin: num(r.years_experience_min),
    focus: (r.focus_area as string) ?? null,
    designSystem: (r.design_system_work as boolean) ?? null,
    portfolio: (r.portfolio_required as boolean) ?? null,
    ai: (r.ai_product as boolean) ?? null,
    extracted: Boolean(r.extracted),
    skills: parse(r.skills),
  }));

  const used = new Set(postings.flatMap((p) => p.skills.map((s) => s.slug)));
  const skillRows = await db.query<{ slug: string; name: string; category: string }>(`select slug, name, category from skills order by slug`);
  const skills = Object.fromEntries(skillRows.filter((s) => used.has(s.slug)).map((s) => [s.slug, { name: s.name, category: s.category }]));
  const sources = await db.query<{ slug: string; name: string; url: string }>(
    `select slug, name, base_url as url from sources where poll_enabled order by slug`);

  return {
    meta: {
      generatedAt: new Date().toISOString(),
      windowMonths: Number(w!.months),
      windowStart: iso(w!.start)!,
      postings: postings.length,
      datedExcluded: Number(w!.dated),
      sources,
    },
    skills,
    postings,
  };
}
