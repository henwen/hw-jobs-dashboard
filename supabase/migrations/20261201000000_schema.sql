-- Job market analyzer: core schema.
-- One row per real job in `postings`; everything else hangs off it.
-- RLS is enabled on every table with no policies, so only the service role
-- (the scraper) and the database owner (you, via SQL editor / psql) can read or write.

create extension if not exists pg_trgm;

-- ---------------------------------------------------------------- enums
create type source_kind      as enum ('board', 'ats', 'aggregator', 'archive');
create type ats_kind         as enum ('ashby', 'greenhouse', 'lever', 'workable', 'yc', 'company_site', 'other');
create type role_family      as enum ('design_engineer', 'ux_engineer', 'design_technologist', 'creative_developer',
                                      'frontend_engineer', 'product_designer', 'prototyper', 'other');
create type seniority_level  as enum ('intern', 'junior', 'mid', 'senior', 'staff', 'principal', 'lead',
                                      'founding', 'manager', 'director', 'unknown');
create type employment_kind  as enum ('full_time', 'part_time', 'contract', 'internship', 'unknown');
create type workplace_kind   as enum ('onsite', 'hybrid', 'remote', 'unknown');
create type requirement_kind as enum ('required', 'preferred', 'mentioned');
create type skill_category   as enum ('language', 'framework', 'styling', 'animation_3d', 'design_tool', 'mobile',
                                      'platform_infra', 'testing', 'practice', 'ai', 'soft_skill', 'domain');
create type comp_source      as enum ('board', 'ats', 'description', 'llm');
create type run_status       as enum ('running', 'ok', 'partial', 'failed');

-- ---------------------------------------------------------------- sources & runs
create table sources (
  id              smallint generated always as identity primary key,
  slug            text not null unique,            -- e.g. 'designengineer.io'
  name            text not null,
  base_url        text not null,
  kind            source_kind not null,
  robots_status   text,                            -- e.g. '404 (no rules)', 'allows /', 'disallows /jobs'
  terms_notes     text,
  poll_enabled    boolean not null default true,
  last_checked_at timestamptz,
  created_at      timestamptz not null default now()
);

create table scrape_runs (
  id               bigint generated always as identity primary key,
  source_id        smallint not null references sources(id),
  started_at       timestamptz not null default now(),
  finished_at      timestamptz,
  status           run_status not null default 'running',
  listings_seen    int not null default 0,
  listings_new     int not null default 0,
  listings_updated int not null default 0,
  listings_closed  int not null default 0,
  error            text,
  git_sha          text
);
create index on scrape_runs (source_id, started_at desc);

-- ---------------------------------------------------------------- companies
create table companies (
  id              bigint generated always as identity primary key,
  name            text not null,
  domain          text unique,                     -- canonical key when known
  logo_url        text,
  hq_location     text,
  stage           text,                            -- seed, series_a, ..., public, bootstrapped
  size_band       text,                            -- 1-10, 11-50, ...
  industry        text,
  business_model  text check (business_model in ('b2b', 'b2c', 'both', 'unknown')),
  yc_batch        text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create unique index companies_name_nodomain_uq on companies (lower(name)) where domain is null;

-- ---------------------------------------------------------------- postings
create table postings (
  id                    bigint generated always as identity primary key,
  company_id            bigint not null references companies(id),
  -- identity / dedupe
  dedupe_key            text not null unique,      -- ats:ashby:<job id> | url:<normalized url> | co:<company>:<title>
  ats                   ats_kind not null default 'other',
  ats_org               text,                      -- e.g. ashby board name 'hotplate'
  ats_job_id            text,
  apply_url             text not null,
  -- role
  title_raw             text not null,
  title_normalized      text,
  role_family           role_family not null default 'other',
  seniority             seniority_level not null default 'unknown',
  employment_type       employment_kind not null default 'unknown',
  department            text,
  years_experience_min  smallint,
  years_experience_max  smallint,
  -- content
  description_text      text,
  description_html      text,
  description_hash      text,
  description_fetched_at timestamptz,
  -- signals (filled by extraction)
  portfolio_required    boolean,
  design_system_work    boolean,
  focus_area            text check (focus_area in ('product_ui', 'marketing_site', 'design_system', 'prototyping', 'mixed', 'unknown')),
  ai_product            boolean,
  b2b_or_b2c            text check (b2b_or_b2c in ('b2b', 'b2c', 'both', 'unknown')),
  extraction_model      text,
  extracted_at          timestamptz,
  extraction_version    smallint,
  -- lifecycle
  posted_at             timestamptz,               -- best known original post date
  first_seen_at         timestamptz not null default now(),
  last_seen_at          timestamptz not null default now(),
  closed_at             timestamptz,
  is_active             boolean not null default true,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
create index on postings (company_id);
create index on postings (role_family, seniority);
create index on postings (posted_at desc);
create index on postings (is_active) where is_active;
create index postings_title_trgm on postings using gin (title_raw gin_trgm_ops);

-- Where (and when) each posting was seen. A job cross-posted to several boards has several rows.
create table posting_sightings (
  posting_id       bigint not null references postings(id) on delete cascade,
  source_id        smallint not null references sources(id),
  source_listing_id text not null,                 -- board's own id, e.g. designengineer.io post id
  source_url       text,
  listing_raw      jsonb not null,                 -- the card / API row exactly as scraped (PII fields stripped)
  first_seen_at    timestamptz not null default now(),
  last_seen_at     timestamptz not null default now(),
  primary key (source_id, source_listing_id)
);
create index on posting_sightings (posting_id);

-- ---------------------------------------------------------------- compensation (1 row per posting)
create table compensation (
  posting_id              bigint primary key references postings(id) on delete cascade,
  salary_min              numeric,
  salary_max              numeric,
  currency                char(3),
  period                  text check (period in ('year', 'month', 'hour', 'unknown')),
  salary_min_usd_annual   numeric,
  salary_max_usd_annual   numeric,
  salary_mid_usd_annual   numeric generated always as ((coalesce(salary_min_usd_annual, salary_max_usd_annual) + coalesce(salary_max_usd_annual, salary_min_usd_annual)) / 2) stored,
  has_equity              boolean,
  equity_min_pct          numeric,
  equity_max_pct          numeric,
  equity_text             text,
  comp_text               text,                    -- the human-readable summary as found
  source                  comp_source not null,
  updated_at              timestamptz not null default now()
);

-- ---------------------------------------------------------------- locations (n per posting)
create table posting_locations (
  id             bigint generated always as identity primary key,
  posting_id     bigint not null references postings(id) on delete cascade,
  raw            text not null,                    -- 'SF', 'Remote (US, CAN)'
  city           text,
  region         text,
  country        text,                             -- ISO-3166 alpha-2 when known
  metro          text,                             -- 'SF Bay Area', 'NYC', 'London'
  workplace_type workplace_kind not null default 'unknown',
  remote_scope   text,                             -- 'US', 'US+CA', 'Europe', 'Global'
  unique (posting_id, raw)
);
create index on posting_locations (metro);
create index on posting_locations (workplace_type);

-- ---------------------------------------------------------------- skills taxonomy
create table skills (
  id        int generated always as identity primary key,
  slug      text not null unique,                  -- 'react', 'framer-motion'
  name      text not null,
  category  skill_category not null,
  aliases   text[] not null default '{}'           -- lowercase alternate spellings
);
create index skills_aliases_gin on skills using gin (aliases);

create table posting_skills (
  posting_id  bigint not null references postings(id) on delete cascade,
  skill_id    int not null references skills(id),
  requirement requirement_kind not null,
  evidence    text,                                -- sentence it came from
  primary key (posting_id, skill_id)
);
create index on posting_skills (skill_id);

-- Skill strings the extractor found that aren't in the taxonomy yet (review and promote).
create table unmapped_skills (
  term        text primary key,
  occurrences int not null default 1,
  first_seen  timestamptz not null default now(),
  last_seen   timestamptz not null default now()
);

-- ---------------------------------------------------------------- raw fetches & history
-- Raw HTTP bodies so we can re-parse / re-extract without re-fetching.
create table raw_fetches (
  id           bigint generated always as identity primary key,
  url          text not null,
  fetched_at   timestamptz not null default now(),
  status       smallint,
  content_type text,
  body_sha256  text not null,
  body         text not null
);
create index on raw_fetches (url, fetched_at desc);
create unique index raw_fetches_dedupe on raw_fetches (url, body_sha256);

create table posting_snapshots (
  posting_id    bigint not null references postings(id) on delete cascade,
  captured_at   timestamptz not null default now(),
  content_hash  text not null,
  title_raw     text,
  comp_text     text,
  primary key (posting_id, content_hash)
);

-- ---------------------------------------------------------------- housekeeping
create or replace function touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
create trigger postings_touch  before update on postings     for each row execute function touch_updated_at();
create trigger companies_touch before update on companies    for each row execute function touch_updated_at();
create trigger comp_touch      before update on compensation for each row execute function touch_updated_at();

do $$
declare t text;
begin
  foreach t in array array['sources','scrape_runs','companies','postings','posting_sightings','compensation',
                           'posting_locations','skills','posting_skills','unmapped_skills','raw_fetches','posting_snapshots']
  loop execute format('alter table %I enable row level security', t); end loop;
end $$;

insert into sources (slug, name, base_url, kind, robots_status, terms_notes) values
  ('designengineer.io', 'Design Engineer IO', 'https://designengineer.io', 'board',
   '404 (no robots.txt) as of 2026-12-01', 'No terms or privacy page as of 2026-12-01. Paid board: poll gently, keep data private.'),
  ('wayback', 'Internet Archive Wayback Machine', 'https://web.archive.org', 'archive', null,
   'Used only for backfilling designengineer.io snapshots.');
