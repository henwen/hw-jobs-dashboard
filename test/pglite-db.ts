import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import type { Db } from "../src/lib/db.js";

/** In-memory Postgres with all migrations applied, behind the same Db interface the pipeline uses. */
export async function testDb(): Promise<Db & { pg: PGlite }> {
  const pg = new PGlite({ extensions: { pg_trgm } });
  const dir = new URL("../supabase/migrations/", import.meta.url);
  for (const f of readdirSync(dir).sort()) await pg.exec(readFileSync(new URL(f, dir), "utf8"));
  return {
    pg,
    async query<T>(text: string, params: unknown[] = []) { return (await pg.query<T>(text, params as any[])).rows; },
    async close() { await pg.close(); },
  };
}
