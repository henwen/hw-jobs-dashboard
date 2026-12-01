import * as cheerio from "cheerio";
import type { Db } from "../lib/db.js";
import { fetchText } from "../lib/http.js";
import { mapEmployment, mapPeriod, type EnrichedJob } from "../enrich/types.js";
import { inScope, type CompanyPost } from "./company-boards.js";

/** Searches run against each API; results are then filtered by title with the shared role filter. */
export const ROLE_QUERIES = ["design engineer", "ux engineer", "design technologist", "creative developer", "prototyper", "frontend engineer", "front end developer"];

const text = (html: string | null | undefined) => (html ? cheerio.load(`<div id="r">${html}</div>`)("#r").text().replace(/\n{3,}/g, "\n\n").trim() : null);
const remoteLabel = (places: string[]) => (places.length ? `Remote (${places.join(", ")})` : "Remote (Global)");

// ---------------------------------------------------------------- Himalayas
// https://himalayas.app/docs/remote-jobs-api — free; optional key (HIMALAYAS_API_KEY) raises limits.
// Terms: credit Himalayas, don't redistribute to other job boards, drop closed jobs. Data refreshes daily.
interface HimalayasJob {
  guid: string; title: string; companyName: string; companySlug?: string; applicationLink: string; description?: string; excerpt?: string;
  minSalary?: number | null; maxSalary?: number | null; currency?: string | null; salaryPeriod?: string; seniority?: string[];
  locationRestrictions?: string[]; employmentType?: string; pubDate?: number; categories?: string[];
}

export async function fetchHimalayas(maxPagesPerQuery = 2): Promise<CompanyPost[]> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (process.env.HIMALAYAS_API_KEY) headers.authorization = `Bearer ${process.env.HIMALAYAS_API_KEY}`;
  const seen = new Map<string, CompanyPost>();
  for (const q of ROLE_QUERIES) {
    for (let page = 1; page <= maxPagesPerQuery; page++) {
      const r = await fetchText(`https://himalayas.app/jobs/api/search?q=${encodeURIComponent(q)}&sort=recent&page=${page}`, { headers });
      if (r.status !== 200) throw new Error(`Himalayas HTTP ${r.status}`);
      const jobs = (JSON.parse(r.body).jobs ?? []) as HimalayasJob[];
      if (!jobs.length) break;
      for (const j of jobs) {
        if (!inScope(j.title) || seen.has(j.guid)) continue;
        const loc = remoteLabel(j.locationRestrictions ?? []);
        const posted = j.pubDate ? new Date(j.pubDate * 1000).toISOString() : null;
        const enriched: EnrichedJob = {
          source: "html_text", finalUrl: j.applicationLink, title: j.title, descriptionText: text(j.description) ?? j.excerpt ?? null,
          employmentType: mapEmployment(j.employmentType), workplaceType: "remote", locations: [loc], publishedAt: posted,
          salary: j.minSalary || j.maxSalary ? { min: j.minSalary ?? null, max: j.maxSalary ?? null, currency: j.currency ?? "USD", period: mapPeriod(j.salaryPeriod ?? "annual") } : null,
        };
        seen.set(j.guid, {
          post: { sourceListingId: `himalayas:${j.guid}`, company: j.companyName, companyDomain: null, title: j.title, url: j.applicationLink,
                  location: loc, salaryLow: null, salaryHigh: null, salaryText: null, equity: null, postedAt: posted,
                  raw: { guid: j.guid, companySlug: j.companySlug, seniority: j.seniority, categories: j.categories, source: "Himalayas (himalayas.app)" } },
          enriched,
        });
      }
    }
  }
  return [...seen.values()];
}

// ---------------------------------------------------------------- Jobicy
// https://github.com/Jobicy/remote-jobs-api — free, no key; last 7 days; poll at most hourly; keep Jobicy as the source.
interface JobicyJob {
  id: number; url: string; jobTitle: string; companyName: string; jobDescription?: string; jobExcerpt?: string; jobGeo?: string;
  jobLevel?: string; jobType?: string[]; pubDate?: string; salaryMin?: number; salaryMax?: number; salaryCurrency?: string; salaryPeriod?: string;
}

export async function fetchJobicy(): Promise<CompanyPost[]> {
  const seen = new Map<number, CompanyPost>();
  for (const tag of ROLE_QUERIES) {
    const r = await fetchText(`https://jobicy.com/api/jobs?tag=${encodeURIComponent(tag)}`, { headers: { accept: "application/json" } });
    if (r.status !== 200) throw new Error(`Jobicy HTTP ${r.status}`);
    for (const j of (JSON.parse(r.body).jobs ?? []) as JobicyJob[]) {
      if (!inScope(j.jobTitle) || seen.has(j.id)) continue;
      const loc = remoteLabel(j.jobGeo && !/anywhere/i.test(j.jobGeo) ? j.jobGeo.split(/,\s*/) : []);
      const enriched: EnrichedJob = {
        source: "html_text", finalUrl: j.url, title: j.jobTitle, descriptionText: text(j.jobDescription) ?? j.jobExcerpt ?? null,
        employmentType: mapEmployment(j.jobType?.[0]), workplaceType: "remote", locations: [loc], publishedAt: j.pubDate ?? null,
        salary: j.salaryMin || j.salaryMax ? { min: j.salaryMin ?? null, max: j.salaryMax ?? null, currency: j.salaryCurrency ?? "USD", period: mapPeriod(j.salaryPeriod ?? "yearly") } : null,
      };
      seen.set(j.id, {
        post: { sourceListingId: `jobicy:${j.id}`, company: j.companyName, companyDomain: null, title: j.jobTitle, url: j.url, location: loc,
                salaryLow: null, salaryHigh: null, salaryText: null, equity: null, postedAt: j.pubDate ?? null,
                raw: { id: j.id, jobLevel: j.jobLevel, source: "Jobicy (jobicy.com)" } },
        enriched,
      });
    }
  }
  return [...seen.values()];
}
