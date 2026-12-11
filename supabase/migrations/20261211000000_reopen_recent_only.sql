-- Himalayas only returns recent jobs, so the pipeline used to close a posting as soon as it dropped out of
-- Himalayas' results, even though the job was still open (e.g. Zillow, Leidos). Reopen postings that were
-- closed while known only from recent-only sources and seen within the last 30 days; closeStale() now handles them.
update postings p set is_active = true, closed_at = null, updated_at = now()
where not p.is_active
  and p.closed_at is not null
  and not exists (select 1 from posting_sightings s join sources so on so.id = s.source_id
                  where s.posting_id = p.id and so.slug not in ('himalayas', 'jobicy'))
  and exists (select 1 from posting_sightings s where s.posting_id = p.id and s.last_seen_at >= now() - interval '30 days');
