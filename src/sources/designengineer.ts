import * as cheerio from "cheerio";

export const DESIGNENGINEER_URL = "https://designengineer.io/";

/** One listing as the board exposes it. PII/billing fields are dropped at parse time. */
export interface BoardPost {
  sourceListingId: string;
  company: string;
  companyDomain: string | null;
  title: string;
  url: string;
  location: string | null;
  salaryLow: number | null;
  salaryHigh: number | null;
  salaryText: string | null; // only when parsed from visible card text
  equity: string | null;
  postedAt: string | null;
  raw: Record<string, unknown>;
  /** Override how this listing dedupes into a posting (default: ATS job id or normalized URL). */
  dedupeKey?: string;
}

// Fields the board's payload carries that we must never store.
const DROP_FIELDS = new Set(["submitter_email", "stripe_session_id"]);

/**
 * The page is a Next.js App Router page; the listing rows are serialized into
 * `self.__next_f.push([1,"..."])` script chunks. Parse those first (exact dates and numbers),
 * fall back to the visible cards (older archived snapshots, or if the payload shape changes).
 */
export function parseDesignEngineerHtml(html: string): BoardPost[] {
  const fromPayload = parseFlightPayload(html);
  if (fromPayload.length) return fromPayload;
  return parseCards(html);
}

export function parseFlightPayload(html: string): BoardPost[] {
  const chunks: string[] = [];
  for (const m of html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) {
    try { chunks.push(JSON.parse(m[1]!)); } catch { /* skip malformed chunk */ }
  }
  // Older Next (pages router) snapshots carry __NEXT_DATA__.
  const nextData = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  const text = chunks.join("") + (nextData ?? "");
  const out = new Map<string, BoardPost>();
  for (const m of text.matchAll(/\{"id":\d+,"company":/g)) {
    const obj = readJsonObject(text, m.index!);
    if (!obj || typeof obj.url !== "string" || typeof obj.title !== "string") continue;
    const raw = Object.fromEntries(Object.entries(obj).filter(([k]) => !DROP_FIELDS.has(k)));
    const id = String(obj.id);
    if (out.has(id)) continue;
    const salary = num(obj.salary), low = num(obj.salary_low);
    out.set(id, {
      sourceListingId: id,
      company: String(obj.company),
      companyDomain: (obj.company_domain as string | null) ?? null,
      title: obj.title,
      url: obj.url,
      location: (obj.location as string | null) ?? null,
      salaryLow: low ?? (salary ? salary : null),
      salaryHigh: salary ? salary : null,
      salaryText: null,
      equity: (obj.equity as string | null) || null,
      postedAt: (obj.display_posted_at as string | null) ?? (obj.posted_at as string | null) ?? (obj.created_at as string | null) ?? null,
      raw,
    });
  }
  return [...out.values()];
}

/** Read one balanced JSON object starting at `start`, respecting strings. */
function readJsonObject(text: string, start: number): Record<string, unknown> | null {
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) {
      try { return JSON.parse(text.slice(start, i + 1)); } catch { return null; }
    }
  }
  return null;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

/** Visible-card fallback: <a class="... grid-cols-card ..."> h2 company, p age, h3 title, divs location/salary/equity. */
export function parseCards(html: string): BoardPost[] {
  const $ = cheerio.load(html);
  const posts: BoardPost[] = [];
  $("a[href^='http']").each((_, el) => {
    const a = $(el);
    const company = a.find("h2").first().text().trim();
    const title = a.find("h3").first().text().trim();
    if (!company || !title) return;
    const leafDivs = a.find("div").filter((_, d) => $(d).children().length === 0).map((_, d) => $(d).text().trim()).get().filter(Boolean);
    const salaryText = leafDivs.find((t) => /[$€£]\s?\d/.test(t)) ?? null;
    const equity = leafDivs.find((t) => /%|equity/i.test(t) && t !== salaryText) ?? null;
    const location = leafDivs.find((t) => t !== salaryText && t !== equity) ?? null;
    const url = a.attr("href")!;
    posts.push({
      sourceListingId: `url:${url.split("?")[0]}`,
      company, companyDomain: null, title, url, location,
      salaryLow: null, salaryHigh: null, salaryText, equity,
      postedAt: null,
      raw: { company, title, url, location, salaryText, equity, age: a.find("p").first().text().trim() },
    });
  });
  return posts;
}
