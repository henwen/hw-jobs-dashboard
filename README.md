# hw-jobs-dashboard

Collects design engineer / UX engineer (and adjacent) job postings into a Supabase Postgres database, then answers: which skills are in demand, what it pays, where, at what seniority, and how often equity is offered.

**Project rule:** analysis only uses postings that were **listed at some point in the last 6 months** (`last_seen_at`). A role opened 8 months ago that's still open counts; one that closed 7 months ago doesn't. Older rows are kept for history, flagged `is_dated` in `v_postings`, and excluded from every aggregate view. Change the window with `update app_settings set value = '9' where key = 'analysis_window_months';`.

## How it works

```
designengineer.io ──(1 request per poll)──► parse listings ──► postings / sightings / compensation / locations
                                                   │
                     employer's ATS (Ashby, Greenhouse, Lever API; else JSON-LD / page text)
                                                   ▼
                                    full description ──► Claude extraction ──► posting_skills, seniority, signals
```

1. **Ingest** (`npm run ingest`): fetch designengineer.io once, read the listing data embedded in the page (exact post date, salary, equity, company domain), upsert. Listings that disappear are marked closed; relisted ones reopen.
2. **Enrich**: for new postings, fetch the full job from the employer's ATS. Ashby's public posting API returns description + structured comp; Greenhouse/Lever public APIs likewise; everything else via schema.org `JobPosting` JSON-LD or readable page text. Raw bodies go in `raw_fetches` so nothing has to be re-fetched to re-parse.
3. **Extract** (`npm run extract`): Claude reads each description (last 6 months only) and returns structured JSON: skills (required / preferred / mentioned, with an evidence quote), seniority, years of experience, focus area, design-system work, portfolio requirement, B2B/B2C. Skills are mapped to the `skills` taxonomy via aliases; anything unmapped lands in `unmapped_skills` for review. Skipped if `ANTHROPIC_API_KEY` isn't set.
4. **Company boards** (`npm run ingest:companies`): ~70 companies known for design engineering (Vercel, Linear, Figma, Stripe, Notion, OpenAI, Airbnb, ...) polled directly through their public Ashby / Greenhouse / Lever job-board APIs, filtered to design engineer, UX engineer, design technologist, creative developer, prototyper and front-end titles. Edit the list in `src/sources/company-boards.ts`. The same job seen on several sources is stored once.
5. **Job APIs** (`npm run ingest:apis`), all official public APIs:
   - **Hacker News "Who is hiring?"** via the Algolia HN API: monthly threads for the last 6 months; each top-level comment naming an in-scope role becomes a posting (current month's thread = live, older = history).
   - **Himalayas** (`HIMALAYAS_API_KEY` optional secret raises rate limits) and **Jobicy**: remote jobs searched by role keywords, with structured salary. Their terms ask for source credit and no redistribution to other job boards; we keep their links as the source and the data stays private.
6. **Backfill** (`npm run backfill:wayback`): rebuild delisted postings from Internet Archive snapshots of the board (last 6 months by default, `BACKFILL_MONTHS` to change).
7. **Weekly signals** (`npm run signals`, Mondays 05:41 UTC in `.github/workflows/weekly-signals.yml`): what changed in the last 7 days against the 6-month window (new and closed postings, remote and open-to-Spain counts, pay, AI and design-system share, skill shifts, new senior+ roles). Written to `signals/latest.md`, `latest.json` and `weeks/<date>.md` on the `signals` branch, where the weekly research digest reads it.

Precedence for pay: ATS data beats LLM-extracted beats board card. Precedence for post date: the earliest known.

## Scraping etiquette

designengineer.io (checked 2026-12-01) has no robots.txt and no terms page. It's a paid board, so we poll at most every 6 hours with one page request, send an honest User-Agent, space requests per host, cache raw responses, never store submitter/billing fields, and keep the data private. Full descriptions come from employers' own public ATS endpoints. Y Combinator's terms (checked 2026-12-01) prohibit scraping, so we never fetch ycombinator.com; YC jobs linked from designengineer.io are looked up on the company's own Ashby board instead. Do not add LinkedIn/Indeed (their terms prohibit scraping); check robots.txt and terms before adding any new source.

## Setup

1. **Secrets** (GitHub repo → Settings → Secrets and variables → Actions):
   - `DATABASE_URL`: Supabase → Project Settings → Database → Connection string → **Session pooler** URI (with your DB password).
   - `ANTHROPIC_API_KEY` (optional): enables skill extraction.
   - Variable `EXTRACT_MODEL` (optional): e.g. `claude-haiku-5-5` for cheaper extraction.
2. **Create tables**: Actions → *Poll job boards* → Run workflow → `migrate`.
3. **First poll**: run it again with `poll`. Then `backfill-wayback` once.
4. **Schedule**: polling runs every 6 hours (`schedule:` in `.github/workflows/poll.yml`; comment it out to pause).

Locally: `cp .env.example .env`, fill it in, then `node --env-file=.env --import tsx src/pipeline/migrate.ts` (or export the vars and use the npm scripts).

## Querying

Supabase SQL editor, any Postgres client, or the REST API with the service key. All tables have RLS on with no policies, so the public anon key can read nothing.

| View | What it answers |
|---|---|
| `v_postings` | One flat row per posting: company, title, family, seniority, pay (annual USD), equity, locations, required skills, `is_dated` |
| `v_skill_demand` | % of postings mentioning / requiring each skill, per role family |
| `v_skill_demand_monthly` | the same by month (trends) |
| `v_skill_pairs` | skills that appear together |
| `v_comp_by_seniority` | p25 / median / p75 salary midpoint by seniority |
| `v_comp_by_metro` | median pay by metro (or Remote) |
| `v_comp_by_skill` | median pay of postings requiring a skill vs. not |
| `v_equity` | share offering equity and typical % by seniority and company stage |
| `v_locations` | remote / hybrid / onsite mix and top places |
| `v_volume_weekly` | new postings per week and days open |

```sql
-- Top required skills for design engineers (last 6 months)
select skill, pct_required, pct_of_postings from v_skill_demand
where role_family = 'design_engineer' order by pct_required desc limit 25;

-- Senior+ remote roles with equity
select company, title, salary_min_usd_annual, salary_max_usd_annual, equity_text
from v_postings where not is_dated and remote_ok and has_equity
  and seniority in ('senior','staff','principal','lead','founding');
```

## Schema

`sources`, `scrape_runs`, `companies`, `postings` (one per real job, deduped by ATS job id or normalized URL), `posting_sightings` (which board listed it, raw card), `compensation`, `posting_locations`, `skills`, `posting_skills`, `unmapped_skills`, `raw_fetches`, `posting_snapshots`, `app_settings`. See `supabase/migrations/`.

## Adding a source

Write `src/sources/<name>.ts` that returns `BoardPost[]`, add a row to `sources`, and call it from a pipeline script like `ingest.ts`. The schema doesn't change.

## Development

`npm test` runs parser unit tests and an end-to-end pipeline test against an in-memory Postgres (PGlite) with the real migrations. No network is used.

## Dashboard

A static dashboard lives in `web/` (Vite + React, hand-built SVG charts) and is published to GitHub Pages at
https://henwen.github.io/hw-jobs-dashboard/.

- `npm run export` writes `web/public/data/snapshot.json`: every posting listed in the last 6 months (the project rule), with pay,
  locations and skills. No descriptions or raw listings are exported, and Supabase stays private (RLS on, no public key).
- `.github/workflows/pages.yml` exports, builds and deploys after every "Poll job boards" run, on pushes to `web/`, or by hand.
- Local development: put a snapshot in `web/public/data/` (run `npm run export` with `DATABASE_URL`, or dispatch the Deploy
  dashboard workflow with "print snapshot" ticked), then `cd web && npm install && npm run dev`.
- Filters are kept in the URL hash, so a filtered view can be shared (e.g. `#level=senior&where=remote`).

## LinkedIn alert emails

LinkedIn's terms don't allow scraping, so the dashboard never fetches linkedin.com. Instead, a Google Apps Script in the
owner's Gmail (`tools/gmail-linkedin-alerts.gs`) sends the job-alert emails LinkedIn already sends to a private intake
function in Supabase (`intake_linkedin_alert`, guarded by a secret). Each poll parses them (`npm run ingest:alerts`),
matches jobs to postings already found on company boards, and adds the rest with source `linkedin-alerts`. Only job facts
(company, title) appear in the Actions log; email bodies stay in the private `inbound_alert_emails` table.

Setup (about 5 minutes):
1. In the Supabase SQL editor run `select value from app_secrets where key = 'alert_intake_secret';` and copy the value.
2. Go to https://script.google.com, create a project, and paste in `tools/gmail-linkedin-alerts.gs`.
3. Project Settings -> Script properties: add `SUPABASE_URL` (https://<project-ref>.supabase.co), `SUPABASE_ANON_KEY`
   (Supabase -> Project Settings -> API keys -> anon / publishable) and `INTAKE_SECRET` (step 1).
4. Run `sendLinkedInAlerts` once and approve the Gmail permission, then run `installTrigger` (every 2 hours).
