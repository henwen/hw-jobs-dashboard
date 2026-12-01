import * as cheerio from "cheerio";
import { fetchText, storeRaw } from "../lib/http.js";
import type { Db } from "../lib/db.js";
import { type EnrichedJob, mapPeriod, mapWorkplace, mapEmployment } from "./types.js";

export async function enrichGreenhouse(db: Db | null, org: string, jobId: string): Promise<EnrichedJob | null> {
  const r = await fetchText(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(org)}/jobs/${encodeURIComponent(jobId)}?pay_transparency=true`);
  if (r.status !== 200) return null;
  if (db) await storeRaw(db, r);
  const j = JSON.parse(r.body);
  const html = cheerio.load(`<div>${j.content ?? ""}</div>`).text(); // content is entity-escaped HTML
  const pay = (j.pay_input_ranges ?? [])[0];
  return {
    source: "greenhouse_api",
    finalUrl: j.absolute_url,
    title: j.title,
    descriptionHtml: html,
    descriptionText: cheerio.load(html).text().replace(/\n{3,}/g, "\n\n").trim(),
    locations: j.location?.name ? [j.location.name] : [],
    workplaceType: mapWorkplace(j.location?.name),
    publishedAt: j.first_published ?? j.updated_at ?? null,
    salary: pay ? { min: pay.min_cents / 100, max: pay.max_cents / 100, currency: pay.currency_type ?? "USD", period: "year" } : null,
  };
}

export async function enrichLever(db: Db | null, org: string, jobId: string): Promise<EnrichedJob | null> {
  const r = await fetchText(`https://api.lever.co/v0/postings/${encodeURIComponent(org)}/${encodeURIComponent(jobId)}`);
  if (r.status !== 200) return null;
  if (db) await storeRaw(db, r);
  const j = JSON.parse(r.body);
  const lists = (j.lists ?? []).map((l: { text: string; content: string }) => `${l.text}\n${cheerio.load(l.content).text()}`).join("\n\n");
  return {
    source: "lever_api",
    finalUrl: j.hostedUrl,
    title: j.text,
    descriptionText: [j.descriptionPlain, lists, j.additionalPlain].filter(Boolean).join("\n\n"),
    locations: j.categories?.allLocations ?? (j.categories?.location ? [j.categories.location] : []),
    workplaceType: mapWorkplace(j.workplaceType),
    employmentType: mapEmployment(j.categories?.commitment),
    department: j.categories?.team ?? null,
    publishedAt: j.createdAt ? new Date(j.createdAt).toISOString() : null,
    salary: j.salaryRange ? { min: j.salaryRange.min, max: j.salaryRange.max, currency: j.salaryRange.currency ?? "USD", period: mapPeriod(j.salaryRange.interval) } : null,
  };
}
