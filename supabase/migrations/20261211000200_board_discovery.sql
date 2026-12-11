-- Company job boards found automatically (step 3) and Workday career sites (step 4).
alter type ats_kind add value if not exists 'workday';

create table company_boards (
  id              bigint generated always as identity primary key,
  name            text not null,
  domain          text,
  ats             text not null check (ats in ('ashby', 'greenhouse', 'lever', 'workday')),
  org             text not null,            -- Ashby/Greenhouse/Lever slug, or Workday tenant
  workday_host    text,                     -- e.g. zillow.wd5.myworkdayjobs.com
  workday_site    text,                     -- e.g. Zillow_Group_External
  discovered_from text not null,            -- 'apply_url' | 'slug_probe' | 'careers_page' | 'seed'
  enabled         boolean not null default true,
  created_at      timestamptz not null default now(),
  unique (ats, org)
);
alter table company_boards enable row level security;

-- One row per company we tried, so a company is re-probed at most every 30 days.
create table board_discovery (
  company_key text primary key,             -- lower(name)
  name        text not null,
  domain      text,
  checked_at  timestamptz not null default now(),
  result      text not null                 -- 'found:<ats>:<org>' | 'none' | 'agency' | 'error:<msg>'
);
alter table board_discovery enable row level security;

alter table companies add column if not exists is_agency boolean not null default false;

-- The source name shows on the public dashboard's footer.
update sources set name = 'LinkedIn job alert emails' where slug = 'linkedin-alerts';
