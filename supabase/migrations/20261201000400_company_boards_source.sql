insert into sources (slug, name, base_url, kind, robots_status, terms_notes) values
  ('company-ats-boards', 'Company ATS job boards (Ashby / Greenhouse / Lever public APIs)', 'https://api.ashbyhq.com', 'ats',
   'Public, documented job-board APIs intended for embedding listings', 'List in src/sources/company-boards.ts')
on conflict (slug) do nothing;

-- Y Combinator's terms prohibit scraping; we never fetch ycombinator.com pages.
insert into sources (slug, name, base_url, kind, poll_enabled, robots_status, terms_notes) values
  ('ycombinator', 'Y Combinator jobs', 'https://www.ycombinator.com/jobs', 'board', false,
   'robots allows /jobs', 'Terms (checked 2026-12-01) prohibit scraping, robots and data mining. Not used.')
on conflict (slug) do nothing;

-- Retry postings that came back without a usable description (YC links now resolve via the company's ATS).
update postings set description_fetched_at = null
where is_active and (description_text is null or length(description_text) <= 200);
