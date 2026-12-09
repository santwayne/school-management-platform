import axios from 'axios';
import pool from '../config/db.js';
import { recordRun, audit, raiseException, autoResolve } from './opsService.js';
import { sendStaffWhatsApp, maskPhone } from './staffAlerts.js';

// ------------------------------------------------------------------
// Operator daily report — 8 AM IST (moved here from the worker so the
// delivery watchdog and "Send now" can send one school's report too).
//
// Numbers come from SQL only, in a FIXED order and wording every day (W-12):
// open issues first, then anything failing, then yesterday's numbers. The
// AI rewording is off unless OPS_DIGEST_AI=1.
//
// WhatsApp template parameters cannot contain newlines, so the summary is
// one line joined with " | "; replying LIST gets the full multi-line list.
//
//   name: ops_daily_digest   language: en   (Utility)
//   body: "Waynur daily report for {{1}}: {{2}}. Open items needing you: {{3}}. Open the Control Center for details."
//
// A school is never skipped silently any more (W-01): turned off, no
// number, WhatsApp not connected — each is recorded with its reason in the
// Activity log and on the automation's run history.
// ------------------------------------------------------------------

const TEMPLATE = process.env.WHATSAPP_OPS_DIGEST_TEMPLATE || 'ops_daily_digest';

export function sanitizeTemplateParam(text, max = 900) {
  return String(text ?? '')
    .replace(/[\r\n\t]+/g, ' | ')
    .replace(/ {4,}/g, '   ')
    .replace(/(\s*\|\s*)+/g, ' | ')
    .replace(/^\s*\|\s*|\s*\|\s*$/g, '')
    .trim()
    .slice(0, max);
}

const inr = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;

const sevText = (by = {}, lang) => {
  const order = ['critical', 'high', 'medium', 'low'];
  const parts = order.filter((k) => by[k]).map((k) => `${by[k]} ${k}`);
  return parts.length ? ` (${parts.join(', ')})` : '';
};

// One fixed line, same order every day (W-12), and the open count is the
// SAME query the inbox uses at the moment of sending (W-11).
export function fallbackDigestLine(f, lang = 'hinglish') {
  const parts = [];
  const open = f.open_total ?? 0;
  if (lang === 'en') {
    parts.push(`Open issues now: ${open}${sevText(f.open_by_severity, lang)}`);
    if (f.integrations_down?.length) parts.push(`Needs attention: ${f.integrations_down.join(', ')}`);
    if (f.automations_failed) parts.push(`${f.automations_failed} automation run(s) failed yesterday`);
    parts.push(`Absence alerts yesterday: ${f.alerts_sent} sent${f.alerts_failed ? `, ${f.alerts_failed} failed` : ''}`);
    parts.push(`Fees yesterday: ${inr(f.fees_collected)} (${f.payments_count} payments)`);
    if (!f.integrations_down?.length) parts.push('All systems working');
    parts.push(`Yesterday: ${f.exceptions_opened} new, ${f.exceptions_resolved} resolved`);
    if (open) parts.push('Reply LIST to see them');
  } else {
    parts.push(`Abhi open issues: ${open}${sevText(f.open_by_severity, lang)}`);
    if (f.integrations_down?.length) parts.push(`Dhyan do: ${f.integrations_down.join(', ')}`);
    if (f.automations_failed) parts.push(`Kal ${f.automations_failed} automation fail hui`);
    parts.push(`Kal absence alerts: ${f.alerts_sent} gaye${f.alerts_failed ? `, ${f.alerts_failed} fail hue` : ''}`);
    parts.push(`Kal fees aayi: ${inr(f.fees_collected)} (${f.payments_count} payments)`);
    if (!f.integrations_down?.length) parts.push('Sab systems theek chal rahe hain');
    parts.push(`Kal: ${f.exceptions_opened} naye, ${f.exceptions_resolved} solve hue`);
    if (open) parts.push('LIST likh ke bhejo, poori list aa jayegi');
  }
  return parts.join(' | ');
}

export async function buildDigestFacts(schoolId) {
  // "Yesterday" in IST, as a [start, end) pair of naive IST timestamps
  // compared against (col AT TIME ZONE 'Asia/Kolkata').
  const day = `(NOW() AT TIME ZONE 'Asia/Kolkata')::date - 1`;
  const inDay = (col) => `(${col} AT TIME ZONE 'Asia/Kolkata')::date = ${day}`;

  const [alerts, fees, opened, resolved, openNow, integ, autos, school] = await Promise.all([
    pool.query(
      `SELECT COUNT(*) FILTER (WHERE nl.status <> 'FAILED')::int AS sent, COUNT(*) FILTER (WHERE nl.status = 'FAILED')::int AS failed
       FROM notification_log nl JOIN attendance a ON a.id = nl.attendance_id
       WHERE a.school_id = $1 AND nl.type = 'whatsapp' AND ${inDay('nl.sent_at')}`,
      [schoolId]
    ),
    pool.query(
      `SELECT COALESCE(SUM(amount_paid), 0) AS total, COUNT(*)::int AS n
       FROM student_payment_history WHERE school_id = $1 AND ${inDay('created_at')}`,
      [schoolId]
    ),
    pool.query(`SELECT COUNT(*)::int AS n FROM ops_exceptions WHERE school_id = $1 AND ${inDay('created_at')}`, [schoolId]),
    pool.query(`SELECT COUNT(*)::int AS n FROM ops_exceptions WHERE school_id = $1 AND ${inDay('resolved_at')}`, [schoolId]),
    pool.query(
      `SELECT severity, COUNT(*)::int AS n FROM ops_exceptions
       WHERE school_id = $1 AND (status = 'open' OR (status = 'snoozed' AND snoozed_until <= NOW()))
       GROUP BY severity`,
      [schoolId]
    ),
    pool.query(
      `SELECT integration FROM integration_health
       WHERE (school_id = $1 OR school_id IS NULL) AND status IN ('down', 'degraded') ORDER BY integration`,
      [schoolId]
    ),
    pool.query(
      `SELECT COUNT(*)::int AS n FROM automation_runs
       WHERE (school_id = $1 OR school_id IS NULL) AND status IN ('failed', 'partial') AND ${inDay('started_at')}`,
      [schoolId]
    ),
    pool.query(`SELECT name FROM schools WHERE id = $1`, [schoolId]),
  ]);

  const openBySeverity = Object.fromEntries(openNow.rows.map((r) => [r.severity, r.n]));
  return {
    school_name: school.rows[0]?.name || 'your school',
    alerts_sent: alerts.rows[0].sent,
    alerts_failed: alerts.rows[0].failed,
    fees_collected: Number(fees.rows[0].total),
    // Ready-made money text for the AI line: given a bare 1 it wrote
    // "Fees collected: 1 from 1 payment", with no rupee sign.
    fees_collected_inr: inr(fees.rows[0].total),
    payments_count: fees.rows[0].n,
    exceptions_opened: opened.rows[0].n,
    exceptions_resolved: resolved.rows[0].n,
    open_total: Object.values(openBySeverity).reduce((a, b) => a + b, 0),
    open_by_severity: openBySeverity,
    integrations_down: integ.rows.map((r) => r.integration),
    automations_failed: autos.rows[0].n,
  };
}

async function aiDigestLine(facts, lang) {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  try {
    const r = await axios.post(
      'https://api.anthropic.com/v1/messages',
      {
        model: 'claude-sonnet-5',
        max_tokens: 250,
        system:
          `You write a one-line morning status report for a school's software operator. ` +
          `Use ONLY the numbers in the JSON — never invent or estimate a number. ` +
          `Write in ${lang === 'en' ? 'plain English' : 'casual Hinglish (Hindi in Latin script mixed with English)'}. ` +
          `Write money exactly as given in fees_collected_inr (with the ₹ sign). ` +
          `Mention anything failing or down first, then keep this order every day: absence alerts, fees, open issues. ` +
          `Max 350 characters. Single line, no line breaks, no emojis, no markdown. ` +
          `Separate points with " | ". Output only the line.`,
        messages: [{ role: 'user', content: JSON.stringify(facts) }],
      },
      {
        headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        timeout: 20000,
      }
    );
    const text = r.data?.content?.find((b) => b.type === 'text')?.text;
    return text ? sanitizeTemplateParam(text, 400) : null;
  } catch (err) {
    console.error('[ops digest] AI line failed, using fallback:', err.response?.data?.error?.message || err.message);
    return null;
  }
}

// Why a school gets no report — recorded, never silent (W-01).
export function digestSkipReason(s) {
  if (!s.enabled) return 'Daily report is turned off in Control Center → Daily report';
  if (!s.operator_digest_phone && !s.principal_digest_phone) return 'No operator or principal WhatsApp number is set in Control Center → Daily report';
  if (!s.whatsapp_connected) return "The school's WhatsApp number is not connected (Super Admin → school → WhatsApp)";
  return null;
}

async function digestSchools(schoolId = null) {
  const r = await pool.query(
    `SELECT s.id, s.name, ss.operator_digest_phone, ss.principal_digest_phone, COALESCE(ss.digest_enabled, TRUE) AS enabled,
            COALESCE(ss.digest_language, 'hinglish') AS lang, COALESCE(ss.whatsapp_connected, FALSE) AS whatsapp_connected
     FROM schools s LEFT JOIN school_settings ss ON ss.school_id = s.id
     WHERE s.status = 'active' AND ($1::int IS NULL OR s.id = $1)`,
    [schoolId]
  );
  return r.rows;
}

// Sends one school's report. Returns { sent, failed, skipped, reason }.
export async function runDigestForSchool(s, { trigger = 'schedule' } = {}) {
  const startedAt = new Date();
  const reason = digestSkipReason(s);
  if (reason) {
    await audit({ schoolId: s.id, action: 'ops.digest_skipped', detail: { error: reason, trigger } });
    await recordRun({ key: 'ops_daily_digest', schoolId: s.id, status: 'skipped', startedAt, errorSummary: reason });
    if (s.enabled) {
      // On but going nowhere: that needs a human. Turned off on purpose does not.
      await raiseException({
        schoolId: s.id, source: 'automation_failure', severity: 'high',
        title: 'Daily WhatsApp report is not being sent', body: `${reason}.\n\nUntil this is fixed, the 8 AM report and the 7:30 AM plan cannot reach anyone.`,
        dedupeKey: 'digest_not_sent',
      });
    }
    return { sent: 0, failed: 0, skipped: 1, reason };
  }
  try {
    const facts = await buildDigestFacts(s.id);
    const useAi = process.env.OPS_DIGEST_AI === '1';
    const line = (useAi && (await aiDigestLine(facts, s.lang))) || fallbackDigestLine(facts, s.lang);

    // Dashboard copy for every principal/operator — works even if WhatsApp is down.
    const staff = await pool.query(`SELECT id FROM teachers WHERE school_id = $1 AND role IN ('principal', 'operator')`, [s.id]);
    for (const t of staff.rows) {
      await pool.query(
        `INSERT INTO dashboard_notifications (school_id, trigger_event, recipient_type, recipient_id, channel_used, title, body, payload_sent)
         VALUES ($1, 'ops_daily_digest', 'staff', $2, 'dashboard', $3, $4, $5)`,
        [s.id, t.id, 'Daily Control Center report', line, JSON.stringify(facts)]
      );
    }

    const phones = [
      ...(s.operator_digest_phone ? [{ phone: s.operator_digest_phone, role: 'operator' }] : []),
      ...(s.principal_digest_phone ? [{ phone: s.principal_digest_phone, role: 'principal' }] : []),
    ].filter((p, i, all) => all.findIndex((q) => String(q.phone).replace(/\D/g, '') === String(p.phone).replace(/\D/g, '')) === i);
    let failed = 0;
    const results = [];
    for (const p of phones) {
      const out = await sendStaffWhatsApp({
        schoolId: s.id, phone: p.phone, kind: 'daily_report', template: TEMPLATE,
        params: [sanitizeTemplateParam(facts.school_name, 100), line, String(facts.open_total)],
        recipientRole: p.role, title: `Daily report: ${line.slice(0, 120)}`,
      });
      results.push({ phone: maskPhone(p.phone), ok: out.ok, error: out.error || null });
      if (!out.ok) failed += 1;
    }
    const sent = phones.length - failed;
    await audit({ schoolId: s.id, action: failed === phones.length ? 'ops.digest_failed' : 'ops.digest_sent', detail: { phones: phones.length, failed, line, results, trigger } });
    if (sent) await autoResolve('digest_not_sent', { schoolId: s.id, note: 'Daily report sent' });
    await recordRun({
      key: 'ops_daily_digest', schoolId: s.id,
      status: failed && failed === phones.length ? 'failed' : failed ? 'partial' : 'success',
      startedAt, itemsTotal: phones.length, itemsSucceeded: sent, itemsFailed: failed,
      errorSummary: failed ? results.filter((r) => !r.ok).map((r) => `${r.phone}: ${r.error}`).join('; ').slice(0, 500) : null,
      meta: { line, whatsapp_recipients: phones.length, trigger },
    });
    return { sent, failed, skipped: 0, reason: null };
  } catch (err) {
    console.error(`[ops digest] failed for school ${s.id}:`, err.message);
    await audit({ schoolId: s.id, action: 'ops.digest_failed', detail: { error: err.message, trigger } });
    await recordRun({ key: 'ops_daily_digest', schoolId: s.id, status: 'failed', startedAt, errorSummary: err.message });
    return { sent: 0, failed: 1, skipped: 0, reason: err.message };
  }
}

export async function sendDigestNow(schoolId, opts = {}) {
  const [s] = await digestSchools(schoolId);
  if (!s) return { sent: 0, failed: 0, skipped: 1, reason: 'School is not active' };
  return runDigestForSchool(s, opts);
}

export async function runDailyDigest() {
  const schools = await digestSchools();
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  const reasons = [];
  for (const s of schools) {
    const r = await runDigestForSchool(s);
    sent += r.sent;
    failed += r.failed;
    skipped += r.skipped;
    if (r.reason) reasons.push(`school ${s.id}: ${r.reason}`);
  }
  if (!schools.length) reasons.push('no active schools');
  return { sent, failed, skipped, schools: schools.length, reasons };
}
