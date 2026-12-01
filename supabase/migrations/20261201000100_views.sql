-- Analysis views. security_invoker so they respect RLS (anon/public keys see nothing).
--
-- PROJECT RULE (Wes, 2026-12-01): trend analysis only uses postings from the last 6 months.
-- Older rows are kept (history) but flagged is_dated and excluded from every aggregate view.
-- Change the window with: update app_settings set value = '9' where key = 'analysis_window_months';

create table app_settings (key text primary key, value text not null);
alter table app_settings enable row level security;
insert into app_settings values ('analysis_window_months', '6');

create or replace function analysis_window_start() returns timestamptz language sql stable as $$
  select now() - make_interval(months => coalesce((select value::int from app_settings where key = 'analysis_window_months'), 6))
$$;

-- Postings inside the analysis window. Every aggregate view reads from this.
create view v_recent_postings with (security_invoker = true) as
select * from postings where coalesce(posted_at, first_seen_at) >= analysis_window_start();

-- One flat row per posting: the easiest thing to query or export.
create view v_postings with (security_invoker = true) as
select p.id, c.name as company, c.domain, p.title_raw as title, p.role_family, p.seniority,
       p.employment_type, p.ats, p.apply_url, p.posted_at, p.first_seen_at, p.last_seen_at,
       p.closed_at, p.is_active,
       coalesce(p.posted_at, p.first_seen_at) < analysis_window_start() as is_dated,
       date_trunc('month', coalesce(p.posted_at, p.first_seen_at))::date as posted_month,
       comp.salary_min_usd_annual, comp.salary_max_usd_annual, comp.salary_mid_usd_annual,
       comp.has_equity, comp.equity_min_pct, comp.equity_max_pct, comp.equity_text,
       (select string_agg(l.raw, ' / ') from posting_locations l where l.posting_id = p.id) as locations,
       exists (select 1 from posting_locations l where l.posting_id = p.id and l.workplace_type = 'remote') as remote_ok,
       p.years_experience_min, p.focus_area, p.design_system_work, p.portfolio_required, p.ai_product, p.b2b_or_b2c,
       (select array_agg(s.slug order by s.slug) from posting_skills ps join skills s on s.id = ps.skill_id
         where ps.posting_id = p.id and ps.requirement = 'required') as required_skills,
       (select array_agg(s.slug order by s.slug) from posting_skills ps join skills s on s.id = ps.skill_id
         where ps.posting_id = p.id and ps.requirement <> 'required') as other_skills
from postings p
join companies c on c.id = p.company_id
left join compensation comp on comp.posting_id = p.id;

-- Share of postings that mention each skill (only postings that have been extracted count).
create view v_skill_demand with (security_invoker = true) as
with base as (
  select id, role_family from v_recent_postings where extracted_at is not null
), totals as (
  select role_family, count(*) as n from base group by role_family
)
select s.slug as skill, s.name, s.category, b.role_family,
       count(*) as postings,
       count(*) filter (where ps.requirement = 'required') as required_in,
       count(*) filter (where ps.requirement = 'preferred') as preferred_in,
       round(100.0 * count(*) / t.n, 1) as pct_of_postings,
       round(100.0 * count(*) filter (where ps.requirement = 'required') / t.n, 1) as pct_required
from posting_skills ps
join base b on b.id = ps.posting_id
join skills s on s.id = ps.skill_id
join totals t on t.role_family = b.role_family
group by s.slug, s.name, s.category, b.role_family, t.n;

-- Same, by month, to see trends.
create view v_skill_demand_monthly with (security_invoker = true) as
with base as (
  select id, role_family, date_trunc('month', coalesce(posted_at, first_seen_at))::date as month
  from v_recent_postings where extracted_at is not null
), totals as (
  select role_family, month, count(*) as n from base group by 1, 2
)
select b.month, b.role_family, s.slug as skill, count(*) as postings,
       round(100.0 * count(*) / t.n, 1) as pct_of_postings
from posting_skills ps
join base b on b.id = ps.posting_id
join skills s on s.id = ps.skill_id
join totals t on t.role_family = b.role_family and t.month = b.month
group by 1, 2, 3, t.n;

-- Skills that appear together.
create view v_skill_pairs with (security_invoker = true) as
select a.slug as skill_a, b.slug as skill_b, count(*) as postings
from posting_skills pa
join v_recent_postings rp on rp.id = pa.posting_id
join posting_skills pb on pb.posting_id = pa.posting_id and pb.skill_id > pa.skill_id
join skills a on a.id = pa.skill_id
join skills b on b.id = pb.skill_id
group by 1, 2;

-- Pay by seniority and workplace type (annual USD, salary midpoint).
create view v_comp_by_seniority with (security_invoker = true) as
select p.role_family, p.seniority,
       count(*) as postings_with_salary,
       percentile_cont(0.25) within group (order by c.salary_mid_usd_annual) as p25,
       percentile_cont(0.50) within group (order by c.salary_mid_usd_annual) as median,
       percentile_cont(0.75) within group (order by c.salary_mid_usd_annual) as p75,
       min(c.salary_min_usd_annual) as lowest_min, max(c.salary_max_usd_annual) as highest_max
from v_recent_postings p join compensation c on c.posting_id = p.id
where c.salary_mid_usd_annual is not null
group by 1, 2;

create view v_comp_by_metro with (security_invoker = true) as
select coalesce(l.metro, initcap(l.workplace_type::text)) as metro, count(distinct p.id) as postings,
       percentile_cont(0.5) within group (order by c.salary_mid_usd_annual) as median_mid
from v_recent_postings p
join compensation c on c.posting_id = p.id
join posting_locations l on l.posting_id = p.id
where c.salary_mid_usd_annual is not null
group by 1;

-- Salary premium: median midpoint of postings that require a skill vs. those that don't.
create view v_comp_by_skill with (security_invoker = true) as
with comp as (
  select p.id, p.role_family, c.salary_mid_usd_annual as mid
  from v_recent_postings p join compensation c on c.posting_id = p.id
  where c.salary_mid_usd_annual is not null and p.extracted_at is not null
)
select s.slug as skill, comp.role_family,
       count(*) filter (where ps.posting_id is not null) as n_with,
       percentile_cont(0.5) within group (order by comp.mid) filter (where ps.posting_id is not null) as median_with,
       percentile_cont(0.5) within group (order by comp.mid) filter (where ps.posting_id is null) as median_without
from skills s
cross join comp
left join posting_skills ps on ps.posting_id = comp.id and ps.skill_id = s.id
group by 1, 2
having count(*) filter (where ps.posting_id is not null) >= 3;

create view v_equity with (security_invoker = true) as
select p.role_family, p.seniority, coalesce(co.stage, 'unknown') as company_stage,
       count(*) as postings,
       count(*) filter (where c.has_equity) as with_equity,
       round(100.0 * count(*) filter (where c.has_equity) / nullif(count(*), 0), 1) as pct_with_equity,
       percentile_cont(0.5) within group (order by (coalesce(c.equity_min_pct, c.equity_max_pct) + coalesce(c.equity_max_pct, c.equity_min_pct)) / 2)
         filter (where c.equity_min_pct is not null or c.equity_max_pct is not null) as median_equity_pct
from v_recent_postings p
join companies co on co.id = p.company_id
left join compensation c on c.posting_id = p.id
group by 1, 2, 3;

create view v_locations with (security_invoker = true) as
select l.workplace_type, coalesce(l.metro, l.remote_scope, l.raw) as place, count(distinct l.posting_id) as postings
from posting_locations l
join v_recent_postings rp on rp.id = l.posting_id
group by 1, 2;

create view v_volume_weekly with (security_invoker = true) as
select date_trunc('week', coalesce(posted_at, first_seen_at))::date as week, role_family,
       count(*) as new_postings,
       round(avg(extract(epoch from (coalesce(closed_at, now()) - coalesce(posted_at, first_seen_at))) / 86400) filter (where closed_at is not null), 1) as avg_days_open_closed
from v_recent_postings
group by 1, 2;
