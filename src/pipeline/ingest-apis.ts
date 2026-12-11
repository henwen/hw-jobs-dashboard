import { createPgDb, type Db } from "../lib/db.js";
import { fetchHnPosts } from "../sources/hn.js";
import { fetchHimalayas, fetchJobicy } from "../sources/remote-apis.js";
import type { CompanyPost } from "../sources/company-boards.js";
import { applyEnrichment, closeStale, finishRun, markClosed, sourceId, startRun, upsertBoardPost } from "./store.js";

type Item = CompanyPost & { seenAt?: Date; historical?: boolean };

/** Upsert a batch from one API source. Every item arrives with its full description, so no extra requests. */
export async function ingestBatch(db: Db, slug: string, fetchItems: () => Promise<Item[]>, opts: { closeMissing: boolean }) {
  const src = await sourceId(db, slug);
  const started = new Date();
  const run = await startRun(db, src);
  try {
    const items = await fetchItems();
    let created = 0;
    for (const it of items) {
      const r = await upsertBoardPost(db, src, it.post, { seenAt: it.seenAt ?? started, historical: it.historical });
      if (r.inserted) created++;
      if (it.enriched && r.needsEnrichment) await applyEnrichment(db, r.postingId, it.enriched);
    }
    const closed = opts.closeMissing ? await markClosed(db, src, started) : 0;
    await finishRun(db, run, { status: "ok", seen: items.length, created, updated: items.length - created, closed });
    await db.query(`update sources set last_checked_at = now() where id = $1`, [src]);
    return { slug, seen: items.length, created, closed, error: null as string | null };
  } catch (e) {
    await finishRun(db, run, { status: "failed", seen: 0, created: 0, updated: 0, closed: 0, error: (e as Error).message });
    return { slug, seen: 0, created: 0, closed: 0, error: (e as Error).message };
  }
}

export async function ingestApis(db: Db) {
  const since = new Date(); since.setMonth(since.getMonth() - Number(process.env.BACKFILL_MONTHS || 6)); // project rule: 6 months
  return [
    // HN: posts in the current month's thread are live; older threads are history (dated by the comment).
    await ingestBatch(db, "hn-whoishiring", async () =>
      (await fetchHnPosts(db, since)).map((p) => (p.isCurrentThread ? p : { ...p, seenAt: new Date(p.createdAt), historical: true })),
      { closeMissing: true }),
    // Himalayas and Jobicy only return recent jobs, so absence doesn't mean closed; closeStale handles them.
    await ingestBatch(db, "himalayas", fetchHimalayas, { closeMissing: false }),
    await ingestBatch(db, "jobicy", fetchJobicy, { closeMissing: false }),
    { slug: "stale (himalayas/jobicy, 30+ days unseen)", seen: 0, created: 0, closed: await closeStale(db), error: null as string | null },
  ];
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const db = createPgDb();
  ingestApis(db)
    .then((rs) => {
      for (const r of rs) console.log(`${r.slug}: ${r.error ? `FAILED (${r.error})` : `${r.seen} in-scope jobs, ${r.created} new, ${r.closed} closed`}`);
      if (rs.every((r) => r.error)) process.exitCode = 1;
    })
    .catch((e) => { console.error(e); process.exitCode = 1; })
    .finally(() => db.close());
}
