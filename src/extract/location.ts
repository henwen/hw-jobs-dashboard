export type Workplace = "onsite" | "hybrid" | "remote" | "unknown";
export interface LocationRow { raw: string; city: string | null; region: string | null; country: string | null; metro: string | null; workplace_type: Workplace; remote_scope: string | null }

const METROS: Array<[RegExp, { metro: string; city: string; region: string | null; country: string }]> = [
  [/^(sf|san francisco|sf bay area|bay area)$/i, { metro: "SF Bay Area", city: "San Francisco", region: "CA", country: "US" }],
  [/^(nyc|new york|new york city|ny)$/i, { metro: "NYC", city: "New York", region: "NY", country: "US" }],
  [/^(la|los angeles)$/i, { metro: "Los Angeles", city: "Los Angeles", region: "CA", country: "US" }],
  [/^seattle$/i, { metro: "Seattle", city: "Seattle", region: "WA", country: "US" }],
  [/^denver$/i, { metro: "Denver", city: "Denver", region: "CO", country: "US" }],
  [/^austin$/i, { metro: "Austin", city: "Austin", region: "TX", country: "US" }],
  [/^boston$/i, { metro: "Boston", city: "Boston", region: "MA", country: "US" }],
  [/^chicago$/i, { metro: "Chicago", city: "Chicago", region: "IL", country: "US" }],
  [/^(palo alto|mountain view|menlo park|san jose|oakland|berkeley)$/i, { metro: "SF Bay Area", city: "", region: "CA", country: "US" }],
  [/^london$/i, { metro: "London", city: "London", region: null, country: "GB" }],
  [/^oslo$/i, { metro: "Oslo", city: "Oslo", region: null, country: "NO" }],
  [/^berlin$/i, { metro: "Berlin", city: "Berlin", region: null, country: "DE" }],
  [/^amsterdam$/i, { metro: "Amsterdam", city: "Amsterdam", region: null, country: "NL" }],
  [/^paris$/i, { metro: "Paris", city: "Paris", region: null, country: "FR" }],
  [/^toronto$/i, { metro: "Toronto", city: "Toronto", region: "ON", country: "CA" }],
  [/^singapore$/i, { metro: "Singapore", city: "Singapore", region: null, country: "SG" }],
  [/^tokyo$/i, { metro: "Tokyo", city: "Tokyo", region: null, country: "JP" }],
];

const SCOPES: Array<[RegExp, string]> = [
  [/\b(us|usa|united states)\b/i, "US"], [/\b(can|canada)\b/i, "CA"], [/\beurope|\beu\b|emea/i, "Europe"],
  [/\buk\b/i, "UK"], [/\bamericas\b/i, "Americas"], [/\b(global|worldwide|anywhere)\b/i, "Global"],
];

/** Board strings like "Remote (US, CAN) / SF / NYC", "Oslo / Remote (Europe)", "NYC / Denver / Remote / SF". */
export function parseLocations(text: string | null | undefined): LocationRow[] {
  if (!text?.trim()) return [];
  // Split on "/" or ";" or " or " but not inside parentheses.
  const parts: string[] = [];
  let depth = 0, cur = "";
  for (const ch of text.replace(/\s+or\s+/gi, " / ")) {
    if (ch === "(") depth++;
    if (ch === ")") depth = Math.max(0, depth - 1);
    if ((ch === "/" || ch === ";" || ch === "|") && depth === 0) { parts.push(cur); cur = ""; } else cur += ch;
  }
  parts.push(cur);
  const rows: LocationRow[] = [];
  for (const raw of parts.map((p) => p.trim()).filter(Boolean)) {
    if (/remote/i.test(raw)) {
      const inner = raw.match(/\(([^)]*)\)/)?.[1] ?? raw.replace(/remote/i, "");
      const scopes = SCOPES.filter(([re]) => re.test(inner)).map(([, s]) => s);
      rows.push({ raw, city: null, region: null, country: scopes.length === 1 && scopes[0]!.length === 2 ? scopes[0]! : null, metro: null, workplace_type: "remote", remote_scope: scopes.length ? scopes.join("+") : null });
      continue;
    }
    const hybrid = /hybrid/i.test(raw);
    const name = raw.replace(/\((hybrid|on-?site|in office)\)/i, "").replace(/\b(hybrid|on-?site)\b/i, "").replace(/,.*$/, "").trim();
    const hit = METROS.find(([re]) => re.test(name));
    rows.push({
      raw,
      city: hit ? hit[1].city || name : name || null,
      region: hit?.[1].region ?? null,
      country: hit?.[1].country ?? null,
      metro: hit?.[1].metro ?? (name || null),
      workplace_type: hybrid ? "hybrid" : "onsite",
      remote_scope: null,
    });
  }
  return rows;
}
