import { useEffect, useMemo, useState } from "react";
import type { Posting, Snapshot } from "./types";
import {
  DEFAULT_MIN_PAY, MIN_N, MIN_PAY_OPTIONS, applyFilters, CATEGORY_LABEL, DEFAULT_FILTERS, DESIGN_ROLES, equityBySeniority, fmtDate, fmtInt, fmtMonth, fmtPct, fmtUsd,
  headline, payByPlace, payBySeniority, payText, placeText, ROLE_LABEL, SENIORITY_LABEL, SENIORITY_ORDER, seniorityMix,
  skillDemand, skillPremium, skillTrend, timeAgo, workSignals, topPlaces, weeklyVolume, windowMonths, workplaceSplit, type Filters,
} from "./data";
import { REMOTE_FROM_LABEL, type RemoteFrom } from "./regions";
import { Columns, Dumbbell, HBars, Lines, RangePlot, SegmentedBar, TipProvider } from "./charts";

const SERIES = ["var(--s1)", "var(--s2)", "var(--s3)", "var(--s4)", "var(--s5)"];

export function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetch(`${import.meta.env.BASE_URL}data/snapshot.json`, { cache: "no-cache" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(setSnap, (e) => setError(String(e)));
  }, []);
  if (error) return <div className="wrap"><p className="empty">Couldn’t load the data ({error}).</p></div>;
  if (!snap) return <div className="wrap"><p className="empty">Loading postings…</p></div>;
  return <TipProvider><Dashboard snap={snap} /></TipProvider>;
}

function useTheme() {
  const [theme, setTheme] = useState<"light" | "dark" | null>(() => (localStorage.getItem("theme") as "light" | "dark" | null));
  useEffect(() => {
    if (theme) { document.documentElement.dataset.theme = theme; localStorage.setItem("theme", theme); }
  }, [theme]);
  const isDark = theme ? theme === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
  return { isDark, toggle: () => setTheme(isDark ? "light" : "dark") };
}

function readFilters(): Filters {
  const q = new URLSearchParams(location.hash.slice(1));
  return {
    role: q.get("role") ?? DEFAULT_FILTERS.role,
    seniority: q.get("level") ?? DEFAULT_FILTERS.seniority,
    workplace: (q.get("where") as Filters["workplace"]) ?? DEFAULT_FILTERS.workplace,
    remoteFrom: (q.get("from") as RemoteFrom) ?? DEFAULT_FILTERS.remoteFrom,
    minPay: q.has("min") ? Number(q.get("min")) || 0 : DEFAULT_FILTERS.minPay,
    openOnly: q.get("open") === "1",
  };
}

function Dashboard({ snap }: { snap: Snapshot }) {
  const now = useMemo(() => new Date(), []);
  const [f, setF] = useState<Filters>(readFilters);
  const set = (patch: Partial<Filters>) => setF((cur) => ({ ...cur, ...patch }));
  useEffect(() => {
    const q = new URLSearchParams();
    if (f.role !== DEFAULT_FILTERS.role) q.set("role", f.role);
    if (f.seniority !== "all") q.set("level", f.seniority);
    if (f.workplace !== "all") q.set("where", f.workplace);
    if (f.remoteFrom !== "any") q.set("from", f.remoteFrom);
    if (f.minPay !== DEFAULT_FILTERS.minPay) q.set("min", String(f.minPay));
    if (f.openOnly) q.set("open", "1");
    history.replaceState(null, "", q.size ? `#${q}` : location.pathname);
  }, [f]);
  const theme = useTheme();

  const ps = useMemo(() => applyFilters(snap.postings, f), [snap, f]);
  const h = useMemo(() => headline(ps), [ps]);
  const roleCounts = useMemo(() => {
    const base = applyFilters(snap.postings, { ...f, role: "all" });
    const m: Record<string, number> = { all: base.length, design: base.filter((p) => DESIGN_ROLES.has(p.role)).length };
    for (const p of base) m[p.role] = (m[p.role] ?? 0) + 1;
    return m;
  }, [snap, f]);

  const roleScope = f.role === "design" ? "design engineering roles" : f.role === "all" ? "all tracked roles" : `${ROLE_LABEL[f.role]?.toLowerCase()} roles`;

  return (
    <div className="wrap">
      <header className="top">
        <div>
          <span className="eyebrow"><i className="live" aria-hidden />Updated {timeAgo(snap.meta.generatedAt, now)} · last {snap.meta.windowMonths} months</span>
          <h1>The design engineer job market</h1>
          <p className="lede">
            What companies ask for, pay and offer in {fmtInt(snap.meta.postings)} design engineer, UX engineer and frontend postings,
            collected from {snap.meta.sources.length - 1} job sources every 6 hours.
          </p>
        </div>
        <button className="icon-btn" onClick={theme.toggle} aria-label={`Switch to ${theme.isDark ? "light" : "dark"} mode`}>{theme.isDark ? "Light" : "Dark"}</button>
      </header>

      <div className="filters" role="group" aria-label="Filters">
        <div className="seg" role="group" aria-label="Role">
          {[["design", "Design engineering"], ["frontend_engineer", "Frontend"], ["all", "All roles"]].map(([k, l]) => (
            <button key={k} aria-pressed={f.role === k} onClick={() => set({ role: k! })}>{l} <span className="muted">{roleCounts[k!] ?? 0}</span></button>
          ))}
        </div>
        <label className="field">Role
          <select value={["design", "all", "frontend_engineer"].includes(f.role) ? "" : f.role} onChange={(e) => set({ role: e.target.value || "design" })}>
            <option value="">Any design role</option>
            {[...DESIGN_ROLES].map((r) => <option key={r} value={r}>{ROLE_LABEL[r]} ({roleCounts[r] ?? 0})</option>)}
          </select>
        </label>
        <label className="field">Level
          <select value={f.seniority} onChange={(e) => set({ seniority: e.target.value })}>
            <option value="all">Any level</option>
            {SENIORITY_ORDER.map((s) => <option key={s} value={s}>{SENIORITY_LABEL[s]}</option>)}
          </select>
        </label>
        <label className="field">Workplace
          <select value={f.workplace} onChange={(e) => {
            const workplace = e.target.value as Filters["workplace"];
            set(workplace === "hybrid" || workplace === "onsite" ? { workplace, remoteFrom: "any" } : { workplace });
          }}>
            <option value="all">Anywhere</option>
            <option value="remote">Remote</option>
            <option value="hybrid">Hybrid</option>
            <option value="onsite">On-site</option>
          </select>
        </label>
        <label className="field">Remote from
          <select value={f.remoteFrom} onChange={(e) => {
            const remoteFrom = e.target.value as RemoteFrom;
            set(remoteFrom === "any" ? { remoteFrom } : { remoteFrom, workplace: "all" });
          }}>
            {(Object.keys(REMOTE_FROM_LABEL) as RemoteFrom[]).map((k) => <option key={k} value={k}>{REMOTE_FROM_LABEL[k]}</option>)}
          </select>
        </label>
        <label className="field">Min pay
          <select value={f.minPay} onChange={(e) => set({ minPay: Number(e.target.value) })}
            title="Hides postings whose top of range is below this (annual USD). Postings that don't list pay stay.">
            {MIN_PAY_OPTIONS.map((v) => <option key={v} value={v}>{v ? `${fmtUsd(v)}+` : "No minimum"}</option>)}
          </select>
        </label>
        <label className="check"><input type="checkbox" checked={f.openOnly} onChange={(e) => set({ openOnly: e.target.checked })} />Open now</label>
        {JSON.stringify(f) !== JSON.stringify(DEFAULT_FILTERS) && <button className="reset" onClick={() => setF(DEFAULT_FILTERS)}>Reset</button>}
      </div>

      <section className="tiles" aria-label="Summary">
        <div className="tile hero">
          <div className="label">Median pay</div>
          <div className="value">{h.medianPay ? fmtUsd(h.medianPay) : "–"}</div>
          <div className="foot">Annual USD midpoint · {fmtPct(h.payShare)} of postings list pay</div>
        </div>
        <div className="tile"><div className="label">Postings</div><div className="value">{fmtInt(h.postings)}</div><div className="foot">{fmtInt(h.open)} open now · {fmtInt(h.companies)} companies</div></div>
        <div className="tile"><div className="label">Remote</div><div className="value">{fmtPct(h.remoteShare)}</div><div className="foot">Allow remote work</div></div>
        <div className="tile"><div className="label">Mention equity</div><div className="value">{fmtPct(h.equityShare)}</div><div className="foot">Stock or options in the posting</div></div>
      </section>

      {ps.length === 0 ? <div className="card"><p className="empty">No postings match these filters.</p></div> : (
        <div className="grid">
          <Skills ps={ps} snap={snap} scope={roleScope} />
          <Work ps={ps} />
          <PayLevel ps={ps} />
          <PayPlace ps={ps} />
          <Premium ps={ps} snap={snap} />
          <Where ps={ps} />
          <Levels ps={ps} />
          <Equity ps={ps} />
          <Volume ps={ps} snap={snap} now={now} />
          <SkillTrend ps={ps} snap={snap} now={now} />
          <Table ps={ps} />
        </div>
      )}

      <footer>
        <div>
          <h3>How this works</h3>
          <p>
            Postings are collected every 6 hours from public job boards and APIs, de-duplicated across sources, and read by Claude
            to pull out skills, seniority and pay. Pay is normalized to annual USD; the midpoint of a range is used.
          </p>
          <p>
            Only postings listed at some point in the last {snap.meta.windowMonths} months count (since {fmtDate(snap.meta.windowStart)}).
            The market moves fast, so older data is treated as dated and left out{snap.meta.datedExcluded ? ` (${fmtInt(snap.meta.datedExcluded)} postings excluded)` : ""}.
            Medians need at least 3 postings with pay. By default, postings whose pay range tops out below {fmtUsd(DEFAULT_MIN_PAY)} a year are
            hidden; postings that don’t list pay are kept.
          </p>
          <p><a href="https://github.com/henwen/hw-jobs-dashboard">Source on GitHub</a></p>
        </div>
        <div>
          <h3>Sources</h3>
          <ul>{snap.meta.sources.map((s) => <li key={s.slug}>{s.name}</li>)}</ul>
        </div>
      </footer>
    </div>
  );
}

// ---------------------------------------------------------------- cards
function Card({ title, sub, span, children, note, aside }: { title: string; sub?: string; span: string; children: React.ReactNode; note?: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <section className={`card ${span}`}>
      <div className="card-head"><div><h2>{title}</h2>{sub && <p className="sub">{sub}</p>}</div>{aside}</div>
      {children}
      {note && <p className="note">{note}</p>}
    </section>
  );
}

function Skills({ ps, snap, scope }: { ps: Posting[]; snap: Snapshot; scope: string }) {
  const [cat, setCat] = useState<string>("all");
  const { rows, base } = useMemo(() => skillDemand(ps, snap), [ps, snap]);
  const cats = useMemo(() => [...new Set(rows.slice(0, 60).map((r) => r.category))].filter((c) => c !== "soft_skill"), [rows]);
  const shown = rows.filter((r) => (cat === "all" ? r.category !== "soft_skill" : r.category === cat)).slice(0, 15);
  return (
    <Card span="c7" title="Most requested skills" sub={`Share of ${fmtInt(base)} ${scope} that list each skill`}
      note="Soft skills (communication, collaboration) are left out of “All” because nearly every posting lists them.">
      <div className="chips" role="group" aria-label="Skill category">
        {["all", ...cats, "soft_skill"].map((c) => (
          <button key={c} className="chip" aria-pressed={cat === c} onClick={() => setCat(c)}>{c === "all" ? "All" : CATEGORY_LABEL[c] ?? c}</button>
        ))}
      </div>
      <ul className="legend">
        <li><i className="key-rect" style={{ background: "var(--seq)" }} />Required</li>
        <li><i className="key-rect" style={{ background: "var(--seq-light)" }} />Preferred or mentioned</li>
      </ul>
      {shown.length ? (
        <HBars colors={["var(--seq)", "var(--seq-light)"]} max={Math.max(...shown.map((r) => r.share))}
          rows={shown.map((r) => ({
            key: r.slug, label: r.name, parts: [r.reqShare, r.share - r.reqShare], total: fmtPct(r.share),
            tip: [
              { key: { color: "var(--seq)", shape: "rect" }, label: "Required", value: `${r.required} (${fmtPct(r.reqShare)})` },
              { key: { color: "var(--seq-light)", shape: "rect" }, label: "Preferred or mentioned", value: String(r.n - r.required) },
              { label: "All postings listing it", value: `${r.n} (${fmtPct(r.share)})` },
            ],
          }))} />
      ) : <p className="empty">No skills in this category yet.</p>}
    </Card>
  );
}

function SkillTrend({ ps, snap, now }: { ps: Posting[]; snap: Snapshot; now: Date }) {
  const months = useMemo(() => windowMonths(snap.meta.windowStart, now), [snap, now]);
  const top = useMemo(() => skillDemand(ps, snap).rows.filter((r) => r.category !== "soft_skill").slice(0, 5), [ps, snap]);
  const trend = useMemo(() => skillTrend(ps, top.map((t) => t.slug), months), [ps, top, months]);
  // Months with very few postings swing wildly; hide them rather than draw noise.
  const MIN_MONTH = 8;
  if (trend.filter((m) => m.n >= MIN_MONTH).length < 3) return null;
  const series = top.map((t, i) => ({ key: t.slug, label: t.name, color: SERIES[i]!, values: trend.map((m) => (m.n >= MIN_MONTH ? m.values[t.slug] ?? 0 : null)) }));
  return (
    <Card span="c12" title="Skill demand by month" sub="Top 5 skills, share of postings first listed that month"
      note={`Months with fewer than ${MIN_MONTH} postings are left blank. Tracking began in December 2026, so earlier months rely on post dates from the sources and an archive snapshot.`}>
      <ul className="legend">{series.map((s) => <li key={s.key}><i className="key-line" style={{ background: s.color }} />{s.label}</li>)}</ul>
      <Lines xLabels={months.map((m) => fmtMonth(m))} xTitles={months.map((m) => fmtMonth(m, true))} series={series} fmt={fmtPct}
        xNote={(i) => `${trend[i]!.n} postings`} />
    </Card>
  );
}

function Work({ ps }: { ps: Posting[] }) {
  const w = useMemo(() => workSignals(ps), [ps]);
  return (
    <Card span="c5" title="What the work involves" sub="From each job description"
      note={w.medianYears != null ? `Postings that state experience ask for ${w.medianYears} years at the median (${w.yearsN} postings).` : undefined}>
      <HBars colors={["var(--s3)"]} max={1} labelWidth={150} barH={14} gap={10}
        rows={w.flags.filter((f) => f.n >= MIN_N).map((f) => ({
          key: f.key, label: f.label, parts: [f.yes / f.n], total: fmtPct(f.yes / f.n),
          tip: [{ label: "Postings", value: `${f.yes} of ${f.n}` }],
        }))} />
      <h3 className="mini">Main focus</h3>
      <HBars colors={["var(--seq)"]} max={Math.max(1, ...w.focus.map((f) => f.n / (w.focusBase || 1)))} labelWidth={150} barH={14} gap={10}
        rows={w.focus.map((f) => ({ key: f.key, label: f.label, parts: [f.n / (w.focusBase || 1)], total: fmtPct(f.n / (w.focusBase || 1)), tip: [{ label: "Postings", value: `${f.n} of ${w.focusBase}` }] }))} />
    </Card>
  );
}

function PayLevel({ ps }: { ps: Posting[] }) {
  const rows = useMemo(() => payBySeniority(ps), [ps]);
  return (
    <Card span="c6" title="Pay by level" sub="Annual USD midpoint · dot is the median, bar the middle 50%, line the full range">
      {rows.length ? <RangePlot rows={rows} fmt={fmtUsd} /> : <p className="empty">Not enough postings with pay.</p>}
    </Card>
  );
}

function PayPlace({ ps }: { ps: Posting[] }) {
  const rows = useMemo(() => payByPlace(ps), [ps]);
  return (
    <Card span="c6" title="Pay by location" sub="The most common locations with 3+ salaries, highest median first">
      {rows.length ? <RangePlot rows={rows} fmt={fmtUsd} /> : <p className="empty">Not enough postings with pay.</p>}
    </Card>
  );
}

function Premium({ ps, snap }: { ps: Posting[]; snap: Snapshot }) {
  const rows = useMemo(() => skillPremium(ps, snap), [ps, snap]);
  return (
    <Card span="c7" title="Which skills pay more" sub="Median pay of postings that list a skill vs. those that don’t"
      note="A raw comparison: it doesn’t control for level or location, so treat it as a signal, not a cause.">
      <ul className="legend">
        <li><i className="key-rect" style={{ background: "var(--axis)", borderRadius: 5 }} />Without the skill</li>
        <li><i className="key-rect" style={{ background: "var(--s1)", borderRadius: 5 }} />With the skill</li>
      </ul>
      {rows.length ? (
        <Dumbbell fmt={fmtUsd} rows={rows.map((r) => ({
          key: r.slug, label: r.name, a: r.without, b: r.with,
          tip: [
            { key: { color: "var(--s1)", shape: "rect" }, label: `With (${r.nWith})`, value: fmtUsd(r.with) },
            { key: { color: "var(--axis)", shape: "rect" }, label: `Without (${r.nWithout})`, value: fmtUsd(r.without) },
          ],
        }))} />
      ) : <p className="empty">Not enough postings with pay to compare.</p>}
    </Card>
  );
}

function Where({ ps }: { ps: Posting[] }) {
  const split = useMemo(() => workplaceSplit(ps), [ps]);
  const places = useMemo(() => topPlaces(ps, 8), [ps]);
  const colors: Record<string, [string, string?]> = { remote: ["var(--s1)"], hybrid: ["var(--s4)", "#0b0b0b"], onsite: ["var(--s2)"], unknown: ["var(--axis)", "var(--ink)"] };
  return (
    <Card span="c5" title="Where the jobs are" sub="Workplace type, then the most common locations">
      <SegmentedBar parts={split.map((s) => ({ ...s, color: colors[s.key]![0], ink: colors[s.key]![1] }))} />
      <HBars colors={["var(--seq)"]} labelWidth={150} barH={12} gap={8}
        rows={places.map((p) => ({ key: p.label, label: p.label, parts: [p.n], total: String(p.n), tip: [{ label: "Postings", value: String(p.n) }] }))} />
    </Card>
  );
}

function Levels({ ps }: { ps: Posting[] }) {
  const rows = useMemo(() => seniorityMix(ps), [ps]);
  return (
    <Card span="c4" title="Levels hiring" sub="Postings by seniority">
      <HBars colors={["var(--seq)"]} labelWidth={90} barH={12} gap={8}
        rows={rows.map((r) => ({ key: r.key, label: r.label, parts: [r.n], total: String(r.n), tip: [{ label: "Postings", value: `${r.n} (${fmtPct(r.n / ps.length)})` }] }))} />
    </Card>
  );
}

function Equity({ ps }: { ps: Posting[] }) {
  const rows = useMemo(() => equityBySeniority(ps), [ps]);
  return (
    <Card span="c4" title="Equity by level" sub="Share of postings that mention stock or options">
      {rows.length ? (
        <HBars colors={["var(--s3)"]} max={1} labelWidth={90} barH={12} gap={8}
          rows={rows.map((r) => ({ key: r.key, label: r.label, parts: [r.withEquity / r.n], total: fmtPct(r.withEquity / r.n), tip: [{ label: "Mention equity", value: `${r.withEquity} of ${r.n}` }] }))} />
      ) : <p className="empty">Not enough postings.</p>}
    </Card>
  );
}

function Volume({ ps, snap, now }: { ps: Posting[]; snap: Snapshot; now: Date }) {
  const { weeks, before } = useMemo(() => weeklyVolume(ps, snap.meta.windowStart, now), [ps, snap, now]);
  const tracked = new Date("2026-12-01T00:00:00Z");
  return (
    <Card span="c4" title="New postings per week" sub="By first listed date"
      note={<>{before ? `${before} older postings still listed are not shown. ` : ""}Weeks before tracking began (faded) are undercounted.</>}>
      <Columns tickEvery={6} height={150} cols={weeks.map((w) => ({
        key: w.week.toISOString(), label: `Week of ${fmtDate(w.week)}`, value: w.n, muted: w.week < tracked,
        tip: [{ label: "New postings", value: String(w.n) }, { label: "Still open", value: String(w.open) }],
      }))} />
    </Card>
  );
}

function shortPlace(p: Posting) {
  let ls = p.locations.map((l) => l.raw);
  if (ls.some((l) => /^remote\s*\(/i.test(l))) ls = ls.filter((l) => !/^remote$/i.test(l.trim()));
  if (ls.length <= 2) return ls.join(" · ");
  return `${ls.slice(0, 2).join(" · ")} +${ls.length - 2} more`;
}

type SortKey = "posted" | "pay" | "company";
function Table({ ps }: { ps: Posting[] }) {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<SortKey>("posted");
  const [limit, setLimit] = useState(25);
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const hit = needle ? ps.filter((p) => `${p.company} ${p.title} ${placeText(p)} ${p.skills.map((s) => s.slug).join(" ")}`.toLowerCase().includes(needle)) : ps;
    return [...hit].sort((a, b) =>
      sort === "pay" ? (b.salaryMid ?? -1) - (a.salaryMid ?? -1)
      : sort === "company" ? a.company.localeCompare(b.company)
      : b.posted.localeCompare(a.posted));
  }, [ps, q, sort]);
  const th = (k: SortKey, label: string, cls?: string) => (
    <th className={cls} aria-sort={sort === k ? (k === "company" ? "ascending" : "descending") : undefined}>
      <button onClick={() => setSort(k)}>{label}{sort === k ? " ↓" : ""}</button>
    </th>
  );
  return (
    <Card span="c12" title="Postings" sub={`${fmtInt(rows.length)} postings match`}
      aside={<div className="tbl-tools"><input type="search" placeholder="Search company, title, skill…" value={q} onChange={(e) => { setQ(e.target.value); setLimit(25); }} aria-label="Search postings" /></div>}>
      <div className="tbl-scroll">
        <table>
          <thead><tr>{th("company", "Company")}<th>Role</th><th>Level</th><th>Location</th>{th("pay", "Pay", "num")}<th>Equity</th>{th("posted", "Listed", "num")}<th>Status</th></tr></thead>
          <tbody>
            {rows.slice(0, limit).map((p) => (
              <tr key={p.id}>
                <td>{p.company}{p.agency && <> <span className="pill" title="Recruiting agency posting for an unnamed client">Agency</span></>}</td>
                <td><a href={p.url} target="_blank" rel="noopener noreferrer">{p.title}</a><div className="muted" style={{ fontSize: 12 }}>{ROLE_LABEL[p.role]}</div></td>
                <td className="muted">{SENIORITY_LABEL[p.seniority]}</td>
                <td className="muted loc"><div className="clamp" title={placeText(p)}>{shortPlace(p) || "–"}</div></td>
                <td className="num">{payText(p) || <span className="muted">–</span>}</td>
                <td className="muted">{p.equity ? "Yes" : p.equity === false ? "No" : "–"}</td>
                <td className="num muted">{fmtDate(p.posted)}</td>
                <td>{p.active ? <span className="pill open">Open</span> : <span className="pill">Closed</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > limit && <button className="more" onClick={() => setLimit(limit + 50)}>Show more ({fmtInt(rows.length - limit)} left)</button>}
    </Card>
  );
}
