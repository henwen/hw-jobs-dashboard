import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { testDb } from "./pglite-db.js";
import type { Db } from "../src/lib/db.js";

// No network in tests: enrichment returns the Ashby fixture for Hotplate, nothing for everything else.
vi.mock("../src/enrich/index.js", async () => {
  const { ashbyJobToEnriched } = await import("../src/enrich/ashby.js");
  const job = JSON.parse(readFileSync(new URL("./fixtures/ashby-hotplate.json", import.meta.url), "utf8")).jobs[0];
  return { enrich: async (_db: unknown, url: string) => (url.includes("hotplate") ? ashbyJobToEnriched(job) : null) };
});
vi.mock("../src/lib/http.js", async (orig) => ({ ...(await orig<object>()), fetchText: async () => { throw new Error("network disabled in tests"); } }));

const { ingestDesignEngineer } = await import("../src/pipeline/ingest.js");
const { saveExtraction } = await import("../src/pipeline/extract.js");
const { loadSkillIndex } = await import("../src/extract/skills.js");

const html = readFileSync(new URL("./fixtures/designengineer-flight.html", import.meta.url), "utf8");
let db: Db;

beforeAll(async () => { db = await testDb(); });

describe("ingest → store → views", () => {
  it("ingests the board and enriches new postings", async () => {
    const r = await ingestDesignEngineer(db, html);
    expect(r).toMatchObject({ seen: 7, created: 7, enriched: 1, closed: 0 });
    const [hot] = await db.query<any>(`select * from v_postings where company = 'Hotplate'`);
    expect(hot).toMatchObject({ seniority: "unknown", role_family: "design_engineer", employment_type: "full_time", has_equity: true });
    expect(Number(hot.salary_min_usd_annual)).toBe(180000);
    // ATS publishedAt (Aug 21) is earlier than the board date, so it wins
    expect(new Date(hot.posted_at).toISOString()).toBe("2026-08-21T17:18:38.988Z");
    const [comp] = await db.query<any>(`select source from compensation c join postings p on p.id = c.posting_id where p.apply_url like '%hotplate%'`);
    expect(comp.source).toBe("ats");
  });

  it("stores equity, locations and strips PII from raw listings", async () => {
    const [gym] = await db.query<any>(`select * from v_postings where company = 'Gym Class'`);
    expect(gym).toMatchObject({ seniority: "staff", remote_ok: true });
    expect(Number(gym.equity_min_pct)).toBe(0.1);
    expect(Number(gym.equity_max_pct)).toBe(0.5);
    const raws = await db.query<any>(`select listing_raw::text as t from posting_sightings`);
    expect(raws.some((r) => r.t.includes("submitter_email"))).toBe(false);
  });

  it("6-month rule: still-listed old postings count, postings last seen >6 months ago are dated", async () => {
    // OldCo was first posted in March but is still on the board today, so it's current demand.
    const [old] = await db.query<any>(`select is_dated from v_postings where company = 'OldCo'`);
    expect(old.is_dated).toBe(false);
    // A posting only seen in an archive snapshot 8 months ago is dated and excluded from aggregates.
    const { upsertBoardPost, sourceId } = await import("../src/pipeline/store.js");
    const src = await sourceId(db, "designengineer.io");
    const seenAt = new Date(); seenAt.setMonth(seenAt.getMonth() - 8);
    await upsertBoardPost(db, src, {
      sourceListingId: "100", company: "Ancient Inc", companyDomain: "ancient.example", title: "Principal Design Engineer",
      url: "https://ancient.example/jobs/1", location: "SF", salaryLow: 300000, salaryHigh: 400000, salaryText: null,
      equity: null, postedAt: seenAt.toISOString(), raw: {},
    }, { seenAt, historical: true });
    const [anc] = await db.query<any>(`select is_dated, is_active from v_postings where company = 'Ancient Inc'`);
    expect(anc).toMatchObject({ is_dated: true, is_active: false });
    const seniorities = await db.query<any>(`select seniority from v_comp_by_seniority`);
    expect(seniorities.map((s) => s.seniority)).not.toContain("principal");
  });

  it("re-polling is idempotent and closes listings that disappear", async () => {
    const again = await ingestDesignEngineer(db, html);
    expect(again).toMatchObject({ created: 0, closed: 0 });
    // Rebuild the page without Tembo and poll again.
    const { parseFlightPayload } = await import("../src/sources/designengineer.js");
    const rows = parseFlightPayload(html).filter((p) => p.company !== "Tembo").map((p) => p.raw);
    const page = `<script>self.__next_f.push([1,${JSON.stringify(JSON.stringify({ posts: rows }))}])</script>`;
    const r = await ingestDesignEngineer(db, page);
    expect(r).toMatchObject({ seen: 6, created: 0, closed: 1 });
    const [tembo] = await db.query<any>(`select is_active, closed_at from postings p join companies c on c.id = p.company_id where c.name = 'Tembo'`);
    expect(tembo.is_active).toBe(false);
    expect(tembo.closed_at).not.toBeNull();
    // It comes back if relisted.
    await ingestDesignEngineer(db, html);
    const [back] = await db.query<any>(`select is_active from postings p join companies c on c.id = p.company_id where c.name = 'Tembo'`);
    expect(back.is_active).toBe(true);
  });

  it("saves an extraction and feeds the skill views", async () => {
    const idx = await loadSkillIndex(db);
    const [hot] = await db.query<{ id: number }>(`select id from postings where apply_url like '%hotplate%'`);
    await saveExtraction(db, Number(hot!.id), {
      role_family: "design_engineer", seniority: "senior", years_experience_min: 5, years_experience_max: null,
      focus_area: "product_ui", design_system_work: true, portfolio_required: true, ai_product: false, b2b_or_b2c: "b2c",
      workplace_type: "onsite", salary: null, equity_mentioned: true,
      skills: [
        { term: "React", requirement: "required", evidence: "Ship polished React" },
        { term: "TypeScript", requirement: "required", evidence: "React and TypeScript UI" },
        { term: "design systems", requirement: "required", evidence: "Own our design system" },
        { term: "Figma", requirement: "mentioned", evidence: "in Figma and code" },
        { term: "Framer Motion", requirement: "preferred", evidence: "Framer Motion, WebGL" },
        { term: "WebGL", requirement: "preferred", evidence: "Framer Motion, WebGL" },
        { term: "pop-up kitchens", requirement: "mentioned", evidence: "pop-up chefs" },
      ],
    }, idx, "test");
    const demand = await db.query<any>(`select skill, required_in, pct_of_postings from v_skill_demand order by skill`);
    expect(demand.map((d) => d.skill)).toEqual(["design-systems", "figma", "framer-motion", "react", "typescript", "webgl"]);
    expect(Number(demand.find((d) => d.skill === "react").pct_of_postings)).toBe(100);
    const [unmapped] = await db.query<any>(`select term from unmapped_skills`);
    expect(unmapped.term).toBe("pop-up kitchens");
    const [p] = await db.query<any>(`select seniority, required_skills from v_postings where company = 'Hotplate'`);
    expect(p.seniority).toBe("senior"); // was 'unknown' from the title, filled by extraction
    expect(p.required_skills).toEqual(["design-systems", "react", "typescript"]);
  });
});

describe("dashboard snapshot", () => {
  it("exports only in-window postings with comp, locations and skills", async () => {
    const { buildSnapshot } = await import("../src/export/snapshot.js");
    const snap = await buildSnapshot(db);
    expect(snap.meta.windowMonths).toBe(6);
    expect(snap.meta.datedExcluded).toBeGreaterThanOrEqual(1);
    expect(snap.postings.some((p) => p.company === "Ancient Inc")).toBe(false);
    const hot = snap.postings.find((p) => p.company === "Hotplate")!;
    expect(hot).toMatchObject({ role: "design_engineer", salaryMin: 180000, equity: true, active: true });
    expect(hot.sources).toContain("designengineer.io");
    expect(Array.isArray(hot.locations)).toBe(true);
    for (const p of snap.postings) for (const s of p.skills) expect(snap.skills[s.slug]).toBeDefined();
    expect(JSON.stringify(snap)).not.toContain("submitter_email");
  });
});

describe("non-software titles", () => {
  it("LLM extraction can't promote a hardware design engineer into a design role", async () => {
    const { upsertBoardPost, sourceId } = await import("../src/pipeline/store.js");
    const src = await sourceId(db, "designengineer.io");
    await upsertBoardPost(db, src, {
      sourceListingId: "hw-1", company: "Volt", companyDomain: "volt.example", title: "Mechanical Design Engineer",
      url: "https://volt.example/jobs/1", location: "SF", salaryLow: null, salaryHigh: null, salaryText: null,
      equity: null, postedAt: new Date().toISOString(), raw: {},
    }, { seenAt: new Date() });
    const [p] = await db.query<any>(`select id, role_family from postings where title_raw = 'Mechanical Design Engineer'`);
    expect(p.role_family).toBe("other");
    const idx = await loadSkillIndex(db);
    await saveExtraction(db, Number(p.id), {
      role_family: "design_engineer", seniority: "mid", years_experience_min: null, years_experience_max: null, focus_area: "unknown",
      design_system_work: false, portfolio_required: false, ai_product: false, b2b_or_b2c: "unknown", skills: [],
    } as any, idx);
    const [after] = await db.query<any>(`select role_family from postings where id = $1`, [p.id]);
    expect(after.role_family).toBe("other");
  });
});

describe("digital vs. physical roles", () => {
  it("title cues classify without a model call; physical postings leave every view and the snapshot", async () => {
    const { domainFromTitle } = await import("../src/extract/domain.js");
    expect(domainFromTitle("Mechanical Design Engineer")).toBe("physical");
    expect(domainFromTitle("Senior UX Engineer")).toBe("digital");
    expect(domainFromTitle("Design Engineer")).toBeNull(); // needs the description
    expect(domainFromTitle("RTL Design Engineer, Networking")).toBe("physical");
    expect(domainFromTitle("SME Task Creator – Designers, Creative Producers & Prototypers")).toBe("unrelated");

    const { upsertBoardPost, sourceId } = await import("../src/pipeline/store.js");
    const src = await sourceId(db, "designengineer.io");
    await upsertBoardPost(db, src, {
      sourceListingId: "uk-1", company: "Bristol Fabrication Ltd", companyDomain: "bfab.example", title: "Design Engineer",
      url: "https://bfab.example/jobs/1", location: "Bristol", salaryLow: 40000, salaryHigh: 50000, salaryText: null,
      equity: null, postedAt: new Date().toISOString(), raw: {},
    }, { seenAt: new Date() });
    const [p] = await db.query<any>(`select id, role_family from postings where title_raw = 'Design Engineer' and apply_url like '%bfab%'`);
    expect(p.role_family).toBe("design_engineer");
    // What the classifier writes for a SolidWorks job:
    await db.query(`update postings set work_domain = 'physical', role_family = 'other' where id = $1`, [p.id]);
    const inView = await db.query<any>(`select 1 from v_recent_postings where id = $1`, [p.id]);
    expect(inView).toHaveLength(0);
    const { buildSnapshot } = await import("../src/export/snapshot.js");
    expect((await buildSnapshot(db)).postings.some((x) => x.id === Number(p.id))).toBe(false);
  });
});
