import type { Posting, Snapshot } from "./types";
import { matchesRemoteFrom, reachLabel, type RemoteFrom } from "./regions";

export const ROLE_LABEL: Record<string, string> = {
  design_engineer: "Design engineer",
  ux_engineer: "UX engineer",
  design_technologist: "Design technologist",
  creative_developer: "Creative developer",
  prototyper: "Prototyper",
  frontend_engineer: "Frontend engineer",
  product_designer: "Product designer",
  other: "Other",
};
/** The roles this dashboard is about; the default view. */
export const DESIGN_ROLES = new Set(["design_engineer", "ux_engineer", "design_technologist", "creative_developer", "prototyper"]);

export const SENIORITY_ORDER = ["intern", "junior", "mid", "senior", "staff", "principal", "lead", "founding", "manager", "director", "unknown"];
export const SENIORITY_LABEL: Record<string, string> = {
  intern: "Intern", junior: "Junior", mid: "Mid", senior: "Senior", staff: "Staff", principal: "Principal",
  lead: "Lead", founding: "Founding", manager: "Manager", director: "Director", unknown: "Not stated",
};
export const CATEGORY_LABEL: Record<string, string> = {
  language: "Languages", framework: "Frameworks", styling: "Styling", animation_3d: "Motion & 3D", design_tool: "Design tools",
  mobile: "Mobile", platform_infra: "Platform", testing: "Testing", practice: "Practices", ai: "AI", soft_skill: "Soft skills", domain: "Domain",
};

export type Workplace = "remote" | "hybrid" | "onsite" | "unknown";
export const WORKPLACE_LABEL: Record<Workplace, string> = { remote: "Remote", hybrid: "Hybrid", onsite: "On-site", unknown: "Not stated" };

export interface Filters {
  role: string; // "design" | "all" | a role key
  seniority: string; // "all" | a seniority key
  workplace: "all" | Workplace;
  remoteFrom: RemoteFrom;
  /** Annual USD. Hides postings whose top of range is below this; postings without pay stay. 0 = off. */
  minPay: number;
  openOnly: boolean;
}
/** Default pay floor for the dashboard (annual USD, top of the posted range). */
export const DEFAULT_MIN_PAY = 110_000;
export const MIN_PAY_OPTIONS = [0, 90_000, 110_000, 130_000, 150_000, 175_000];
export const DEFAULT_FILTERS: Filters = { role: "design", seniority: "all", workplace: "all", remoteFrom: "any", minPay: DEFAULT_MIN_PAY, openOnly: false };

export function meetsMinPay(p: Posting, min: number) {
  if (!min) return true;
  const top = p.salaryMax ?? p.salaryMin ?? p.salaryMid;
  return top == null || top >= min;
}

/** One workplace per posting: remote if any location allows it, else hybrid, else on-site. */
export function workplaceOf(p: Posting): Workplace {
  const kinds = new Set(p.locations.map((l) => l.workplace));
  if (kinds.has("remote")) return "remote";
  if (kinds.has("hybrid")) return "hybrid";
  if (kinds.has("onsite")) return "onsite";
  // A city with no workplace label is an office location.
  return p.locations.some((l) => l.metro || l.country) ? "onsite" : "unknown";
}

export function applyFilters(ps: Posting[], f: Filters): Posting[] {
  return ps.filter((p) =>
    (f.role === "all" || (f.role === "design" ? DESIGN_ROLES.has(p.role) : p.role === f.role)) &&
    (f.seniority === "all" || p.seniority === f.seniority) &&
    (f.workplace === "all" || workplaceOf(p) === f.workplace) &&
    matchesRemoteFrom(p, f.remoteFrom) &&
    meetsMinPay(p, f.minPay) &&
    (!f.openOnly || p.active));
}

export function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}
export const median = (xs: number[]) => quantile([...xs].sort((a, b) => a - b), 0.5);
const salaries = (ps: Posting[]) => ps.map((p) => p.salaryMid).filter((x): x is number => x != null && x > 0).sort((a, b) => a - b);

export const MIN_N = 3; // below this, a median is not shown

export function headline(ps: Posting[]) {
  const s = salaries(ps);
  return {
    postings: ps.length,
    open: ps.filter((p) => p.active).length,
    companies: new Set(ps.map((p) => p.company.toLowerCase())).size,
    medianPay: s.length >= MIN_N ? quantile(s, 0.5) : null,
    payN: s.length,
    payShare: ps.length ? s.length / ps.length : 0,
    equityShare: ps.length ? ps.filter((p) => p.equity).length / ps.length : 0,
    remoteShare: ps.length ? ps.filter((p) => workplaceOf(p) === "remote").length / ps.length : 0,
  };
}

const DAY = 86_400_000;
export function weekStart(d: Date): Date {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  return new Date(x.getTime() - ((x.getUTCDay() + 6) % 7) * DAY); // Monday
}

/** New postings per week across the window. Postings first listed before the window are counted separately. */
export function weeklyVolume(ps: Posting[], windowStart: string, now: Date) {
  const start = weekStart(new Date(windowStart));
  const weeks: { week: Date; n: number; open: number }[] = [];
  for (let t = start.getTime(); t <= now.getTime(); t += 7 * DAY) weeks.push({ week: new Date(t), n: 0, open: 0 });
  let before = 0;
  for (const p of ps) {
    const i = Math.floor((weekStart(new Date(p.posted)).getTime() - start.getTime()) / (7 * DAY));
    if (i < 0) { before++; continue; }
    const w = weeks[Math.min(i, weeks.length - 1)]!;
    w.n++;
    if (p.active) w.open++;
  }
  return { weeks, before };
}

export interface SkillRow { slug: string; name: string; category: string; n: number; required: number; share: number; reqShare: number }
export function skillDemand(ps: Posting[], snap: Snapshot): { rows: SkillRow[]; base: number } {
  const base = ps.filter((p) => p.extracted);
  const m = new Map<string, { n: number; required: number }>();
  for (const p of base) for (const s of p.skills) {
    const e = m.get(s.slug) ?? { n: 0, required: 0 };
    e.n++; if (s.req === "required") e.required++;
    m.set(s.slug, e);
  }
  const rows = [...m].map(([slug, e]) => ({
    slug, name: snap.skills[slug]?.name ?? slug, category: snap.skills[slug]?.category ?? "domain",
    n: e.n, required: e.required, share: e.n / (base.length || 1), reqShare: e.required / (base.length || 1),
  })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
  return { rows, base: base.length };
}

export function monthKey(d: string) { return d.slice(0, 7); }
export function windowMonths(windowStart: string, now: Date): string[] {
  const out: string[] = [];
  const d = new Date(Date.UTC(new Date(windowStart).getUTCFullYear(), new Date(windowStart).getUTCMonth(), 1));
  while (d <= now) { out.push(d.toISOString().slice(0, 7)); d.setUTCMonth(d.getUTCMonth() + 1); }
  return out;
}

/** Share of extracted postings listing each skill, per month the posting was first listed. */
export function skillTrend(ps: Posting[], slugs: string[], months: string[]) {
  const base = ps.filter((p) => p.extracted);
  return months.map((m) => {
    const inMonth = base.filter((p) => monthKey(p.posted) === m);
    const values: Record<string, number | null> = {};
    for (const s of slugs) values[s] = inMonth.length ? inMonth.filter((p) => p.skills.some((x) => x.slug === s)).length / inMonth.length : null;
    return { month: m, n: inMonth.length, values };
  });
}

export interface PayRow { key: string; label: string; n: number; p25: number; median: number; p75: number; min: number; max: number }
function payRow(key: string, label: string, ps: Posting[]): PayRow | null {
  const s = salaries(ps);
  if (s.length < MIN_N) return null;
  return { key, label, n: s.length, p25: quantile(s, 0.25), median: quantile(s, 0.5), p75: quantile(s, 0.75), min: s[0]!, max: s[s.length - 1]! };
}
export function payBySeniority(ps: Posting[]): PayRow[] {
  return SENIORITY_ORDER.map((k) => payRow(k, SENIORITY_LABEL[k]!, ps.filter((p) => p.seniority === k))).filter((r): r is PayRow => !!r);
}
export function payByPlace(ps: Posting[], limit = 8): PayRow[] {
  const groups = new Map<string, Posting[]>();
  for (const p of ps) {
    const places = new Set(p.locations.map((l) => (l.workplace === "remote" ? "Remote" : normMetro(l.metro))).filter((x): x is string => !!x));
    for (const pl of places) groups.set(pl, [...(groups.get(pl) ?? []), p]);
  }
  return [...groups].map(([k, g]) => payRow(k, k, g)).filter((r): r is PayRow => !!r).sort((a, b) => b.n - a.n).slice(0, limit)
    .sort((a, b) => b.median - a.median);
}

/** Median pay of postings that list a skill vs. those that don't (both sides need MIN_N+ salaries). */
export function skillPremium(ps: Posting[], snap: Snapshot, minN = 5, limit = 10) {
  const base = ps.filter((p) => p.extracted && p.salaryMid);
  const slugs = new Set(base.flatMap((p) => p.skills.map((s) => s.slug)));
  return [...slugs].map((slug) => {
    const withS = base.filter((p) => p.skills.some((s) => s.slug === slug)).map((p) => p.salaryMid!);
    const without = base.filter((p) => !p.skills.some((s) => s.slug === slug)).map((p) => p.salaryMid!);
    return { slug, name: snap.skills[slug]?.name ?? slug, nWith: withS.length, nWithout: without.length, with: median(withS), without: median(without) };
  }).filter((r) => r.nWith >= minN && r.nWithout >= minN)
    .sort((a, b) => b.nWith - a.nWith).slice(0, limit)
    .sort((a, b) => (b.with - b.without) - (a.with - a.without));
}

export function workplaceSplit(ps: Posting[]) {
  const order: Workplace[] = ["remote", "hybrid", "onsite", "unknown"];
  return order.map((w) => ({ key: w, label: WORKPLACE_LABEL[w], n: ps.filter((p) => workplaceOf(p) === w).length }));
}

/** Light cleanup of metro names from ATS data ("San Francisco Office" -> "SF Bay Area"). */
export function normMetro(m: string | null): string | null {
  if (!m) return null;
  const t = m.replace(/\s+(office|hq)$/i, "").trim();
  if (t.length < 2) return null;
  if (/^san francisco$/i.test(t)) return "SF Bay Area";
  if (/^new york( city)?$/i.test(t)) return "NYC";
  return t;
}

export function topPlaces(ps: Posting[], limit = 10) {
  const m = new Map<string, number>();
  for (const p of ps) {
    const places = new Set(p.locations.filter((l) => l.workplace !== "remote").map((l) => normMetro(l.metro) ?? l.country).filter((x): x is string => !!x));
    const remote = reachLabel(p);
    if (remote) places.add(remote);
    for (const pl of places) m.set(pl, (m.get(pl) ?? 0) + 1);
  }
  return [...m].map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n).slice(0, limit);
}

export function equityBySeniority(ps: Posting[]) {
  return SENIORITY_ORDER.map((k) => {
    const g = ps.filter((p) => p.seniority === k);
    return { key: k, label: SENIORITY_LABEL[k]!, n: g.length, withEquity: g.filter((p) => p.equity).length };
  }).filter((r) => r.n >= MIN_N);
}

export function seniorityMix(ps: Posting[]) {
  return SENIORITY_ORDER.map((k) => ({ key: k, label: SENIORITY_LABEL[k]!, n: ps.filter((p) => p.seniority === k).length })).filter((r) => r.n > 0);
}

// ---------- formatting
export const fmtUsd = (n: number) => (n >= 1000 ? `$${Math.round(n / 1000)}K` : `$${Math.round(n)}`);
export const fmtPct = (x: number) => `${Math.round(x * 100)}%`;
export const fmtInt = (n: number) => n.toLocaleString("en-US");
export function fmtMonth(m: string, long = false) {
  return new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-US", { month: long ? "long" : "short", year: long ? "numeric" : undefined, timeZone: "UTC" });
}
export function fmtDate(d: string | Date) {
  return new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}
export function timeAgo(iso: string, now = new Date()) {
  const mins = Math.round((now.getTime() - new Date(iso).getTime()) / 60000);
  if (mins < 60) return `${Math.max(mins, 1)} min ago`;
  const h = Math.round(mins / 60);
  if (h < 48) return `${h} hour${h === 1 ? "" : "s"} ago`;
  return `${Math.round(h / 24)} days ago`;
}
export function payText(p: Posting) {
  if (p.salaryMin && p.salaryMax && p.salaryMin !== p.salaryMax) return `${fmtUsd(p.salaryMin)}–${fmtUsd(p.salaryMax)}`;
  const v = p.salaryMin ?? p.salaryMax;
  return v ? fmtUsd(v) : "";
}
export function placeText(p: Posting) {
  return p.locations.map((l) => l.raw).join(" · ");
}

export const FOCUS_LABEL: Record<string, string> = {
  product_ui: "Product UI", design_system: "Design system", marketing_site: "Marketing site", prototyping: "Prototyping", mixed: "Mixed",
};
/** What the job involves, from the Claude read of each description (only postings where it was stated). */
export function workSignals(ps: Posting[]) {
  const share = (get: (p: Posting) => boolean | null) => {
    const known = ps.filter((p) => p.extracted && get(p) != null);
    return { n: known.length, yes: known.filter((p) => get(p)).length };
  };
  const focusBase = ps.filter((p) => p.focus && p.focus !== "unknown");
  const years = ps.map((p) => p.yearsMin).filter((x): x is number => x != null);
  return {
    flags: [
      { key: "ai", label: "AI product", ...share((p) => p.ai) },
      { key: "ds", label: "Design system work", ...share((p) => p.designSystem) },
      { key: "portfolio", label: "Portfolio required", ...share((p) => p.portfolio) },
    ],
    focus: Object.keys(FOCUS_LABEL).map((k) => ({ key: k, label: FOCUS_LABEL[k]!, n: focusBase.filter((p) => p.focus === k).length })).filter((r) => r.n > 0).sort((a, b) => b.n - a.n),
    focusBase: focusBase.length,
    medianYears: years.length >= MIN_N ? median(years) : null,
    yearsN: years.length,
  };
}
