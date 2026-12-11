import { describe, expect, it, vi } from "vitest";
import { testDb } from "./pglite-db.js";

const responses = new Map<string, unknown>();
vi.mock("../src/lib/http.js", async (orig) => ({
  ...(await orig<object>()),
  fetchText: async (url: string) => {
    for (const [k, v] of responses) if (url.includes(k)) return { url, status: 200, contentType: "application/json", body: JSON.stringify(v) };
    return { url, status: 200, contentType: "application/json", body: JSON.stringify({ jobs: [] }) };
  },
}));
const { parseHnComment, fetchHnPosts } = await import("../src/sources/hn.js");
const { fetchHimalayas, fetchJobicy } = await import("../src/sources/remote-apis.js");
const { ingestBatch } = await import("../src/pipeline/ingest-apis.js");

const hnText = (header: string, body = "We build tools for chefs. You know React, TypeScript and Figma.") => `${header}<p>${body}`;

describe("HN Who's Hiring parsing", () => {
  it("parses the standard header", () => {
    const p = parseHnComment({ id: 1, created_at: "2026-11-02T17:00:00Z", text: hnText("Acme (https:&#x2F;&#x2F;acme.dev) | Senior Design Engineer | SF or Remote (US) | Full-time | $180k-$220k + 0.5% equity") })!;
    expect(p).toMatchObject({ company: "Acme", title: "Senior Design Engineer", location: "SF or Remote (US)", salaryText: "$180k-$220k + 0.5% equity" });
    expect(p.equity).toMatch(/0.5% equity/);
  });
  it("finds the role in the body for multi-role posts", () => {
    const p = parseHnComment({ id: 2, created_at: "x", text: hnText("Beta | Multiple roles | NYC | Onsite", "Hiring: Backend Engineer, Founding Design Engineer, and more.") })!;
    expect(p).toMatchObject({ company: "Beta", title: "Founding Design Engineer", location: "NYC (Onsite)" });
  });
  it("skips out-of-scope and non-standard comments", () => {
    expect(parseHnComment({ id: 3, created_at: "x", text: hnText("Gamma | Backend Engineer | Remote") })).toBeNull();
    expect(parseHnComment({ id: 4, created_at: "x", text: "Is anyone hiring design engineers in Lisbon?" })).toBeNull();
    expect(parseHnComment({ id: 5, created_at: "x", text: null })).toBeNull();
  });
});

describe("API sources → database", () => {
  it("ingests HN (current thread live, older threads historical), Himalayas and Jobicy", async () => {
    const now = new Date();
    const old = new Date(now); old.setMonth(old.getMonth() - 2);
    responses.clear();
    responses.set("search_by_date", { hits: [
      { objectID: "200", title: "Ask HN: Who is hiring? (Current)", created_at: now.toISOString() },
      { objectID: "100", title: "Ask HN: Who is hiring? (Older)", created_at: old.toISOString() },
      { objectID: "199", title: "Ask HN: Who wants to be hired? (Current)", created_at: now.toISOString() },
    ] });
    responses.set("items/200", { children: [{ id: 201, created_at: now.toISOString(), text: hnText("Acme | Design Engineer | Remote (US) | $150k-$190k") }] });
    responses.set("items/100", { children: [{ id: 101, created_at: old.toISOString(), text: hnText("Oldie | UX Engineer | London") }, { id: 102, created_at: old.toISOString(), text: hnText("Nope | Data Scientist | NYC") }] });
    responses.set("himalayas.app", { jobs: [
      { guid: "h1", title: "Senior Design Engineer", companyName: "Remoteco", applicationLink: "https://himalayas.app/companies/remoteco/jobs/h1", description: "<p>Design systems, React.</p>",
        minSalary: 120000, maxSalary: 160000, currency: "USD", salaryPeriod: "annual", locationRestrictions: ["United States", "Canada"], employmentType: "Full Time", pubDate: Math.floor(now.getTime() / 1000) },
      { guid: "h2", title: "Account Executive", companyName: "Remoteco", applicationLink: "https://x/h2" },
    ] });
    responses.set("jobicy.com", { jobs: [
      { id: 9, url: "https://jobicy.com/jobs/9-frontend", jobTitle: "Frontend Engineer", companyName: "EuroCo", jobDescription: "<p>Vue and CSS.</p>", jobGeo: "Europe", jobType: ["Full-Time"], pubDate: now.toISOString(), salaryMin: 60000, salaryMax: 80000, salaryCurrency: "EUR", salaryPeriod: "yearly" },
    ] });

    const db = await testDb();
    const hn = await ingestBatch(db, "hn-whoishiring", async () => (await fetchHnPosts(db, old)).map((p) => (p.isCurrentThread ? p : { ...p, seenAt: new Date(p.createdAt), historical: true })), { closeMissing: true });
    expect(hn).toMatchObject({ seen: 2, created: 2, error: null });
    const him = await ingestBatch(db, "himalayas", fetchHimalayas, { closeMissing: true });
    expect(him).toMatchObject({ seen: 1, created: 1 });
    const job = await ingestBatch(db, "jobicy", fetchJobicy, { closeMissing: false });
    expect(job).toMatchObject({ seen: 1, created: 1 });

    const rows = await db.query<any>(`select company, title, is_active, remote_ok, salary_min_usd_annual, salary_max_usd_annual, has_equity from v_postings order by company`);
    expect(rows.map((r) => [r.company, r.title, r.is_active])).toEqual([
      ["Acme", "Design Engineer", true], ["EuroCo", "Frontend Engineer", true], ["Oldie", "UX Engineer", false], ["Remoteco", "Senior Design Engineer", true],
    ]);
    expect(Number(rows.find((r) => r.company === "Acme").salary_min_usd_annual)).toBe(150000);
    expect(Number(rows.find((r) => r.company === "EuroCo").salary_min_usd_annual)).toBe(64800); // EUR→USD
    expect(rows.find((r) => r.company === "Remoteco").remote_ok).toBe(true);
    const [d] = await db.query<any>(`select description_text from postings p join companies c on c.id = p.company_id where c.name = 'Remoteco'`);
    expect(d.description_text).toContain("Design systems");

    // A failing API is recorded, not thrown.
    const bad = await ingestBatch(db, "himalayas", async () => { throw new Error("HTTP 503"); }, { closeMissing: true });
    expect(bad.error).toBe("HTTP 503");
  });
});

describe("recent-only sources (Himalayas, Jobicy)", () => {
  it("don't close a job that drops out of their results; close it after 30 days unseen", async () => {
    const { testDb } = await import("./pglite-db.js");
    const { upsertBoardPost, sourceId, closeStale } = await import("../src/pipeline/store.js");
    const db = await testDb();
    const src = await sourceId(db, "himalayas");
    const mk = (id: string, seenAt: Date) => upsertBoardPost(db, src, {
      sourceListingId: id, company: `Co ${id}`, companyDomain: null, title: "Senior Frontend Engineer",
      url: `https://co${id}.example/jobs/1`, location: "Remote", salaryLow: null, salaryHigh: null, salaryText: null,
      equity: null, postedAt: null, raw: {},
    } as any, { seenAt });
    const old = new Date(Date.now() - 40 * 86_400_000);
    await mk("recent", new Date(Date.now() - 5 * 86_400_000));
    await mk("old", old);
    expect(await closeStale(db)).toBe(1);
    const rows = await db.query<any>(`select c.name, p.is_active from postings p join companies c on c.id = p.company_id order by 1`);
    expect(rows).toEqual([{ name: "Co old", is_active: false }, { name: "Co recent", is_active: true }]);
  });
});
