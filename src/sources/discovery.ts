import type { Db } from "../lib/db.js";
import { fetchText } from "../lib/http.js";
import { detectAts } from "../enrich/detect.js";
import type { CompanyBoard } from "./company-boards.js";
import { findWorkdaySites, searchWorkday } from "./workday.js";

/**
 * Find a public job board for a company we've seen a posting from, so we can poll it directly.
 * Order: an ATS link already on one of its postings -> slug guesses on the Ashby/Greenhouse/Lever APIs ->
 * links to an ATS (incl. Workday) on the company's own careers page. Every hit is checked to return jobs.
 */
export const AGENCY = /\b(cybercoders|robert half|teksystems|insight global|jobot|randstad|adecco|hays|kforce|motion recruitment|aerotek|dice|hired|toptal|crossover|meet life sciences|harnham|mercor|micro1|sagan recruitment|recruit|staffing|talent solutions|search partners)\b/i;

export interface Candidate { name: string; domain: string | null; applyUrls: string[] }
export type Found = Omit<CompanyBoard, "name" | "domain"> & { via: "apply_url" | "slug_probe" | "careers_page" };

const slugs = (name: string, domain: string | null) => {
  const base = name.toLowerCase().replace(/\b(inc|llc|ltd|gmbh|corp|corporation|technologies|labs|hq)\b\.?/g, "").trim();
  return [...new Set([
    base.replace(/[^a-z0-9]/g, ""), base.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
    domain?.split(".")[0] ?? "",
  ].filter((s) => s.length >= 2))];
};

async function hasJobs(ats: "ashby" | "greenhouse" | "lever", org: string): Promise<boolean> {
  const url = ats === "ashby" ? `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(org)}`
    : ats === "greenhouse" ? `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(org)}/jobs`
    : `https://api.lever.co/v0/postings/${encodeURIComponent(org)}?mode=json&limit=1`;
  const r = await fetchText(url, { headers: { accept: "application/json" } }, 0).catch(() => null);
  if (!r || r.status !== 200) return false;
  try {
    const j = JSON.parse(r.body);
    return Array.isArray(j) ? j.length > 0 : (j.jobs ?? []).length > 0;
  } catch { return false; }
}

/** Does a board slug plausibly belong to this company? Careers pages also link to customers' and partners' boards. */
export function slugMatchesCompany(org: string, name: string, domain: string | null): boolean {
  const o = org.toLowerCase().replace(/[^a-z0-9]/g, "");
  const words = name.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length >= 3 && !/^(inc|llc|the|group|company|technologies)$/.test(w));
  const stems = [...words, name.toLowerCase().replace(/[^a-z0-9]/g, ""), domain?.split(".")[0]?.replace(/[^a-z0-9]/g, "") ?? ""].filter((w) => w.length >= 3);
  const initials = name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map((w) => w[0]).join("");
  return stems.some((w) => o.includes(w) || w.includes(o)) || (initials.length >= 2 && o.startsWith(initials));
}

/** ATS links in a careers page. */
export function boardsInHtml(html: string): Found[] {
  const out: Found[] = [];
  for (const s of findWorkdaySites(html)) out.push({ ats: "workday", org: s.tenant, workday: { host: s.host, site: s.site }, via: "careers_page" });
  for (const m of html.matchAll(/https?:\/\/(?:jobs|api)\.ashbyhq\.com\/(?:posting-api\/job-board\/)?([A-Za-z0-9._-]+)/g)) out.push({ ats: "ashby", org: m[1]!, via: "careers_page" });
  for (const m of html.matchAll(/https?:\/\/(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io\/(?:embed\/job_board(?:\/js)?\?for=)?([A-Za-z0-9_-]+)/g)) out.push({ ats: "greenhouse", org: m[1]!, via: "careers_page" });
  for (const m of html.matchAll(/https?:\/\/jobs\.lever\.co\/([A-Za-z0-9_-]+)/g)) out.push({ ats: "lever", org: m[1]!, via: "careers_page" });
  return out.filter((f) => !/^(embed|v1|jobs|js)$/i.test(f.org));
}

export async function discoverBoard(c: Candidate): Promise<Found | null> {
  // 1. A posting already links to an ATS board.
  for (const u of c.applyUrls) {
    const ref = detectAts(u);
    if ((ref.ats === "ashby" || ref.ats === "greenhouse" || ref.ats === "lever") && ref.org && await hasJobs(ref.ats, ref.org)) return { ats: ref.ats, org: ref.org, via: "apply_url" };
    const wd = findWorkdaySites(u)[0];
    if (wd) return { ats: "workday", org: wd.tenant, workday: { host: wd.host, site: wd.site }, via: "apply_url" };
  }
  // 2. Guess the slug.
  for (const slug of slugs(c.name, c.domain)) {
    for (const ats of ["ashby", "greenhouse", "lever"] as const) if (await hasJobs(ats, slug)) return { ats, org: slug, via: "slug_probe" };
  }
  // 3. Read the company's careers page for ATS links (guessing <name>.com when we don't know the domain).
  const domain = c.domain ?? (slugs(c.name, null)[0] ? `${slugs(c.name, null)[0]}.com` : null);
  if (domain) {
    for (const url of [`https://${domain}/careers`, `https://careers.${domain}/`, `https://www.${domain}/careers`, `https://${domain}/jobs`]) {
      const r = await fetchText(url, {}, 0).catch(() => null);
      if (!r || r.status !== 200) continue;
      for (const f of boardsInHtml(r.body)) {
        if (!slugMatchesCompany(f.org, c.name, domain)) continue;
        if (f.ats === "workday") {
          const ok = await searchWorkday({ host: f.workday!.host, tenant: f.org, site: f.workday!.site }, ["engineer"]).then(() => true, () => false);
          if (ok) return f;
        } else if (await hasJobs(f.ats, f.org)) return f;
      }
    }
  }
  return null;
}

/** Companies with in-window postings that no polled board covers yet, and that weren't checked in the last 30 days. */
export async function discoveryCandidates(db: Db, known: CompanyBoard[], limit: number): Promise<Candidate[]> {
  const rows = await db.query<{ name: string; domain: string | null; urls: string[] }>(
    `select c.name, c.domain, array_agg(distinct p.apply_url) as urls
     from postings p join companies c on c.id = p.company_id
     where p.last_seen_at >= analysis_window_start() and coalesce(p.work_domain, '') not in ('physical', 'unrelated')
       and not c.is_agency
       and not exists (select 1 from board_discovery d where d.company_key = lower(c.name) and d.checked_at > now() - interval '30 days')
     group by c.name, c.domain
     order by max(p.last_seen_at) desc`);
  const knownNames = new Set(known.map((b) => b.name.toLowerCase()));
  const knownDomains = new Set(known.map((b) => b.domain).filter(Boolean));
  return rows.filter((r) => !knownNames.has(r.name.toLowerCase()) && !(r.domain && knownDomains.has(r.domain)))
    .slice(0, limit).map((r) => ({ name: r.name, domain: r.domain, applyUrls: r.urls ?? [] }));
}

/**
 * Large companies that hire design/UX engineers through Workday or their own career sites. Discovery checks each
 * one's careers page for a board it can poll; companies on fully custom sites (Google, Apple, Meta, Amazon) won't be found.
 */
/**
 * Workday career sites for large companies whose own careers pages are rendered by script, so discovery can't read
 * their links. Unverified when added: each one is checked with a live search before it's polled, and dropped if it fails.
 */
export const SEED_WORKDAY: { name: string; domain: string; host: string; site: string }[] = [
  ["Zillow", "zillow.com", "zillow.wd5", "Zillow_Group_External"],
  ["Leidos", "leidos.com", "leidos.wd5", "external"],
  ["Humana", "humana.com", "humana.wd5", "Humana_External_Career_Site"],
  ["Adobe", "adobe.com", "adobe.wd5", "external_experienced"],
  ["Salesforce", "salesforce.com", "salesforce.wd12", "External_Career_Site"],
  ["NVIDIA", "nvidia.com", "nvidia.wd5", "NVIDIAExternalCareerSite"],
  ["Workday", "workday.com", "workday.wd5", "Workday"],
  ["PayPal", "paypal.com", "paypal.wd1", "jobs"],
  ["Capital One", "capitalone.com", "capitalone.wd12", "Capital_One"],
  ["Target", "target.com", "target.wd5", "targetcareers"],
  ["Walmart", "walmart.com", "walmart.wd5", "WalmartExternal"],
  ["Disney", "disney.com", "disney.wd5", "disneycareer"],
  ["Mastercard", "mastercard.com", "mastercard.wd1", "CorporateCareers"],
  ["T-Mobile", "t-mobile.com", "tmobile.wd1", "External"],
  ["Intel", "intel.com", "intel.wd1", "External"],
  ["Dell Technologies", "dell.com", "dell.wd1", "External"],
  ["HP", "hp.com", "hp.wd5", "ExternalCareerSite"],
  ["Cisco", "cisco.com", "cisco.wd5", "Cisco_Careers"],
  ["Accenture", "accenture.com", "accenture.wd103", "AccentureCareers"],
  ["Electronic Arts", "ea.com", "ea.wd1", "EA_Careers"],
].map(([name, domain, host, site]) => ({ name: name!, domain: domain!, host: `${host}.myworkdayjobs.com`, site: site! }));

export const SEED_COMPANIES: { name: string; domain: string }[] = [
  ["Zillow", "zillow.com"], ["Humana", "humana.com"], ["Shutterfly", "shutterfly.com"], ["Leidos", "leidos.com"],
  ["Adobe", "adobe.com"], ["Salesforce", "salesforce.com"], ["NVIDIA", "nvidia.com"], ["Workday", "workday.com"],
  ["PayPal", "paypal.com"], ["Intuit", "intuit.com"], ["Autodesk", "autodesk.com"], ["Capital One", "capitalone.com"],
  ["Target", "target.com"], ["Walmart", "walmart.com"], ["Disney", "disney.com"], ["Expedia Group", "expediagroup.com"],
  ["eBay", "ebay.com"], ["Mastercard", "mastercard.com"], ["Visa", "visa.com"], ["T-Mobile", "t-mobile.com"],
  ["Comcast", "comcast.com"], ["Wayfair", "wayfair.com"], ["Chewy", "chewy.com"], ["Peloton", "onepeloton.com"],
  ["Sony Interactive Entertainment", "sonyinteractive.com"], ["Electronic Arts", "ea.com"], ["Snap", "snap.com"],
  ["Spotify", "spotify.com"], ["GitHub", "github.com"], ["Atlassian", "atlassian.com"], ["Shopify", "shopify.com"],
  ["HubSpot", "hubspot.com"], ["Zendesk", "zendesk.com"], ["Twilio", "twilio.com"], ["Okta", "okta.com"],
  ["Cisco", "cisco.com"], ["Dell Technologies", "dell.com"], ["HP", "hp.com"], ["Accenture", "accenture.com"],
  ["Booking.com", "booking.com"], ["Klarna", "klarna.com"], ["Zalando", "zalando.com"], ["Adyen", "adyen.com"],
  ["SAP", "sap.com"], ["Siemens", "siemens.com"], ["Philips", "philips.com"], ["IKEA", "ikea.com"], ["Canva", "canva.com"],
].map(([name, domain]) => ({ name: name!, domain: domain! }));
