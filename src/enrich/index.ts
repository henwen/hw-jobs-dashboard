import type { Db } from "../lib/db.js";
import { fetchText, storeRaw } from "../lib/http.js";
import { detectAts } from "./detect.js";
import { ashbyJobToEnriched, enrichAshby, fetchAshbyBoard } from "./ashby.js";
import { enrichGreenhouse, enrichLever } from "./greenhouse-lever.js";
import { extractFromHtml } from "./jsonld.js";
import type { EnrichedJob } from "./types.js";

export type { EnrichedJob } from "./types.js";

// Sites whose terms prohibit scraping: never fetch their pages directly.
const NO_FETCH_HOSTS = /(^|\.)(ycombinator\.com|linkedin\.com|indeed\.com|glassdoor\.com|wellfound\.com)$/i;

const normTitle = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * A YC-hosted job usually also lives on the company's own ATS. Look for the same title on an Ashby
 * board named after the YC company slug (most YC startups use Ashby), via its public API.
 */
async function findOnCompanyAtsBoard(db: Db | null, slug: string, title: string): Promise<EnrichedJob | null> {
  const want = normTitle(title);
  for (const org of new Set([slug, slug.replace(/-/g, ""), slug.replace(/-/g, "_")])) {
    const jobs = await fetchAshbyBoard(db, org).catch(() => []);
    const hit = jobs.find((j) => normTitle(j.title) === want) ?? jobs.find((j) => normTitle(j.title).includes(want) || want.includes(normTitle(j.title)));
    if (hit) return ashbyJobToEnriched(hit);
  }
  return null;
}

/** Get the full job description + structured fields from the employer's own posting. */
export async function enrich(db: Db | null, url: string, title?: string): Promise<EnrichedJob | null> {
  const ref = detectAts(url);
  try {
    if (ref.ats === "ashby" && ref.org && ref.jobId) {
      const r = await enrichAshby(db, ref.org, ref.jobId);
      if (r) return r;
    }
    if (ref.ats === "greenhouse" && ref.org && ref.jobId) {
      const r = await enrichGreenhouse(db, ref.org, ref.jobId);
      if (r) return r;
    }
    if (ref.ats === "lever" && ref.org && ref.jobId) {
      const r = await enrichLever(db, ref.org, ref.jobId);
      if (r) return r;
    }
    if (ref.ats === "yc" && ref.org && title) return await findOnCompanyAtsBoard(db, ref.org, title);
    if (NO_FETCH_HOSTS.test(new URL(url).hostname)) return null;
    const page = await fetchText(url);
    if (page.status >= 400) return null;
    if (db) await storeRaw(db, page);
    return extractFromHtml(page.body, page.url);
  } catch (err) {
    console.warn(`enrich failed for ${url}: ${(err as Error).message}`);
    return null;
  }
}
