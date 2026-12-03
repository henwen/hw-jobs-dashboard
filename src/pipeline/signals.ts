import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createPgDb } from "../lib/db.js";
import { buildSnapshot } from "../export/snapshot.js";
import { buildSignals, signalsMarkdown } from "../export/signals.js";

/** Write this week's job data signals (default: signals/latest.md, latest.json and a dated copy). */
const dir = resolve(process.env.SIGNALS_OUT || "signals");
const db = createPgDb();
try {
  const signals = buildSignals(await buildSnapshot(db));
  const md = signalsMarkdown(signals);
  mkdirSync(resolve(dir, "weeks"), { recursive: true });
  writeFileSync(resolve(dir, "latest.md"), md);
  writeFileSync(resolve(dir, "latest.json"), JSON.stringify(signals, null, 2) + "\n");
  writeFileSync(resolve(dir, "weeks", `${signals.weekEnd.slice(0, 10)}.md`), md);
  if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, md, { flag: "a" });
  console.log(md);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await db.close();
}
