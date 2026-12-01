import postgres from "postgres";

/** Minimal query interface so the pipeline runs against Supabase (postgres.js) or PGlite in tests. */
export interface Db {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
  close(): Promise<void>;
}

export function createPgDb(url = process.env.DATABASE_URL): Db {
  if (!url) throw new Error("DATABASE_URL is not set (use the Supabase session pooler connection string)");
  // prepare:false keeps us compatible with Supabase's transaction pooler too.
  const sql = postgres(url, { prepare: false, max: 4, idle_timeout: 20, onnotice: () => {} });
  return {
    async query<T>(text: string, params: unknown[] = []) {
      return (await sql.unsafe(text, params as never[])) as unknown as T[];
    },
    async close() {
      await sql.end({ timeout: 5 });
    },
  };
}
