import { createPgDb, type Db } from "../lib/db.js";
import { EXTRACT_MODEL, EXTRACTION_VERSION, extractPosting, type Extraction } from "../extract/llm.js";
import { loadSkillIndex, matchSkill, normTerm } from "../extract/skills.js";
import { NON_SOFTWARE_TITLE } from "../extract/title.js";
import { addLocations, upsertComp } from "./store.js";

const LIMIT = Number(process.env.EXTRACT_LIMIT || 100);
const RANK = { required: 3, preferred: 2, mentioned: 1 } as const;

/** Write one extraction. Board/ATS values win over LLM values where both exist. */
export async function saveExtraction(db: Db, postingId: number, x: Extraction, idx: Map<string, number>, model = EXTRACT_MODEL) {
  await db.query(
    `update postings set
       role_family = case when role_family = 'other' and title_raw !~* $13 and coalesce(work_domain, '') not in ('physical', 'unrelated') then $2::role_family else role_family end,
       seniority   = case when seniority = 'unknown' then $3::seniority_level else seniority end,
       years_experience_min = $4, years_experience_max = $5, focus_area = $6, design_system_work = $7,
       portfolio_required = $8, ai_product = $9, b2b_or_b2c = $10,
       extraction_model = $11, extraction_version = $12, extracted_at = now()
     where id = $1`,
    [postingId, x.role_family, x.seniority, x.years_experience_min, x.years_experience_max, x.focus_area,
     x.design_system_work, x.portfolio_required, x.ai_product, x.b2b_or_b2c, model, EXTRACTION_VERSION, NON_SOFTWARE_TITLE.source.replaceAll("\\b", "\\y")],
  );
  await db.query(`delete from posting_skills where posting_id = $1`, [postingId]);
  const best = new Map<number, { requirement: keyof typeof RANK; evidence: string }>();
  for (const s of x.skills) {
    const id = matchSkill(idx, s.term);
    if (id == null) {
      await db.query(
        `insert into unmapped_skills (term) values ($1)
         on conflict (term) do update set occurrences = unmapped_skills.occurrences + 1, last_seen = now()`, [normTerm(s.term)]);
      continue;
    }
    const prev = best.get(id);
    if (!prev || RANK[s.requirement] > RANK[prev.requirement]) best.set(id, { requirement: s.requirement, evidence: s.evidence });
  }
  for (const [skillId, v] of best) {
    await db.query(`insert into posting_skills (posting_id, skill_id, requirement, evidence) values ($1,$2,$3,$4)`, [postingId, skillId, v.requirement, v.evidence.slice(0, 500)]);
  }
  if (x.salary && (x.salary.min || x.salary.max)) {
    await upsertComp(db, postingId, {
      min: x.salary.min, max: x.salary.max, currency: x.salary.currency, period: x.salary.period,
      hasEquity: x.equity_mentioned || null, eqMin: null, eqMax: null, eqText: null, compText: null,
    }, "llm");
  } else if (x.equity_mentioned) {
    await upsertComp(db, postingId, { min: null, max: null, currency: null, period: null, hasEquity: true, eqMin: null, eqMax: null, eqText: null, compText: null }, "llm");
  }
  if (x.workplace_type === "remote") await addLocations(db, postingId, ["Remote"]);
}

export async function runExtraction(db: Db, limit = LIMIT) {
  const idx = await loadSkillIndex(db);
  // Project rule: only postings inside the analysis window (last 6 months) are worth paying to extract.
  const rows = await db.query<{ id: number; title_raw: string; company: string; locations: string | null; description_text: string }>(
    `select p.id, p.title_raw, c.name as company,
            (select string_agg(raw, ' / ') from posting_locations l where l.posting_id = p.id) as locations,
            p.description_text
     from postings p join companies c on c.id = p.company_id
     where p.description_text is not null and length(p.description_text) > 200
       and (p.extracted_at is null or p.extraction_version < $1)
       and p.last_seen_at >= analysis_window_start()
       and coalesce(p.work_domain, '') not in ('physical', 'unrelated') -- not worth paying to extract
     order by coalesce(p.posted_at, p.first_seen_at) desc
     limit $2`, [EXTRACTION_VERSION, limit]);
  let ok = 0, failed = 0;
  for (const r of rows) {
    try {
      const x = await extractPosting({ title: r.title_raw, company: r.company, location: r.locations, description: r.description_text });
      await saveExtraction(db, r.id, x, idx);
      ok++;
    } catch (e) {
      failed++;
      console.warn(`extract ${r.id} (${r.company} - ${r.title_raw}) failed: ${(e as Error).message}`);
    }
  }
  return { candidates: rows.length, ok, failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (!process.env.ANTHROPIC_API_KEY) {
    console.log("ANTHROPIC_API_KEY not set; skipping skill extraction.");
  } else {
    const db = createPgDb();
    runExtraction(db)
      .then((r) => console.log(`extraction: ${r.ok}/${r.candidates} ok, ${r.failed} failed`))
      .catch((e) => { console.error(e); process.exitCode = 1; })
      .finally(() => db.close());
  }
}
