import { createPgDb, type Db } from "../lib/db.js";
import { fetchText, storeRaw } from "../lib/http.js";
import { DESIGNENGINEER_URL, parseDesignEngineerHtml } from "../sources/designengineer.js";
import { enrich } from "../enrich/index.js";
import { applyEnrichment, finishRun, markClosed, sourceId, startRun, upsertBoardPost } from "./store.js";

const MAX_ENRICH_PER_RUN = Number(process.env.MAX_ENRICH_PER_RUN ?? 60);

/** One polite poll of designengineer.io: 1 board request, then one request per new/unenriched job. */
export async function ingestDesignEngineer(db: Db, html?: string): Promise<{ seen: number; created: number; enriched: number; closed: number }> {
  const src = await sourceId(db, "designengineer.io");
  const started = new Date();
  const run = await startRun(db, src);
  try {
    if (!html) {
      const page = await fetchText(DESIGNENGINEER_URL);
      if (page.status !== 200) throw new Error(`board returned HTTP ${page.status}`);
      await storeRaw(db, page);
      html = page.body;
    }
    const posts = parseDesignEngineerHtml(html);
    if (!posts.length) throw new Error("parsed 0 listings: the page format probably changed");

    let created = 0, enriched = 0;
    const toEnrich: Array<{ id: number; url: string; title: string }> = [];
    for (const post of posts) {
      const r = await upsertBoardPost(db, src, post, { seenAt: started });
      if (r.inserted) created++;
      if (r.needsEnrichment) toEnrich.push({ id: r.postingId, url: post.url, title: post.title });
    }
    for (const job of toEnrich.slice(0, MAX_ENRICH_PER_RUN)) {
      const e = await enrich(db, job.url, job.title);
      if (e) { await applyEnrichment(db, job.id, e); enriched++; }
      else await db.query(`update postings set description_fetched_at = now() where id = $1`, [job.id]); // don't retry dead links every poll
    }
    const closed = await markClosed(db, src, started);
    await finishRun(db, run, { status: "ok", seen: posts.length, created, updated: posts.length - created, closed });
    await db.query(`update sources set last_checked_at = now() where id = $1`, [src]);
    return { seen: posts.length, created, enriched, closed };
  } catch (err) {
    await finishRun(db, run, { status: "failed", seen: 0, created: 0, updated: 0, closed: 0, error: (err as Error).message });
    throw err;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const db = createPgDb();
  ingestDesignEngineer(db)
    .then((r) => console.log(`designengineer.io: ${r.seen} listings, ${r.created} new, ${r.enriched} enriched, ${r.closed} closed`))
    .catch((e) => { console.error(e); process.exitCode = 1; })
    .finally(() => db.close());
}
