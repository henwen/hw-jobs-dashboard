import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseCards, parseDesignEngineerHtml } from "../src/sources/designengineer.js";
import { parseEquity, parseSalaryText, toUsdAnnual } from "../src/extract/comp.js";
import { parseLocations } from "../src/extract/location.js";
import { roleFamilyFromTitle, seniorityFromTitle } from "../src/extract/title.js";
import { dedupeKey, detectAts, normalizeUrl } from "../src/enrich/detect.js";
import { ashbyJobToEnriched } from "../src/enrich/ashby.js";
import { extractFromHtml } from "../src/enrich/jsonld.js";
import { buildSkillIndex, matchSkill } from "../src/extract/skills.js";

const fx = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8");

describe("designengineer.io parser", () => {
  it("reads listings from the Next.js flight payload, even split across chunks", () => {
    const posts = parseDesignEngineerHtml(fx("designengineer-flight.html"));
    expect(posts).toHaveLength(7);
    const mage = posts.find((p) => p.company === "Mage Legal")!;
    expect(mage).toMatchObject({ sourceListingId: "391", salaryLow: 100000, salaryHigh: 150000, equity: "1.50%", companyDomain: "magelegal.com", postedAt: "2026-11-24T14:41:23.934+00:00" });
    expect(mage.raw).not.toHaveProperty("submitter_email");
    expect(mage.raw).not.toHaveProperty("stripe_session_id");
    // salary 0 means "not listed"
    expect(posts.find((p) => p.company === "Trajectory")).toMatchObject({ salaryLow: null, salaryHigh: null });
    // display_posted_at overrides posted_at
    expect(posts.find((p) => p.company === "Paper")!.postedAt).toBe("2026-11-03T14:48:52.862+00:00");
  });

  it("falls back to visible cards", () => {
    const posts = parseCards(fx("designengineer-cards.html"));
    expect(posts).toHaveLength(2);
    expect(posts[1]).toMatchObject({ company: "Gym Class", title: "Design Engineer (Staff / Principal)", location: "Remote (US)", salaryText: "$170-240K", equity: "0.10% - 0.50%" });
  });
});

describe("comp parsing", () => {
  it.each([
    ["$116-162K", 116000, 162000, "USD"],
    ["$180K – $220K", 180000, 220000, "USD"],
    ["£90,000 - £110,000", 90000, 110000, "GBP"],
    ["$1.2M", 1200000, 1200000, "USD"],
  ])("%s", (t, min, max, cur) => {
    expect(parseSalaryText(t)).toMatchObject({ min, max, currency: cur, period: "year" });
  });
  it("hourly", () => expect(parseSalaryText("$75/hr")).toMatchObject({ min: 75, period: "hour" }));
  it("normalizes to annual USD", () => {
    expect(toUsdAnnual(100, "USD", "hour")).toBe(208000);
    expect(toUsdAnnual(100000, "GBP")).toBe(127000);
    expect(toUsdAnnual(0)).toBeNull();
  });
  it("equity", () => {
    expect(parseEquity("0.4% – 0.7%")).toMatchObject({ has: true, min: 0.4, max: 0.7 });
    expect(parseEquity("1.50%")).toMatchObject({ has: true, min: 1.5, max: 1.5 });
    expect(parseEquity("Paper equity")).toMatchObject({ has: true, min: null });
    expect(parseEquity(null).has).toBeNull();
  });
});

describe("locations", () => {
  it("splits multi-location strings without breaking parentheses", () => {
    const rows = parseLocations("Remote (US, CAN) / SF / NYC");
    expect(rows.map((r) => [r.workplace_type, r.metro, r.remote_scope])).toEqual([
      ["remote", null, "US+CA"], ["onsite", "SF Bay Area", null], ["onsite", "NYC", null],
    ]);
  });
  it("europe remote + city", () => {
    const rows = parseLocations("Oslo / Remote (Europe)");
    expect(rows[0]).toMatchObject({ metro: "Oslo", country: "NO" });
    expect(rows[1]).toMatchObject({ workplace_type: "remote", remote_scope: "Europe" });
  });
});

describe("titles", () => {
  it.each([
    ["Founding Design Engineer", "design_engineer", "founding"],
    ["Design Engineer (Staff / Principal)", "design_engineer", "staff"],
    ["Member of Technical Staff - Design Eng", "design_engineer", "staff"],
    ["Senior UX Engineer", "ux_engineer", "senior"],
    ["Creative Developer", "creative_developer", "unknown"],
    ["Staff Frontend Engineer, Design Systems", "frontend_engineer", "staff"],
    ["Mechanical Design Engineer, Battery Pack", "other", "unknown"],
    ["Senior Hardware Design Engineer", "other", "senior"],
  ])("%s", (t, fam, sen) => {
    expect(roleFamilyFromTitle(t)).toBe(fam);
    expect(seniorityFromTitle(t)).toBe(sen);
  });
});

describe("ATS detection and dedupe", () => {
  it("detects ATSes", () => {
    expect(detectAts("https://jobs.ashbyhq.com/cohere/75765a04-82cb?utm_source=x")).toEqual({ ats: "ashby", org: "cohere", jobId: "75765a04-82cb" });
    expect(detectAts("https://www.ashbyhq.com/careers?ashby_jid=cc846e56")).toMatchObject({ ats: "ashby", jobId: "cc846e56" });
    expect(detectAts("https://boards.greenhouse.io/vercel/jobs/12345")).toEqual({ ats: "greenhouse", org: "vercel", jobId: "12345" });
    expect(detectAts("https://jobs.lever.co/oldco/abc-123")).toEqual({ ats: "lever", org: "oldco", jobId: "abc-123" });
    expect(detectAts("https://www.ycombinator.com/companies/hud/jobs/Zdk9kNl-design-engineer")).toEqual({ ats: "yc", org: "hud", jobId: "Zdk9kNl" });
  });
  it("same job via different tracking links dedupes", () => {
    expect(dedupeKey("https://jobs.ashbyhq.com/aaru/3f35?utm_source=a", "Aaru", "DE")).toBe(dedupeKey("https://jobs.ashbyhq.com/aaru/3f35", "Aaru", "DE"));
    expect(normalizeUrl("https://granola.ai/jobs/de/?utm_source=x&lang=en")).toBe("https://granola.ai/jobs/de");
  });
});

describe("enrichers", () => {
  it("maps Ashby posting API rows", () => {
    const job = JSON.parse(fx("ashby-hotplate.json")).jobs[0];
    const e = ashbyJobToEnriched(job);
    expect(e).toMatchObject({ employmentType: "full_time", workplaceType: "onsite", locations: ["San Francisco Office"], salary: { min: 180000, max: 220000, currency: "USD", period: "year" }, equity: { has: true } });
    expect(e.descriptionText).toContain("design system");
  });
  it("reads JSON-LD JobPosting", () => {
    const e = extractFromHtml(fx("yc-jsonld.html"), "https://www.ycombinator.com/companies/mage-legal/jobs/x");
    expect(e).toMatchObject({ source: "jsonld", title: "Founding Design Engineer", employmentType: "full_time", salary: { min: 100000, max: 150000 }, locations: ["San Francisco, CA, US"] });
    expect(e.descriptionText).toContain("• React, Next.js, Tailwind");
  });
});

describe("skill matching", () => {
  const idx = buildSkillIndex([
    { id: 1, slug: "framer-motion", name: "Framer Motion / Motion", aliases: ["motion", "framer motion"] },
    { id: 2, slug: "nextjs", name: "Next.js", aliases: ["next", "next.js"] },
    { id: 3, slug: "threejs", name: "Three.js", aliases: ["three", "three.js", "threejs", "r3f"] },
  ]);
  it.each([["Framer Motion", 1], ["framer-motion", 1], ["Next.js", 2], ["NextJS", 2], ["three.js", 3], ["ThreeJS", 3], ["R3F", 3], ["cobol", null]])("%s", (t, id) => {
    expect(matchSkill(idx, t)).toBe(id);
  });
});
