import type { Snapshot, SnapshotPosting } from "./snapshot.js";

/**
 * Weekly "signals from the job data": what changed in the last 7 days compared with the 6-month window.
 * Built from the dashboard snapshot so it only ever sees in-window postings (project rule).
 * Read by the weekly research digest, which turns it into a short section of the report.
 */
export interface WeeklySignals {
  generatedAt: string;
  weekStart: string;
  weekEnd: string;
  window: { months: number; start: string; postings: number; active: number };
  week: {
    newPostings: number;
    closedPostings: number;
    previousWeekNew: number;
    fourWeekAvgNew: number;
    byRole: Record<string, number>;
    bySeniority: Record<string, number>;
    remote: number;
    openToSpain: number;
    withSalary: number;
    medianSalaryUsd: number | null;
    windowMedianSalaryUsd: number | null;
    aiShare: number | null;
    windowAiShare: number | null;
    designSystemShare: number | null;
    windowDesignSystemShare: number | null;
  };
  skills: { slug: string; name: string; weekShare: number; windowShare: number; delta: number }[];
  notable: { company: string; title: string; seniority: string; url: string; pay: string | null; remote: string | null }[];
}

const DAY = 86_400_000;
const SENIOR = new Set(["senior", "staff", "principal", "lead", "founding"]);

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
};
const share = (ps: SnapshotPosting[], f: (p: SnapshotPosting) => boolean | null) => {
  const known = ps.filter((p) => f(p) != null);
  return known.length ? Math.round((1000 * known.filter((p) => f(p)).length) / known.length) / 10 : null;
};
const count = (ps: SnapshotPosting[], key: (p: SnapshotPosting) => string) =>
  ps.reduce<Record<string, number>>((acc, p) => ((acc[key(p)] = (acc[key(p)] ?? 0) + 1), acc), {});

const remoteLocs = (p: SnapshotPosting) => p.locations.filter((l) => l.workplace === "remote" || /remote/i.test(l.raw));
/** Same idea as web/src/regions.ts "Open to Spain": worldwide, all of Europe/EU/EMEA, or a list naming Spain. */
export function openToSpain(p: SnapshotPosting): boolean {
  const locs = remoteLocs(p);
  if (!locs.length) return false;
  const t = ` ${locs.map((l) => `${l.raw} ${l.scope ?? ""}`).join(" ").toLowerCase().replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ")} `;
  return [" spain ", " europe ", " eu ", " emea ", " european union ", " worldwide ", " global ", " anywhere "].some((w) => t.includes(w))
    || locs.some((l) => /(^|\+)(Europe|Global)(\+|$)/.test(l.scope ?? ""));
}

const usd = (n: number) => `$${Math.round(n / 1000)}k`;

export function buildSignals(snap: Snapshot, now = new Date()): WeeklySignals {
  const end = now.getTime();
  const start = end - 7 * DAY;
  const t = (s: string) => new Date(s).getTime();
  const all = snap.postings;
  const isNew = (p: SnapshotPosting, from: number, to: number) => t(p.posted) >= from && t(p.posted) < to;
  const week = all.filter((p) => isNew(p, start, end));
  const prev = all.filter((p) => isNew(p, start - 7 * DAY, start));
  const last4 = all.filter((p) => isNew(p, start - 28 * DAY, start));
  const closed = all.filter((p) => p.closed && t(p.closed) >= start && t(p.closed) < end);

  const extractedWeek = week.filter((p) => p.extracted);
  const extractedAll = all.filter((p) => p.extracted);
  const skillShare = (ps: SnapshotPosting[], slug: string) =>
    ps.length ? (100 * ps.filter((p) => p.skills.some((s) => s.slug === slug)).length) / ps.length : 0;
  const slugs = new Set(extractedWeek.flatMap((p) => p.skills.map((s) => s.slug)));
  const skills = [...slugs]
    .map((slug) => {
      const weekShare = skillShare(extractedWeek, slug);
      const windowShare = skillShare(extractedAll, slug);
      return { slug, name: snap.skills[slug]?.name ?? slug, weekShare: Math.round(weekShare), windowShare: Math.round(windowShare), delta: Math.round(weekShare - windowShare) };
    })
    .sort((a, b) => b.weekShare - a.weekShare || b.delta - a.delta)
    .slice(0, 15);

  const salaries = (ps: SnapshotPosting[]) => ps.map((p) => p.salaryMid).filter((x): x is number => x != null);
  const notable = week
    .filter((p) => SENIOR.has(p.seniority))
    .sort((a, b) => Number(openToSpain(b)) - Number(openToSpain(a)) || (b.salaryMid ?? 0) - (a.salaryMid ?? 0))
    .slice(0, 15)
    .map((p) => ({
      company: p.company,
      title: p.title,
      seniority: p.seniority,
      url: p.url,
      pay: p.salaryMin != null && p.salaryMax != null ? `${usd(p.salaryMin)}–${usd(p.salaryMax)}` : p.salaryMid != null ? usd(p.salaryMid) : null,
      remote: remoteLocs(p).map((l) => l.raw).join("; ") || null,
    }));

  return {
    generatedAt: now.toISOString(),
    weekStart: new Date(start).toISOString(),
    weekEnd: now.toISOString(),
    window: { months: snap.meta.windowMonths, start: snap.meta.windowStart, postings: all.length, active: all.filter((p) => p.active).length },
    week: {
      newPostings: week.length,
      closedPostings: closed.length,
      previousWeekNew: prev.length,
      fourWeekAvgNew: Math.round((10 * last4.length) / 4) / 10,
      byRole: count(week, (p) => p.role),
      bySeniority: count(week, (p) => p.seniority),
      remote: week.filter((p) => remoteLocs(p).length > 0).length,
      openToSpain: week.filter(openToSpain).length,
      withSalary: salaries(week).length,
      medianSalaryUsd: median(salaries(week)),
      windowMedianSalaryUsd: median(salaries(all)),
      aiShare: share(extractedWeek, (p) => p.ai),
      windowAiShare: share(extractedAll, (p) => p.ai),
      designSystemShare: share(extractedWeek, (p) => p.designSystem),
      windowDesignSystemShare: share(extractedAll, (p) => p.designSystem),
    },
    skills,
    notable,
  };
}

const pct = (x: number | null) => (x == null ? "n/a" : `${x}%`);
const money = (x: number | null) => (x == null ? "n/a" : `$${x.toLocaleString("en-US")}`);
const kv = (o: Record<string, number>) =>
  Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k.replace(/_/g, " ")} ${v}`).join(", ") || "none";
const cell = (s: string) => s.replace(/\|/g, "/").replace(/\s+/g, " ").trim();

export function signalsMarkdown(s: WeeklySignals): string {
  const w = s.week;
  const d = (x: string) => x.slice(0, 10);
  const lines = [
    `# Job data signals, week of ${d(s.weekStart)} to ${d(s.weekEnd)}`,
    "",
    `In-window postings (last ${s.window.months} months, since ${d(s.window.start)}): ${s.window.postings}, of which ${s.window.active} are still open.`,
    "",
    "| Measure | This week | Comparison |",
    "| --- | --- | --- |",
    `| New postings | ${w.newPostings} | previous week ${w.previousWeekNew}, 4-week average ${w.fourWeekAvgNew} |`,
    `| Closed postings | ${w.closedPostings} | |`,
    `| Remote | ${w.remote} | |`,
    `| Remote and open to Spain | ${w.openToSpain} | |`,
    `| Median pay (annual USD midpoint) | ${money(w.medianSalaryUsd)} (${w.withSalary} with pay) | window ${money(w.windowMedianSalaryUsd)} |`,
    `| AI product roles | ${pct(w.aiShare)} | window ${pct(w.windowAiShare)} |`,
    `| Design system work | ${pct(w.designSystemShare)} | window ${pct(w.windowDesignSystemShare)} |`,
    "",
    `By role: ${kv(w.byRole)}.`,
    "",
    `By seniority: ${kv(w.bySeniority)}.`,
    "",
    "## Skills in this week's postings",
    "",
  ];
  if (s.skills.length) {
    lines.push("| Skill | This week | 6-month window | Change (points) |", "| --- | --- | --- | --- |");
    for (const k of s.skills) lines.push(`| ${cell(k.name)} | ${k.weekShare}% | ${k.windowShare}% | ${k.delta > 0 ? "+" : ""}${k.delta} |`);
  } else lines.push("No new postings with extracted skills this week.");
  lines.push("", "## New senior and above roles", "");
  if (s.notable.length) {
    lines.push("| Company | Role | Pay (USD) | Remote |", "| --- | --- | --- | --- |");
    for (const n of s.notable) lines.push(`| ${cell(n.company)} | [${cell(n.title)}](${n.url}) | ${n.pay ?? ""} | ${cell(n.remote ?? "not remote")} |`);
  } else lines.push("None this week.");
  return lines.join("\n") + "\n";
}
