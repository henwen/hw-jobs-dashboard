import { createPgDb, type Db } from "../lib/db.js";
import { classifyWorkDomain, CLASSIFY_MODEL } from "../extract/domain.js";

/** Label in-window postings digital / physical / unclear. Physical and unrelated ones drop out of the design roles (role_family = other). */
export async function runDomainClassification(db: Db, limit = Number(process.env.CLASSIFY_LIMIT || 500)) {
  const rows = await db.query<{ id: number; title_raw: string; company: string; domain: string | null; sources: string[] | null; description_text: string | null }>(
    `select p.id, p.title_raw, c.name as company, c.domain, p.description_text,
            (select array_agg(distinct so.slug) from posting_sightings si join sources so on so.id = si.source_id where si.posting_id = p.id) as sources
     from postings p join companies c on c.id = p.company_id
     where p.last_seen_at >= analysis_window_start()
       and (p.work_domain is null
            -- retry title-only guesses once a description arrives
            or (p.work_domain = 'unclear' and p.description_text is not null and coalesce(p.work_domain_reason, '') <> 'with description'))
     order by p.id limit $1`, [limit]);
  const tally = { digital: 0, physical: 0, unrelated: 0, unclear: 0, failed: 0 };
  for (const r of rows) {
    try {
      const x = await classifyWorkDomain({ title: r.title_raw, company: r.company, companyDomain: r.domain, sources: r.sources ?? [], description: r.description_text });
      const reason = x.domain === "unclear" && r.description_text ? "with description" : x.reason;
      await db.query(
        `update postings set work_domain = $2, work_domain_reason = $3,
                role_family = case when $2 in ('physical', 'unrelated') then 'other'::role_family else role_family end, updated_at = now()
         where id = $1`, [r.id, x.domain, reason.slice(0, 200)]);
      tally[x.domain]++;
      if (x.domain === "physical" || x.domain === "unrelated") console.log(`${x.domain}: ${r.company} - ${r.title_raw} (${x.reason})`);
    } catch (e) {
      tally.failed++;
      console.warn(`classify ${r.id} (${r.company} - ${r.title_raw}) failed: ${(e as Error).message}`);
    }
  }
  return { candidates: rows.length, ...tally };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (!process.env.ANTHROPIC_API_KEY) {
    console.log("ANTHROPIC_API_KEY not set; skipping domain classification.");
  } else {
    const db = createPgDb();
    runDomainClassification(db)
      .then((r) => console.log(`domain (${CLASSIFY_MODEL}): ${JSON.stringify(r)}`))
      .catch((e) => { console.error(e); process.exitCode = 1; })
      .finally(() => db.close());
  }
}
