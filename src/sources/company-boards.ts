import { NON_SOFTWARE_TITLE } from "../extract/title.js";
import type { Db } from "../lib/db.js";
import { fetchText, storeRaw } from "../lib/http.js";
import { ashbyJobToEnriched, type AshbyJob } from "../enrich/ashby.js";
import { enrichGreenhouse, enrichLever } from "../enrich/greenhouse-lever.js";
import type { EnrichedJob } from "../enrich/types.js";
import type { BoardPost } from "./designengineer.js";
import { enrichWorkday, searchWorkday, workdayJobId, workdayJobUrl, workdayPostedOn } from "./workday.js";

/**
 * Companies known for design engineering, polled straight from their public ATS job-board APIs.
 * Verified 2026-12-01 that each org slug returns jobs. Add more freely: { name, domain, ats, org }.
 */
export interface CompanyBoard {
  name: string;
  domain: string | null;
  ats: "ashby" | "greenhouse" | "lever" | "workday";
  org: string;
  /** Workday only: career-site host and site name. */
  workday?: { host: string; site: string };
}

const A = (name: string, domain: string, org = name.toLowerCase()): CompanyBoard => ({ name, domain, ats: "ashby", org });
const G = (name: string, domain: string, org = name.toLowerCase()): CompanyBoard => ({ name, domain, ats: "greenhouse", org });
const L = (name: string, domain: string, org = name.toLowerCase()): CompanyBoard => ({ name, domain, ats: "lever", org });

export const COMPANY_BOARDS: CompanyBoard[] = [
  // Ashby
  A("Attio", "attio.com"), A("Benchling", "benchling.com"), A("Character.AI", "character.ai", "character"), A("Clerk", "clerk.com"),
  A("Cohere", "cohere.com"), A("Decagon", "decagon.ai"), A("ElevenLabs", "elevenlabs.io"), A("Granola", "granola.ai"),
  A("Harvey", "harvey.ai"), A("Hex", "hex.tech"), A("Ideogram", "ideogram.ai"), A("Krea", "krea.ai"), A("Linear", "linear.app"),
  A("Lovable", "lovable.dev"), A("Mintlify", "mintlify.com"), A("Miro", "miro.com"), A("Modal", "modal.com"), A("Notion", "notion.so"),
  A("OpenAI", "openai.com"), A("Paradigm", "paradigm.xyz"), A("Perplexity", "perplexity.ai"), A("Phantom", "phantom.com"),
  A("Pika", "pika.art"), A("Plaid", "plaid.com"), A("PostHog", "posthog.com"), A("Ramp", "ramp.com"), A("Replit", "replit.com"),
  A("Resend", "resend.com"), A("Sanity", "sanity.io"), A("Sentry", "sentry.io"), A("Sierra", "sierra.ai"), A("Suno", "suno.com"),
  A("Supabase", "supabase.com"), A("tldraw", "tldraw.com"), A("Warp", "warp.dev"), A("Wealthsimple", "wealthsimple.com"),
  A("Webflow", "webflow.com"), A("Zapier", "zapier.com"),
  // Greenhouse
  G("Airbnb", "airbnb.com"), G("Airtable", "airtable.com"), G("Anthropic", "anthropic.com"), G("Asana", "asana.com"),
  G("Brex", "brex.com"), G("Coinbase", "coinbase.com"), G("Contentful", "contentful.com"), G("Descript", "descript.com"),
  G("Discord", "discord.com"), G("Dropbox", "dropbox.com"), G("Duolingo", "duolingo.com"), G("Faire", "faire.com"),
  G("Figma", "figma.com"), G("GitLab", "gitlab.com"), G("Gusto", "gusto.com"), G("Instacart", "instacart.com"),
  G("Intercom", "intercom.com"), G("Lyft", "lyft.com"), G("Mercury", "mercury.com"), G("Mozilla", "mozilla.org"),
  G("Netlify", "netlify.com"), G("Pinterest", "pinterest.com"), G("Reddit", "reddit.com"), G("Robinhood", "robinhood.com"),
  G("Squarespace", "squarespace.com"), G("StackBlitz", "stackblitz.com"), G("Stripe", "stripe.com"), G("Vercel", "vercel.com"),
  // Lever
  L("Spotify", "spotify.com"),
];

/** Roles in scope: design/UX engineering and the front-end / prototyping roles around it. */
export const ROLE_FILTER = /design[\s-]*eng|ux[\s-]*eng|\bui[\s/]*(?:\/\s*ux)?[\s-]*eng|design technolog|creative (?:developer|technolog|engineer|coder)|prototyp|front[\s-]?end|design[\s-]*systems?\b.*eng|web (?:developer|engineer)|motion (?:engineer|developer)/i;
const EXCLUDE = /\b(back[\s-]?end|recruit|sales|account|intern\b)/i;
export const inScope = (title: string) => ROLE_FILTER.test(title) && !EXCLUDE.test(title) && !NON_SOFTWARE_TITLE.test(title);

export interface CompanyPost { post: BoardPost; enriched: EnrichedJob | null }

/** Fetch one company's board and return in-scope jobs, already enriched where the list API has full data. */
export async function fetchCompanyBoard(db: Db | null, c: CompanyBoard): Promise<CompanyPost[]> {
  const listingId = (jobId: string) => `${c.ats}:${c.org}:${jobId}`;
  const mk = (jobId: string, title: string, url: string, location: string | null, postedAt: string | null, e: EnrichedJob | null): CompanyPost => ({
    post: {
      sourceListingId: listingId(jobId), company: c.name, companyDomain: c.domain, title: title.trim(), url, location,
      salaryLow: null, salaryHigh: null, salaryText: null, equity: null, postedAt,
      raw: { ats: c.ats, org: c.org, jobId, title, url, location },
    },
    enriched: e,
  });

  if (c.ats === "ashby") {
    const r = await fetchText(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(c.org)}?includeCompensation=true`, { headers: { accept: "application/json" } });
    if (r.status !== 200) throw new Error(`${c.name}: Ashby HTTP ${r.status}`);
    const jobs = (JSON.parse(r.body).jobs ?? []) as AshbyJob[];
    const hits = jobs.filter((j) => j.isListed !== false && inScope(j.title));
    if (hits.length && db) await storeRaw(db, r);
    return hits.map((j) => mk(j.id, j.title, j.jobUrl, [j.location, ...(j.secondaryLocations ?? []).map((l) => l.location)].filter(Boolean).join(" / ") || null, j.publishedAt ?? null, ashbyJobToEnriched(j)));
  }
  if (c.ats === "workday") {
    const site = { host: c.workday!.host, tenant: c.org, site: c.workday!.site };
    const jobs = await searchWorkday(site);
    return jobs.filter((j) => inScope(j.title)).map((j) => {
      const p = mk(workdayJobId(j.externalPath), j.title, workdayJobUrl(site, j.externalPath), j.locationsText ?? null, workdayPostedOn(j.postedOn), null);
      p.post.raw = { ...p.post.raw, externalPath: j.externalPath };
      return p;
    });
  }
  if (c.ats === "greenhouse") {
    const r = await fetchText(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(c.org)}/jobs`, { headers: { accept: "application/json" } });
    if (r.status !== 200) throw new Error(`${c.name}: Greenhouse HTTP ${r.status}`);
    const jobs = (JSON.parse(r.body).jobs ?? []) as Array<{ id: number; title: string; absolute_url: string; location?: { name?: string }; first_published?: string; updated_at?: string }>;
    const out: CompanyPost[] = [];
    for (const j of jobs.filter((x) => inScope(x.title))) {
      out.push(mk(String(j.id), j.title, j.absolute_url, j.location?.name ?? null, j.first_published ?? null, null)); // detail fetched on first sight
    }
    return out;
  }
  const r = await fetchText(`https://api.lever.co/v0/postings/${encodeURIComponent(c.org)}?mode=json`, { headers: { accept: "application/json" } });
  if (r.status !== 200) throw new Error(`${c.name}: Lever HTTP ${r.status}`);
  const jobs = JSON.parse(r.body) as Array<{ id: string; text: string; hostedUrl: string; createdAt?: number; categories?: { location?: string; allLocations?: string[] } }>;
  return jobs.filter((j) => inScope(j.text)).map((j) =>
    mk(j.id, j.text, j.hostedUrl, (j.categories?.allLocations ?? [j.categories?.location]).filter(Boolean).join(" / ") || null, j.createdAt ? new Date(j.createdAt).toISOString() : null, null));
}

/** Detail fetch for ATSes whose list endpoint lacks description/pay. */
export async function enrichCompanyPost(db: Db | null, c: CompanyBoard, jobId: string, raw: Record<string, unknown> = {}): Promise<EnrichedJob | null> {
  if (c.ats === "workday") return raw.externalPath ? enrichWorkday(db, { host: c.workday!.host, tenant: c.org, site: c.workday!.site }, String(raw.externalPath)) : null;
  if (c.ats === "greenhouse") return enrichGreenhouse(db, c.org, jobId);
  if (c.ats === "lever") return enrichLever(db, c.org, jobId);
  return null;
}
