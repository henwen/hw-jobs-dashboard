import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { testDb } from "./pglite-db.js";

// Every query in the report script must run against the real schema.
it("report queries are valid SQL", async () => {
  const db = await testDb();
  const src = readFileSync(new URL("../src/pipeline/report.ts", import.meta.url), "utf8");
  const queries = [...src.matchAll(/db\.query(?:<[^>]*>)?\(`([\s\S]*?)`\)/g)].map((m) => m[1]!);
  expect(queries.length).toBeGreaterThanOrEqual(7);
  for (const q of queries) await expect(db.query(q)).resolves.toBeDefined();
});
