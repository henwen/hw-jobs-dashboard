import * as cheerio from "cheerio";
import type { Db } from "../lib/db.js";
import { fetchText, storeRaw } from "../lib/http.js";
import { type EnrichedJob, mapWorkplace } from "../enrich/types.js";

/**
 * Workday career sites ("<tenant>.wd5.myworkdayjobs.com/<site>") expose the same JSON API their own pages use:
 *   POST /wday/cxs/<tenant>/<site>/jobs          {searchText, limit, offset, appliedFacets}
 *   GET  /wday/cxs/<tenant>/<site><externalPath> (one job, with description)
 * There's no "all jobs" filter by role, so we run a few searches and keep the in-scope titles.
 */
export interface WorkdaySite { host: string; tenant: string; site: string }

export const WORKDAY_QUERIES = ["design engineer", "ux engineer", "ui engineer", "frontend engineer", "front end", "design technologist", "creative technologist", "prototyper"];

export interface WorkdayListing { title: string; externalPath: string; locationsText?: string; postedOn?: string; bulletFields?: string[] }

const api = (s: WorkdaySite) => `https://${s.host}/wday/cxs/${encodeURIComponent(s.tenant)}/${encodeURIComponent(s.site)}`;
export const workdayJobUrl = (s: WorkdaySite, externalPath: string) => `https://${s.host}/en-US/${s.site}${externalPath}`;
/** Workday's stable id is the requisition suffix of the path, e.g. ..._R12345 -> R12345. */
export const workdayJobId = (externalPath: string) => externalPath.split("_").at(-1) ?? externalPath;

export async function searchWorkday(s: WorkdaySite, queries = WORKDAY_QUERIES): Promise<WorkdayListing[]> {
  const seen = new Map<string, WorkdayListing>();
  let ok = 0, lastStatus = 0;
  for (const q of queries) {
    const r = await fetchText(`${api(s)}/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ appliedFacets: {}, limit: 20, offset: 0, searchText: q }),
    });
    lastStatus = r.status;
    if (r.status !== 200) continue;
    ok++;
    for (const j of (JSON.parse(r.body).jobPostings ?? []) as WorkdayListing[]) if (j.externalPath) seen.set(j.externalPath, j);
  }
  if (!ok) throw new Error(`Workday ${s.host}/${s.site}: search failed (HTTP ${lastStatus})`);
  return [...seen.values()];
}

/** "Posted 3 Days Ago" -> ISO date (approximate, day precision). */
export function workdayPostedOn(text: string | undefined, now = new Date()): string | null {
  if (!text) return null;
  const t = text.toLowerCase();
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (t.includes("today")) return d.toISOString();
  if (t.includes("yesterday")) return new Date(d.getTime() - 86_400_000).toISOString();
  const m = t.match(/(\d+)\+?\s*days?/);
  if (m) return new Date(d.getTime() - Number(m[1]) * 86_400_000).toISOString();
  return null;
}

export async function enrichWorkday(db: Db | null, s: WorkdaySite, externalPath: string): Promise<EnrichedJob | null> {
  const r = await fetchText(`${api(s)}${externalPath}`, { headers: { accept: "application/json" } });
  if (r.status !== 200) return null;
  if (db) await storeRaw(db, r);
  const j = JSON.parse(r.body).jobPostingInfo ?? {};
  const html: string = j.jobDescription ?? "";
  const text = cheerio.load(`<div>${html}</div>`).text().replace(/\n{3,}/g, "\n\n").trim();
  const locations = [j.location, ...(j.additionalLocations ?? [])].filter(Boolean) as string[];
  return {
    source: "html_text",
    finalUrl: j.externalUrl ?? workdayJobUrl(s, externalPath),
    title: j.title ?? null,
    descriptionHtml: html || null,
    descriptionText: text || null,
    locations: j.remoteType && /remote/i.test(j.remoteType) ? [`Remote (${locations.join(", ")})`] : locations,
    workplaceType: mapWorkplace(j.remoteType ?? j.location),
    publishedAt: j.startDate ? new Date(j.startDate).toISOString() : null,
    salary: null, // pay, when present, is in the description text; the LLM extraction picks it up
  };
}

/** Find Workday career-site links in a page, e.g. https://zillow.wd5.myworkdayjobs.com/en-US/Zillow_Group_External */
export function findWorkdaySites(html: string): WorkdaySite[] {
  const out = new Map<string, WorkdaySite>();
  for (const m of html.matchAll(/https?:\/\/([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?([A-Za-z0-9_-]+)/g)) {
    const site = m[3]!;
    if (/^(wday|job|jobs|login|en|search)$/i.test(site)) continue;
    const s = { host: `${m[1]}.${m[2]}.myworkdayjobs.com`, tenant: m[1]!, site };
    out.set(`${s.host}/${s.site}`, s);
  }
  return [...out.values()];
}

/** Common Workday site names to try when the one we have doesn't answer. */
export function siteVariants(tenant: string, site: string): string[] {
  const T = tenant.charAt(0).toUpperCase() + tenant.slice(1);
  return [...new Set([site, site.charAt(0).toUpperCase() + site.slice(1), "External", "Careers", "External_Careers", `${T}_Careers`, `${T}External`, `${T}Careers`])];
}
