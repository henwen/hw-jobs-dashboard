-- HN companies repost the same role every month. Merge those into one posting keyed by company + title
-- (same rule as hnKey() in src/sources/hn.ts), keeping the earliest first-seen and latest last-seen.
create temp table hn_map on commit drop as
select p.id, p.first_seen_at, p.last_seen_at, p.posted_at, p.is_active,
       'hn:' || regexp_replace(lower(c.name), '[^a-z0-9]+', '-', 'g') || ':' || regexp_replace(lower(p.title_raw), '[^a-z0-9]+', '-', 'g') as k
from postings p
join companies c on c.id = p.company_id
where exists (select 1 from posting_sightings s join sources src on src.id = s.source_id
              where s.posting_id = p.id and src.slug = 'hn-whoishiring');

create temp table hn_keep on commit drop as
select k,
       -- keep the newest posting (latest description), fold the dates of the others into it
       (array_agg(id order by last_seen_at desc, id desc))[1] as keep_id,
       min(first_seen_at) as first_seen_at, max(last_seen_at) as last_seen_at,
       min(posted_at) as posted_at, bool_or(is_active) as is_active
from hn_map group by k;

delete from postings p using hn_map m, hn_keep k
where p.id = m.id and m.k = k.k and p.id <> k.keep_id;

update postings p set dedupe_key = k.k, first_seen_at = k.first_seen_at, last_seen_at = k.last_seen_at,
                      posted_at = k.posted_at, is_active = k.is_active,
                      closed_at = case when k.is_active then null else p.closed_at end
from hn_keep k where p.id = k.keep_id;

update posting_sightings s set source_listing_id = k.k
from hn_keep k, sources src
where s.posting_id = k.keep_id and s.source_id = src.id and src.slug = 'hn-whoishiring';
