insert into sources (slug, name, base_url, kind, robots_status, terms_notes) values
  ('hn-whoishiring', 'Hacker News "Who is hiring?" (Algolia HN API)', 'https://hn.algolia.com/api', 'aggregator',
   'Official public API', 'Monthly threads; one posting per top-level comment that names an in-scope role.'),
  ('himalayas', 'Himalayas remote jobs API', 'https://himalayas.app/jobs/api', 'aggregator',
   'Official public API (optional free key)', 'Credit Himalayas; do not redistribute to other job boards; drop closed jobs. Refreshes daily.'),
  ('jobicy', 'Jobicy remote jobs API', 'https://jobicy.com/api/jobs', 'aggregator',
   'Official public API', 'Keep Jobicy as source and its job URL; poll at most hourly; feed covers last 7 days.')
on conflict (slug) do nothing;
