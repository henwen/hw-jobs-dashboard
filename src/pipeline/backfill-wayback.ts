import { createPgDb, type Db } from "../lib/db.js";
import { fetchText, sleep, storeRaw } from "../lib/http.js";
import { parseDesignEngineerHtml } from "../sources/designengineer.js";
import { enrich } from "../enrich/index.js";
import { extractFromHtml } from "../enrich/jsonld.js";
import { applyEnrichment, sourceId, upsertBoardPost } from "./store.js";

/**
 * Rebuild listings that have already dropped off designengineer.io from Internet Archive snapshots.
 * Project rule: default window is the last 6 months (BACKFILL_MONTHS to change).
 */
const MONTHS = Number(process.env.BACKFILL_MONTHS ?? 6);
const GAP_MS = 3000; // be gentle with archive.org

export async function listSnapshots(fromDate: Date, url = "designengineer.io/"): Promise<string[]> {
  const from = fromDate.toISOString().slice(0, 10).replace(/-/g, "");
  const cdx = `https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(url)}&output=json&from=${from}&filter=statuscode:200&collapse=digest`;
  const r = await fetchText(cdx);
  if (r.status !== 200) throw new Error(`CDX returned ${r.status}`);
  const rows = JSON.parse(r.body || "[]") as string[][];
  return rows.slice(1).map((row) => row[1]!).filter(Boolean); // timestamps, oldest first
}

const tsToDate = (ts: string) => new Date(`${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}T${ts.slice(8, 10)}:${ts.slice(10, 12)}:${ts.slice(12, 14)}Z`);

async function enrichFromArchive(db: Db, url: string, aroundTs: string) {
  const avail = await fetchText(`https://archive.org/wayback/available?url=${encodeURIComponent(url)}&timestamp=${aroundTs}`);
  const snap = JSON.parse(avail.body || "{}")?.archived_snapshots?.closest;
  if (!snap?.available || !snap.timestamp) return null;
  await sleep(GAP_MS);
  const page = await fetchText(`https://web.archive.org/web/${snap.timestamp}id_/${url}`);
  if (page.status !== 200) return null;
  await storeRaw(db, page);
  return extractFromHtml(page.body, url);
}

export async function backfillWayback(db: Db) {
  const src = await sourceId(db, "designengineer.io");
  const since = new Date(); since.setMonth(since.getMonth() - MONTHS);
  const stamps = await listSnapshots(since);
  console.log(`wayback: ${stamps.length} distinct snapshots since ${since.toISOString().slice(0, 10)}`);
  let created = 0;
  const firstSeenTs = new Map<number, string>();
  for (const ts of stamps) {
    await sleep(GAP_MS);
    const page = await fetchText(`https://web.archive.org/web/${ts}id_/https://designengineer.io/`);
    if (page.status !== 200) { console.warn(`snapshot ${ts}: HTTP ${page.status}`); continue; }
    await storeRaw(db, page);
    const posts = parseDesignEngineerHtml(page.body);
    for (const post of posts) {
      const r = await upsertBoardPost(db, src, post, { seenAt: tsToDate(ts), historical: true });
      if (r.inserted) created++;
      if (r.needsEnrichment && !firstSeenTs.has(r.postingId)) firstSeenTs.set(r.postingId, ts);
    }
    console.log(`snapshot ${ts}: ${posts.length} listings`);
  }
  // Descriptions: live ATS first (many old jobs are still open), else the archived posting page.
  let enriched = 0;
  const rows = await db.query<{ id: number; apply_url: string; title_raw: string }>(
    `select id, apply_url, title_raw from postings where description_fetched_at is null and id = any($1::bigint[])`, [[...firstSeenTs.keys()]]);
  for (const row of rows) {
    const e = (await enrich(db, row.apply_url, row.title_raw)) ?? (await enrichFromArchive(db, row.apply_url, firstSeenTs.get(Number(row.id))!).catch(() => null));
    if (e?.descriptionText) { await applyEnrichment(db, row.id, e); enriched++; }
    else await db.query(`update postings set description_fetched_at = now() where id = $1`, [row.id]);
  }
  return { snapshots: stamps.length, created, enriched };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const db = createPgDb();
  backfillWayback(db)
    .then((r) => console.log(`backfill: ${r.snapshots} snapshots, ${r.created} new postings, ${r.enriched} enriched`))
    .catch((e) => { console.error(e); process.exitCode = 1; })
    .finally(() => db.close());
}
