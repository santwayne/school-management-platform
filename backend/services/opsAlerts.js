import pool from '../config/db.js';
import { sendTextMessage } from './whatsappService.js';
import { raiseException, autoResolve, audit, recordRun, runAction, hasAction } from './opsService.js';
import { sendStaffWhatsApp, maskPhone } from './staffAlerts.js';
import { setMenu, getMenu, setPending, clearPending } from './opsMenus.js';
import { sendEmail } from './emailService.js';

// ------------------------------------------------------------------
// "The operator should never have to sit at the dashboard."
//
//  • High / critical inbox items are pushed to WhatsApp the moment they
//    are raised (W-03 / W-04); medium items go in a 1 PM and 6 PM round-up.
//  • Each alert can be acted on: Approve / Snooze 1 day / Done buttons, or
//    by replying APPROVE 2, SNOOZE 2, DONE 2, OPEN 2, LIST (W-02 / W-09).
//    Anything that changes data asks "Reply YES" first.
//  • A parent message Meta could not deliver becomes an inbox item naming
//    the parent and child (W-05).
//  • A watchdog checks the 8 AM report and 7:30 AM plan were actually SENT
//    today, retries once, and raises a High item + emails the principal if
//    not (W-01 / item 7).
//  • Attendance not marked by 10 AM is an alert (W-08); inbox items not
//    seen for N days close themselves (W-07).
//
// Template to create in Meta (Utility, English) with three QUICK REPLY
// buttons, in this order: "Approve", "Snooze 1 day", "Done":
//
//   name: ops_alert
//   body: "Waynur alert ({{1}}): {{2}}
//
//          Details: {{3}}
//
//          Open in Waynur: {{4}}
//
//          Tap a button below, or reply APPROVE, SNOOZE or DONE with the item number."
// ------------------------------------------------------------------

export const OPS_ALERT_TEMPLATE = process.env.WHATSAPP_OPS_ALERT_TEMPLATE || 'ops_alert';
// Set WHATSAPP_OPS_ALERT_BUTTONS=0 if the template was created without the three buttons.
const ALERT_BUTTONS = process.env.WHATSAPP_OPS_ALERT_BUTTONS !== '0';

const OPEN_SQL = `(status = 'open' OR (status = 'snoozed' AND snoozed_until <= NOW()))`;
const inr = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;
const oneLine = (s, max = 300) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};

export function appUrl(path = '/ops') {
  const base = String(process.env.APP_URL || process.env.PUBLIC_SITE_URL || 'https://waynur.com').replace(/\/+$/, '');
  return `${base}${path}`;
}
export const itemLink = (exceptionId) => appUrl(`/ops/inbox?focus=${exceptionId}`);

// IST clock parts, independent of server TZ.
export function istNow(now = new Date()) {
  const ist = new Date(now.getTime() + 5.5 * 3600 * 1000);
  return { date: ist.toISOString().slice(0, 10), hour: ist.getUTCHours(), minute: ist.getUTCMinutes(), dow: ist.getUTCDay() };
}
// Midnight IST today as a real instant (for comparisons with stored timestamps).
export function istDayStart(now = new Date()) {
  return new Date(`${istNow(now).date}T00:00:00+05:30`);
}
// 9 PM – 7 AM IST only urgent items are pushed. OPS_QUIET_HOURS=off disables it.
export function isQuietHours(now = new Date()) {
  if (process.env.OPS_QUIET_HOURS === 'off') return false;
  const { hour } = istNow(now);
  return hour >= 21 || hour < 7;
}

// ---------- Recipients ----------

// operator → high items; principal too for critical (safety). If only one
// number is set it gets everything.
export async function opsRecipients(schoolId, severity = 'high') {
  const r = await pool.query(
    `SELECT operator_digest_phone, principal_digest_phone, COALESCE(ops_alerts_enabled, TRUE) AS enabled FROM school_settings WHERE school_id = $1`,
    [schoolId]
  );
  const s = r.rows[0];
  if (!s || !s.enabled) return [];
  const out = [];
  if (s.operator_digest_phone) out.push({ phone: s.operator_digest_phone, role: 'operator' });
  if (s.principal_digest_phone && (severity === 'critical' || !s.operator_digest_phone)) out.push({ phone: s.principal_digest_phone, role: 'principal' });
  const seen = new Set();
  return out.filter((p) => {
    const k = String(p.phone).replace(/\D/g, '');
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// ---------- Instant push ----------

const SEV_LABEL = { critical: 'URGENT', high: 'High', medium: 'Medium', low: 'Low' };
const NEVER_PUSH_SOURCES = new Set(['whatsapp_staff']); // a failing alert must not alert about itself

export async function pushExceptionAlert(exceptionId, { now = new Date(), force = false } = {}) {
  const startedAt = new Date();
  const r = await pool.query(
    `SELECT e.*, s.name AS school_name FROM ops_exceptions e JOIN schools s ON s.id = e.school_id WHERE e.id = $1`,
    [exceptionId]
  );
  const e = r.rows[0];
  if (!e || NEVER_PUSH_SOURCES.has(e.source)) return { skipped: 'not pushable' };
  if (!['open', 'snoozed'].includes(e.status)) return { skipped: 'closed' };
  if (!['high', 'critical'].includes(e.severity) && !force) return { skipped: 'severity' };
  if (e.whatsapp_pushed_at && !force) return { skipped: 'already pushed' };
  if (e.severity !== 'critical' && isQuietHours(now) && !force) return { held: 'quiet hours (sent at 7 AM)' };

  const recipients = await opsRecipients(e.school_id, e.severity);
  if (!recipients.length) return { skipped: 'no operator number or alerts turned off' };

  // Bug 4 (Dec 10): the instant push (raiseException) and the health loop's
  // sweep both saw whatsapp_pushed_at = NULL while the first send was still
  // going, so "Attendance not marked" reached the operator twice. Claim the
  // item atomically first: only one caller wins, across processes too.
  if (!force) {
    const claim = await pool.query(`UPDATE ops_exceptions SET whatsapp_pushed_at = NOW() WHERE id = $1 AND whatsapp_pushed_at IS NULL RETURNING id`, [e.id]);
    if (!claim.rowCount) return { skipped: 'already pushed' };
  }

  let sent = 0;
  let alreadyAlerted = 0;
  for (const p of recipients) {
    // Per item, per number: never send the same item to the same number
    // twice in a day unless the earlier send failed (force included, so a
    // manual "send now" right after the instant alert does not repeat it).
    if (await alreadyAlertedToday(e.id, p.phone)) {
      alreadyAlerted += 1;
      continue;
    }
    const [n] = await setMenu(e.school_id, p.phone, [{ type: 'exception', id: e.id, title: e.title }], { append: true });
    const detail = `${oneLine(e.body || e.title, 280)} (Item ${n})`;
    const out = await sendStaffWhatsApp({
      schoolId: e.school_id,
      phone: p.phone,
      kind: 'ops_alert',
      template: OPS_ALERT_TEMPLATE,
      params: [`${SEV_LABEL[e.severity] || e.severity}, ${e.school_name}`, oneLine(e.title, 200), detail, itemLink(e.id)],
      buttons: ALERT_BUTTONS ? [`APPROVE:${e.id}`, `SNOOZE:${e.id}`, `DONE:${e.id}`] : [],
      fallbackText: `*${SEV_LABEL[e.severity]}* · ${e.title}\n\n${oneLine(e.body, 600)}\n\nReply APPROVE ${n}, SNOOZE ${n} or DONE ${n}.\nOpen: ${itemLink(e.id)}`,
      recipientRole: p.role,
      title: `Alert: ${e.title}`,
      refType: 'ops_exception',
      refId: e.id,
    });
    if (out.ok) sent += 1;
  }
  if (sent || alreadyAlerted) await pool.query('UPDATE ops_exceptions SET whatsapp_pushed_at = COALESCE(whatsapp_pushed_at, NOW()) WHERE id = $1', [e.id]);
  // Nothing went out: release the claim so the health loop retries later.
  else if (!force) await pool.query('UPDATE ops_exceptions SET whatsapp_pushed_at = NULL WHERE id = $1', [e.id]);
  const failed = recipients.length - sent - alreadyAlerted;
  await recordRun({ key: 'ops_alert_push', schoolId: e.school_id, status: failed && !sent && !alreadyAlerted ? 'failed' : 'success', startedAt, itemsTotal: recipients.length, itemsSucceeded: sent + alreadyAlerted, itemsFailed: failed });
  return { sent, already_alerted: alreadyAlerted, recipients: recipients.length };
}

// An ops_alert for this item already reached (or is on its way to) this
// number today.
export async function alreadyAlertedToday(exceptionId, phone) {
  const d = String(phone || '').replace(/\D/g, '');
  if (!d) return false;
  const r = await pool.query(
    `SELECT 1 FROM staff_whatsapp_messages
      WHERE kind = 'ops_alert' AND ref_type = 'ops_exception' AND ref_id = $1 AND direction = 'out'
        AND status <> 'failed' AND regexp_replace(phone, '\\D', '', 'g') = $2
        AND created_at > NOW() - INTERVAL '20 hours'
      LIMIT 1`,
    [exceptionId, d]
  );
  return r.rowCount > 0;
}

// Health-loop sweep: anything high/critical raised recently and not yet
// pushed (held overnight, or the first send failed). Old items are not
// blasted on deploy — they are in LIST and the daily report.
export async function pushPendingAlerts(now = new Date()) {
  if (isQuietHours(now)) {
    const crit = await pool.query(
      `SELECT id FROM ops_exceptions WHERE ${OPEN_SQL} AND severity = 'critical' AND whatsapp_pushed_at IS NULL AND source <> 'whatsapp_staff' AND created_at > NOW() - INTERVAL '3 days' LIMIT 20`
    );
    for (const { id } of crit.rows) await pushExceptionAlert(id, { now }).catch((err) => console.error('[opsAlerts] push failed:', err.message));
    return crit.rowCount;
  }
  const r = await pool.query(
    `SELECT id FROM ops_exceptions
      WHERE ${OPEN_SQL} AND severity IN ('high', 'critical') AND whatsapp_pushed_at IS NULL AND source <> 'whatsapp_staff'
        AND (created_at > NOW() - INTERVAL '3 days' OR last_seen_at > NOW() - INTERVAL '1 day')
      ORDER BY CASE severity WHEN 'critical' THEN 0 ELSE 1 END, id LIMIT 30`
  );
  for (const { id } of r.rows) await pushExceptionAlert(id, { now }).catch((err) => console.error('[opsAlerts] push failed:', err.message));
  return r.rowCount;
}

// ---------- 1 PM / 6 PM round-up of medium items ----------

export async function runMidDayDigest(now = new Date()) {
  const { hour } = istNow(now);
  const label = hour < 15 ? '1 PM round-up' : '6 PM round-up';
  const schools = await pool.query(`SELECT s.id, s.name FROM schools s WHERE s.status = 'active'`);
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  for (const s of schools.rows) {
    const startedAt = new Date();
    const last = await pool.query(`SELECT MAX(created_at) AS at FROM audit_log WHERE school_id = $1 AND action = 'ops.midday_digest'`, [s.id]);
    const since = last.rows[0]?.at && Date.now() - new Date(last.rows[0].at) < 24 * 3600 * 1000 ? last.rows[0].at : new Date(Date.now() - 24 * 3600 * 1000);
    const items = await pool.query(
      `SELECT id, title FROM ops_exceptions
        WHERE school_id = $1 AND ${OPEN_SQL} AND severity = 'medium' AND source <> 'whatsapp_staff' AND last_seen_at > $2
        ORDER BY last_seen_at DESC LIMIT 8`,
      [s.id, since]
    );
    const total = await pool.query(`SELECT COUNT(*)::int AS n FROM ops_exceptions WHERE school_id = $1 AND ${OPEN_SQL}`, [s.id]);
    if (!items.rowCount) {
      skipped += 1;
      continue; // nothing new since the last round-up: no message
    }
    const recipients = await opsRecipients(s.id, 'medium');
    if (!recipients.length) {
      skipped += 1;
      await recordRun({ key: 'ops_midday_digest', schoolId: s.id, status: 'skipped', startedAt, errorSummary: 'No operator WhatsApp number (Control Center → Daily report) or alerts turned off' });
      continue;
    }
    let ok = 0;
    for (const p of recipients) {
      const numbers = await setMenu(s.id, p.phone, items.rows.map((i) => ({ type: 'exception', id: i.id, title: i.title })));
      const list = items.rows.map((i, k) => `${numbers[k]}) ${oneLine(i.title, 90)}`).join(' | ');
      const out = await sendStaffWhatsApp({
        schoolId: s.id,
        phone: p.phone,
        kind: 'ops_digest',
        template: OPS_ALERT_TEMPLATE,
        params: [label, `${items.rowCount} new item${items.rowCount === 1 ? '' : 's'} need you (${total.rows[0].n} open in all)`, `${list}. Reply APPROVE, SNOOZE or DONE with the number, or LIST for everything`, appUrl('/ops/inbox')],
        // No button payloads: a tap on a list has no single item; the reply asks for the number.
        fallbackText: `*${label}*: ${items.rowCount} new item(s)\n\n${items.rows.map((i, k) => `${numbers[k]}) ${i.title}`).join('\n')}\n\nReply APPROVE n, SNOOZE n, DONE n or LIST.\n${appUrl('/ops/inbox')}`,
        recipientRole: p.role,
        title: `${label}: ${items.rowCount} items`,
      });
      if (out.ok) ok += 1;
    }
    await audit({ schoolId: s.id, action: 'ops.midday_digest', detail: { items: items.rowCount, sent: ok, title: label } });
    await recordRun({ key: 'ops_midday_digest', schoolId: s.id, status: ok ? 'success' : 'failed', startedAt, itemsTotal: recipients.length, itemsSucceeded: ok, itemsFailed: recipients.length - ok });
    sent += ok;
    failed += recipients.length - ok;
  }
  return { sent, failed, skipped };
}

// ---------- Parent message not delivered (W-05) ----------

export function deliveryFailureHint(reason, code) {
  const r = String(reason || '');
  if (code === 131026 || /undeliverable/i.test(r)) {
    return 'Meta could not deliver it: usually the number is not on WhatsApp, is typed wrong, or the parent has blocked the school number. Call the parent, confirm the number, ask them to save the school number, and correct it on the student record. Until then, tell them important things (fees, absence) by phone.';
  }
  if (code === 131047 || /24 hours|re-engagement/i.test(r)) return 'The 24-hour reply window had closed and the message was not a template.';
  if (code === 131049 || /ecosystem|healthy/i.test(r)) return 'Meta held back this marketing-type message to protect the parent (frequency limit). It is not a wrong number.';
  if (code === 131051 || /unsupported/i.test(r)) return 'Unsupported message type for this phone.';
  return 'Check the parent number on the student record, and that the parent has not blocked the school number.';
}

export async function escalateParentDeliveryFailure({ schoolId, parentId, studentId = null, what, reason, errorCode = null }) {
  try {
    const p = parentId ? (await pool.query('SELECT id, name, phone FROM parents WHERE id = $1 AND school_id = $2', [parentId, schoolId])).rows[0] : null;
    let st = studentId ? (await pool.query('SELECT id, name FROM students WHERE id = $1', [studentId])).rows[0] : null;
    if (!st && p) st = (await pool.query('SELECT id, name FROM students WHERE parent_id = $1 ORDER BY id LIMIT 1', [p.id])).rows[0] || null;
    const label = String(what || 'message').replace(/_/g, ' ');
    await raiseException({
      schoolId,
      source: 'parent_delivery',
      severity: 'high',
      title: `WhatsApp not delivered to ${p?.name || 'a parent'}${st ? ` (parent of ${st.name})` : ''}: ${label}`,
      body: `What: ${label}\nParent: ${p?.name || '-'}, ${p?.phone || '-'}\nMeta said: ${reason}\n\n${deliveryFailureHint(reason, errorCode)}`,
      entityType: st ? 'student' : 'parent',
      entityId: st?.id || p?.id || null,
      dedupeKey: `parent_undelivered:${parentId || studentId}`,
    });
  } catch (err) {
    console.error('[opsAlerts] parent delivery escalation failed:', err.message);
  }
}

// ---------- Attendance not marked by 10 AM (W-08) ----------

export async function runAttendanceNotMarkedCheck(now = new Date()) {
  const { date, hour, dow } = istNow(now);
  const checkHour = Number(process.env.ATTENDANCE_CHECK_HOUR || 10);
  if (dow === 0 || hour < checkHour) return { skipped: 'not time yet' };
  const schools = await pool.query(`SELECT id FROM schools WHERE status = 'active'`);
  let raised = 0;
  for (const { id } of schools.rows) {
    const done = await pool.query(`SELECT 1 FROM audit_log WHERE school_id = $1 AND action = 'ops.attendance_check' AND detail->>'date' = $2 LIMIT 1`, [id, date]);
    if (done.rowCount) continue;
    const holiday = await pool.query(
      `SELECT title FROM school_events WHERE school_id = $1 AND event_type = 'holiday' AND $2::date BETWEEN event_date AND COALESCE(end_date, event_date) LIMIT 1`,
      [id, date]
    );
    let missing = [];
    if (!holiday.rowCount) {
      const r = await pool.query(
        `SELECT c.id, c.name FROM classes c
          WHERE c.school_id = $1 AND EXISTS (SELECT 1 FROM students s WHERE s.class_id = c.id)
            AND NOT EXISTS (SELECT 1 FROM attendance a JOIN students s ON s.id = a.student_id WHERE s.class_id = c.id AND a.date = $2::date)
          ORDER BY c.name`,
        [id, date]
      );
      missing = r.rows;
    }
    await audit({ schoolId: id, action: 'ops.attendance_check', detail: { date, missing: missing.map((c) => c.name), holiday: holiday.rows[0]?.title || null } });
    await recordRun({ key: 'attendance_not_marked', schoolId: id, status: 'success', itemsTotal: missing.length });
    if (!missing.length) continue;
    raised += 1;
    const names = missing.map((c) => c.name);
    await raiseException({
      schoolId: id,
      source: 'attendance',
      severity: 'high',
      title: `Attendance not marked by ${checkHour} AM: ${names.slice(0, 6).join(', ')}${names.length > 6 ? ` +${names.length - 6} more` : ''}`,
      body: `${names.length} class${names.length === 1 ? '' : 'es'} have no attendance for today (${names.join(', ')}). Absence alerts to parents only go out once attendance is marked. If today is a holiday, add it in Events so this check skips it.`,
      entityType: 'attendance_day',
      dedupeKey: `attendance_not_marked:${date}`,
    });
  }
  return { raised };
}

// ---------- Delivery watchdog: report delivered, not just "job ran" ----------

async function attemptedToday(schoolId, action, now) {
  const r = await pool.query(`SELECT 1 FROM audit_log WHERE school_id = $1 AND action = $2 AND created_at >= $3 LIMIT 1`, [schoolId, action, istDayStart(now)]);
  return r.rowCount > 0;
}
async function sentToday(schoolId, kind, now) {
  const r = await pool.query(
    `SELECT 1 FROM staff_whatsapp_messages WHERE school_id = $1 AND kind = $2 AND direction = 'out' AND status <> 'failed' AND created_at >= $3 LIMIT 1`,
    [schoolId, kind, istDayStart(now)]
  );
  return r.rowCount > 0;
}

async function emailPrincipal(schoolId, subject, text) {
  const r = await pool.query(`SELECT email FROM teachers WHERE school_id = $1 AND role = 'principal' AND email IS NOT NULL ORDER BY id LIMIT 1`, [schoolId]);
  if (!r.rows[0]?.email) return { sent: false, reason: 'no principal email' };
  return sendEmail({ to: r.rows[0].email, subject, text, html: `<p>${text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])).replace(/\n/g, '<br>')}</p>` });
}

export async function runDeliveryWatchdog(now = new Date()) {
  const { hour, minute, dow } = istNow(now);
  const mins = hour * 60 + minute;
  const out = { digest_retried: 0, plan_retried: 0, raised: 0 };
  const { sendDigestNow, digestSkipReason } = await import('./dailyDigest.js');

  // 8 AM report, checked from 8:15 (every day: the report runs daily).
  if (mins >= 8 * 60 + 15 && hour < 21) {
    const schools = await pool.query(
      `SELECT s.id, s.name, ss.operator_digest_phone, ss.principal_digest_phone, COALESCE(ss.digest_enabled, TRUE) AS enabled, COALESCE(ss.whatsapp_connected, FALSE) AS whatsapp_connected
         FROM schools s LEFT JOIN school_settings ss ON ss.school_id = s.id WHERE s.status = 'active'`
    );
    for (const s of schools.rows) {
      if (!s.enabled) continue; // off on purpose
      if (await sentToday(s.id, 'daily_report', now)) continue;
      if (await attemptedToday(s.id, 'ops.watchdog_digest', now)) continue;
      await audit({ schoolId: s.id, action: 'ops.watchdog_digest', detail: { title: 'Daily report missing at 8:15, retrying' } });
      const reason = digestSkipReason(s);
      // Not set up (no number / WhatsApp not connected): sendDigestNow raises
      // its own inbox item with the reason; no daily email for that.
      const r = await sendDigestNow(s.id, { trigger: 'watchdog' });
      out.digest_retried += 1;
      if (r.sent || reason) continue;
      out.raised += 1;
      const why = r.reason || 'WhatsApp did not accept the message (see Activity log → Messages sent)';
      await raiseException({
        schoolId: s.id, source: 'automation_failure', severity: 'high',
        title: "Today's 8 AM WhatsApp report did not go out",
        body: `It was not sent at 8 AM and a retry at 8:15 also failed.\nReason: ${why}`,
        suggestedAction: { label: 'Run now', action: 'automation.run_now', params: { automation_key: 'ops_daily_digest' } },
        dedupeKey: 'digest_not_delivered',
      });
      await emailPrincipal(s.id, `Waynur: today's WhatsApp report for ${s.name} did not go out`, `Today's 8 AM WhatsApp report could not be sent.\n\nReason: ${why}\n\nOpen the Control Center: ${appUrl('/ops')}`);
    }
  }

  // 7:30 AM plan, checked from 7:45, Monday–Saturday, schools that get it.
  if (dow !== 0 && mins >= 7 * 60 + 45 && hour < 21) {
    const { AI_SCHOOLS_SQL } = await import('./schoolPlans.js');
    const { buildPlanForSchool, sendPlanWhatsApp, getPlan } = await import('./dailyPlan.js');
    const { istToday } = await import('../utils/aiAutomation.js');
    const schools = await pool.query(
      `SELECT s.id, ss.operator_digest_phone, ss.principal_digest_phone FROM schools s LEFT JOIN school_settings ss ON ss.school_id = s.id
        WHERE s.status = 'active' AND COALESCE(ss.daily_plan_enabled, TRUE) = TRUE AND COALESCE(ss.whatsapp_connected, FALSE) AND ${AI_SCHOOLS_SQL}
          AND (ss.operator_digest_phone IS NOT NULL OR ss.principal_digest_phone IS NOT NULL)`
    );
    for (const s of schools.rows) {
      if (await sentToday(s.id, 'daily_plan', now)) continue;
      if (await attemptedToday(s.id, 'ops.watchdog_plan', now)) continue;
      await audit({ schoolId: s.id, action: 'ops.watchdog_plan', detail: { title: "Today's plan missing at 7:45, retrying" } });
      out.plan_retried += 1;
      let sent = 0;
      let why = null;
      try {
        const today = istToday(now);
        const built = await buildPlanForSchool(s.id, { today });
        sent = built.created ? built.whatsapp_sent || 0 : 0;
        if (!sent && (await getPlan(s.id, today))) {
          const r = await sendPlanWhatsApp(s.id, today);
          sent = r.sent;
          why = r.results.filter((x) => !x.ok).map((x) => x.error).join('; ') || null;
        }
      } catch (err) {
        why = err.message;
      }
      if (sent) continue;
      out.raised += 1;
      await raiseException({
        schoolId: s.id, source: 'automation_failure', severity: 'high',
        title: "Today's 7:30 AM plan did not reach WhatsApp",
        body: `It was not sent at 7:30 and a retry at 7:45 also failed.${why ? `\nReason: ${why}` : ''}`,
        dedupeKey: 'plan_not_delivered',
      });
    }
  }
  return out;
}

// ---------- Auto-expire (W-07) ----------

let lastExpiry = 0;
export async function expireStaleItems({ force = false } = {}) {
  if (!force && Date.now() - lastExpiry < 60 * 60 * 1000) return { skipped: true };
  lastExpiry = Date.now();
  const r = await pool.query(
    `UPDATE ops_exceptions e
        SET status = 'resolved', resolved_at = NOW(),
            resolution_note = 'Closed automatically: not seen again for ' || COALESCE((SELECT ss.ops_item_expiry_days FROM school_settings ss WHERE ss.school_id = e.school_id), 21) || ' days'
      WHERE e.status IN ('open', 'snoozed') AND e.severity <> 'critical' AND e.source <> 'payslip'
        AND e.last_seen_at < NOW() - make_interval(days => COALESCE((SELECT ss.ops_item_expiry_days FROM school_settings ss WHERE ss.school_id = e.school_id), 21))
      RETURNING e.id, e.school_id, e.title`
  );
  const bySchool = new Map();
  for (const row of r.rows) bySchool.set(row.school_id, [...(bySchool.get(row.school_id) || []), row.title]);
  for (const [schoolId, titles] of bySchool) {
    await audit({ schoolId, action: 'exception.expired', detail: { title: `${titles.length} old inbox item(s) closed automatically`, items: titles.slice(0, 20) } });
  }
  return { expired: r.rowCount };
}

// ---------- Replies from the operator / principal (W-02) ----------

const NUM_AFTER_PIPE = /\|\s*#?(\d{1,6})\b/;
const DATE_LIKE = /\b\d{4}-\d{1,2}(-\d{1,2})?\b|\b\d{1,2}[/.]\d{1,2}([/.]\d{2,4})?\b|₹\s?[\d,]+|\b\d{1,3}(,\d{2,3})+\b/g;

// Pure parser (unit-tested). Returns { op, n?, keyword? } or null for
// ordinary text (which goes to the Ask AI assistant).
export function parseOpsCommand(text) {
  const t = String(text || '').toLowerCase().replace(/[*_~]/g, '').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  if (/^(yes|y|yess|haan|han|ha|haan ji|ji haan|confirm|confirmed|kar do|kardo|ok yes|yes please)[.! ]*$/.test(t)) return { op: 'confirm' };
  if (/^(no|n|cancel|nahi|mat karo|rehne do)[.! ]*$/.test(t)) return { op: 'cancel' };
  if (/^(list|inbox|items|pending|open items|all items|show list|show all|list bhejo|sab dikhao)[.! ]*$/.test(t)) return { op: 'list' };
  if (/^(help|commands|madad|menu|\?)[.! ]*$/.test(t)) return { op: 'help' };

  const VERBS = [
    ['approve', /^(approve|approved|aprove|appove|accept|manzoor|yes|haan|ok|okay)\b/],
    ['reject', /^(reject|decline|deny|no|nahi)\b/],
    ['snooze', /^(snooze|later|remind me|baad mein)\b/],
    ['done', /^(done|resolve|resolved|close|closed|fixed|clear|ho gaya|hogaya)\b/],
    ['open', /^(open|details?|show|dikhao|view)\b/],
  ];
  let op = null;
  let rest = t;
  for (const [name, re] of VERBS) {
    const m = t.match(re);
    if (m) {
      op = name;
      rest = t.slice(m[0].length).trim();
      break;
    }
  }
  // "2 approve" / "3 done"
  if (!op) {
    const m = t.match(/^#?(\d{1,6})\s+(approve|approved|done|snooze|open|reject)\b/);
    if (!m) return null;
    op = m[2] === 'approved' ? 'approve' : m[2];
    return { op, n: Number(m[1]) };
  }
  let n = null;
  const pipe = rest.match(NUM_AFTER_PIPE);
  if (pipe) n = Number(pipe[1]);
  else {
    const cleaned = rest.replace(DATE_LIKE, ' ');
    const m = cleaned.match(/(?:^|\s)#?(\d{1,6})(?=\s|$|[.,!])/);
    if (m) n = Number(m[1]);
  }
  const keyword = rest.replace(/\|.*$/, '').replace(DATE_LIKE, ' ').replace(/#?\d+/g, ' ').replace(/\b(for|the|please|item|number|no|ko|karo|kar do)\b/g, ' ').replace(/\s+/g, ' ').trim() || null;
  // "ok thanks", "no problem", "yes sure": chat, not a command. These
  // everyday words only count as approve / reject with an item number.
  if (n == null && /^(yes|haan|ok|okay|no|nahi)\b/.test(t)) return null;
  return { op, n, keyword };
}

const HELP_TEXT =
  'You can reply:\n' +
  '• LIST: all open items, numbered\n' +
  '• APPROVE 2: approve item 2 (I ask you to confirm first)\n' +
  '• SNOOZE 2: hide item 2 for a day\n' +
  '• DONE 2: close item 2\n' +
  '• OPEN 2: details and the link\n' +
  'Anything else: just ask, e.g. "how many students were absent today?"';

async function reply(schoolId, phone, role, text, kind = 'reply') {
  const out = await sendStaffWhatsApp({ schoolId, phone, kind, fallbackText: text, recipientRole: role, title: oneLine(text, 160) });
  if (!out.ok) await sendTextMessage(schoolId, String(phone).replace(/\D/g, ''), text).catch(() => {});
}

async function sendList(schoolId, phone, role) {
  const r = await pool.query(
    `SELECT id, severity, title FROM ops_exceptions WHERE school_id = $1 AND ${OPEN_SQL}
      ORDER BY CASE severity WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 ELSE 4 END, last_seen_at DESC LIMIT 15`,
    [schoolId]
  );
  if (!r.rowCount) return reply(schoolId, phone, role, 'Nothing open right now. 👍');
  const numbers = await setMenu(schoolId, phone, r.rows.map((x) => ({ type: 'exception', id: x.id, title: x.title })));
  const lines = r.rows.map((x, i) => `${numbers[i]}) ${x.severity === 'critical' ? '🔴' : x.severity === 'high' ? '🟠' : '🟡'} ${oneLine(x.title, 110)}`);
  return reply(schoolId, phone, role, `*Open items (${r.rowCount})*\n${lines.join('\n')}\n\nReply APPROVE n, SNOOZE n, DONE n or OPEN n.\n${appUrl('/ops/inbox')}`);
}

async function resolveItem(schoolId, phone, cmd, menu) {
  const words = String(cmd.keyword || '').split(' ').filter((w) => w.length > 3);
  const mentions = (it) => words.some((w) => String(it?.title || '').toLowerCase().includes(w));
  if (cmd.n != null && cmd.n >= 1 && cmd.n <= menu.items.length) {
    const item = menu.items[cmd.n - 1];
    // "approve payroll ... | 3" where item 3 is not the payroll one: the
    // words win when exactly one listed item matches them.
    if (words.length && !mentions(item)) {
      const hits = menu.items.filter(mentions);
      if (hits.length === 1) return hits[0];
    }
    return item;
  }
  if (cmd.n != null) {
    // Older messages said "reply APPROVE <action id>".
    const a = await pool.query(`SELECT id, summary FROM assistant_actions WHERE id = $1 AND school_id = $2 AND status = 'pending'`, [cmd.n, schoolId]);
    if (a.rowCount) return { type: 'action', id: a.rows[0].id, title: a.rows[0].summary };
    const e = await pool.query(`SELECT id, title FROM ops_exceptions WHERE id = $1 AND school_id = $2 AND ${OPEN_SQL}`, [cmd.n, schoolId]);
    if (e.rowCount) return { type: 'exception', id: e.rows[0].id, title: e.rows[0].title };
    return null;
  }
  if (cmd.keyword) {
    const k = cmd.keyword.split(' ').filter((w) => w.length > 2);
    const hit = menu.items.find((it) => k.some((w) => String(it.title || '').toLowerCase().includes(w)));
    if (hit) return hit;
    const e = await pool.query(
      `SELECT id, title FROM ops_exceptions WHERE school_id = $1 AND ${OPEN_SQL} AND title ILIKE ANY($2::text[]) ORDER BY last_seen_at DESC LIMIT 1`,
      [schoolId, k.map((w) => `%${w}%`)]
    );
    if (e.rowCount) return { type: 'exception', id: e.rows[0].id, title: e.rows[0].title };
  }
  if (menu.items.length === 1) return menu.items[0];
  return null;
}

// What "approve" would do for an item: { op, params, summary } or { none: message }.
async function approvalFor(schoolId, item, user) {
  if (item.type === 'action' || item.action_id) {
    const id = item.type === 'action' ? item.id : item.action_id;
    const a = await pool.query(`SELECT id, summary, status FROM assistant_actions WHERE id = $1 AND school_id = $2`, [id, schoolId]);
    if (!a.rowCount || a.rows[0].status !== 'pending') return { none: 'That was already handled.' };
    return { op: 'decide_action', params: { actionId: id }, summary: a.rows[0].summary };
  }
  const exceptionId = item.type === 'exception' ? item.id : String(item.key || '').startsWith('inbox:') ? Number(String(item.key).slice(6)) : null;
  let runId = null;
  if (exceptionId) {
    const e = await pool.query(`SELECT suggested_action FROM ops_exceptions WHERE id = $1 AND school_id = $2`, [exceptionId, schoolId]);
    if (e.rows[0]?.suggested_action?.action === 'payroll.approve') runId = Number(e.rows[0].suggested_action.params?.run_id) || null;
  }
  if (runId || item.kind === 'payroll') {
    const run = await pool.query(
      `SELECT id, period, totals FROM payroll_runs WHERE school_id = $1 AND status = 'draft' AND ($2::int IS NULL OR id = $2) ORDER BY period DESC LIMIT 1`,
      [schoolId, runId]
    );
    if (!run.rowCount && runId) return { none: 'That payroll was already approved or no longer exists.' };
    if (run.rowCount) {
      const t = run.rows[0].totals || {};
      if (!Number(t.staff)) return { none: `Payroll ${run.rows[0].period} has no staff with a salary, so there is nothing to approve. Set salaries first.` };
      if (user.role !== 'principal') return { none: 'Only the principal can approve payroll. The principal can reply APPROVE from their number, or approve it in Waynur → Payroll.' };
      return { op: 'payroll', params: { runId: run.rows[0].id }, summary: `Approve ${run.rows[0].period} payroll: ${inr(t.net)} for ${t.staff} staff? Staff get their payslips; no money moves automatically.` };
    }
  }
  if (exceptionId) {
    const e = await pool.query(`SELECT id, title, suggested_action, status FROM ops_exceptions WHERE id = $1 AND school_id = $2`, [exceptionId, schoolId]);
    const exc = e.rows[0];
    if (!exc || !['open', 'snoozed'].includes(exc.status)) return { none: 'That item is already closed.' };
    const act = exc.suggested_action?.action;
    if (act && hasAction(act)) {
      if (act === 'payroll.approve' && user.role !== 'principal') return { none: 'Only the principal can approve payroll. The principal can reply APPROVE from their number, or approve it in Waynur → Payroll.' };
      return { op: 'exception_action', params: { exceptionId: exc.id }, summary: `${exc.suggested_action.label || 'Do the suggested action'}: ${oneLine(exc.title, 160)}?` };
    }
    return { none: `"${oneLine(exc.title, 140)}" has no one-tap approval. Open it here: ${itemLink(exc.id)}\nReply DONE when it is handled.` };
  }
  return { none: `Nothing to approve for "${oneLine(item.title, 140)}". Open: ${item.link ? appUrl(item.link) : appUrl('/ops')}` };
}

async function execute(schoolId, pending, user) {
  if (pending.op === 'decide_action') {
    const { decideAction } = await import('./assistantService.js');
    const out = await decideAction({ user, actionId: pending.params.actionId, approve: true });
    return `Done. ${out.result ? `Result: ${oneLine(out.result, 200)}` : ''}`.trim();
  }
  if (pending.op === 'payroll') {
    await runAction('payroll.approve', { params: { run_id: pending.params.runId }, user });
    await pool.query(
      `UPDATE ops_exceptions SET status = 'resolved', resolved_at = NOW(), resolved_by = $2, resolution_note = 'Approved on WhatsApp'
        WHERE school_id = $1 AND source = 'payslip' AND entity_type = 'payroll_run' AND entity_id = $3 AND status IN ('open','snoozed')`,
      [schoolId, user.teacher_id, pending.params.runId]
    );
    return 'Payroll approved. Payslips are on their way to staff.';
  }
  if (pending.op === 'exception_action') {
    const e = await pool.query(`SELECT * FROM ops_exceptions WHERE id = $1 AND school_id = $2`, [pending.params.exceptionId, schoolId]);
    const exc = e.rows[0];
    if (!exc) return 'That item no longer exists.';
    const result = await runAction(exc.suggested_action.action, { params: exc.suggested_action.params || {}, user, exception: exc });
    await pool.query(`UPDATE ops_exceptions SET status = 'resolved', resolved_at = NOW(), resolved_by = $2, resolution_note = 'Done on WhatsApp' WHERE id = $1 AND status IN ('open','snoozed')`, [exc.id, user.teacher_id]);
    return `Done: ${oneLine(exc.title, 120)}.${result && typeof result === 'object' && result.queued ? ' It is running now.' : ''}`;
  }
  return 'Nothing to do.';
}

const exceptionIdOf = (item) => (item?.type === 'exception' ? item.id : String(item?.key || '').startsWith('inbox:') ? Number(String(item.key).slice(6)) : null);

// Returns true when the message was an ops command (and has been answered).
export async function handleOpsReply({ schoolId, phone, user, role, text, buttonPayload = null }) {
  let cmd = null;
  if (buttonPayload) {
    const m = String(buttonPayload).match(/^(APPROVE|SNOOZE|DONE):(\d+)$/i);
    if (m) cmd = { op: m[1].toLowerCase(), exceptionId: Number(m[2]) };
    else {
      const word = String(buttonPayload).toLowerCase();
      cmd = { op: word.startsWith('approve') ? 'approve' : word.startsWith('snooze') ? 'snooze' : word.startsWith('done') ? 'done' : 'help', n: null };
    }
  } else {
    cmd = parseOpsCommand(text);
  }
  if (!cmd) return false;

  const menu = await getMenu(schoolId, phone);
  const log = (detail) => audit({ schoolId, actorType: 'user', actorId: user.teacher_id, action: 'ops.whatsapp_command', detail: { ...detail, from: maskPhone(phone) } });

  try {
    if (cmd.op === 'help') return (await reply(schoolId, phone, role, HELP_TEXT), true);
    if (cmd.op === 'list') return (await sendList(schoolId, phone, role), true);
    if (cmd.op === 'confirm' || cmd.op === 'cancel') {
      if (!menu.pending) return false; // a plain "yes"/"no" with nothing pending is chat
      await clearPending(schoolId, phone);
      if (cmd.op === 'cancel') {
        await log({ op: 'cancel', title: menu.pending.summary });
        return (await reply(schoolId, phone, role, 'Okay, cancelled. Nothing was changed.'), true);
      }
      const result = await execute(schoolId, menu.pending, user);
      await log({ op: 'confirm', title: menu.pending.summary, result });
      return (await reply(schoolId, phone, role, result), true);
    }

    const item = cmd.exceptionId ? { type: 'exception', id: cmd.exceptionId, title: '' } : await resolveItem(schoolId, phone, cmd, menu);
    if (!item) {
      await reply(schoolId, phone, role, cmd.n != null
        ? `I couldn't find item ${cmd.n}. Reply LIST to get the current numbered list.`
        : `Which item? Reply ${cmd.op.toUpperCase()} with its number (e.g. ${cmd.op.toUpperCase()} 2), or LIST to see them.`);
      return true;
    }

    if (cmd.op === 'approve') {
      const a = await approvalFor(schoolId, item, user);
      if (a.none) return (await reply(schoolId, phone, role, a.none), true);
      await setPending(schoolId, phone, a);
      await log({ op: 'approve_asked', title: a.summary });
      return (await reply(schoolId, phone, role, `${a.summary}\n\nReply YES to confirm or NO to cancel.`), true);
    }
    if (cmd.op === 'reject') {
      if (item.type === 'action' || item.action_id) {
        const { decideAction } = await import('./assistantService.js');
        await decideAction({ user, actionId: item.type === 'action' ? item.id : item.action_id, approve: false });
        await log({ op: 'reject', title: item.title });
        return (await reply(schoolId, phone, role, 'Okay, cancelled.'), true);
      }
      return (await reply(schoolId, phone, role, 'There is nothing to reject on that one. Reply DONE to close it or SNOOZE to hide it for a day.'), true);
    }

    const exceptionId = exceptionIdOf(item);
    const e = exceptionId ? (await pool.query(`SELECT id, title, body, status FROM ops_exceptions WHERE id = $1 AND school_id = $2`, [exceptionId, schoolId])).rows[0] : null;
    if (cmd.op === 'open') {
      if (!e) return (await reply(schoolId, phone, role, `${item.title}\n${item.link ? appUrl(item.link) : appUrl('/ops')}`), true);
      return (await reply(schoolId, phone, role, `*${e.title}*\n\n${String(e.body || '').slice(0, 900)}\n\n${itemLink(e.id)}`), true);
    }
    if (!e) return (await reply(schoolId, phone, role, `"${oneLine(item.title, 120)}" closes by itself once the work is done. Open: ${item.link ? appUrl(item.link) : appUrl('/ops')}`), true);
    if (!['open', 'snoozed'].includes(e.status)) return (await reply(schoolId, phone, role, 'That item is already closed.'), true);
    if (cmd.op === 'snooze') {
      await pool.query(`UPDATE ops_exceptions SET status = 'snoozed', snoozed_until = NOW() + INTERVAL '24 hours' WHERE id = $1`, [e.id]);
      await audit({ schoolId, actorType: 'user', actorId: user.teacher_id, action: 'exception.snoozed', entityType: 'ops_exception', entityId: e.id, detail: { hours: 24, title: e.title, via: 'whatsapp' } });
      return (await reply(schoolId, phone, role, `Snoozed for a day: ${oneLine(e.title, 120)}`), true);
    }
    if (cmd.op === 'done') {
      await pool.query(`UPDATE ops_exceptions SET status = 'resolved', resolved_at = NOW(), resolved_by = $2, resolution_note = 'Closed on WhatsApp' WHERE id = $1`, [e.id, user.teacher_id]);
      await audit({ schoolId, actorType: 'user', actorId: user.teacher_id, action: 'exception.resolved', entityType: 'ops_exception', entityId: e.id, detail: { title: e.title, via: 'whatsapp' } });
      return (await reply(schoolId, phone, role, `Closed: ${oneLine(e.title, 120)} ✅`), true);
    }
  } catch (err) {
    console.error('[opsAlerts] command failed:', err);
    await reply(schoolId, phone, role, `That could not be done: ${err.message}`);
    return true;
  }
  return false;
}

export default { pushExceptionAlert, pushPendingAlerts, runMidDayDigest, handleOpsReply, parseOpsCommand };
