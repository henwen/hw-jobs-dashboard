import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode, type PointerEvent as RPointerEvent, type FocusEvent } from "react";

// ---------------------------------------------------------------- sizing & scales
export function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e!.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

export const lin = (d0: number, d1: number, r0: number, r1: number) => (v: number) => (d1 === d0 ? r0 : r0 + ((v - d0) / (d1 - d0)) * (r1 - r0));

export function niceTicks(min: number, max: number, count = 4): number[] {
  if (max <= min) return [min];
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const out: number[] = [];
  for (let v = Math.floor(min / step) * step; v <= max + 1e-9; v += step) if (v >= min - 1e-9) out.push(+v.toFixed(10));
  return out;
}
export const niceMax = (max: number, count = 4) => { const t = niceTicks(0, max || 1, count); return t[t.length - 1]! < max ? t[t.length - 1]! + (t[1]! - t[0]!) : t[t.length - 1]!; };

/** Bar with a 4px rounded data-end and a square baseline (horizontal: baseline on the left). */
function hBarPath(x: number, y: number, w: number, h: number, r = 4) {
  if (w <= 0) return "";
  const rr = Math.min(r, w, h / 2);
  return `M${x},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h - rr}Q${x + w},${y + h} ${x + w - rr},${y + h}H${x}Z`;
}
function vBarPath(x: number, y: number, w: number, h: number, r = 4) {
  if (h <= 0) return "";
  const rr = Math.min(r, h, w / 2);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

// ---------------------------------------------------------------- tooltip
export interface TipRow { key?: { color: string; shape: "line" | "rect" }; label: string; value: string }
interface TipState { x: number; y: number; title: string; rows: TipRow[] }
const TipCtx = createContext<{ show: (x: number, y: number, title: string, rows: TipRow[]) => void; hide: () => void }>({ show() {}, hide() {} });

export function TipProvider({ children }: { children: ReactNode }) {
  const [tip, setTip] = useState<TipState | null>(null);
  const show = useCallback((x: number, y: number, title: string, rows: TipRow[]) => setTip({ x, y, title, rows }), []);
  const hide = useCallback(() => setTip(null), []);
  const left = tip ? Math.min(tip.x + 14, window.innerWidth - 270) : 0;
  const top = tip ? (tip.y + 120 > window.innerHeight ? tip.y - 90 : tip.y + 14) : 0;
  return (
    <TipCtx.Provider value={{ show, hide }}>
      {children}
      {tip && (
        <div className="tip" style={{ left, top }} role="status">
          <div className="t-title">{tip.title}</div>
          {tip.rows.map((r, i) => (
            <div className="t-row" key={i}>
              <span>{r.key && <i className={r.key.shape === "line" ? "key-line" : "key-rect"} style={{ background: r.key.color }} />}{r.label}</span>
              <strong>{r.value}</strong>
            </div>
          ))}
        </div>
      )}
    </TipCtx.Provider>
  );
}

/** Pointer + keyboard handlers that show one tooltip for a mark. */
export function useMarkTip() {
  const { show, hide } = useContext(TipCtx);
  return (title: string, rows: TipRow[]) => ({
    onPointerMove: (e: RPointerEvent) => show(e.clientX, e.clientY, title, rows),
    onPointerLeave: hide,
    onFocus: (e: FocusEvent<SVGElement | HTMLElement>) => { const r = e.currentTarget.getBoundingClientRect(); show(r.right, r.top, title, rows); },
    onBlur: hide,
    tabIndex: 0,
    "aria-label": `${title}: ${rows.map((r) => `${r.label} ${r.value}`).join(", ")}`,
  });
}
export const useTip = () => useContext(TipCtx);

// ---------------------------------------------------------------- horizontal bar list (one or two stacked parts)
export interface HBarRow { key: string; label: string; parts: number[]; total: string; tip: TipRow[]; tipTitle?: string }
export function HBars({ rows, colors, max, labelWidth = 150, barH = 16, gap = 10 }: { rows: HBarRow[]; colors: string[]; max?: number; labelWidth?: number; barH?: number; gap?: number }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const tip = useMarkTip();
  const valueW = 48;
  const plotW = Math.max(40, w - labelWidth - valueW);
  const m = max ?? Math.max(...rows.map((r) => r.parts.reduce((a, b) => a + b, 0)), 1);
  const x = lin(0, m, 0, plotW);
  const rowH = barH + gap;
  return (
    <div ref={ref}>
      {w > 0 && (
        <svg width={w} height={rows.length * rowH} role="list">
          {rows.map((r, i) => {
            const y = i * rowH;
            let acc = 0;
            const total = r.parts.reduce((a, b) => a + b, 0);
            return (
              <g key={r.key} className="row" transform={`translate(0,${y})`} role="listitem" {...tip(r.tipTitle ?? r.label, r.tip)}>
                <rect className="hit" x={0} y={-gap / 2} width={w} height={rowH} />
                <text className="lbl" x={0} y={barH / 2} dominantBaseline="central">{truncate(r.label, labelWidth / 6.6)}</text>
                <line className="base-line" x1={labelWidth} x2={labelWidth} y1={-gap / 2 + 1} y2={rowH - gap / 2 - 1} />
                {r.parts.map((v, j) => {
                  const x0 = labelWidth + x(acc);
                  acc += v;
                  const isEnd = j === r.parts.length - 1 || r.parts.slice(j + 1).every((n) => n === 0);
                  const bw = Math.max(0, x(v) - (isEnd ? 0 : 2)); // 2px surface gap between parts
                  if (v <= 0) return null;
                  return isEnd
                    ? <path key={j} className="mark" d={hBarPath(x0, 0, bw, barH)} fill={colors[j]} />
                    : <rect key={j} className="mark" x={x0} y={0} width={bw} height={barH} fill={colors[j]} />;
                })}
                <text className="lbl-2" x={labelWidth + x(total) + 8} y={barH / 2} dominantBaseline="central">{r.total}</text>
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}
const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(1, Math.floor(n) - 1))}…` : s);

// ---------------------------------------------------------------- columns over time
export interface Col { key: string; label: string; value: number; tip: TipRow[]; muted?: boolean }
export function Columns({ cols, height = 180, tickEvery = 4, color = "var(--seq)" }: { cols: Col[]; height?: number; tickEvery?: number; color?: string }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const tip = useMarkTip();
  const padL = 28, padB = 22, padT = 8;
  const m = niceMax(Math.max(...cols.map((c) => c.value), 1));
  const y = lin(0, m, height - padB, padT);
  const band = (w - padL) / Math.max(cols.length, 1);
  const bw = Math.min(24, Math.max(2, band - 2));
  return (
    <div ref={ref}>
      {w > 0 && (
        <svg width={w} height={height}>
          <g className="axis">
            {niceTicks(0, m, 4).map((t) => (
              <g key={t}>
                <line className="grid-line" x1={padL} x2={w} y1={y(t)} y2={y(t)} />
                <text x={padL - 6} y={y(t)} textAnchor="end" dominantBaseline="central">{t}</text>
              </g>
            ))}
          </g>
          {cols.map((c, i) => {
            const cx = padL + i * band + (band - bw) / 2;
            return (
              <g key={c.key} className="row" {...tip(c.label, c.tip)}>
                <rect className="hit" x={padL + i * band} y={padT} width={band} height={height - padB - padT} />
                <path className="mark" d={vBarPath(cx, y(c.value), bw, y(0) - y(c.value))} fill={color} opacity={c.muted ? 0.45 : 1} />
                {i % tickEvery === 0 && <text className="tick" x={cx + bw / 2} y={height - 6} textAnchor="middle">{c.label.replace(/^Week of /, "")}</text>}
              </g>
            );
          })}
          <line className="base-line" x1={padL} x2={w} y1={y(0)} y2={y(0)} />
        </svg>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- multi-series line chart with crosshair
export interface Series { key: string; label: string; color: string; values: (number | null)[] }
export function Lines({ xLabels, xTitles, series, height = 220, fmt, xNote }: { xLabels: string[]; xTitles: string[]; series: Series[]; height?: number; fmt: (v: number) => string; xNote?: (i: number) => string }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const { show, hide } = useTip();
  const [hover, setHover] = useState<number | null>(null);
  const padL = 36, padR = 12, padB = 22, padT = 10;
  const m = niceMax(Math.max(0.01, ...series.flatMap((s) => s.values.filter((v): v is number => v != null))));
  const x = lin(0, Math.max(xLabels.length - 1, 1), padL + 8, w - padR - 8);
  const y = lin(0, m, height - padB, padT);
  const tipFor = (i: number, cx: number, cy: number) => {
    setHover(i);
    show(cx, cy, xTitles[i]! + (xNote ? ` · ${xNote(i)}` : ""), series
      .map((s) => ({ s, v: s.values[i] }))
      .sort((a, b) => (b.v ?? -1) - (a.v ?? -1))
      .map(({ s, v }) => ({ key: { color: s.color, shape: "line" as const }, label: s.label, value: v == null ? "–" : fmt(v) })));
  };
  const onMove = (e: RPointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    let best = 0;
    xLabels.forEach((_, i) => { if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i; });
    tipFor(best, e.clientX, e.clientY);
  };
  return (
    <div ref={ref}>
      {w > 0 && (
        <svg width={w} height={height} onPointerMove={onMove} onPointerLeave={() => { setHover(null); hide(); }}
          tabIndex={0} aria-label="Line chart; use arrow keys to read values"
          onKeyDown={(e) => {
            if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
            e.preventDefault();
            const i = hover == null ? 0 : Math.max(0, Math.min(xLabels.length - 1, hover + (e.key === "ArrowRight" ? 1 : -1)));
            const r = e.currentTarget.getBoundingClientRect();
            tipFor(i, r.left + x(i), r.top + padT);
          }}
          onBlur={() => { setHover(null); hide(); }}>
          <g className="axis">
            {niceTicks(0, m, 4).map((t) => (
              <g key={t}>
                <line className="grid-line" x1={padL} x2={w - padR} y1={y(t)} y2={y(t)} />
                <text x={padL - 6} y={y(t)} textAnchor="end" dominantBaseline="central">{fmt(t)}</text>
              </g>
            ))}
            {xLabels.map((l, i) => <text key={l} className="tick" x={x(i)} y={height - 6} textAnchor="middle">{l}</text>)}
          </g>
          <line className="base-line" x1={padL} x2={w - padR} y1={y(0)} y2={y(0)} />
          {hover != null && <line className="base-line" x1={x(hover)} x2={x(hover)} y1={padT} y2={height - padB} />}
          {series.map((s) => {
            // Break the line where a month has no data.
            const segs: string[] = [];
            let cur = "";
            s.values.forEach((v, i) => {
              if (v == null) { if (cur) segs.push(cur); cur = ""; return; }
              cur += `${cur ? "L" : "M"}${x(i)},${y(v)}`;
            });
            if (cur) segs.push(cur);
            return (
              <g key={s.key}>
                {segs.map((d, i) => <path key={i} d={d} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />)}
                {s.values.map((v, i) => v != null && (hover === i || i === s.values.length - 1 || s.values[i - 1] == null && s.values[i + 1] == null) && (
                  <circle key={i} cx={x(i)} cy={y(v)} r={4} fill={s.color} stroke="var(--surface)" strokeWidth={2} />
                ))}
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- pay range plot (p25–p75 band, median dot, min–max whisker)
export interface RangeRow { key: string; label: string; n: number; p25: number; median: number; p75: number; min: number; max: number }
export function RangePlot({ rows, fmt, labelWidth = 110, domain }: { rows: RangeRow[]; fmt: (v: number) => string; labelWidth?: number; domain?: [number, number] }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const tip = useMarkTip();
  const rowH = 30, padB = 22, valueW = 56;
  const lo = domain?.[0] ?? Math.min(...rows.map((r) => r.min));
  const hi = domain?.[1] ?? Math.max(...rows.map((r) => r.max));
  const ticks = niceTicks(Math.floor(lo / 50000) * 50000, Math.ceil(hi / 50000) * 50000, 4);
  const x = lin(ticks[0]!, ticks[ticks.length - 1]!, labelWidth, w - valueW);
  const h = rows.length * rowH + padB;
  return (
    <div ref={ref}>
      {w > 0 && (
        <svg width={w} height={h}>
          <g className="axis">
            {ticks.map((t) => (
              <g key={t}>
                <line className="grid-line" x1={x(t)} x2={x(t)} y1={0} y2={h - padB} />
                <text x={x(t)} y={h - 6} textAnchor="middle">{fmt(t)}</text>
              </g>
            ))}
          </g>
          {rows.map((r, i) => {
            const cy = i * rowH + rowH / 2;
            return (
              <g key={r.key} className="row" {...tip(r.label, [
                { label: "Median", value: fmt(r.median) },
                { label: "Middle 50%", value: `${fmt(r.p25)}–${fmt(r.p75)}` },
                { label: "Full range", value: `${fmt(r.min)}–${fmt(r.max)}` },
                { label: "Postings with pay", value: String(r.n) },
              ])}>
                <rect className="hit" x={0} y={i * rowH} width={w} height={rowH} />
                <text className="lbl" x={0} y={cy} dominantBaseline="central">{r.label}<tspan className="lbl-2" dx={6}>{r.n}</tspan></text>
                <line x1={x(r.min)} x2={x(r.max)} y1={cy} y2={cy} stroke="var(--axis)" strokeWidth={1} />
                <rect className="mark" x={x(r.p25)} y={cy - 5} width={Math.max(2, x(r.p75) - x(r.p25))} height={10} rx={5} fill="var(--seq-light)" />
                <circle cx={x(r.median)} cy={cy} r={5} fill="var(--seq)" stroke="var(--surface)" strokeWidth={2} />
                <text className="lbl-2" x={w - valueW + 10} y={cy} dominantBaseline="central">{fmt(r.median)}</text>
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- dumbbell (without → with)
export interface DumbRow { key: string; label: string; a: number; b: number; tip: TipRow[] }
export function Dumbbell({ rows, fmt, labelWidth = 130, colorA = "var(--axis)", colorB = "var(--s1)" }: { rows: DumbRow[]; fmt: (v: number) => string; labelWidth?: number; colorA?: string; colorB?: string }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const tip = useMarkTip();
  const rowH = 28, padB = 22, valueW = 56;
  const vals = rows.flatMap((r) => [r.a, r.b]);
  const ticks = niceTicks(Math.floor(Math.min(...vals) / 20000) * 20000, Math.ceil(Math.max(...vals) / 20000) * 20000, 4);
  const x = lin(ticks[0]!, ticks[ticks.length - 1]!, labelWidth, w - valueW);
  const h = rows.length * rowH + padB;
  return (
    <div ref={ref}>
      {w > 0 && (
        <svg width={w} height={h}>
          <g className="axis">
            {ticks.map((t) => (
              <g key={t}>
                <line className="grid-line" x1={x(t)} x2={x(t)} y1={0} y2={h - padB} />
                <text x={x(t)} y={h - 6} textAnchor="middle">{fmt(t)}</text>
              </g>
            ))}
          </g>
          {rows.map((r, i) => {
            const cy = i * rowH + rowH / 2;
            const d = r.b - r.a;
            return (
              <g key={r.key} className="row" {...tip(r.label, r.tip)}>
                <rect className="hit" x={0} y={i * rowH} width={w} height={rowH} />
                <text className="lbl" x={0} y={cy} dominantBaseline="central">{r.label}</text>
                <line x1={x(r.a)} x2={x(r.b)} y1={cy} y2={cy} stroke="var(--axis)" strokeWidth={2} />
                <circle cx={x(r.a)} cy={cy} r={5} fill={colorA} stroke="var(--surface)" strokeWidth={2} />
                <circle cx={x(r.b)} cy={cy} r={5} fill={colorB} stroke="var(--surface)" strokeWidth={2} />
                <text className="lbl-2" x={w - valueW + 10} y={cy} dominantBaseline="central">{d >= 0 ? "+" : "−"}{fmt(Math.abs(d))}</text>
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- tall segmented bar (one whole, split into parts)
export function SegmentedBar({ parts }: { parts: { key: string; label: string; n: number; color: string; ink?: string }[] }) {
  const tip = useMarkTip();
  const total = parts.reduce((a, p) => a + p.n, 0) || 1;
  return (
    <>
      <div className="segbar" role="img" aria-label={parts.map((p) => `${p.label} ${Math.round((p.n / total) * 100)}%`).join(", ")}>
        {parts.filter((p) => p.n > 0).map((p) => {
          const share = p.n / total;
          return (
            <div key={p.key} style={{ flex: `${share} 1 0`, background: p.color, color: p.ink ?? "#fff" }}
              {...tip(p.label, [{ label: "Postings", value: String(p.n) }, { label: "Share", value: `${Math.round(share * 100)}%` }])}>
              {share >= 0.08 ? `${Math.round(share * 100)}%` : ""}
            </div>
          );
        })}
      </div>
      <ul className="legend">
        {parts.map((p) => <li key={p.key}><i className="key-rect" style={{ background: p.color }} />{p.label}</li>)}
      </ul>
    </>
  );
}
