import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import type { Db } from "../src/lib/db.js";
import { hnKey } from "../src/sources/hn.js";

it("migration 0600 merges monthly HN reposts into one posting with the same key the code uses", async () => {
  const pg = new PGlite({ extensions: { pg_trgm } });
  const dir = new URL("../supabase/migrations/", import.meta.url);
  const files = readdirSync(dir).sort();
  const before = files.filter((f) => f < "20261201000600");
  for (const f of before) await pg.exec(readFileSync(new URL(f, dir), "utf8"));
  const db: Db = { query: async (t, p = []) => (await pg.query<any>(t, p as any[])).rows, close: async () => pg.close() };
  const { upsertBoardPost, sourceId } = await import("../src/pipeline/store.js");
  const src = await sourceId(db, "hn-whoishiring");
  // Old behaviour: one posting per monthly comment.
  for (const [id, when] of [[1, "2026-09-01T00:00:00Z"], [2, "2026-10-01T00:00:00Z"], [3, "2026-11-01T00:00:00Z"]] as const) {
    await upsertBoardPost(db, src, { sourceListingId: `hn:${id}`, company: "Matcha.fm", companyDomain: null, title: "Frontend Engineer",
      url: `https://news.ycombinator.com/item?id=${id}`, location: null, salaryLow: null, salaryHigh: null, salaryText: null, equity: null, postedAt: when, raw: {} },
      { seenAt: new Date(when), historical: true });
  }
  expect((await db.query<any>(`select count(*)::int n from postings`))[0].n).toBe(3);
  await pg.exec(readFileSync(new URL("20261201000600_hn_dedupe.sql", dir), "utf8"));
  const rows = await db.query<any>(`select dedupe_key, first_seen_at, last_seen_at from postings`);
  expect(rows).toHaveLength(1);
  expect(rows[0].dedupe_key).toBe(hnKey("Matcha.fm", "Frontend Engineer"));
  expect(new Date(rows[0].first_seen_at).toISOString()).toBe("2026-09-01T00:00:00.000Z");
  expect(new Date(rows[0].last_seen_at).toISOString()).toBe("2026-11-01T00:00:00.000Z");
  const [s] = await db.query<any>(`select source_listing_id from posting_sightings`);
  expect(s.source_listing_id).toBe(hnKey("Matcha.fm", "Frontend Engineer"));
});
