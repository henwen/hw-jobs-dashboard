-- Digital vs. physical engineering. "Design Engineer" is a common mechanical/manufacturing title in the UK and Europe,
-- and this project only studies digital product roles. Physical postings (and 'unrelated' ones such as AI task-writing gigs) are kept but excluded from every analysis view
-- and from the dashboard.
alter table postings add column work_domain text check (work_domain in ('digital', 'physical', 'unrelated', 'unclear'));
alter table postings add column work_domain_reason text;
create index on postings (work_domain);

-- Titles already known to be hardware.
update postings set work_domain = 'physical', work_domain_reason = 'title', role_family = 'other'
where title_raw ~* '\m(mechanical|electrical|hardware|civil|structural|aerospace|cnc|pcb|analog|asic|silicon|chip|rf|hvac|piping|battery|motor|power generation|manufacturing|mechatronics|optical|thermal|physical design|rtl|fpga|vlsi)\M';

create or replace view v_recent_postings with (security_invoker = true) as
select * from postings
where last_seen_at >= analysis_window_start() and coalesce(work_domain, '') not in ('physical', 'unrelated');
