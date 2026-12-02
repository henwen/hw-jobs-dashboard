import type { Posting } from "./types";

/**
 * Where a remote posting can be worked from, read from every location string on the posting
 * ("Remote (Croatia, Estonia, Spain)", "Remote - United States", "FULLY REMOTE (US / Canada / Europe / UK / LATAM)").
 */
export type Region = "worldwide" | "us" | "canada" | "latam" | "europe" | "uk" | "apac" | "africa" | "mideast";
export const REGION_LABEL: Record<Region, string> = {
  worldwide: "Worldwide", us: "US", canada: "Canada", latam: "Latin America", europe: "Europe", uk: "UK",
  apac: "Asia-Pacific", africa: "Africa", mideast: "Middle East",
};

const list = (s: string) => s.split(",").map((x) => x.trim());
const EUROPE = list("albania, andorra, austria, belarus, belgium, bosnia, bulgaria, croatia, cyprus, czech republic, czechia, denmark, estonia, finland, france, germany, greece, hungary, iceland, ireland, italy, kosovo, latvia, liechtenstein, lithuania, luxembourg, malta, moldova, monaco, montenegro, netherlands, north macedonia, norway, poland, portugal, romania, san marino, serbia, slovakia, slovenia, spain, sweden, switzerland, ukraine");
const LATAM = list("argentina, bolivia, brazil, chile, colombia, costa rica, cuba, dominican republic, ecuador, el salvador, guatemala, honduras, mexico, nicaragua, panama, paraguay, peru, uruguay, venezuela");
const APAC = list("australia, aus, new zealand, india, indonesia, japan, south korea, korea, malaysia, philippines, singapore, taiwan, thailand, vietnam, china, hong kong, pakistan, bangladesh, nepal, sri lanka");
const AFRICA = list("nigeria, kenya, ghana, south africa, egypt, morocco, ethiopia, uganda, rwanda, tanzania, algeria, angola, tunisia, senegal");
const MIDEAST = list("israel, turkey, united arab emirates, uae, saudi arabia, qatar, jordan, lebanon");

function regionsIn(text: string): { regions: Set<Region>; countries: Set<string> } {
  const t = ` ${text.toLowerCase().replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ")} `;
  const has = (w: string) => t.includes(` ${w} `);
  const r = new Set<Region>();
  const countries = new Set<string>();
  if (has("global") || has("worldwide") || has("anywhere") || has("international")) r.add("worldwide");
  if (has("us") || has("usa") || has("united states") || has("u s") || has("us only")) r.add("us");
  if (has("canada") || has("can")) r.add("canada");
  if (has("north america") || has("n america")) { r.add("us"); r.add("canada"); }
  if (has("americas")) { r.add("us"); r.add("canada"); r.add("latam"); }
  if (has("latam") || has("latin america") || has("south america")) r.add("latam");
  if (has("europe") || has("eu") || has("emea") || has("european union")) r.add("europe");
  if (has("uk") || has("united kingdom") || has("england") || has("scotland")) r.add("uk");
  if (has("apac") || has("asia")) r.add("apac");
  const scan = (names: string[], region: Region) => {
    for (const w of names) if (has(w)) { countries.add(w); if (region !== "europe") r.add(region); }
  };
  scan(EUROPE, "europe"); scan(LATAM, "latam"); scan(APAC, "apac"); scan(AFRICA, "africa"); scan(MIDEAST, "mideast");
  return { regions: r, countries };
}

export interface RemoteReach {
  remote: boolean;
  /** Regions named. A list of specific European countries does NOT count as all of Europe. */
  regions: Set<Region>;
  /** Specific countries named (lowercase). */
  countries: Set<string>;
  stated: boolean;
}

export function remoteReach(p: Posting): RemoteReach {
  const remoteLocs = p.locations.filter((l) => l.workplace === "remote" || /remote/i.test(l.raw));
  if (!remoteLocs.length) return { remote: false, regions: new Set(), countries: new Set(), stated: false };
  const text = remoteLocs.map((l) => `${l.raw} ${l.scope ?? ""}`).join(" ; ");
  const { regions, countries } = regionsIn(text);
  // Scope codes from the pipeline ("US+CA") as a fallback.
  for (const l of remoteLocs) for (const s of (l.scope ?? "").split("+")) {
    if (s === "US") regions.add("us"); else if (s === "CA") regions.add("canada"); else if (s === "Europe") regions.add("europe");
    else if (s === "UK") regions.add("uk"); else if (s === "Global") regions.add("worldwide");
  }
  // A list of 40+ countries across continents is effectively "anywhere".
  if (countries.size >= 40) regions.add("worldwide");
  return { remote: true, regions, countries, stated: regions.size > 0 || countries.size > 0 };
}

export type RemoteFrom = "any" | "spain" | "us" | "worldwide" | "unstated";
export const REMOTE_FROM_LABEL: Record<RemoteFrom, string> = {
  any: "Any region", spain: "Open to Spain", us: "Open to US residents", worldwide: "Worldwide", unstated: "Region not stated",
};

export function matchesRemoteFrom(p: Posting, f: RemoteFrom): boolean {
  if (f === "any") return true;
  const r = remoteReach(p);
  if (!r.remote) return false;
  if (f === "unstated") return !r.stated;
  if (f === "worldwide") return r.regions.has("worldwide");
  if (f === "us") return r.regions.has("worldwide") || r.regions.has("us");
  // Spain: anywhere-remote, all-of-Europe/EU/EMEA, or a country list that includes Spain.
  return r.regions.has("worldwide") || r.regions.has("europe") || r.countries.has("spain");
}

/** Short label for where a remote posting can be worked from. */
export function reachLabel(p: Posting): string | null {
  const r = remoteReach(p);
  if (!r.remote) return null;
  if (r.regions.has("worldwide")) return "Remote (worldwide)";
  const names = [...r.regions].map((x) => REGION_LABEL[x]);
  const europeCountries = [...r.countries].filter((c) => EUROPE.includes(c));
  if (!r.regions.has("europe") && europeCountries.length) names.push(europeCountries.length > 2 ? `${europeCountries.length} European countries` : europeCountries.map(cap).join(", "));
  return names.length ? `Remote (${names.join(", ")})` : "Remote (region not stated)";
}
const cap = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());
