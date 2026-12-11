import express from 'express';
import { istToday } from '../utils/aiAutomation.js';
import pool from '../config/db.js';
import { attendanceQueue, ESCALATION_DELAY_MS } from '../config/queue.js';
import { requireAuth, requireStaff, requireRoles } from '../middleware/auth.js';
import { studentsInSchool } from '../utils/tenant.js';
import { sendTemplateMessage } from '../services/whatsappService.js';
import { recordRun, raiseException, audit } from '../services/opsService.js';
import { absenceAlertErrorSummary } from '../utils/absenceAlertSummary.js';
import { CLASS_LABEL_SQL } from '../utils/classLabel.js';

const ATTENDANCE_STATUSES = ['present', 'absent', 'late'];

const router = express.Router();

// Meta requires an approved template for the first outbound message in a
// conversation window — must match a template approved in WhatsApp Business
// Manager for this number. Kept in sync with workers/attendanceWorker.js.
const ABSENCE_TEMPLATE_NAME = process.env.WHATSAPP_ABSENCE_TEMPLATE || 'student_absence_alert';

// Sends the absence WhatsApp message right now and logs the outcome.
// Previously this was queued (attendanceQueue.add('sendAbsentNotification', ...))
// for workers/attendanceWorker.js to pick up — but that worker only runs if
// something keeps a persistent Node process alive to host the BullMQ Worker
// listener. Vercel serverless functions don't: each request is a fresh,
// short-lived invocation, so queued jobs sat in Redis and were never
// processed. Sending inline here means the API response itself reflects
// whether the message actually went out.
// BullMQ's queue.add() waits forever while Redis is unreachable (the shared
// connection uses maxRetriesPerRequest: null), which used to hang the whole
// "mark attendance" request. Give it a few seconds, then carry on without the
// voice-call escalation and say so in the log.
const QUEUE_ADD_TIMEOUT_MS = 4000;
async function queueAddWithTimeout(name, data, opts) {
  let timer;
  try {
    return await Promise.race([
      attendanceQueue.add(name, data, opts),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Redis unavailable — voice-call escalation not scheduled')), QUEUE_ADD_TIMEOUT_MS); }),
    ]);
  } catch (err) {
    console.error(`[attendance] ${name} not queued:`, err.message);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function sendAbsentNotificationNow({ attendanceId, parent, studentId, schoolId }) {
  let status = 'SENT';
  let error = null;
  let waMessageId = null;
  try {
    const result = await sendTemplateMessage(
      schoolId,
      parent.phone,
      ABSENCE_TEMPLATE_NAME,
      'en',
      [parent.student_name]
    );
    // Kept so Meta's later "failed" report can be matched to this alert.
    waMessageId = result?.messages?.[0]?.id || null;
  } catch (err) {
    console.error(`WhatsApp send failed for attendance ${attendanceId}:`, err.message);
    status = 'FAILED';
    // Meta's own reason (e.g. "(#200) You do not have the necessary
    // permissions…") is far more useful than axios's "status code 403".
    const meta = err.response?.data?.error?.message;
    error = meta ? `WhatsApp ${err.response.status}: ${meta}` : err.message || 'WhatsApp send failed';
  }

  const logRes = await pool.query(
    `INSERT INTO notification_log (attendance_id, parent_id, type, status, wa_message_id, delivery_error)
     VALUES ($1, $2, 'whatsapp', $3, $4, $5) RETURNING id`,
    [attendanceId, parent.id, status, waMessageId, error]
  );
  const notificationLogId = logRes.rows[0].id;

  // The voice-call escalation genuinely has to wait (parents get
  // ESCALATION_DELAY_MS to reply before we call) — that can't happen inside
  // this request, so it still goes on the queue. NOTE: this still depends on
  // workers/attendanceWorker.js actually running somewhere, which has the
  // exact same problem this function was written to fix for the immediate
  // send — see the deployment note in the PR/chat before assuming escalation
  // calls are firing in production.
  await queueAddWithTimeout(
    'escalateToVoiceCall',
    {
      attendanceId,
      parentId: parent.id,
      parentPhone: parent.phone,
      parentLanguage: parent.preferred_language,
      studentName: parent.student_name,
      notificationLogId,
    },
    { delay: ESCALATION_DELAY_MS }
  );

  return { student_id: studentId, whatsapp_status: status, notification_log_id: notificationLogId, error };
}

// Control Center reporting for the inline absence-alert send. Never throws.
async function reportAbsenceAlertOutcome({ schoolId, notifications, unreachable, toNotify, startedAt, userId }) {
  try {
    const failed = notifications.filter((n) => n.whatsapp_status !== 'SENT');
    const total = notifications.length + unreachable.length;
    if (total === 0) return;
    const succeeded = notifications.length - failed.length;
    await recordRun({
      key: 'attendance_alert',
      schoolId,
      status: failed.length + unreachable.length === 0 ? 'success' : succeeded > 0 ? 'partial' : 'failed',
      startedAt,
      itemsTotal: total,
      itemsSucceeded: succeeded,
      itemsFailed: failed.length + unreachable.length,
      errorSummary: absenceAlertErrorSummary(notifications, unreachable),
    });

    for (const n of notifications) {
      await audit({ schoolId, actorType: 'system', action: n.whatsapp_status === 'SENT' ? 'whatsapp.absence_alert_sent' : 'whatsapp.absence_alert_failed', entityType: 'student', entityId: n.student_id, detail: { triggered_by: userId, error: n.error || null } });
    }

    const nameOf = new Map(toNotify.map((t) => [t.studentId, t.parent.student_name]));
    const missingNames = unreachable.filter((u) => !u.studentName).map((u) => u.studentId);
    if (missingNames.length) {
      const r = await pool.query('SELECT id, name FROM students WHERE id = ANY($1::int[]) AND school_id = $2', [missingNames, schoolId]);
      for (const row of r.rows) {
        const u = unreachable.find((x) => x.studentId === row.id);
        if (u) u.studentName = row.name;
      }
    }
    for (const n of failed) {
      await raiseException({
        schoolId,
        source: 'attendance',
        severity: 'high',
        title: `Absence alert not delivered: ${nameOf.get(n.student_id) || `student #${n.student_id}`}`,
        body: `The WhatsApp absence alert for today could not be sent${n.error ? ` (${n.error})` : ''}. Please call the parent directly.`,
        entityType: 'student',
        entityId: n.student_id,
        dedupeKey: `absence_alert_failed:${n.student_id}:${istToday()}`,
      });
    }
    for (const u of unreachable) {
      await raiseException({
        schoolId,
        source: 'attendance',
        severity: 'medium',
        title: `Absent student's parent can't be messaged: ${u.studentName || `student #${u.studentId}`}`,
        body: u.reason === 'no_parent_linked'
          ? 'This student has no parent linked, so no absence alert was sent. Link a parent with a phone number in the student record, and call home today.'
          : 'The parent has not opted in to WhatsApp, so no absence alert was sent. Call the parent today and ask them to opt in.',
        entityType: 'student',
        entityId: u.studentId,
        dedupeKey: `absence_unreachable:${u.studentId}:${istToday()}`,
      });
    }
  } catch (err) {
    console.error('[ops] reportAbsenceAlertOutcome failed:', err.message);
  }
}

// Mark attendance & send the WhatsApp -> (delayed) voice-call escalation
// flow for any student marked absent whose parent is OPTED_IN.
// Teachers, the principal and the operator mark attendance. Students used to
// be able to call this and mark anyone present or absent.
router.post('/mark', requireAuth, requireRoles('teacher', 'principal', 'operator'), async (req, res) => {
  const school_id = req.user.school_id; // trust the token, not the body
  const { records } = req.body; // [{ student_id, status }]

  if (!Array.isArray(records) || records.length === 0) {
    return res.status(400).json({ error: 'records array is required' });
  }
  if (records.some((r) => !r || !r.student_id || !ATTENDANCE_STATUSES.includes(r.status))) {
    return res.status(400).json({ error: 'Each record needs a student_id and a status of present, absent or late' });
  }
  // attendance is unique on (student_id, date) with no school in it, so an
  // id from another school would have rewritten that school's register.
  if (!(await studentsInSchool(school_id, records.map((r) => r.student_id)))) {
    return res.status(400).json({ error: 'Some students are not in your school' });
  }

  const client = await pool.connect();
  let toNotify = [];
  const unreachable = [];
  try {
    await client.query('BEGIN');

    for (const record of records) {
      const attRes = await client.query(
        `INSERT INTO attendance (school_id, student_id, status, marked_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (student_id, date) DO UPDATE SET status = EXCLUDED.status
         RETURNING id`,
        [school_id, record.student_id, record.status, req.user.teacher_id]
      );
      const attendanceId = attRes.rows[0].id;

      if (record.status === 'absent') {
        const parentRes = await client.query(
          `SELECT p.id, p.name AS parent_name, p.phone, p.opt_in_status, p.preferred_language, s.name AS student_name
           FROM students s
           JOIN parents p ON s.parent_id = p.id
           WHERE s.id = $1 AND s.school_id = $2`,
          [record.student_id, school_id]
        );
        const parent = parentRes.rows[0];

        // Saving the register again (one correction, then "Save" for the
        // whole class) used to re-send the alert and queue a second voice
        // call for every absent child. One alert per absence.
        const already = await client.query(
          `SELECT 1 FROM notification_log WHERE attendance_id = $1 AND type = 'whatsapp' AND status <> 'FAILED' LIMIT 1`,
          [attendanceId]
        );
        if (already.rowCount) continue;

        // STRICT COMPLIANCE GATE — only ever contact OPTED_IN parents,
        // enforced here at the query/insert level, not just in the UI.
        if (parent && parent.opt_in_status === 'OPTED_IN') {
          toNotify.push({ attendanceId, parent, studentId: record.student_id, schoolId: school_id });
        } else {
          // Previously skipped silently: the child is absent and nobody at
          // home will hear about it. Surfaced to the operator after COMMIT.
          unreachable.push({ studentId: record.student_id, attendanceId, reason: parent ? 'parent_not_opted_in' : 'no_parent_linked', studentName: parent?.student_name || null });
        }
      }
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Attendance mark error:', err);
    return res.status(500).json({ error: 'Internal Server Error' });
  } finally {
    client.release();
  }

  // Sent after COMMIT, outside the DB transaction/connection: attendance is
  // marked either way, and a slow or failed WhatsApp send must never roll
  // back attendance that was already successfully recorded. Sent in
  // parallel rather than one-by-one so marking a full class's absences
  // doesn't serialize N sequential WhatsApp API calls into one slow request.
  const startedAt = new Date();
  // allSettled, not all: one parent's escalation-queue failure (e.g. Redis
  // down) must not turn the whole request into a 500 after attendance has
  // already been committed, nor hide the other parents' results.
  const settled = await Promise.allSettled(toNotify.map(sendAbsentNotificationNow));
  const notifications = settled.map((r, i) =>
    r.status === 'fulfilled'
      ? r.value
      : { student_id: toNotify[i].studentId, whatsapp_status: 'ERROR', error: r.reason?.message || String(r.reason) }
  );

  await reportAbsenceAlertOutcome({ schoolId: school_id, notifications, unreachable, toNotify, startedAt, userId: req.user.teacher_id });

  res.status(200).json({ success: true, message: 'Attendance processed.', notifications });
});

// Today's attendance for every class in the school, for the principal's
// Student Attendance page: how many are present, absent, late, and how many
// have not been marked yet.
router.get('/summary/today', requireAuth, requireStaff, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT c.id AS class_id, ${CLASS_LABEL_SQL} AS class_name,
              COUNT(s.id)::int AS students,
              COUNT(*) FILTER (WHERE a.status = 'present')::int AS present,
              COUNT(*) FILTER (WHERE a.status = 'absent')::int AS absent,
              COUNT(*) FILTER (WHERE a.status = 'late')::int AS late,
              COUNT(s.id) FILTER (WHERE a.id IS NULL)::int AS unmarked
       FROM classes c
       LEFT JOIN students s ON s.class_id = c.id AND s.school_id = c.school_id
       LEFT JOIN attendance a ON a.student_id = s.id AND a.date = CURRENT_DATE
       WHERE c.school_id = $1
       GROUP BY c.id, c.name, c.section
       ORDER BY c.name, c.section NULLS FIRST`,
      [req.user.school_id]
    );
    res.json({ success: true, data: result.rows });
  } catch (err) {
    console.error('Attendance summary error:', err);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

router.get('/today/:classId', requireAuth, requireStaff, async (req, res) => {
  const school_id = req.user.school_id;
  const { classId } = req.params;
  try {
    const result = await pool.query(
      `SELECT s.id AS student_id, s.name, a.status
       FROM students s
       LEFT JOIN attendance a ON a.student_id = s.id AND a.date = CURRENT_DATE
       WHERE s.class_id = $1 AND s.school_id = $2
       ORDER BY s.name`,
      [classId, school_id]
    );
    res.json({ success: true, data: result.rows });
  } catch (err) {
    console.error('Fetch today attendance error:', err);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

export default router;
