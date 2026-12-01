import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { testDb } from "./pglite-db.js";
import { inScope, type CompanyBoard, type CompanyPost } from "../src/sources/company-boards.js";

vi.mock("../src/lib/http.js", async (orig) => ({ ...(await orig<object>()), fetchText: async () => { throw new Error("network disabled in tests"); } }));
const { ingestCompanyBoards } = await import("../src/pipeline/ingest-companies.js");
const { ashbyJobToEnriched } = await import("../src/enrich/ashby.js");

describe("role filter", () => {
  it.each([
    ["Design Engineer", true], ["Senior Design Engineer, Growth", true], ["UX Engineer", true], ["UI Engineer", true],
    ["Design Technologist", true], ["Creative Developer", true], ["Prototyper", true], ["Senior Frontend Engineer", true],
    ["Front-End Developer", true], ["Software Engineer, Design Systems", false], ["Design Systems Engineer", true],
    ["Backend Engineer", false], ["Product Designer", false], ["Recruiter, Design Engineering", false], ["Software Engineer", false],
  ])("%s → %s", (t, ok) => expect(inScope(t)).toBe(ok));
});

describe("company board ingest", () => {
  const job = JSON.parse(readFileSync(new URL("./fixtures/ashby-hotplate.json", import.meta.url), "utf8")).jobs[0];
  const board: CompanyBoard = { name: "Hotplate", domain: "hotplate.com", ats: "ashby", org: "hotplate" };
  const post = (): CompanyPost => ({
    post: { sourceListingId: `ashby:hotplate:${job.id}`, company: "Hotplate", companyDomain: "hotplate.com", title: job.title, url: job.jobUrl,
            location: job.location, salaryLow: null, salaryHigh: null, salaryText: null, equity: null, postedAt: job.publishedAt, raw: { jobId: job.id } },
    enriched: ashbyJobToEnriched(job),
  });

  it("ingests, dedupes with the same job from designengineer.io, closes when gone, isolates failures", async () => {
    const db = await testDb();
    const broken: CompanyBoard = { name: "Broken", domain: "broken.example", ats: "ashby", org: "broken" };
    const fetcher = async (_db: unknown, c: CompanyBoard) => { if (c.org === "broken") throw new Error("HTTP 500"); return [post()]; };
    const r = await ingestCompanyBoards(db, [board, broken], fetcher);
    expect(r).toMatchObject({ seen: 1, created: 1, enriched: 1, closed: 0, failed: ["Broken (HTTP 500)"] });
    const [p] = await db.query<any>(`select company, salary_min_usd_annual, is_active from v_postings`);
    expect(p).toMatchObject({ company: "Hotplate", is_active: true });
    expect(Number(p.salary_min_usd_annual)).toBe(180000);
    const [run] = await db.query<any>(`select status from scrape_runs order by id desc limit 1`);
    expect(run.status).toBe("partial");

    // Same Ashby job id seen again on designengineer.io → still one posting, two sightings.
    const { upsertBoardPost, sourceId } = await import("../src/pipeline/store.js");
    await upsertBoardPost(db, await sourceId(db, "designengineer.io"), { ...post().post, sourceListingId: "390", url: job.jobUrl + "?utm_source=x" });
    const [{ n }] = await db.query<any>(`select count(*)::int as n from postings`);
    const [{ s }] = await db.query<any>(`select count(*)::int as s from posting_sightings`);
    expect([n, s]).toEqual([1, 2]);

    // Board no longer lists it, but designengineer.io saw it within the last 12h → stays open.
    const r2 = await ingestCompanyBoards(db, [board], async () => []);
    expect(r2.closed).toBe(0);
    // Once the other sighting is stale too, it closes.
    await db.query(`update posting_sightings set last_seen_at = now() - interval '2 days'`);
    const r3 = await ingestCompanyBoards(db, [board], async () => []);
    expect(r3.closed).toBe(1);
  });
});
