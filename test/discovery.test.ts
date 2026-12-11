import { describe, expect, it, vi } from "vitest";
import { testDb } from "./pglite-db.js";

// Fake internet: a few ATS boards, one careers page linking to Workday, and a Workday search API.
const routes: Record<string, { status: number; body: string }> = {
  "https://api.ashbyhq.com/posting-api/job-board/coder": { status: 200, body: JSON.stringify({ jobs: [{ id: "1", title: "Senior Design Engineer" }] }) },
  "https://boards-api.greenhouse.io/v1/boards/teamsnap/jobs": { status: 200, body: JSON.stringify({ jobs: [{ id: 2, title: "Senior Frontend Engineer" }] }) },
  "https://zillow.com/careers": { status: 200, body: `<a href="https://zillow.wd5.myworkdayjobs.com/en-US/Zillow_Group_External">Jobs</a>` },
  "https://zillow.wd5.myworkdayjobs.com/wday/cxs/zillow/Zillow_Group_External/jobs": { status: 200, body: JSON.stringify({ total: 1, jobPostings: [
    { title: "Senior Software Development Engineer, FrontEnd", externalPath: "/job/Remote-USA/Senior-Software-Development-Engineer--FrontEnd_P744123", locationsText: "Remote-USA", postedOn: "Posted 3 Days Ago" },
    { title: "Senior Data Scientist", externalPath: "/job/Remote-USA/Senior-Data-Scientist_P744124", locationsText: "Remote-USA", postedOn: "Posted Today" },
  ] }) },
  "https://zillow.wd5.myworkdayjobs.com/wday/cxs/zillow/Zillow_Group_External/job/Remote-USA/Senior-Software-Development-Engineer--FrontEnd_P744123": { status: 200, body: JSON.stringify({ jobPostingInfo: {
    title: "Senior Software Development Engineer, FrontEnd", jobDescription: "<p>Build Zillow's web apps with React and TypeScript.</p>", location: "Remote-USA", remoteType: "Fully Remote", startDate: "2026-12-08",
  } }) },
};
vi.mock("../src/lib/http.js", async (orig) => ({
  ...(await orig<object>()),
  fetchText: async (url: string) => routes[url.split("?")[0]!] ?? { status: 404, body: "" },
  storeRaw: async () => {},
}));

const { boardsInHtml, discoverBoard } = await import("../src/sources/discovery.js");
const { runDiscovery } = await import("../src/pipeline/discover-boards.js");
const { ingestCompanyBoards, allBoards } = await import("../src/pipeline/ingest-companies.js");

describe("board discovery", () => {
  it("reads ATS links out of a careers page", () => {
    expect(boardsInHtml(`<a href="https://jobs.ashbyhq.com/coder">x</a><script src="https://boards.greenhouse.io/embed/job_board/js?for=teamsnap"></script>
      <a href="https://jobs.lever.co/matcha/abc">y</a><a href="https://humana.wd5.myworkdayjobs.com/Humana_External_Career_Site/job/1">z</a>`)
      .map((f) => `${f.ats}:${f.org}`)).toEqual(["workday:humana", "ashby:coder", "greenhouse:teamsnap", "lever:matcha"]);
  });

  it("ignores boards on a careers page that belong to someone else", async () => {
    const { slugMatchesCompany } = await import("../src/sources/discovery.js");
    expect(slugMatchesCompany("maintainx", "Autodesk", "autodesk.com")).toBe(false);
    expect(slugMatchesCompany("siei", "Sony Interactive Entertainment", "sonyinteractive.com")).toBe(true);
    expect(slugMatchesCompany("Zillow_Group_External".split("_")[0]!, "Zillow", "zillow.com")).toBe(true);
    expect(slugMatchesCompany("teamsnap", "TeamSnap", null)).toBe(true);
  });

  it("finds boards from a posting link, a slug guess, or the careers page", async () => {
    expect(await discoverBoard({ name: "Whatever", domain: null, applyUrls: ["https://jobs.ashbyhq.com/coder/123"] })).toMatchObject({ ats: "ashby", org: "coder", via: "apply_url" });
    expect(await discoverBoard({ name: "TeamSnap", domain: null, applyUrls: [] })).toMatchObject({ ats: "greenhouse", org: "teamsnap", via: "slug_probe" });
    expect(await discoverBoard({ name: "Zillow", domain: "zillow.com", applyUrls: [] }))
      .toMatchObject({ ats: "workday", org: "zillow", workday: { host: "zillow.wd5.myworkdayjobs.com", site: "Zillow_Group_External" }, via: "careers_page" });
    expect(await discoverBoard({ name: "Nobody", domain: "nobody.example", applyUrls: [] })).toBeNull();
  });

  it("stores found boards, tags agencies, then polls Workday like any other board", async () => {
    const db = await testDb();
    const { upsertBoardPost, sourceId } = await import("../src/pipeline/store.js");
    const li = await sourceId(db, "linkedin-alerts");
    for (const [company, title] of [["Coder", "Senior Design Engineer"], ["CyberCoders", "Senior Frontend Engineer / Design Engineer"]]) {
      await upsertBoardPost(db, li, { sourceListingId: company!, company: company!, companyDomain: null, title: title!, url: `https://www.linkedin.com/jobs/view/${company!.length}000000/`,
        location: null, salaryLow: null, salaryHigh: null, salaryText: null, equity: null, postedAt: null, raw: {} });
    }
    const r = await runDiscovery(db, 100);
    expect(r.found).toContain("Zillow -> workday:zillow.wd5.myworkdayjobs.com/Zillow_Group_External (careers_page)");
    expect(r.found).toContain("Coder -> ashby:coder (slug_probe)");
    expect(r.agencies).toBe(1);
    const [cc] = await db.query<any>(`select is_agency from companies where name = 'CyberCoders'`);
    expect(cc.is_agency).toBe(true);
    // Checked companies aren't probed again for 30 days.
    expect((await runDiscovery(db, 100)).checked).toBe(0);

    const zillow = (await allBoards(db)).filter((b) => b.ats === "workday");
    const ing = await ingestCompanyBoards(db, zillow);
    expect(ing).toMatchObject({ seen: 1, created: 1, enriched: 1 });
    const [p] = await db.query<any>(`select title_raw, description_text, apply_url from postings where title_raw like '%FrontEnd'`);
    expect(p.description_text).toContain("React and TypeScript");
    expect(p.apply_url).toBe("https://zillow.wd5.myworkdayjobs.com/en-US/Zillow_Group_External/job/Remote-USA/Senior-Software-Development-Engineer--FrontEnd_P744123");
  });
});
