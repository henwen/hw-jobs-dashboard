import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createPgDb } from "../lib/db.js";
import { buildSnapshot } from "../export/snapshot.js";

/** Write the dashboard snapshot (default: web/public/data/snapshot.json). */
const out = resolve(process.env.SNAPSHOT_OUT || "web/public/data/snapshot.json");
const db = createPgDb();
try {
  const snap = await buildSnapshot(db);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(snap));
  console.log(`Wrote ${snap.postings.length} postings (${snap.meta.datedExcluded} dated rows excluded) to ${out}`);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await db.close();
}
