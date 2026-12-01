import * as cheerio from "cheerio";
import type { Db } from "../lib/db.js";
import { fetchText, storeRaw } from "../lib/http.js";
import { parseSalaryText } from "../extract/comp.js";
import type { EnrichedJob } from "../enrich/types.js";
import type { CompanyPost } from "./company-boards.js";

/**
 * Hacker News "Ask HN: Who is hiring?" monthly threads, via the official Algolia HN Search API.
 * Each top-level comment is one company's post; we keep those that mention an in-scope role.
 */
const ROLE_IN_TEXT = /\b((?:(?:senior|staff|principal|lead|founding|sr\.?)\s+)?(?:design engineer|ux engineer|ui engineer|design technologist|creative (?:developer|technologist)|prototyper|front[\s-]?end (?:engineer|developer)|frontend (?:engineer|developer)|design systems engineer)s?)\b/i;

export interface HnComment { id: number; created_at: string; text: string | null; author?: string; children?: unknown[] }

export async function listHiringThreads(since: Date): Promise<Array<{ id: string; title: string; created_at: string }>> {
  const r = await fetchText(`https://hn.algolia.com/api/v1/search_by_date?tags=story,author_whoishiring&hitsPerPage=30`, { headers: { accept: "application/json" } });
  if (r.status !== 200) throw new Error(`HN Algolia HTTP ${r.status}`);
  const hits = JSON.parse(r.body).hits as Array<{ objectID: string; title: string; created_at: string }>;
  return hits
    .filter((h) => /who is hiring\?/i.test(h.title) && new Date(h.created_at) >= since)
    .map((h) => ({ id: h.objectID, title: h.title, created_at: h.created_at }));
}

const htmlToText = (html: string) => {
  const $ = cheerio.load(`<div id="r">${html.replace(/<p>/g, "\n\n<p>")}</div>`);
  return $("#r").text().replace(/\n{3,}/g, "\n\n").trim();
};

/** "Acme | Senior Design Engineer | SF or Remote (US) | Full-time | $180k-$220k + equity" */
export function parseHnComment(c: HnComment): { company: string; title: string; location: string | null; text: string; salaryText: string | null; equity: string | null } | null {
  if (!c.text) return null;
  const text = htmlToText(c.text);
  const role = text.match(ROLE_IN_TEXT);
  if (!role) return null;
  const header = text.split("\n")[0]!;
  const parts = header.split(/\s+\|\s+|\s+\|\s*|\s*\|\s+/).map((s) => s.trim()).filter(Boolean);
  if (parts.length < 2) return null; // not the standard "Company | ..." format
  const company = parts[0]!.replace(/\s*\(.*?\)\s*$/, "").replace(/\s*\(?(https?:\/\/|www\.)\S+\)?/, "").trim().slice(0, 120);
  const titlePart = parts.find((p) => ROLE_IN_TEXT.test(p));
  const title = (titlePart && titlePart.length <= 80 ? titlePart : role[1]!).replace(/\s+/g, " ").trim();
  const locPart = parts.slice(1).filter((p) => /remote|onsite|on-site|hybrid|in office|\b(sf|nyc|london|berlin|toronto|seattle|new york|san francisco|boston|austin|los angeles|la|amsterdam|paris|denver|chicago)\b/i.test(p) && !ROLE_IN_TEXT.test(p));
  const salaryText = (parts.find((p) => /[$€£]\s?\d/.test(p)) ?? text.match(/[$€£]\s?\d[\d,.]*\s?[kK]?\s?(?:-|–|to)\s?[$€£]?\s?\d[\d,.]*\s?[kK]?/)?.[0]) ?? null;
  const equityMatch = text.match(/\d+(?:\.\d+)?\s?%\s?(?:-|–|to)?\s?(?:\d+(?:\.\d+)?\s?%)?\s?equity|\bequity\b/i);
  // "NYC | Onsite" → "NYC (Onsite)"; a bare "Onsite"/"Hybrid" isn't a place.
  const modeOnly = (p: string) => /^(on-?site|hybrid|in office|full[\s-]?time)$/i.test(p);
  const places = locPart.filter((p) => !modeOnly(p));
  const modes = locPart.filter(modeOnly);
  const location = places.length ? places.join(" / ") + (modes.length && !/hybrid|on-?site/i.test(places.join(" ")) ? ` (${modes.join(", ")})` : "") : null;
  return { company, title, location, text, salaryText, equity: equityMatch?.[0] ?? null };
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-");
/** Must match the SQL in migration 20261201000600. */
export const hnKey = (company: string, title: string) => `hn:${slug(company)}:${slug(title)}`;

export async function fetchHnPosts(db: Db | null, since: Date): Promise<Array<CompanyPost & { createdAt: string; isCurrentThread: boolean }>> {
  const threads = await listHiringThreads(since);
  const latest = threads.map((t) => t.created_at).sort().at(-1);
  const out: Array<CompanyPost & { createdAt: string; isCurrentThread: boolean }> = [];
  for (const t of threads) {
    const r = await fetchText(`https://hn.algolia.com/api/v1/items/${t.id}`, { headers: { accept: "application/json" } });
    if (r.status !== 200) throw new Error(`HN item ${t.id} HTTP ${r.status}`);
    const children = (JSON.parse(r.body).children ?? []) as HnComment[];
    for (const c of children) {
      const p = parseHnComment(c);
      if (!p) continue;
      const url = `https://news.ycombinator.com/item?id=${c.id}`;
      // Companies repost every month: the same company + title is one posting seen across threads.
      const key = hnKey(p.company, p.title);
      const sal = parseSalaryText(p.salaryText);
      const enriched: EnrichedJob = {
        source: "html_text", finalUrl: url, title: p.title, descriptionText: p.text,
        publishedAt: c.created_at, locations: p.location ? [p.location] : [],
        salary: sal && sal.min && sal.min >= 1000 ? sal : null, // ignore "$5M seed" style noise
        equity: p.equity ? { has: true, text: p.equity } : null,
      };
      out.push({
        post: { sourceListingId: key, dedupeKey: key, company: p.company, companyDomain: null, title: p.title, url, location: p.location,
                salaryLow: null, salaryHigh: null, salaryText: null, equity: null, postedAt: c.created_at,
                raw: { hn_id: c.id, thread: t.title, header: p.text.split("\n")[0] } },
        enriched, createdAt: c.created_at, isCurrentThread: t.created_at === latest,
      });
    }
    if (db && out.length) await storeRaw(db, r);
  }
  return out;
}
