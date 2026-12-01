export type Ats = "ashby" | "greenhouse" | "lever" | "workable" | "yc" | "company_site" | "other";
export interface AtsRef { ats: Ats; org: string | null; jobId: string | null }

export function detectAts(rawUrl: string): AtsRef {
  let u: URL;
  try { u = new URL(rawUrl); } catch { return { ats: "other", org: null, jobId: null }; }
  const host = u.hostname.replace(/^www\./, "");
  const seg = u.pathname.split("/").filter(Boolean);
  if (host === "jobs.ashbyhq.com") return { ats: "ashby", org: seg[0] ?? null, jobId: seg[1] ?? u.searchParams.get("ashby_jid") };
  // Company careers pages embedding Ashby: ?ashby_jid=<uuid>
  if (u.searchParams.get("ashby_jid")) return { ats: "ashby", org: null, jobId: u.searchParams.get("ashby_jid") };
  if (host.endsWith("greenhouse.io")) {
    const jobsIdx = seg.indexOf("jobs");
    return { ats: "greenhouse", org: seg[0] ?? u.searchParams.get("for"), jobId: jobsIdx >= 0 ? seg[jobsIdx + 1] ?? null : u.searchParams.get("token") };
  }
  if (u.searchParams.get("gh_jid")) return { ats: "greenhouse", org: null, jobId: u.searchParams.get("gh_jid") };
  if (host === "jobs.lever.co") return { ats: "lever", org: seg[0] ?? null, jobId: seg[1] ?? null };
  if (host.endsWith("workable.com")) return { ats: "workable", org: seg[0] ?? null, jobId: seg.at(-1) ?? null };
  if (host === "ycombinator.com" && seg[0] === "companies" && seg[2] === "jobs") return { ats: "yc", org: seg[1] ?? null, jobId: seg[3]?.split("-")[0] ?? null };
  return { ats: "company_site", org: host, jobId: null };
}

/** Strip tracking params so the same job dedupes across boards. */
export function normalizeUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|src$|ref$|source$|lang$|gh_src$)/i.test(k)) u.searchParams.delete(k);
    u.hash = "";
    return u.toString().replace(/\/$/, "");
  } catch { return rawUrl; }
}

export function dedupeKey(url: string, company: string, title: string): string {
  const ref = detectAts(url);
  if (ref.ats !== "company_site" && ref.ats !== "other" && ref.jobId) return `ats:${ref.ats}:${ref.jobId}`;
  if (url) return `url:${normalizeUrl(url)}`;
  return `co:${company.toLowerCase()}:${title.toLowerCase()}`;
}
