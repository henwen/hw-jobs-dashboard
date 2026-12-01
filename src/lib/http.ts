import { createHash } from "node:crypto";
import type { Db } from "./db.js";

export const USER_AGENT =
  process.env.SCRAPER_USER_AGENT ||
  "job-market-analyzer/0.1 (personal job market research; polite, low-frequency polling)";

const lastHit = new Map<string, number>();
const MIN_GAP_MS = Number(process.env.SCRAPER_MIN_GAP_MS ?? 1500);

export interface FetchResult {
  url: string;
  status: number;
  contentType: string | null;
  body: string;
}

/** Polite fetch: per-host spacing, honest UA, small retry on 429/5xx. */
export async function fetchText(url: string, init: RequestInit = {}, retries = 2): Promise<FetchResult> {
  const host = new URL(url).host;
  const wait = (lastHit.get(host) ?? 0) + MIN_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastHit.set(host, Date.now());

  const res = await fetch(url, {
    ...init,
    headers: { "user-agent": USER_AGENT, accept: "text/html,application/json;q=0.9,*/*;q=0.8", ...init.headers },
    redirect: "follow",
    signal: AbortSignal.timeout(30_000),
  });
  if ((res.status === 429 || res.status >= 500) && retries > 0) {
    const retryAfter = Number(res.headers.get("retry-after")) || 5;
    await sleep(Math.min(retryAfter, 60) * 1000);
    return fetchText(url, init, retries - 1);
  }
  return { url: res.url || url, status: res.status, contentType: res.headers.get("content-type"), body: await res.text() };
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Keep the raw body so we can re-parse later without re-fetching. Deduped on (url, hash). */
export async function storeRaw(db: Db, r: FetchResult): Promise<void> {
  if (process.env.STORE_RAW === "0") return;
  await db.query(
    `insert into raw_fetches (url, status, content_type, body_sha256, body)
     values ($1, $2, $3, $4, $5) on conflict (url, body_sha256) do nothing`,
    [r.url, r.status, r.contentType, sha256(r.body), r.body],
  );
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
