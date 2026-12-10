import pool from '../config/db.js';
import { sendTemplateMessage, sendTextMessage } from './whatsappService.js';
import { raiseException, audit, recordRun } from './opsService.js';
import { nameForNumber, staffForNumber } from '../utils/staffNumbers.js';

// ------------------------------------------------------------------
// WhatsApp to SCHOOL STAFF (class teacher, principal, operator).
//
// Staff are outside the 24-hour window most of the time, so every staff
// message goes out as an approved Utility template first. If the template
// is missing / not approved yet, a plain text is tried (that works when the
// staff member wrote to the school number in the last 24 hours).
//
// Every attempt is written to staff_whatsapp_messages and to the Activity
// log ("Messages sent"), and Meta's delivery webhook later updates its
// status — so nothing fails silently (W-10, bug 4).
//
// Templates to create in Meta (Utility, English):
//   parent_message_alert  "Hi {{1}}, message from a parent: {{2}}. Please check the Waynur app."
//   ops_alert             see services/opsAlerts.js
// ------------------------------------------------------------------

export const PARENT_ALERT_TEMPLATE = process.env.WHATSAPP_PARENT_ALERT_TEMPLATE || 'parent_message_alert';
// Free-form messages (broadcasts, class notes, staff notices) only reach
// people who wrote to the school in the last 24 hours; everyone else needs
// an approved template. Utility, English:
//   school_notice  "Message from {{1}}: {{2}}"
export const SCHOOL_NOTICE_TEMPLATE = process.env.WHATSAPP_SCHOOL_NOTICE_TEMPLATE || 'school_notice';

// Sends a free-text notice the way Meta allows outside the 24-hour window:
// the school_notice template first, a plain text if that template is not
// approved yet. Throws only when both fail. Returns the Meta response.
export async function sendNoticeMessage(schoolId, toPhone, { from, text }) {
  const to = digits(toPhone);
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  try {
    return await sendTemplateMessage(schoolId, to, SCHOOL_NOTICE_TEMPLATE, 'en', [from || 'your school', flat.length > 1000 ? `${flat.slice(0, 997)}…` : flat]);
  } catch (templateErr) {
    try {
      return await sendTextMessage(schoolId, to, text);
    } catch (textErr) {
      const reason = metaError(templateErr);
      textErr.message = `template ${SCHOOL_NOTICE_TEMPLATE}: ${reason} | text: ${metaError(textErr)}`;
      throw textErr;
    }
  }
}

export const maskPhone = (p) => (p ? `••••${String(p).replace(/\D/g, '').slice(-4)}` : '');
const digits = (p) => String(p || '').replace(/\D/g, '');
const e164 = (p) => (digits(p) ? `+${digits(p)}` : null);

function metaError(err) {
  return err?.response?.data?.error?.error_data?.details || err?.response?.data?.error?.message || err?.message || 'unknown error';
}

// Sends one message to one staff number. Returns { ok, via, waMessageId, error, id }.
export async function sendStaffWhatsApp({
  schoolId,
  phone,
  kind,
  template = null,
  params = [],
  buttons = [],
  fallbackText = null,
  recipientRole = 'staff',
  recipientTeacherId = null,
  title = null,
  refType = null,
  refId = null,
}) {
  const to = digits(phone);
  if (!to) return { ok: false, error: 'no phone number' };
  let waMessageId = null;
  let via = null;
  let error = null;

  if (template) {
    try {
      const r = await sendTemplateMessage(schoolId, to, template, 'en', params, { buttons });
      waMessageId = r?.messages?.[0]?.id || null;
      via = 'template';
    } catch (err) {
      error = `template ${template}: ${metaError(err)}`;
    }
  }
  if (!via && fallbackText) {
    try {
      const r = await sendTextMessage(schoolId, to, fallbackText);
      waMessageId = r?.messages?.[0]?.id || null;
      via = 'text';
      // The text went through (they wrote to us in the last 24 h), but the
      // template problem still needs fixing before tomorrow.
    } catch (err) {
      error = [error, `text: ${metaError(err)}`].filter(Boolean).join(' | ');
    }
  }

  const ok = Boolean(via);
  const body = fallbackText || params.join(' · ');
  const auditRow = await pool
    .query(
      `INSERT INTO audit_log (school_id, actor_type, action, entity_type, entity_id, detail)
       VALUES ($1, 'system', $2, $3, $4, $5) RETURNING id`,
      [schoolId, ok ? 'whatsapp.staff_sent' : 'whatsapp.staff_failed', refType, refId, JSON.stringify({
        kind, to: maskPhone(to), role: recipientRole, title: title || String(body).slice(0, 160), status: ok ? 'sent' : 'failed', via, template, error,
      })]
    )
    .then((r) => r.rows[0]?.id)
    .catch(() => null);
  const row = await pool
    .query(
      `INSERT INTO staff_whatsapp_messages (school_id, direction, phone, recipient_role, recipient_teacher_id, kind, template, body, wa_message_id, status, error, audit_id, ref_type, ref_id)
       VALUES ($1, 'out', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
      [schoolId, e164(to), recipientRole, recipientTeacherId, kind, via === 'template' ? template : null, String(body).slice(0, 4000), waMessageId, ok ? 'sent' : 'failed', error, auditRow, refType, refId]
    )
    .then((r) => r.rows[0]?.id)
    .catch((err) => {
      console.error('[staffAlerts] log failed:', err.message);
      return null;
    });

  if (!ok) {
    console.error(`[staffAlerts] ${kind} to ${maskPhone(to)} failed (school ${schoolId}): ${error}`);
    // One deduped medium item per kind, so the Control Center shows it.
    // Source whatsapp_staff is never pushed to WhatsApp (it would loop).
    await raiseException({
      schoolId,
      source: 'whatsapp_staff',
      severity: 'medium',
      title: `WhatsApp to staff could not be sent (${kind.replace(/_/g, ' ')})`,
      body: `To ${recipientRole} ${maskPhone(to)}: ${String(title || body).slice(0, 200)}\n\nReason: ${error}\n\n${
        /132001|does not exist|not found|template/i.test(error || '')
          ? `The WhatsApp template "${template}" is probably not created or not approved yet in Meta (Utility, English).`
          : 'Check the number on the staff record / Control Center → Daily report, and that the staff member has not blocked the school number.'
      }`,
      entityType: refType,
      entityId: refId,
      dedupeKey: `staff_wa_failed:${kind}`,
    });
  } else if (via === 'text' && template) {
    console.warn(`[staffAlerts] ${kind}: template ${template} failed, sent as text instead (${error})`);
  }
  return { ok, via, waMessageId, error, id: row };
}

// Incoming message from a staff number (reply to an alert / the plan).
export async function logStaffInbound({ schoolId, phone, body, waMessageId, role = 'staff' }) {
  const auditRow = await pool
    .query(
      `INSERT INTO audit_log (school_id, actor_type, action, detail) VALUES ($1, 'system', 'whatsapp.staff_reply', $2) RETURNING id`,
      [schoolId, JSON.stringify({ from: maskPhone(phone), role, title: String(body || '').slice(0, 200), status: 'received' })]
    )
    .then((r) => r.rows[0]?.id)
    .catch(() => null);
  await pool
    .query(
      `INSERT INTO staff_whatsapp_messages (school_id, direction, phone, recipient_role, kind, body, wa_message_id, status, audit_id)
       VALUES ($1, 'in', $2, $3, 'inbound', $4, $5, 'received', $6)`,
      [schoolId, e164(phone), role, String(body || '').slice(0, 4000), waMessageId || null, auditRow]
    )
    .catch((err) => console.error('[staffAlerts] inbound log failed:', err.message));
}

const STATUS_RANK = { sent: 1, delivered: 2, read: 3, failed: 4 };

// Meta status webhook → staff message status (and the matching Activity log row).
export async function recordStaffDeliveryStatus(s) {
  const status = ['sent', 'delivered', 'read', 'failed'].includes(s?.status) ? s.status : null;
  if (!status || !s.id) return null;
  const reason = status === 'failed' ? s.errors?.[0]?.error_data?.details || s.errors?.[0]?.title || s.errors?.[0]?.message || 'not delivered' : null;
  const r = await pool.query(
    `UPDATE staff_whatsapp_messages SET status = $2, error = COALESCE($3, error), updated_at = NOW()
      WHERE wa_message_id = $1 AND direction = 'out'
        AND (CASE status WHEN 'failed' THEN 4 WHEN 'read' THEN 3 WHEN 'delivered' THEN 2 ELSE 1 END) < $4
      RETURNING id, school_id, kind, phone, recipient_role, audit_id, body`,
    [s.id, status, reason, STATUS_RANK[status]]
  );
  for (const row of r.rows) {
    if (row.audit_id) {
      await pool
        .query(
          `UPDATE audit_log SET action = CASE WHEN $2 = 'failed' THEN 'whatsapp.staff_failed' ELSE action END,
                  detail = detail || jsonb_build_object('status', $2::text) || CASE WHEN $3::text IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('error', $3::text) END
            WHERE id = $1`,
          [row.audit_id, status, reason]
        )
        .catch(() => {});
    }
    if (status === 'failed') {
      await raiseException({
        schoolId: row.school_id,
        source: 'whatsapp_staff',
        severity: row.kind === 'daily_report' || row.kind === 'daily_plan' ? 'high' : 'medium',
        title: `WhatsApp to the ${row.recipient_role || 'staff'} was not delivered (${row.kind.replace(/_/g, ' ')})`,
        body: `${maskPhone(row.phone)}: ${reason}\n\n"${String(row.body || '').slice(0, 200)}"\n\nMeta could not deliver it. The number may be wrong, not on WhatsApp, or has blocked the school number.`,
        dedupeKey: `staff_wa_undelivered:${row.kind}:${row.phone}`,
      });
    }
  }
  return r.rowCount;
}

// ---------- Parent message → staff (bug 4) ----------

async function staffRecipients(schoolId, audience, classId) {
  const out = [];
  if (audience.includes('class_teacher') && classId) {
    const t = await pool.query(
      `SELECT t.id, t.name, COALESCE(t.whatsapp_number, t.phone) AS whatsapp_number, t.whatsapp_opt_in_status FROM classes c JOIN teachers t ON t.id = c.class_teacher_id WHERE c.id = $1 AND c.school_id = $2`,
      [classId, schoolId]
    );
    const teacher = t.rows[0];
    if (teacher?.whatsapp_number && teacher.whatsapp_opt_in_status === 'OPTED_IN') {
      out.push({ role: 'class_teacher', name: teacher.name, phone: teacher.whatsapp_number, teacherId: teacher.id });
    } else if (teacher) {
      out.push({ role: 'class_teacher', name: teacher.name, phone: null, teacherId: teacher.id, skipped: teacher.whatsapp_number ? 'WhatsApp opt-in is off on their staff record' : 'no phone or WhatsApp number on the staff record' });
    }
  }
  if (audience.includes('principal') || audience.includes('operator')) {
    // Bug 3: number from Daily report settings, and the name of whoever that
    // number belongs to on the staff list (never another person's name).
    const s = await pool.query(`SELECT principal_digest_phone, operator_digest_phone FROM school_settings WHERE school_id = $1`, [schoolId]);
    const staff = await pool.query(`SELECT id, role, name, phone, whatsapp_number FROM teachers WHERE school_id = $1 ORDER BY id`, [schoolId]);
    const add = (role, phone) => {
      if (!phone) return;
      const owner = staffForNumber(staff.rows, phone, role);
      out.push({ role, name: nameForNumber(staff.rows, phone, role), phone, teacherId: owner?.id || null });
    };
    if (audience.includes('principal')) add('principal', s.rows[0]?.principal_digest_phone);
    if (audience.includes('operator')) add('operator', s.rows[0]?.operator_digest_phone);
  }
  // The same person can be class teacher and principal: one message per number.
  const seen = new Set();
  return out.filter((r) => {
    if (!r.phone) return true;
    const k = digits(r.phone);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// audience: any of 'class_teacher', 'principal', 'operator'.
// Never throws: a failed staff alert must not stop the parent's reply.
export async function notifyStaff({ schoolId, audience = ['class_teacher'], kind, classId = null, studentId = null, summary }) {
  const startedAt = new Date();
  try {
    const recipients = await staffRecipients(schoolId, audience, classId);
    let sent = 0;
    let failed = 0;
    for (const r of recipients) {
      if (!r.phone) {
        failed += 1;
        await raiseException({
          schoolId,
          source: 'whatsapp_staff',
          severity: kind === 'safety' ? 'high' : 'medium',
          title: `Class teacher ${r.name} could not be told on WhatsApp`,
          body: `${r.skipped}. Parent's message: ${String(summary).slice(0, 250)}\n\nFix: Admin → Staff → edit ${r.name} → turn on "WhatsApp alerts" (or "Opt in all staff"). A teacher who messages the school number is also opted in automatically.`,
          entityType: 'teacher',
          entityId: r.teacherId,
          dedupeKey: `staff_no_wa:${r.teacherId}`,
        });
        continue;
      }
      const out = await sendStaffWhatsApp({
        schoolId,
        phone: r.phone,
        kind: 'parent_alert',
        template: PARENT_ALERT_TEMPLATE,
        params: [r.name, summary],
        fallbackText: `Hi ${r.name}, message from a parent: ${summary}. Please check the Waynur app.`,
        recipientRole: r.role,
        recipientTeacherId: r.teacherId || null,
        title: `${kind.replace(/_/g, ' ')}: ${String(summary).slice(0, 120)}`,
        refType: studentId ? 'student' : null,
        refId: studentId,
      });
      if (out.ok) sent += 1;
      else failed += 1;
    }
    if (!recipients.length) {
      await audit({ schoolId, action: 'whatsapp.staff_skipped', entityType: studentId ? 'student' : null, entityId: studentId, detail: { kind, title: 'No staff WhatsApp number to tell', error: `No ${audience.join(' / ')} number set (staff record or Control Center → Daily report).` } });
    }
    await recordRun({ key: 'staff_parent_alert', schoolId, status: failed && !sent ? 'failed' : failed ? 'partial' : 'success', startedAt, itemsTotal: recipients.length, itemsSucceeded: sent, itemsFailed: failed });
    return { sent, failed, recipients: recipients.length };
  } catch (err) {
    console.error('[staffAlerts] notifyStaff failed:', err.message);
    return { sent: 0, failed: 1, recipients: 0, error: err.message };
  }
}
