/** Deterministic compensation parsing. LLM extraction only fills gaps. */

// Rough FX to USD for normalization. Good enough for medians; update occasionally.
const USD_PER: Record<string, number> = { USD: 1, CAD: 0.72, EUR: 1.08, GBP: 1.27, AUD: 0.66, NOK: 0.093, SEK: 0.095, DKK: 0.145, CHF: 1.13, SGD: 0.75, INR: 0.012, JPY: 0.0067 };
const SYMBOL: Record<string, string> = { $: "USD", "€": "EUR", "£": "GBP", "¥": "JPY" };

export function toUsdAnnual(amount: number | null | undefined, currency = "USD", period = "year"): number | null {
  if (amount == null || !Number.isFinite(amount) || amount <= 0) return null;
  const fx = USD_PER[currency.toUpperCase()];
  if (!fx) return null;
  const mult = period === "hour" ? 2080 : period === "month" ? 12 : 1;
  return Math.round(amount * fx * mult);
}

export interface SalaryRange { min: number | null; max: number | null; currency: string; period: "year" | "month" | "hour" | "unknown" }

/** "$116-162K", "$180K – $220K", "£90,000 - £110,000", "$75/hr" */
export function parseSalaryText(text: string | null | undefined): SalaryRange | null {
  if (!text) return null;
  const t = text.replace(/[–—]/g, "-").replace(/\s+/g, " ");
  const curMatch = t.match(/([$€£¥])|\b(USD|CAD|EUR|GBP|AUD|NOK|SEK|DKK|CHF|SGD|INR|JPY)\b/i);
  const currency = curMatch ? (curMatch[1] ? SYMBOL[curMatch[1]]! : curMatch[2]!.toUpperCase()) : "USD";
  const nums = [...t.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*([kKmM])?/g)]
    .map((m) => ({ n: Number(m[1]!.replace(/,/g, "")), suffix: m[2]?.toLowerCase() }))
    .filter((x) => Number.isFinite(x.n) && x.n > 0);
  if (!nums.length) return null;
  // "$116-162K": a trailing K applies to both ends.
  const sharedSuffix = nums.at(-1)!.suffix;
  const vals = nums.slice(0, 2).map((x) => {
    const s = x.suffix ?? sharedSuffix;
    return s === "k" ? x.n * 1_000 : s === "m" ? x.n * 1_000_000 : x.n;
  });
  const period = /\/\s*h(ou)?r|per hour|hourly/i.test(t) ? "hour" : /\/\s*mo|per month|monthly/i.test(t) ? "month" : "year";
  const [a, b] = vals;
  return { min: a ?? null, max: b ?? a ?? null, currency, period };
}

export interface EquityInfo { has: boolean | null; min: number | null; max: number | null; text: string | null }

/** "1.50%", "0.10% - 0.50%", "0.4% – 0.7%", "Paper equity", "Offers Equity" */
export function parseEquity(text: string | null | undefined): EquityInfo {
  if (!text || !text.trim()) return { has: null, min: null, max: null, text: null };
  const pcts = [...text.matchAll(/(\d+(?:\.\d+)?)\s*%/g)].map((m) => Number(m[1]));
  const negative = /\bno equity\b/i.test(text);
  return {
    has: !negative,
    min: pcts[0] ?? null,
    max: pcts[1] ?? pcts[0] ?? null,
    text: text.trim(),
  };
}
