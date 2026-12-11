import { createPgDb, type Db } from "../lib/db.js";
import { inScope } from "../sources/company-boards.js";
import { linkedinJobUrl, normalizeAlertLocation, parseAlertEmail, type AlertJob } from "../sources/linkedin-alerts.js";
import { finishRun, sourceId, startRun, upsertBoardPost } from "./store.js";

const norm = (s: string) => s.toLowerCase().replace(/\b(inc|llc|ltd|gmbh|corp|corporation|co)\b\.?/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/** An existing in-window posting for the same company and title (found on its own board or another source). */
async function findExisting(db: Db, job: AlertJob): Promise<string | null> {
  const rows = await db.query<{ dedupe_key: string; company: string; title_raw: string }>(
    `select p.dedupe_key, c.name as company, p.title_raw
     from postings p join companies c on c.id = p.company_id
     where p.last_seen_at >= analysis_window_start() and lower(c.name) like $1`, [`%${norm(job.company).split(" ")[0] ?? ""}%`]);
  const want = norm(job.title);
  const hit = rows.find((r) => norm(r.company) === norm(job.company) && norm(r.title_raw) === want);
  return hit?.dedupe_key ?? null;
}

/** Parse alert emails that the Gmail script delivered and turn each in-scope job into a posting sighting. */
export async function ingestAlertEmails(db: Db) {
  const src = await sourceId(db, "linkedin-alerts");
  const run = await startRun(db, src);
  const emails = await db.query<{ message_id: string; received_at: string; body: string }>(
    `select message_id, received_at, body from inbound_alert_emails where processed_at is null order by received_at limit 200`);
  let seen = 0, created = 0, matched = 0, skipped = 0;
  for (const e of emails) {
    try {
      const jobs = parseAlertEmail(e.body);
      for (const job of jobs) {
        if (!inScope(job.title)) { skipped++; continue; }
        seen++;
        const existing = await findExisting(db, job);
        if (existing) matched++;
        const r = await upsertBoardPost(db, src, {
          sourceListingId: job.linkedinJobId, company: job.company, companyDomain: null, title: job.title,
          url: linkedinJobUrl(job.linkedinJobId), location: normalizeAlertLocation(job.location),
          salaryLow: null, salaryHigh: null, salaryText: job.salaryText, equity: null, postedAt: null,
          raw: { linkedinJobId: job.linkedinJobId, title: job.title, company: job.company, location: job.location, salary: job.salaryText },
          dedupeKey: existing ?? `li:${job.linkedinJobId}`,
        }, { seenAt: new Date(e.received_at) });
        if (r.inserted) created++;
      }
      await db.query(`update inbound_alert_emails set processed_at = now(), jobs_found = $2, error = null where message_id = $1`, [e.message_id, jobs.length]);
      // Only job facts go to the (public) Actions log, never email content.
      console.log(`alert email: ${jobs.length} jobs (${jobs.filter((j) => inScope(j.title)).map((j) => `${j.company}: ${j.title}`).join("; ")})`);
    } catch (err) {
      await db.query(`update inbound_alert_emails set error = $2 where message_id = $1`, [e.message_id, (err as Error).message.slice(0, 500)]);
    }
  }
  await finishRun(db, run, { status: "ok", seen, created, updated: seen - created, closed: 0 });
  await db.query(`update sources set last_checked_at = now() where id = $1`, [src]);
  return { emails: emails.length, seen, created, matchedExisting: matched, outOfScope: skipped };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const db = createPgDb();
  ingestAlertEmails(db)
    .then((r) => console.log(`linkedin alerts: ${JSON.stringify(r)}`))
    .catch((e) => { console.error(e); process.exitCode = 1; })
    .finally(() => db.close());
}
