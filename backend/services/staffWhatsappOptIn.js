import pool from '../config/db.js';
import { normalizePhone } from '../utils/phone.js';
import { autoResolve, audit } from './opsService.js';

// ------------------------------------------------------------------
// Staff WhatsApp opt-in (Dec 10 bug report, bugs 1 and 2).
//
// teachers.whatsapp_opt_in_status defaults to OPTED_OUT, and until now the
// only screen that could change it was Class Manager. Admin → Staff → Edit
// had no opt-in at all, so parent messages never reached class teachers.
//
//   • The principal can turn it on per staff member or for everyone at once
//     (they vouch for the number, same as parent numbers).
//   • A staff member who messages the school number is opted in
//     automatically (school setting, on by default) — unless they themselves
//     replied STOP earlier. Their STOP always wins over automatic opt-in and
//     over "opt in everyone".
// ------------------------------------------------------------------

const digits = (p) => String(p || '').replace(/\D/g, '');

// The forms a stored number may be in (E.164 with +, bare digits).
export function phoneCandidates(phone) {
  const d = digits(phone);
  if (!d) return [];
  return [...new Set([normalizePhone(phone), `+${d}`, d].filter(Boolean))];
}

// Pure: may a staff member who just messaged us be opted in automatically?
export function shouldAutoOptIn({ autoOptInEnabled, status, optedOutSelf }) {
  if (!autoOptInEnabled) return false;
  if (status === 'OPTED_IN') return false;
  return !optedOutSelf;
}

// Finds the staff member behind an inbound number: WhatsApp number first,
// then the plain phone on the staff record (most staff only have a phone).
export async function findStaffByPhone(schoolId, fromCandidates) {
  const r = await pool.query(
    `SELECT id, name, role, phone, whatsapp_number, whatsapp_opt_in_status,
            COALESCE(whatsapp_opted_out_self, FALSE) AS whatsapp_opted_out_self
       FROM teachers
      WHERE school_id = $1 AND (whatsapp_number = ANY($2::text[]) OR phone = ANY($2::text[]))
      ORDER BY (whatsapp_number = ANY($2::text[])) DESC,
               CASE role WHEN 'principal' THEN 0 WHEN 'operator' THEN 1 WHEN 'teacher' THEN 2 ELSE 3 END, id
      LIMIT 1`,
    [schoolId, fromCandidates]
  );
  return r.rows[0] || null;
}

export async function staffAutoOptInEnabled(schoolId) {
  const r = await pool.query(`SELECT COALESCE(staff_auto_opt_in, TRUE) AS on FROM school_settings WHERE school_id = $1`, [schoolId]);
  return r.rows[0] ? r.rows[0].on : true;
}

// Set one staff member's WhatsApp number + opt-in.
// by: 'principal' (Staff screen), 'staff_message' (auto, first message),
//     'staff_keyword' (they replied STOP / START).
export async function setStaffWhatsApp({ schoolId, teacherId, optIn, whatsappNumber = undefined, by = 'principal', actorId = null }) {
  const status = optIn ? 'OPTED_IN' : 'OPTED_OUT';
  // Their own STOP is remembered so automatic opt-in never overrides it; a
  // principal turning it back on, or their own START, clears it.
  const optedOutSelf = by === 'staff_keyword' ? !optIn : optIn ? false : null;
  const r = await pool.query(
    `UPDATE teachers SET
        whatsapp_number = CASE
          WHEN $3::text IS NOT NULL THEN $3::text
          WHEN $4::boolean AND whatsapp_number IS NULL THEN phone
          ELSE whatsapp_number END,
        whatsapp_opt_in_status = $5,
        whatsapp_opted_out_self = COALESCE($6::boolean, whatsapp_opted_out_self)
      WHERE id = $1 AND school_id = $2
      RETURNING id, name, phone, whatsapp_number, whatsapp_opt_in_status, whatsapp_opted_out_self`,
    [teacherId, schoolId, whatsappNumber || null, Boolean(optIn), status, optedOutSelf]
  );
  const row = r.rows[0] || null;
  if (!row) return null;
  if (optIn) await autoResolve(`staff_no_wa:${teacherId}`, { schoolId, note: 'Staff WhatsApp opt-in turned on' });
  await audit({
    schoolId,
    actorType: by === 'principal' ? 'user' : 'system',
    actorId,
    action: optIn ? 'staff.whatsapp_opted_in' : 'staff.whatsapp_opted_out',
    entityType: 'teacher',
    entityId: teacherId,
    detail: { name: row.name, by },
  }).catch(() => {});
  return row;
}

// "Opt in all staff": everyone with a phone or WhatsApp number, except
// people who replied STOP themselves. teacherIds = null means all staff.
export async function bulkOptInStaff({ schoolId, teacherIds = null, actorId = null }) {
  const r = await pool.query(
    `UPDATE teachers SET whatsapp_number = COALESCE(whatsapp_number, phone), whatsapp_opt_in_status = 'OPTED_IN'
      WHERE school_id = $1
        AND ($2::int[] IS NULL OR id = ANY($2::int[]))
        AND whatsapp_opt_in_status <> 'OPTED_IN'
        AND COALESCE(whatsapp_opted_out_self, FALSE) = FALSE
        AND COALESCE(whatsapp_number, phone) IS NOT NULL
      RETURNING id, name`,
    [schoolId, teacherIds && teacherIds.length ? teacherIds.map(Number) : null]
  );
  const skipped = await pool.query(
    `SELECT id, name,
            CASE WHEN COALESCE(whatsapp_opted_out_self, FALSE) THEN 'replied STOP on WhatsApp' ELSE 'no phone number' END AS reason
       FROM teachers
      WHERE school_id = $1 AND ($2::int[] IS NULL OR id = ANY($2::int[])) AND whatsapp_opt_in_status <> 'OPTED_IN'
      ORDER BY name`,
    [schoolId, teacherIds && teacherIds.length ? teacherIds.map(Number) : null]
  );
  for (const t of r.rows) await autoResolve(`staff_no_wa:${t.id}`, { schoolId, note: 'Staff WhatsApp opt-in turned on' });
  if (r.rowCount) {
    await audit({ schoolId, actorType: 'user', actorId, action: 'staff.whatsapp_bulk_opt_in', entityType: 'teacher', detail: { opted_in: r.rowCount, names: r.rows.map((t) => t.name).slice(0, 50) } }).catch(() => {});
  }
  return { opted_in: r.rowCount, staff: r.rows, skipped: skipped.rows };
}

// A staff number that wrote to the school number before it was recognised
// got an admission enquiry. Close it so no follow-ups go to the teacher.
export async function closeStaffEnquiries(schoolId, candidates) {
  const r = await pool.query(
    `UPDATE admission_enquiries
        SET stage = 'lost', lost_reason = 'staff number', next_followup_at = NULL, updated_at = NOW(),
            notes = CONCAT_WS(E'\\n', notes, 'Closed automatically: this number belongs to a staff member.')
      WHERE school_id = $1 AND phone = ANY($2::text[]) AND stage IN ('new', 'qualifying') AND converted_student_id IS NULL
      RETURNING id`,
    [schoolId, candidates]
  );
  return r.rowCount;
}
