import { createPgDb } from "../lib/db.js";

/** Print a short summary of the database to the run log (and $GITHUB_STEP_SUMMARY when present). */
const db = createPgDb();
const out: string[] = [];
const table = (title: string, rows: Record<string, unknown>[]) => {
  out.push(`\n### ${title}\n`);
  if (!rows.length) { out.push("_none_"); return; }
  const cols = Object.keys(rows[0]!);
  out.push(`| ${cols.join(" | ")} |`, `| ${cols.map(() => "---").join(" | ")} |`);
  for (const r of rows) out.push(`| ${cols.map((c) => fmt(r[c])).join(" | ")} |`);
};
const fmt = (v: unknown) => v == null ? "" : typeof v === "number" || /^\d+(\.\d+)?$/.test(String(v)) ? Number(v).toLocaleString("en-US", { maximumFractionDigits: 1 }) : Array.isArray(v) ? v.join(", ") : String(v);

try {
  const [counts] = await db.query<Record<string, unknown>>(`
    select count(*) as postings, count(*) filter (where not is_dated) as in_window, count(*) filter (where is_active) as active,
           (select count(*) from postings where extracted_at is not null) as extracted
    from v_postings`);
  table("Postings", [counts!]);
  table("Top skills, design engineers (last 6 months)", await db.query(`
    select skill, postings, pct_of_postings as "% of postings", pct_required as "% required"
    from v_skill_demand where role_family = 'design_engineer' order by postings desc, skill limit 30`));
  table("Pay by seniority (annual USD midpoint)", await db.query(`
    select role_family, seniority, postings_with_salary as n, round(p25::numeric) as p25, round(median::numeric) as median, round(p75::numeric) as p75
    from v_comp_by_seniority order by role_family, median desc`));
  table("Pay by metro", await db.query(`select metro, postings, round(median_mid::numeric) as median from v_comp_by_metro order by postings desc limit 15`));
  table("Equity", await db.query(`
    select seniority, sum(postings) as postings, sum(with_equity) as with_equity,
           round(100.0 * sum(with_equity) / nullif(sum(postings), 0), 1) as pct
    from v_equity group by seniority order by postings desc`));
  table("Workplace", await db.query(`select workplace_type, sum(postings) as postings from v_locations group by 1 order by 2 desc`));
  table("Unmapped skill terms (add aliases to the taxonomy)", await db.query(`select term, occurrences from unmapped_skills order by occurrences desc, term limit 25`));
  table("Postings missing a usable description", await db.query(`
    select c.name as company, p.title_raw as title, p.ats, p.apply_url
    from postings p join companies c on c.id = p.company_id
    where p.last_seen_at >= analysis_window_start() and (p.description_text is null or length(p.description_text) <= 200)`));
  table("Excluded as physical engineering or unrelated", await db.query(`
    select c.name as company, p.title_raw as title, p.work_domain, p.work_domain_reason as reason
    from postings p join companies c on c.id = p.company_id
    where p.last_seen_at >= analysis_window_start() and p.work_domain in ('physical', 'unrelated') order by 3, 1`));
  table("Not sure if digital (kept in analysis)", await db.query(`
    select c.name as company, p.title_raw as title, p.work_domain_reason as reason, length(p.description_text) as desc_chars, p.apply_url
    from postings p join companies c on c.id = p.company_id
    where p.last_seen_at >= analysis_window_start() and p.work_domain = 'unclear' order by 1`));
  const text = out.join("\n");
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) (await import("node:fs")).appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + "\n");
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await db.close();
}
