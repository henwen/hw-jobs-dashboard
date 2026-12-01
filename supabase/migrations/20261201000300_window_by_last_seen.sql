-- Refine the 6-month rule: a posting counts as current if it was still listed at any point in the window
-- (last_seen_at), not only if it was first posted in the window. A role opened 8 months ago and still open
-- today is current demand; a role that closed 7 months ago is dated.

create or replace view v_recent_postings with (security_invoker = true) as
select * from postings where last_seen_at >= analysis_window_start();

create or replace view v_postings with (security_invoker = true) as
select p.id, c.name as company, c.domain, p.title_raw as title, p.role_family, p.seniority,
       p.employment_type, p.ats, p.apply_url, p.posted_at, p.first_seen_at, p.last_seen_at,
       p.closed_at, p.is_active,
       p.last_seen_at < analysis_window_start() as is_dated,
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
