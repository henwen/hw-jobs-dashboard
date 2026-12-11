import { createPgDb, type Db } from "../lib/db.js";
import { AGENCY, discoverBoard, discoveryCandidates, SEED_COMPANIES, SEED_WORKDAY, type Candidate } from "../sources/discovery.js";
import { searchWorkday, siteVariants } from "../sources/workday.js";
import { allBoards } from "./ingest-companies.js";

/** Find boards for up to `limit` uncovered companies per run (seed list first), and remember every attempt. */
export async function runDiscovery(db: Db, limit = Number(process.env.DISCOVERY_LIMIT || 25)) {
  const known = await allBoards(db);
  const checked = new Set((await db.query<{ company_key: string }>(
    `select company_key from board_discovery where checked_at > now() - interval '30 days'`)).map((r) => r.company_key));
  const knownNames = new Set(known.map((b) => b.name.toLowerCase()));
  const seeds: Candidate[] = SEED_COMPANIES.filter((s) => !checked.has(s.name.toLowerCase()) && !knownNames.has(s.name.toLowerCase()))
    .map((s) => ({ ...s, applyUrls: [] }));
  const fromPostings = await discoveryCandidates(db, known, limit);
  const candidates = [...seeds, ...fromPostings].slice(0, limit);

  const found: string[] = [];
  let none = 0, agencies = 0;

  // Known Workday sites: verify each with one live search before polling it.
  const knownWorkday = new Set(known.filter((b) => b.ats === "workday").map((b) => `${b.workday!.host}/${b.workday!.site}`.toLowerCase()));
  for (const w of SEED_WORKDAY) {
    const key = `workday:${w.host}/${w.site}`.toLowerCase();
    if (knownWorkday.has(`${w.host}/${w.site}`.toLowerCase()) || checked.has(key)) continue;
    const tenant = w.host.split(".")[0]!;
    let site: string | null = null;
    const errors: string[] = [];
    for (const v of siteVariants(tenant, w.site)) {
      try { await searchWorkday({ host: w.host, tenant, site: v }, ["engineer"]); site = v; break; }
      catch (e) { errors.push((e as Error).message.replace(/^Workday /, "")); }
    }
    const ok = !!site;
    if (site) {
      await db.query(
        `insert into company_boards (name, domain, ats, org, workday_host, workday_site, discovered_from)
         values ($1,$2,'workday',$3,$4,$5,'seed') on conflict (ats, org) do nothing`, [w.name, w.domain, tenant, w.host, site]);
      found.push(`${w.name} -> workday:${w.host}/${site} (seed)`);
    } else {
      none++;
      console.warn(`workday seed not found: ${w.name}: ${errors.slice(0, 3).join("; ")}`);
      // Rate-limited (429) isn't an answer: try again next run instead of waiting 30 days.
      if (errors.some((e) => e.includes("HTTP 429"))) continue;
    }
    await db.query(`insert into board_discovery (company_key, name, domain, result) values ($1,$2,$3,$4)
                    on conflict (company_key) do update set checked_at = now(), result = excluded.result`,
      [key, w.name, w.domain, ok ? `found:workday:${tenant}` : "none"]);
  }
  for (const c of candidates) {
    const key = c.name.toLowerCase();
    if (AGENCY.test(c.name)) {
      agencies++;
      await db.query(`update companies set is_agency = true where lower(name) = $1`, [key]);
      await db.query(`insert into board_discovery (company_key, name, domain, result) values ($1,$2,$3,'agency')
                      on conflict (company_key) do update set checked_at = now(), result = 'agency'`, [key, c.name, c.domain]);
      continue;
    }
    let result = "none";
    try {
      const f = await discoverBoard(c);
      if (f) {
        await db.query(
          `insert into company_boards (name, domain, ats, org, workday_host, workday_site, discovered_from)
           values ($1,$2,$3,$4,$5,$6,$7) on conflict (ats, org) do nothing`,
          [c.name, c.domain, f.ats, f.org, f.workday?.host ?? null, f.workday?.site ?? null, f.via]);
        result = `found:${f.ats}:${f.org}`;
        found.push(`${c.name} -> ${f.ats}:${f.workday ? `${f.workday.host}/${f.workday.site}` : f.org} (${f.via})`);
      } else none++;
    } catch (e) {
      result = `error:${(e as Error).message.slice(0, 200)}`;
    }
    await db.query(`insert into board_discovery (company_key, name, domain, result) values ($1,$2,$3,$4)
                    on conflict (company_key) do update set checked_at = now(), result = excluded.result, domain = excluded.domain`,
      [key, c.name, c.domain, result]);
  }
  return { checked: candidates.length, found, none, agencies };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const db = createPgDb();
  runDiscovery(db)
    .then((r) => {
      console.log(`board discovery: ${r.checked} companies checked, ${r.found.length} boards found, ${r.none} without a public board, ${r.agencies} agencies`);
      for (const f of r.found) console.log(`  ${f}`);
    })
    .catch((e) => { console.error(e); process.exitCode = 1; })
    .finally(() => db.close());
}
