/**
 * Parse LinkedIn job-alert emails (plain-text body, or text flattened from HTML).
 * Each job block ends with (or contains) a link to linkedin.com/.../jobs/view/<id>; the lines before it are
 * title, "Company · Location" (or company and location on separate lines) and an optional pay line.
 */
export interface AlertJob {
  linkedinJobId: string;
  title: string;
  company: string;
  location: string | null;
  salaryText: string | null;
}

const JOB_URL = /https?:\/\/(?:[a-z]+\.)?linkedin\.com\/(?:comm\/)?jobs\/view\/(?:[^\s/?]*-)?(\d{6,})[^\s)>\]]*/gi;
const PAY = /^(?:[$€£]|USD|EUR|GBP)\s?[\d.,]+\s?[kK]?(?:\s?[-–]\s?(?:[$€£])?\s?[\d.,]+\s?[kK]?)?\s*\/\s*(?:year|yr|hour|hr|month|mo)\b/i;
const NOISE = [
  /^-{3,}$/, /^view job/i, /connections?$/i, /alumn/i, /^actively (recruiting|hiring)/i, /easy apply/i, /^promoted/i,
  /^apply/i, /^see (all|more) jobs/i, /^your job alert/i, /^hi\b/i, /is hiring for/i, /based on your alert/i, /^this is based/i,
  /^new$/i, /^\d+ applicants?/i, /^be an early applicant/i, /response insights/i, /^top job picks/i, /^jobs you may/i,
  /premium/i, /^\d+ (day|week|hour)s? ago$/i, /^(reposted|posted)/i, /^company review/i, /^fast growing/i, /^in your network/i,
];

function cleanLines(text: string): string[] {
  return text.split(/\r?\n/).map((l) => l.replace(/ /g, " ").replace(/\s+/g, " ").trim())
    .filter((l) => l && !NOISE.some((re) => re.test(l)) && !/^https?:\/\//i.test(l));
}

export function parseAlertEmail(body: string): AlertJob[] {
  const jobs = new Map<string, AlertJob>();
  const matches = [...body.matchAll(JOB_URL)];
  let prevEnd = 0;
  for (const m of matches) {
    const id = m[1]!;
    const block = body.slice(prevEnd, m.index);
    prevEnd = m.index! + m[0].length;
    if (jobs.has(id)) continue; // the same job is often linked twice (title + button)
    const lines = cleanLines(block);
    if (!lines.length) continue;
    const job = fromLines(id, lines);
    if (job) jobs.set(id, job);
  }
  return [...jobs.values()];
}

function fromLines(id: string, lines: string[]): AlertJob | null {
  // Prefer the "Company · Location" line closest to the link.
  for (let i = lines.length - 1; i >= 1; i--) {
    const l = lines[i]!;
    if (!l.includes(" · ")) continue;
    const [company, ...rest] = l.split(" · ");
    const after = lines[i + 1];
    return {
      linkedinJobId: id, title: lines[i - 1]!, company: company!.trim(), location: rest.join(" · ").trim() || null,
      salaryText: after && PAY.test(after) ? after : null,
    };
  }
  // Plain text without the middle dot: title, company, location[, pay] as the last lines.
  const tail = [...lines];
  const salaryText = tail.length && PAY.test(tail[tail.length - 1]!) ? tail.pop()! : null;
  if (tail.length < 3) return null;
  const [title, company, location] = tail.slice(-3);
  return { linkedinJobId: id, title: title!, company: company!, location: location ?? null, salaryText };
}

/** "United States (Remote)" -> "Remote (United States)"; "(Hybrid)"/"(On-site)" kept as a workplace hint the parser knows. */
export function normalizeAlertLocation(loc: string | null): string | null {
  if (!loc) return null;
  const m = loc.match(/^(.*?)\s*\((remote|hybrid|on-?site)\)\s*$/i);
  if (!m) return loc;
  const place = m[1]!.trim();
  const kind = m[2]!.toLowerCase();
  if (kind === "remote") return place ? `Remote (${place})` : "Remote";
  if (kind === "hybrid") return `${place} (Hybrid)`;
  return place;
}

export const linkedinJobUrl = (id: string) => `https://www.linkedin.com/jobs/view/${id}/`;
