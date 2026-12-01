import { readdirSync, readFileSync } from "node:fs";
import { createPgDb } from "../lib/db.js";

/** Apply supabase/migrations/*.sql in order, once each. (Equivalent to `supabase db push`, minus the CLI.) */
const db = createPgDb();
try {
  await db.query(`create table if not exists _migrations (name text primary key, applied_at timestamptz not null default now())`);
  await db.query(`alter table _migrations enable row level security`);
  const done = new Set((await db.query<{ name: string }>(`select name from _migrations`)).map((r) => r.name));
  const dir = new URL("../../supabase/migrations/", import.meta.url);
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    if (done.has(file)) continue;
    const sql = readFileSync(new URL(file, dir), "utf8");
    await db.query(`begin; ${sql}; insert into _migrations (name) values ('${file.replace(/'/g, "''")}'); commit;`);
    console.log(`applied ${file}`);
  }
  console.log("migrations up to date");
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await db.close();
}
