import type { Db } from "../lib/db.js";
import { fetchText, storeRaw } from "../lib/http.js";
import { detectAts } from "./detect.js";
import { enrichAshby } from "./ashby.js";
import { enrichGreenhouse, enrichLever } from "./greenhouse-lever.js";
import { extractFromHtml } from "./jsonld.js";
import type { EnrichedJob } from "./types.js";

export type { EnrichedJob } from "./types.js";

/** Get the full job description + structured fields from the employer's own posting. */
export async function enrich(db: Db | null, url: string): Promise<EnrichedJob | null> {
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
    const page = await fetchText(url);
    if (page.status >= 400) return null;
    if (db) await storeRaw(db, page);
    return extractFromHtml(page.body, page.url);
  } catch (err) {
    console.warn(`enrich failed for ${url}: ${(err as Error).message}`);
    return null;
  }
}
