import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { testDb } from "./pglite-db.js";
import { normalizeAlertLocation, parseAlertEmail } from "../src/sources/linkedin-alerts.js";

const body = readFileSync(new URL("./fixtures/linkedin-alert.txt", import.meta.url), "utf8");

describe("LinkedIn alert emails", () => {
  it("parses title, company, location and pay for each job", () => {
    const jobs = parseAlertEmail(body);
    expect(jobs.map((j) => j.company)).toEqual(["Stripe", "CyberCoders", "GitHub", "Quest Defense"]);
    expect(jobs[1]).toEqual({ linkedinJobId: "4401112224", title: "Senior Frontend Engineer / Design Engineer", company: "CyberCoders",
      location: "United States (Remote)", salaryText: "$150K-$200K / year" });
    expect(jobs[2]!.salaryText).toBeNull();
  });

  it("parses the no-middle-dot plain-text layout too", () => {
    const jobs = parseAlertEmail("Senior UX Engineer\nAcme\nLondon (Hybrid)\nhttps://www.linkedin.com/jobs/view/senior-ux-engineer-at-acme-4409998887\n");
    expect(jobs).toEqual([{ linkedinJobId: "4409998887", title: "Senior UX Engineer", company: "Acme", location: "London (Hybrid)", salaryText: null }]);
  });

  it("rewrites LinkedIn locations into the form the location parser knows", () => {
    expect(normalizeAlertLocation("United States (Remote)")).toBe("Remote (United States)");
    expect(normalizeAlertLocation("Louisville, KY (Remote)")).toBe("Remote (Louisville, KY)");
    expect(normalizeAlertLocation("London, England, United Kingdom (On-site)")).toBe("London, England, United Kingdom");
  });

  it("intake checks the secret; ingest matches existing postings and adds new ones", async () => {
    const db = await testDb();
    await expect(db.query(`select intake_linkedin_alert('wrong', 'm1', now(), 's', 'b')`)).rejects.toThrow(/forbidden/);
    const [{ value }] = await db.query<any>(`select value from app_secrets where key = 'alert_intake_secret'`);
    expect(value).toMatch(/^[0-9a-f]{64}$/);
    await db.query(`select intake_linkedin_alert($1, 'm1', now(), 'Stripe is hiring', $2)`, [value, body]);
    await db.query(`select intake_linkedin_alert($1, 'm1', now(), 'dupe', $2)`, [value, body]); // idempotent

    // Stripe's role is already known from its Greenhouse board.
    const { upsertBoardPost, sourceId } = await import("../src/pipeline/store.js");
    await upsertBoardPost(db, await sourceId(db, "company-ats-boards"), {
      sourceListingId: "greenhouse:stripe:1", company: "Stripe", companyDomain: "stripe.com", title: "Design Engineer, Design AI",
      url: "https://stripe.com/jobs/listing/design-engineer-design-ai/1", location: "Remote", salaryLow: null, salaryHigh: null,
      salaryText: null, equity: null, postedAt: null, raw: {},
    });

    const { ingestAlertEmails } = await import("../src/pipeline/ingest-alerts.js");
    const r = await ingestAlertEmails(db);
    expect(r).toMatchObject({ emails: 1, seen: 3, created: 2, matchedExisting: 1, outOfScope: 1 }); // hardware role filtered
    const rows = await db.query<any>(`
      select c.name, p.title_raw, count(s.*)::int as sightings from postings p join companies c on c.id = p.company_id
      join posting_sightings s on s.posting_id = p.id group by 1, 2 order by 1`);
    expect(rows).toEqual([
      { name: "CyberCoders", title_raw: "Senior Frontend Engineer / Design Engineer", sightings: 1 },
      { name: "GitHub", title_raw: "Staff Design Engineer", sightings: 1 },
      { name: "Stripe", title_raw: "Design Engineer, Design AI", sightings: 2 },
    ]);
    const [cc] = await db.query<any>(`select salary_min_usd_annual::int as min from compensation c join postings p on p.id = c.posting_id where p.title_raw like 'Senior Frontend%'`);
    expect(cc.min).toBe(150000);
    expect((await ingestAlertEmails(db)).emails).toBe(0); // processed once
  });
});
