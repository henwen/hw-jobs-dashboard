/**
 * Sends your LinkedIn job-alert emails to the jobs dashboard's private intake in Supabase.
 * Runs in your own Google account (Apps Script). It only reads emails from jobalerts-noreply@linkedin.com
 * and only sends them to your Supabase project. Setup steps: README.md, "LinkedIn alert emails".
 *
 * Script properties (Project Settings -> Script properties):
 *   SUPABASE_URL       e.g. https://juwsmuksawsiajptfypi.supabase.co
 *   SUPABASE_ANON_KEY  the project's anon / publishable key (safe to use here: it can only call the intake function)
 *   INTAKE_SECRET      from: select value from app_secrets where key = 'alert_intake_secret';
 */
const QUERY = 'from:jobalerts-noreply@linkedin.com newer_than:7d';

function sendLinkedInAlerts() {
  const props = PropertiesService.getScriptProperties();
  const base = props.getProperty('SUPABASE_URL');
  const key = props.getProperty('SUPABASE_ANON_KEY');
  const secret = props.getProperty('INTAKE_SECRET');
  if (!base || !key || !secret) throw new Error('Set SUPABASE_URL, SUPABASE_ANON_KEY and INTAKE_SECRET in Script properties');

  const sent = new Set(JSON.parse(props.getProperty('SENT_IDS') || '[]'));
  let ok = 0, failed = 0;
  for (const thread of GmailApp.search(QUERY, 0, 100)) {
    for (const msg of thread.getMessages()) {
      if (msg.getFrom().indexOf('jobalerts-noreply@linkedin.com') === -1) continue;
      const id = msg.getId();
      if (sent.has(id)) continue;
      const res = UrlFetchApp.fetch(base.replace(/\/$/, '') + '/rest/v1/rpc/intake_linkedin_alert', {
        method: 'post',
        contentType: 'application/json',
        headers: { apikey: key },
        payload: JSON.stringify({
          secret: secret,
          message_id: id,
          received_at: msg.getDate().toISOString(),
          subject: msg.getSubject(),
          body: msg.getPlainBody(),
        }),
        muteHttpExceptions: true,
      });
      if (res.getResponseCode() < 300) { sent.add(id); ok++; }
      else { failed++; console.error('Intake failed (' + res.getResponseCode() + '): ' + res.getContentText().slice(0, 300)); }
    }
  }
  props.setProperty('SENT_IDS', JSON.stringify(Array.from(sent).slice(-500)));
  console.log('Sent ' + ok + ' new alert emails' + (failed ? ', ' + failed + ' failed' : ''));
}

/** Run once: checks every 2 hours. */
function installTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('sendLinkedInAlerts').timeBased().everyHours(2).create();
}
