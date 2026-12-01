import { fetchText, storeRaw } from "../lib/http.js";
import type { Db } from "../lib/db.js";
import { type EnrichedJob, mapEmployment, mapPeriod, mapWorkplace } from "./types.js";

interface AshbyComponent { compensationType: string; currencyCode: string | null; interval: string; minValue: number | null; maxValue: number | null; summary?: string }
export interface AshbyJob {
  id: string; title: string; department?: string; employmentType?: string; location?: string;
  secondaryLocations?: Array<{ location?: string }>; publishedAt?: string; isListed?: boolean; isRemote?: boolean;
  workplaceType?: string; jobUrl: string; descriptionHtml?: string; descriptionPlain?: string;
  compensation?: { compensationTierSummary?: string | null; summaryComponents?: AshbyComponent[] };
}

const boardCache = new Map<string, AshbyJob[]>();

/** Public posting API: one call returns every open job on the org's board, with comp. */
export async function fetchAshbyBoard(db: Db | null, org: string): Promise<AshbyJob[]> {
  if (boardCache.has(org)) return boardCache.get(org)!;
  const r = await fetchText(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(org)}?includeCompensation=true`, { headers: { accept: "application/json" } });
  if (r.status !== 200) { boardCache.set(org, []); return []; }
  if (db) await storeRaw(db, r);
  const jobs = (JSON.parse(r.body).jobs ?? []) as AshbyJob[];
  boardCache.set(org, jobs);
  return jobs;
}

export function ashbyJobToEnriched(job: AshbyJob): EnrichedJob {
  const comps = job.compensation?.summaryComponents ?? [];
  const sal = comps.find((c) => c.compensationType === "Salary");
  const eq = comps.find((c) => /equity/i.test(c.compensationType));
  return {
    source: "ashby_api",
    finalUrl: job.jobUrl,
    title: job.title,
    descriptionText: job.descriptionPlain ?? null,
    descriptionHtml: job.descriptionHtml ?? null,
    employmentType: mapEmployment(job.employmentType),
    workplaceType: job.isRemote ? "remote" : mapWorkplace(job.workplaceType),
    locations: [job.location, ...(job.secondaryLocations ?? []).map((l) => l.location)].filter((x): x is string => !!x),
    department: job.department ?? null,
    publishedAt: job.publishedAt ?? null,
    isListed: job.isListed,
    salary: sal ? { min: sal.minValue, max: sal.maxValue, currency: sal.currencyCode ?? "USD", period: mapPeriod(sal.interval) } : null,
    equity: eq ? { has: true, text: eq.summary ?? "Offers equity", min: eq.minValue, max: eq.maxValue } : null,
    compText: job.compensation?.compensationTierSummary ?? null,
  };
}

export async function enrichAshby(db: Db | null, org: string, jobId: string): Promise<EnrichedJob | null> {
  const job = (await fetchAshbyBoard(db, org)).find((j) => j.id === jobId);
  return job ? ashbyJobToEnriched(job) : null;
}
