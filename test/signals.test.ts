import { expect, it } from "vitest";
import type { Snapshot, SnapshotPosting } from "../src/export/snapshot.js";
import { buildSignals, openToSpain, signalsMarkdown } from "../src/export/signals.js";

const now = new Date("2026-12-07T06:00:00Z");
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();
let id = 0;
const posting = (o: Partial<SnapshotPosting>): SnapshotPosting => ({
  id: ++id, company: "Acme", domain: null, stage: null, title: "Design Engineer", role: "design_engineer", seniority: "senior",
  employment: "full_time", posted: daysAgo(2), lastSeen: daysAgo(0), closed: null, active: true, url: `https://jobs.example/${id}`,
  sources: [], salaryMin: null, salaryMax: null, salaryMid: null, equity: null, equityMinPct: null, equityMaxPct: null,
  locations: [], yearsMin: null, focus: null, designSystem: null, portfolio: null, ai: null, extracted: true, skills: [], ...o,
});
const remote = (raw: string, scope: string | null = null) => [{ raw, metro: null, country: null, workplace: "remote", scope }];

const snap: Snapshot = {
  meta: { generatedAt: now.toISOString(), windowMonths: 6, windowStart: daysAgo(183), postings: 5, datedExcluded: 0, sources: [] },
  skills: { react: { name: "React", category: "framework" }, figma: { name: "Figma", category: "tool" } },
  postings: [
    posting({ company: "Ashby", locations: remote("Remote (Spain, Portugal)"), salaryMin: 120000, salaryMax: 150000, salaryMid: 135000, ai: true, skills: [{ slug: "react", req: "required" }] }),
    posting({ seniority: "mid", locations: remote("Remote - United States", "US"), salaryMid: 100000, ai: false, skills: [{ slug: "figma", req: "preferred" }] }),
    posting({ posted: daysAgo(10), salaryMid: 200000, skills: [{ slug: "figma", req: "required" }] }),
    posting({ posted: daysAgo(40), closed: daysAgo(3), active: false }),
    posting({ posted: daysAgo(20), locations: remote("Remote", "Europe") }),
  ],
};

it("counts this week's postings against the window", () => {
  const s = buildSignals(snap, now);
  expect(s.week.newPostings).toBe(2);
  expect(s.week.previousWeekNew).toBe(1);
  expect(s.week.fourWeekAvgNew).toBe(0.5);
  expect(s.week.closedPostings).toBe(1);
  expect(s.week.remote).toBe(2);
  expect(s.week.openToSpain).toBe(1);
  expect(s.week.medianSalaryUsd).toBe(117500);
  expect(s.week.aiShare).toBe(50);
  expect(s.window.active).toBe(4);
  expect(s.skills.find((k) => k.slug === "react")).toMatchObject({ weekShare: 50, windowShare: 20, delta: 30 });
  expect(s.notable).toHaveLength(1);
  expect(s.notable[0]).toMatchObject({ company: "Ashby", pay: "$120k–$150k" });
});

it("reads remote reach for Spain", () => {
  expect(openToSpain(posting({ locations: remote("Remote", "Europe") }))).toBe(true);
  expect(openToSpain(posting({ locations: remote("Anywhere in the world") }))).toBe(true);
  expect(openToSpain(posting({ locations: remote("Remote - United States", "US") }))).toBe(false);
  expect(openToSpain(posting({ locations: [{ raw: "Madrid, Spain", metro: "Madrid", country: "ES", workplace: "onsite", scope: null }] }))).toBe(false);
});

it("renders markdown with links", () => {
  const md = signalsMarkdown(buildSignals(snap, now));
  expect(md).toContain("| New postings | 2 | previous week 1, 4-week average 0.5 |");
  expect(md).toContain("[Design Engineer](https://jobs.example/");
});
