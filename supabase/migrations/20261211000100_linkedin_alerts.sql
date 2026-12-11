-- LinkedIn job-alert emails, sent from Wes's Gmail by a Google Apps Script (tools/gmail-linkedin-alerts.gs).
-- We never fetch linkedin.com: only the alert emails LinkedIn already sends to Wes are read.
insert into sources (slug, name, base_url, kind, robots_status, terms_notes) values
  ('linkedin-alerts', 'LinkedIn job alert emails (Wes''s own alerts)', 'https://www.linkedin.com/jobs', 'aggregator',
   'Not fetched: emails only', 'Parsed from alert emails in the owner''s inbox; linkedin.com is never fetched or scraped.')
on conflict (slug) do nothing;

-- Private: raw alert emails. RLS on with no policies, so only the pipeline (table owner) and the intake function can touch it.
create table inbound_alert_emails (
  message_id   text primary key,
  received_at  timestamptz not null,
  subject      text,
  body         text not null,
  inserted_at  timestamptz not null default now(),
  processed_at timestamptz,
  jobs_found   int,
  error        text
);
alter table inbound_alert_emails enable row level security;

create table app_secrets (key text primary key, value text not null);
alter table app_secrets enable row level security;
-- Random shared secret for the Gmail script. Read it once in the Supabase SQL editor:
--   select value from app_secrets where key = 'alert_intake_secret';
insert into app_secrets values ('alert_intake_secret', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (key) do nothing;

-- The one door the Gmail script may use (via the public/anon API key): store one email if the secret matches.
create or replace function intake_linkedin_alert(secret text, message_id text, received_at timestamptz, subject text, body text)
returns text language plpgsql security definer set search_path = public as $$
begin
  if secret is null or secret is distinct from (select value from app_secrets where key = 'alert_intake_secret') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if length(body) > 500000 then raise exception 'body too large'; end if;
  insert into inbound_alert_emails (message_id, received_at, subject, body)
  values (intake_linkedin_alert.message_id, intake_linkedin_alert.received_at, left(intake_linkedin_alert.subject, 500), intake_linkedin_alert.body)
  on conflict on constraint inbound_alert_emails_pkey do nothing;
  return 'ok';
end $$;

revoke all on function intake_linkedin_alert(text, text, timestamptz, text, text) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on function intake_linkedin_alert(text, text, timestamptz, text, text) from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'grant execute on function intake_linkedin_alert(text, text, timestamptz, text, text) to anon';
  end if;
end $$;
