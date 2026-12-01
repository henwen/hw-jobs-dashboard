import * as cheerio from "cheerio";
import { type EnrichedJob, mapEmployment, mapPeriod } from "./types.js";

/** Most career sites (YC included) embed schema.org JobPosting JSON-LD. Fall back to readable page text. */
export function extractFromHtml(html: string, finalUrl: string): EnrichedJob {
  const $ = cheerio.load(html);
  for (const el of $('script[type="application/ld+json"]').toArray()) {
    const posting = findJobPosting(safeJson($(el).text()));
    if (posting) return fromJobPosting(posting, finalUrl);
  }
  $("script, style, noscript, nav, header, footer, svg, iframe").remove();
  const root = $("main").length ? $("main") : $("article").length ? $("article") : $("body");
  const text = blockText($, root);
  return { source: "html_text", finalUrl, title: $("h1").first().text().trim() || null, descriptionText: text.length > 200 ? text : null };
}

function safeJson(s: string): unknown { try { return JSON.parse(s); } catch { return null; } }

function findJobPosting(node: unknown): Record<string, any> | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) { for (const n of node) { const f = findJobPosting(n); if (f) return f; } return null; }
  const o = node as Record<string, any>;
  const type = o["@type"];
  if (type === "JobPosting" || (Array.isArray(type) && type.includes("JobPosting"))) return o;
  if (o["@graph"]) return findJobPosting(o["@graph"]);
  return null;
}

function fromJobPosting(p: Record<string, any>, finalUrl: string): EnrichedJob {
  const descHtml: string = p.description ?? "";
  const $d = cheerio.load(`<div id="r">${descHtml}</div>`);
  const value = p.baseSalary?.value ?? {};
  const locs = (Array.isArray(p.jobLocation) ? p.jobLocation : p.jobLocation ? [p.jobLocation] : [])
    .map((l: any) => [l?.address?.addressLocality, l?.address?.addressRegion, l?.address?.addressCountry?.name ?? l?.address?.addressCountry].filter(Boolean).join(", "))
    .filter(Boolean);
  const remote = String(p.jobLocationType ?? "").toUpperCase().includes("TELECOMMUTE");
  const min = num(value.minValue ?? value.value), max = num(value.maxValue ?? value.value);
  return {
    source: "jsonld",
    finalUrl,
    title: p.title ?? null,
    descriptionHtml: descHtml || null,
    descriptionText: blockText($d, $d("#r")) || null,
    employmentType: mapEmployment(Array.isArray(p.employmentType) ? p.employmentType[0] : p.employmentType),
    workplaceType: remote ? "remote" : "unknown",
    locations: remote ? ["Remote", ...locs] : locs,
    publishedAt: p.datePosted ?? null,
    salary: min || max ? { min, max, currency: p.baseSalary?.currency ?? "USD", period: mapPeriod(value.unitText ?? "YEAR") } : null,
  };
}

const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };

/** Text with paragraph breaks preserved (cheerio .text() glues blocks together). */
function blockText($: cheerio.CheerioAPI, root: cheerio.Cheerio<any>): string {
  root.find("br").replaceWith("\n");
  root.find("p, li, h1, h2, h3, h4, h5, h6, div, section").each((_, el) => { $(el).append("\n"); });
  root.find("li").each((_, el) => { $(el).prepend("• "); });
  return root.text().replace(/[ \t]+/g, " ").replace(/\n\s*\n\s*(\n\s*)+/g, "\n\n").trim();
}
