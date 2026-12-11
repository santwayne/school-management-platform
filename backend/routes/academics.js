import express from 'express';
import bcrypt from 'bcryptjs';
import pool from '../config/db.js';
import { requireAuth, requirePrincipal, requireLibrary, requireStaff } from '../middleware/auth.js';
import { normalizePhone } from '../utils/phone.js';
import { audit } from '../services/opsService.js';
import { assertCapacity } from '../services/billingService.js';
import { MAX_STAFF_IMPORT_ROWS, generateTempPassword, validateStaffRows, cleanStaffEmail } from '../utils/staffImport.js';
import { send as sendNotification } from '../services/notificationService.js';
import { setStaffWhatsApp, bulkOptInStaff } from '../services/staffWhatsappOptIn.js';

const router = express.Router();

// POST /api/academics/classes — create a class for this school
router.post('/classes', requireAuth, requirePrincipal, async (req, res) => {
  const { name } = req.body;
  const schoolId = req.user.school_id;

  if (!name || name.trim() === '') {
    return res.status(400).json({ error: 'Class name is required.' });
  }

  try {
    // No DB-level unique constraint on classes(school_id, name) — unlike
    // subjects, which already has one and uses ON CONFLICT below. Checked
    // in the app instead of adding one blind: any school that already has
    // case-different duplicate class names (this bug's own prior effect)
    // would fail a migration that tried to add a unique index outright.
    const dup = await pool.query(
      'SELECT id FROM classes WHERE school_id = $1 AND LOWER(name) = LOWER($2)',
      [schoolId, name.trim()]
    );
    if (dup.rows.length > 0) {
      return res.status(409).json({ error: 'A class with this name already exists.' });
    }
    const { rows } = await pool.query(
      `INSERT INTO classes (school_id, name) VALUES ($1, $2) RETURNING *`,
      [schoolId, name.trim()]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/academics/classes — list classes for this school
router.get('/classes', requireAuth, requireStaff, async (req, res) => {
  const schoolId = req.user.school_id;
  try {
    const { rows } = await pool.query('SELECT * FROM classes WHERE school_id = $1 ORDER BY name ASC', [schoolId]);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/academics/teachers — list teachers for this school (for assignment dropdowns)
router.get('/teachers', requireAuth, requireStaff, async (req, res) => {
  const schoolId = req.user.school_id;
  try {
    const { rows } = await pool.query(
      `SELECT id, name, email, phone, role, whatsapp_number, whatsapp_opt_in_status,
              COALESCE(whatsapp_opted_out_self, FALSE) AS whatsapp_opted_out_self
         FROM teachers WHERE school_id = $1 ORDER BY name ASC`,
      [schoolId]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/academics/subjects — create a subject for this school
router.post('/subjects', requireAuth, requirePrincipal, async (req, res) => {
  const { name } = req.body;
  const schoolId = req.user.school_id;

  if (!name || name.trim() === '') {
    return res.status(400).json({ error: 'Subject name is required.' });
  }

  try {
    const { rows } = await pool.query(
      `INSERT INTO subjects (school_id, name)
       VALUES ($1, $2)
       ON CONFLICT (school_id, name) DO UPDATE SET name = EXCLUDED.name
       RETURNING *`,
      [schoolId, name.trim()]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/academics/subjects — list subjects for this school
router.get('/subjects', requireAuth, requireStaff, async (req, res) => {
  const schoolId = req.user.school_id;
  try {
    const { rows } = await pool.query('SELECT * FROM subjects WHERE school_id = $1 ORDER BY name ASC', [schoolId]);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/academics/assign-teacher — upsert a class+subject -> teacher assignment
router.post('/assign-teacher', requireAuth, requirePrincipal, async (req, res) => {
  const { class_id, subject_id, teacher_id } = req.body;
  const schoolId = req.user.school_id;

  if (!class_id || !subject_id || !teacher_id) {
    return res.status(400).json({ error: 'class_id, subject_id and teacher_id are required' });
  }

  try {
    // None of these three ids were previously checked against the caller's
    // own school. Since class_subject_teachers' conflict target is
    // (class_id, subject_id) with no school_id in it, an unscoped call could
    // silently overwrite a DIFFERENT school's existing assignment — not just
    // read across schools, but corrupt another school's data outright.
    const ownership = await pool.query(
      `SELECT
         (SELECT id FROM classes WHERE id = $1 AND school_id = $4) AS class_ok,
         (SELECT id FROM subjects WHERE id = $2 AND school_id = $4) AS subject_ok,
         (SELECT id FROM teachers WHERE id = $3 AND school_id = $4) AS teacher_ok`,
      [class_id, subject_id, teacher_id, schoolId]
    );
    const { class_ok, subject_ok, teacher_ok } = ownership.rows[0];
    if (!class_ok || !subject_ok || !teacher_ok) {
      return res.status(404).json({ error: 'Class, subject, or teacher not found for this school' });
    }

    const { rows } = await pool.query(
      `INSERT INTO class_subject_teachers (school_id, class_id, subject_id, teacher_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (class_id, subject_id)
       DO UPDATE SET teacher_id = EXCLUDED.teacher_id
       RETURNING *`,
      [schoolId, class_id, subject_id, teacher_id]
    );
    res.json({ success: true, assignment: rows[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/academics/class/:classId/roster — students + subject-teacher grid in one call
router.get('/class/:classId/roster', requireAuth, requireStaff, async (req, res) => {
  const { classId } = req.params;
  const schoolId = req.user.school_id;

  try {
    const studentsRes = await pool.query(
      `SELECT s.id, s.name, s.login_id, s.parent_id, p.name AS parent_name
       FROM students s
       LEFT JOIN parents p ON p.id = s.parent_id
       WHERE s.class_id = $1 AND s.school_id = $2 ORDER BY s.name ASC`,
      [classId, schoolId]
    );

    const gridRes = await pool.query(
      `SELECT cst.subject_id, s.name as subject_name, cst.teacher_id, t.name as teacher_name
       FROM class_subject_teachers cst
       JOIN subjects s ON cst.subject_id = s.id
       JOIN teachers t ON cst.teacher_id = t.id
       WHERE cst.class_id = $1 AND cst.school_id = $2`,
      [classId, schoolId]
    );

    res.json({ students: studentsRes.rows, assignments: gridRes.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/academics/students/bulk — bulk-insert students into a class
router.post('/students/bulk', requireAuth, requirePrincipal, async (req, res) => {
  const { class_id, students } = req.body; // Array of { name, parent_phone }
  const schoolId = req.user.school_id;

  if (!class_id || !Array.isArray(students) || students.length === 0) {
    return res.status(400).json({ error: 'class_id and a non-empty students array are required' });
  }

  // Plan limit, enforced server-side (was UI-only).
  try {
    await assertCapacity(schoolId, { addStudents: students.length });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ error: err.message, code: err.code });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // class_id was never checked against the caller's own school — without
    // this, a principal could bulk-insert students into a class belonging
    // to a different school by passing that class's id.
    const classCheck = await client.query('SELECT id FROM classes WHERE id = $1 AND school_id = $2', [class_id, schoolId]);
    if (classCheck.rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Class not found for this school' });
    }

    const provisioned = [];
    const welcomeTargets = [];

    for (const student of students) {
      if (!student.name || student.name.trim() === '') continue;

      let parentId = null;
      // Invalid/unrecognizable phone (see utils/phone.js) doesn't fail the
      // whole row — the student still gets created, just without a parent
      // linked, same as if parent_phone had been left blank.
      const phone = student.parent_phone ? normalizePhone(student.parent_phone) : null;
      if (phone) {
        // parents has no unique constraint on (school_id, phone) and name is
        // NOT NULL, so look up first rather than relying on ON CONFLICT.
        const existingParent = await client.query(
          'SELECT id FROM parents WHERE school_id = $1 AND phone = $2',
          [schoolId, phone]
        );
        if (existingParent.rowCount > 0) {
          parentId = existingParent.rows[0].id;
        } else {
          // opt_in_status = OPTED_IN here too — same principal-vouches rule as
          // the standalone Add Parent form below, so bulk-imported families
          // aren't silently stuck at the schema default of OPTED_OUT forever.
          const newParent = await client.query(
            `INSERT INTO parents (school_id, name, phone, opt_in_status) VALUES ($1, $2, $3, 'OPTED_IN') RETURNING id`,
            [schoolId, `Parent of ${student.name.trim()}`, phone]
          );
          parentId = newParent.rows[0].id;
        }
      }

      const randHex = Math.random().toString(36).substring(2, 6).toUpperCase();
      const loginId = `STD-${schoolId}-${randHex}`;
      // Every student previously got the identical PIN 1234 — trivially
      // guessable against any known login_id. Randomized per student instead;
      // still returned below so the teacher can hand it to the family.
      const defaultPin = String(Math.floor(1000 + Math.random() * 9000));
      const pinHash = await bcrypt.hash(defaultPin, 10);

      const studentRes = await client.query(
        `INSERT INTO students (school_id, class_id, name, login_id, pin_hash, parent_id)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, name, login_id`,
        [schoolId, class_id, student.name.trim(), loginId, pinHash, parentId]
      );

      provisioned.push({ ...studentRes.rows[0], defaultPin });
      if (parentId) welcomeTargets.push({ studentId: studentRes.rows[0].id, loginId, defaultPin });
    }

    await client.query('COMMIT');

    // Tell each family their child is on the portal (same message the Bulk
    // Upload screen sends). After COMMIT and best-effort: a WhatsApp failure
    // must never undo or fail the student creation.
    for (const t of welcomeTargets) {
      try {
        await sendNotification({
          triggerEvent: 'student_credentials',
          schoolId,
          recipients: [{ type: 'parent', studentId: t.studentId }],
          variables: { login_id: t.loginId, pin: t.defaultPin },
        });
      } catch (notifyErr) {
        console.error('student_credentials notification failed:', notifyErr.message);
      }
    }
    res.status(201).json({ success: true, inserted_count: provisioned.length, records: provisioned });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// GET /api/academics/my-classes — a teacher's own assigned class/subject list
router.get('/my-classes', requireAuth, requireStaff, async (req, res) => {
  const teacherId = req.user.teacher_id;
  const schoolId = req.user.school_id;

  if (!teacherId) {
    return res.status(403).json({ error: 'Teacher login required' });
  }

  try {
    const { rows } = await pool.query(
      `SELECT cst.class_id, c.name as class_name, cst.subject_id, s.name as subject_name
       FROM class_subject_teachers cst
       JOIN classes c ON cst.class_id = c.id
       JOIN subjects s ON cst.subject_id = s.id
       WHERE cst.teacher_id = $1 AND cst.school_id = $2`,
      [teacherId, schoolId]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/academics/my-incharge-classes — which class(es), if any, this
// teacher is the designated incharge of (classes.class_teacher_id). Separate
// from my-classes above (that's subject-teaching assignments via
// class_subject_teachers — a teacher can teach a class without being its
// incharge, or vice versa). Drives the "My Class" section in
// TeacherPortal.jsx (Item 4 of the build spec).
router.get('/my-incharge-classes', requireAuth, requireStaff, async (req, res) => {
  const teacherId = req.user.teacher_id;
  const schoolId = req.user.school_id;

  if (!teacherId) {
    return res.status(403).json({ error: 'Teacher login required' });
  }

  try {
    const { rows } = await pool.query(
      `SELECT id AS class_id, name AS class_name FROM classes WHERE school_id = $1 AND class_teacher_id = $2 ORDER BY name`,
      [schoolId, teacherId]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================
// Manage School CRUD — classes edit/delete, and full teacher/student/
// parent management. These didn't exist before; only create-class and
// bulk-student-import did. Added to support the Manage School page.
// ============================================================

router.patch('/classes/:id', requireAuth, requirePrincipal, async (req, res) => {
  const { name } = req.body;
  if (!name) return res.status(400).json({ error: 'name is required' });
  try {
    const dup = await pool.query(
      'SELECT id FROM classes WHERE school_id = $1 AND LOWER(name) = LOWER($2) AND id != $3',
      [req.user.school_id, name.trim(), req.params.id]
    );
    if (dup.rows.length > 0) {
      return res.status(409).json({ error: 'A class with this name already exists.' });
    }
    const result = await pool.query(
      'UPDATE classes SET name = $1 WHERE id = $2 AND school_id = $3 RETURNING *',
      [name, req.params.id, req.user.school_id]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Class not found' });
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/classes/:id', requireAuth, requirePrincipal, async (req, res) => {
  try {
    await pool.query('DELETE FROM classes WHERE id = $1 AND school_id = $2', [req.params.id, req.user.school_id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================
// Duplicate-class cleanup — pre-existing data problem: nothing enforced
// class-name uniqueness before the dup check added elsewhere in this file,
// so schools that hit that gap (or the onboarding wizard's own class-list
// bug, since fixed) ended up with real, separately-created duplicate rows
// like "Class 8A" x3. Deliberately conservative: only merges a duplicate
// that has NO data in any of the 15 other tables with a class_id FK — a
// class created by mistake with nothing in it. Anything with real academic
// history (homework, exams, fee structure, timetable, ...) is refused with
// a breakdown of exactly what's blocking it, rather than guessing how to
// migrate that data correctly.
// ============================================================

const CLASS_DEPENDENT_TABLES = [
  'homework', 'timetable_slots', 'lesson_plans', 'exams', 'fee_structures',
  'syllabus_calendar', 'syllabus_progress', 'performance_snapshots', 'class_notes',
  'student_optional_subject_assignments', 'student_leave_requests',
  'weekly_progress_summary_log', 'recurring_doubt_notification_log',
  'timetable_requirements', 'generated_tests',
];

// GET /api/academics/classes/duplicates — groups of classes in this school
// that share a case-insensitive name, each with counts of what's actually
// attached (so the admin can see at a glance which is the "real" one).
router.get('/classes/duplicates', requireAuth, requirePrincipal, async (req, res) => {
  try {
    const { rows: dupNames } = await pool.query(
      `SELECT LOWER(name) AS key FROM classes WHERE school_id = $1 GROUP BY LOWER(name) HAVING COUNT(*) > 1`,
      [req.user.school_id]
    );
    const groups = [];
    for (const { key } of dupNames) {
      const { rows: classes } = await pool.query(
        `SELECT c.id, c.name, c.class_teacher_id,
                (SELECT COUNT(*) FROM students s WHERE s.class_id = c.id) AS student_count,
                (SELECT COUNT(*) FROM class_subject_teachers cst WHERE cst.class_id = c.id) AS subject_assignment_count
         FROM classes c
         WHERE c.school_id = $1 AND LOWER(c.name) = $2
         ORDER BY c.id ASC`,
        [req.user.school_id, key]
      );
      groups.push({ name_key: key, classes });
    }
    res.json(groups);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/academics/classes/merge — { keep_class_id, duplicate_class_id }
router.post('/classes/merge', requireAuth, requirePrincipal, async (req, res) => {
  const { keep_class_id, duplicate_class_id } = req.body;
  const schoolId = req.user.school_id;
  if (!keep_class_id || !duplicate_class_id) {
    return res.status(400).json({ error: 'keep_class_id and duplicate_class_id are required' });
  }
  if (String(keep_class_id) === String(duplicate_class_id)) {
    return res.status(400).json({ error: 'keep_class_id and duplicate_class_id must be different classes' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const bothRes = await client.query(
      `SELECT id, LOWER(name) AS key FROM classes WHERE school_id = $1 AND id = ANY($2::int[])`,
      [schoolId, [keep_class_id, duplicate_class_id]]
    );
    if (bothRes.rowCount !== 2) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'One or both classes were not found for this school' });
    }
    // Only merges classes that are actually name-duplicates of each other —
    // this endpoint is a duplicate-cleanup tool, not a general class-delete;
    // an admin who wants to merge two differently-named classes should use
    // rename + the existing delete endpoint instead, with their eyes open.
    if (bothRes.rows[0].key !== bothRes.rows[1].key) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'These classes do not share the same name — this tool only merges true duplicates' });
    }

    const countChecks = await Promise.all(
      CLASS_DEPENDENT_TABLES.map((table) =>
        client.query(`SELECT COUNT(*) FROM ${table} WHERE class_id = $1`, [duplicate_class_id])
      )
    );
    const blocking = CLASS_DEPENDENT_TABLES
      .map((table, i) => ({ table, count: parseInt(countChecks[i].rows[0].count, 10) }))
      .filter((b) => b.count > 0);
    if (blocking.length > 0) {
      await client.query('ROLLBACK');
      const breakdown = blocking.map((b) => `${b.table} (${b.count})`).join(', ');
      return res.status(409).json({
        error: `This class has real data attached and cannot be auto-merged: ${breakdown}. Move or clear it first.`,
        blocking,
      });
    }

    // Move students over.
    await client.query(
      `UPDATE students SET class_id = $1 WHERE class_id = $2 AND school_id = $3`,
      [keep_class_id, duplicate_class_id, schoolId]
    );
    // Move subject-teacher assignments that don't already exist on the keep
    // class (UNIQUE(class_id, subject_id)) — any left pointing at the
    // duplicate get cascade-deleted with it below, which is correct: they'd
    // be an exact subject clash with an assignment the keep class already has.
    await client.query(
      `UPDATE class_subject_teachers cst SET class_id = $1
       WHERE cst.class_id = $2
         AND NOT EXISTS (
           SELECT 1 FROM class_subject_teachers other
           WHERE other.class_id = $1 AND other.subject_id = cst.subject_id
         )`,
      [keep_class_id, duplicate_class_id]
    );

    await client.query('DELETE FROM classes WHERE id = $1 AND school_id = $2', [duplicate_class_id, schoolId]);

    await client.query('COMMIT');
    res.json({ success: true });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// ============================================================
// Parentless-student cleanup — a student with no parent linked (usually
// from a bulk import where the parent_phone cell was blank; see PR #47's
// warning for that gap going forward) misses every WhatsApp
// attendance/fee/note notification silently. Lists them and links a parent
// by phone in one step, rather than requiring a full bulk-CSV round trip
// for what's usually a handful of students.
// ============================================================

// GET /api/academics/students/no-parent — students missing a parent link
router.get('/students/no-parent', requireAuth, requirePrincipal, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT s.id, s.name, s.login_id, c.name AS class_name
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id
       WHERE s.school_id = $1 AND s.parent_id IS NULL
       ORDER BY c.name NULLS LAST, s.name`,
      [req.user.school_id]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/academics/students/:id/link-parent — create-or-find a parent by
// phone (same resolution studentRecords.js's bulk-upsert uses) and link it.
router.post('/students/:id/link-parent', requireAuth, requirePrincipal, async (req, res) => {
  const { phone, name } = req.body;
  const schoolId = req.user.school_id;
  const normalized = normalizePhone(phone);
  if (!normalized) {
    return res.status(400).json({ error: 'Enter a valid parent mobile number (10 digits, optionally with +91)' });
  }

  try {
    const studentRes = await pool.query(
      'SELECT id, name FROM students WHERE id = $1 AND school_id = $2',
      [req.params.id, schoolId]
    );
    if (studentRes.rowCount === 0) return res.status(404).json({ error: 'Student not found for this school' });
    const student = studentRes.rows[0];

    let parentId;
    const existingParent = await pool.query(
      'SELECT id FROM parents WHERE school_id = $1 AND phone = $2',
      [schoolId, normalized]
    );
    if (existingParent.rowCount > 0) {
      parentId = existingParent.rows[0].id;
      if (name && name.trim()) {
        await pool.query('UPDATE parents SET name = $1 WHERE id = $2', [name.trim(), parentId]);
      }
    } else {
      const newParent = await pool.query(
        `INSERT INTO parents (school_id, name, phone) VALUES ($1, $2, $3) RETURNING id`,
        [schoolId, (name || `Parent of ${student.name}`).trim(), normalized]
      );
      parentId = newParent.rows[0].id;
    }

    const updated = await pool.query(
      `UPDATE students SET parent_id = $1 WHERE id = $2 AND school_id = $3 RETURNING id, name, parent_id`,
      [parentId, req.params.id, schoolId]
    );
    res.json(updated.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Teachers/Accountants/Librarians — create with a real login (email +
// password), edit, delete. role defaults to 'teacher'; 'accountant' and
// 'librarian' are also allowed since this is the only place staff accounts
// get created. Deliberately does NOT allow creating role='principal' through
// this endpoint — that's a higher-trust action than adding regular staff.
router.post('/teachers', requireAuth, requirePrincipal, async (req, res) => {
  const { name, email, phone, password, role, whatsapp_number, whatsapp_opt_in } = req.body;
  if (!name || !email || !phone || !password) {
    return res.status(400).json({ error: 'name, email, phone and password are all required' });
  }
  const normalizedPhone = normalizePhone(phone);
  if (!normalizedPhone) {
    return res.status(400).json({ error: 'phone must be a valid Indian mobile number (10 digits, optionally with +91)' });
  }
  const finalRole = ['accountant', 'librarian', 'operator'].includes(role) ? role : 'teacher';
  let waNumber = null;
  if (whatsapp_number) {
    waNumber = normalizePhone(whatsapp_number);
    if (!waNumber) return res.status(400).json({ error: 'WhatsApp number must be a valid Indian mobile number (10 digits, optionally with +91)' });
  }
  const optIn = whatsapp_opt_in === true;
  // Accountant logins are unlimited on every plan — no capacity check here.
  try {
    const password_hash = await bcrypt.hash(password, 10);
    const result = await pool.query(
      `INSERT INTO teachers (school_id, name, email, phone, password_hash, role, whatsapp_number, whatsapp_opt_in_status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, name, email, phone, role, whatsapp_number, whatsapp_opt_in_status, created_at`,
      [req.user.school_id, name, email, normalizedPhone, password_hash, finalRole, waNumber || (optIn ? normalizedPhone : null), optIn ? 'OPTED_IN' : 'OPTED_OUT']
    );
    await audit({ schoolId: req.user.school_id, actorType: 'user', actorId: req.user.teacher_id, action: 'staff.created', entityType: 'teacher', entityId: result.rows[0].id, detail: { name, email, role: finalRole } });
    res.status(201).json(result.rows[0]);
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'A staff member with this email already exists' });
    res.status(500).json({ error: err.message });
  }
});

// POST /api/academics/teachers/bulk — import many staff at once, each with the
// role given in the file (teacher | accountant | librarian | operator; blank =
// teacher; principal is never created here). body: { rows: [{ name, email,
// phone, role, password? }], dry_run? }. Rows are checked and created one by
// one, so a bad row never blocks the rest. A row with no password gets a
// generated temporary one, returned ONCE in the response for the principal to
// hand out — it is not stored anywhere in readable form.
router.post('/teachers/bulk', requireAuth, requirePrincipal, async (req, res) => {
  const rows = req.body?.rows;
  if (!Array.isArray(rows) || rows.length === 0) return res.status(400).json({ error: 'rows must be a non-empty array' });
  if (rows.length > MAX_STAFF_IMPORT_ROWS) return res.status(400).json({ error: `Import at most ${MAX_STAFF_IMPORT_ROWS} staff at a time.` });

  try {
    const emails = rows.map((r) => cleanStaffEmail(r?.email)).filter(Boolean);
    const existing = await pool.query('SELECT LOWER(email) AS email FROM teachers WHERE LOWER(email) = ANY($1::text[])', [emails]);
    const checked = validateStaffRows(rows.map((r, i) => ({ ...r, row_number: r?.row_number ?? i + 2 })), new Set(existing.rows.map((e) => e.email)));

    if (req.body?.dry_run) {
      return res.json({
        dry_run: true,
        summary: { valid: checked.filter((c) => c.ok).length, failed: checked.filter((c) => !c.ok).length },
        results: checked.map((c) => (c.ok ? { row_number: c.row_number, status: 'ok', name: c.data.name, email: c.data.email, role: c.data.role } : { row_number: c.row_number, status: 'error', error: c.error, name: c.input.name, email: c.input.email })),
      });
    }

    const results = [];
    for (const c of checked) {
      if (!c.ok) {
        results.push({ row_number: c.row_number, status: 'error', error: c.error, name: c.input.name, email: c.input.email });
        continue;
      }
      const { name, email, phone, role, password } = c.data;
      const tempPassword = password ? null : generateTempPassword();
      try {
        const hash = await bcrypt.hash(password || tempPassword, 10);
        const ins = await pool.query(
          `INSERT INTO teachers (school_id, name, email, phone, password_hash, role) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [req.user.school_id, name, email, phone, hash, role]
        );
        results.push({ row_number: c.row_number, status: 'created', id: ins.rows[0].id, name, email, role, temp_password: tempPassword });
      } catch (err) {
        results.push({
          row_number: c.row_number,
          status: 'error',
          error: err.code === '23505' ? 'A staff member with this email already exists.' : 'Could not be saved.',
          name,
          email,
        });
      }
    }
    const created = results.filter((r) => r.status === 'created');
    if (created.length) {
      await audit({
        schoolId: req.user.school_id, actorType: 'user', actorId: req.user.teacher_id, action: 'staff.bulk_imported', entityType: 'teacher',
        detail: { created: created.length, failed: results.length - created.length, roles: [...new Set(created.map((r) => r.role))] },
      });
    }
    res.status(created.length ? 201 : 200).json({ summary: { created: created.length, failed: results.length - created.length }, results });
  } catch (err) {
    console.error('Bulk staff import error:', err);
    res.status(500).json({ error: 'Bulk import failed' });
  }
});

// POST /api/academics/teachers/whatsapp-opt-in-bulk — opt in many staff at once
// (bug 1). body: { teacher_ids?: number[] } — omitted = all staff. Their
// phone is used as the WhatsApp number when none is set. Staff who replied
// STOP themselves are skipped and listed.
router.post('/teachers/whatsapp-opt-in-bulk', requireAuth, requirePrincipal, async (req, res) => {
  const ids = req.body?.teacher_ids;
  if (ids != null && (!Array.isArray(ids) || ids.some((i) => !Number.isInteger(Number(i))))) {
    return res.status(400).json({ error: 'teacher_ids must be a list of staff ids' });
  }
  try {
    res.json(await bulkOptInStaff({ schoolId: req.user.school_id, teacherIds: ids || null, actorId: req.user.teacher_id }));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET/PUT /api/academics/staff-whatsapp-settings — auto opt-in a staff
// member the first time they message the school number (bug 2).
router.get('/staff-whatsapp-settings', requireAuth, requirePrincipal, async (req, res) => {
  try {
    const r = await pool.query(`SELECT COALESCE(staff_auto_opt_in, TRUE) AS staff_auto_opt_in FROM school_settings WHERE school_id = $1`, [req.user.school_id]);
    res.json({ staff_auto_opt_in: r.rows[0] ? r.rows[0].staff_auto_opt_in : true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/staff-whatsapp-settings', requireAuth, requirePrincipal, async (req, res) => {
  const on = req.body?.staff_auto_opt_in;
  if (typeof on !== 'boolean') return res.status(400).json({ error: 'staff_auto_opt_in must be true or false' });
  try {
    await pool.query(
      `INSERT INTO school_settings (school_id, staff_auto_opt_in) VALUES ($1, $2)
       ON CONFLICT (school_id) DO UPDATE SET staff_auto_opt_in = EXCLUDED.staff_auto_opt_in, updated_at = NOW()`,
      [req.user.school_id, on]
    );
    await audit({ schoolId: req.user.school_id, actorType: 'user', actorId: req.user.teacher_id, action: 'staff.whatsapp_auto_opt_in', detail: { note: `auto opt-in ${on ? 'ON' : 'OFF'}` } });
    res.json({ staff_auto_opt_in: on });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch('/teachers/:id', requireAuth, requirePrincipal, async (req, res) => {
  const { name, phone, whatsapp_number, whatsapp_opt_in } = req.body;
  if (whatsapp_opt_in !== undefined && typeof whatsapp_opt_in !== 'boolean') {
    return res.status(400).json({ error: 'whatsapp_opt_in must be true or false' });
  }
  // Empty WhatsApp number = use the phone. A typed one must be valid.
  let waNumber;
  if (whatsapp_number) {
    waNumber = normalizePhone(whatsapp_number);
    if (!waNumber) return res.status(400).json({ error: 'WhatsApp number must be a valid Indian mobile number (10 digits, optionally with +91)' });
  }
  // Only normalize/validate when phone was actually provided — leave it
  // COALESCE'd to the existing value otherwise. A provided-but-unparseable
  // phone is rejected outright rather than silently falling back to
  // COALESCE's "keep the old value", which would look like a no-op save.
  let normalizedPhone;
  if (phone !== undefined) {
    normalizedPhone = normalizePhone(phone);
    if (!normalizedPhone) {
      return res.status(400).json({ error: 'phone must be a valid Indian mobile number (10 digits, optionally with +91)' });
    }
  }
  try {
    // No role restriction here — this route is already Principal-gated,
    // and a Principal legitimately needs to edit Teacher, Accountant, and
    // other Principal records from the same Staff tab. The role='teacher'
    // guard on DELETE below exists for a real reason (stops the Principal's
    // own account from being deleted through this generic endpoint), but
    // editing a phone number carries none of that risk, so it shouldn't
    // have been copied onto PATCH too.
    const result = await pool.query(
      `UPDATE teachers SET name = COALESCE($1, name), phone = COALESCE($2, phone)
       WHERE id = $3 AND school_id = $4 RETURNING id, name, email, phone, role, whatsapp_number, whatsapp_opt_in_status`,
      [name, normalizedPhone, req.params.id, req.user.school_id]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Staff member not found' });
    await audit({ schoolId: req.user.school_id, actorType: 'user', actorId: req.user.teacher_id, action: 'staff.edited', entityType: 'teacher', entityId: result.rows[0].id, detail: { name, phone: normalizedPhone } });
    let row = result.rows[0];
    // Bug 1: WhatsApp number + opt-in from the Edit staff form.
    if (whatsapp_opt_in !== undefined || waNumber) {
      const optIn = whatsapp_opt_in !== undefined ? whatsapp_opt_in : row.whatsapp_opt_in_status === 'OPTED_IN';
      const wa = await setStaffWhatsApp({
        schoolId: req.user.school_id,
        teacherId: row.id,
        optIn,
        // Opting in with the WhatsApp box empty = use the (possibly new) phone.
        whatsappNumber: waNumber || (optIn && whatsapp_number === '' ? row.phone : undefined),
        by: 'principal',
        actorId: req.user.teacher_id,
      });
      if (wa) row = { ...row, whatsapp_number: wa.whatsapp_number, whatsapp_opt_in_status: wa.whatsapp_opt_in_status };
    }
    res.json(row);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/teachers/:id', requireAuth, requirePrincipal, async (req, res) => {
  try {
    // role='teacher' guard so this can never be used to delete the Principal's own account
    const result = await pool.query(
      `DELETE FROM teachers WHERE id = $1 AND school_id = $2 AND role = 'teacher' RETURNING id, name, email`,
      [req.params.id, req.user.school_id]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Teacher not found' });
    await audit({ schoolId: req.user.school_id, actorType: 'user', actorId: req.user.teacher_id, action: 'staff.deleted', entityType: 'teacher', entityId: result.rows[0].id, detail: { name: result.rows[0].name, email: result.rows[0].email } });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Students — flat searchable list (the existing endpoint only returns a
// per-class roster), plus edit/delete. Creation stays on the bulk-import
// endpoint above — a single-student add is just a bulk call with one row.
//
// QA fix (AL-2): this was requirePrincipal-only, so a librarian loading the
// Issue Book dialog got a silent 403 here (swallowed by the frontend's
// .catch(() => {})) while the /teachers list next to it — requireAuth only —
// loaded fine, leaving the student picker empty with no error shown. Reads
// need to work for both roles that actually use this list; edit/delete
// below stay requirePrincipal since only a principal should be able to
// change or remove a student record.
router.get('/students', requireAuth, requireLibrary, async (req, res) => {
  const { search } = req.query;
  try {
    const params = [req.user.school_id];
    let searchFilter = '';
    if (search) {
      params.push(`%${search}%`);
      searchFilter = `AND s.name ILIKE $${params.length}`;
    }
    const result = await pool.query(
      `SELECT s.id, s.name, s.login_id, s.grade, s.home_latitude, s.home_longitude,
              c.id AS class_id, c.name AS class_name,
              p.id AS parent_id, p.name AS parent_name, p.phone AS parent_phone
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id
       LEFT JOIN parents p ON p.id = s.parent_id
       WHERE s.school_id = $1 ${searchFilter}
       ORDER BY s.name`,
      params
    );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch('/students/:id', requireAuth, requirePrincipal, async (req, res) => {
  const { name, class_id, parent_id, home_latitude, home_longitude } = req.body;
  // COALESCE can't tell "field omitted" from "field explicitly cleared" (both
  // arrive as SQL NULL), so callers that send { parent_id: null } to unlink a
  // parent — or { class_id: null } to unassign a class — need an explicit
  // has-own-property check rather than relying on COALESCE's null-passthrough.
  const hasName = Object.prototype.hasOwnProperty.call(req.body, 'name');
  const hasClassId = Object.prototype.hasOwnProperty.call(req.body, 'class_id');
  const hasParentId = Object.prototype.hasOwnProperty.call(req.body, 'parent_id');
  // Item 18: parents have no web login (schema.sql's Unified Notification
  // Service comment), so there's no parent-facing map/address picker to
  // build for this MVP — the school enters/pastes the home lat,long here,
  // same has-own-property pattern as the other optional fields above so a
  // request that doesn't mention these two fields at all leaves them alone.
  const hasHomeLat = Object.prototype.hasOwnProperty.call(req.body, 'home_latitude');
  const hasHomeLng = Object.prototype.hasOwnProperty.call(req.body, 'home_longitude');
  try {
    const result = await pool.query(
      `UPDATE students SET
         name = CASE WHEN $1 THEN $2 ELSE name END,
         class_id = CASE WHEN $3 THEN $4 ELSE class_id END,
         parent_id = CASE WHEN $5 THEN $6 ELSE parent_id END,
         home_latitude = CASE WHEN $9 THEN $10 ELSE home_latitude END,
         home_longitude = CASE WHEN $11 THEN $12 ELSE home_longitude END
       WHERE id = $7 AND school_id = $8 RETURNING id, name, class_id, parent_id, home_latitude, home_longitude`,
      [hasName, name, hasClassId, class_id, hasParentId, parent_id, req.params.id, req.user.school_id, hasHomeLat, home_latitude, hasHomeLng, home_longitude]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Student not found' });
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/students/:id', requireAuth, requirePrincipal, async (req, res) => {
  try {
    const result = await pool.query('DELETE FROM students WHERE id = $1 AND school_id = $2 RETURNING id, name', [req.params.id, req.user.school_id]);
    if (result.rowCount > 0) {
      await audit({ schoolId: req.user.school_id, actorType: 'user', actorId: req.user.teacher_id, action: 'student.deleted', entityType: 'student', entityId: result.rows[0].id, detail: { name: result.rows[0].name } });
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// QA fix (S-1): a student's PIN was only ever visible once, in the raw
// /students/bulk API response at enrollment time — nowhere in the admin UI
// showed it afterwards, and there was no way to recover access for a
// student who lost it. Only pin_hash is stored (bcrypt, one-way), so
// there's no "view" — this generates and returns a fresh PIN, same as
// enrollment, which the principal can then hand to the family.
router.post('/students/:id/reset-pin', requireAuth, requirePrincipal, async (req, res) => {
  const defaultPin = String(Math.floor(1000 + Math.random() * 9000));
  const pinHash = await bcrypt.hash(defaultPin, 10);
  try {
    const result = await pool.query(
      `UPDATE students SET pin_hash = $1 WHERE id = $2 AND school_id = $3 RETURNING id, name, login_id`,
      [pinHash, req.params.id, req.user.school_id]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Student not found' });
    res.json({ ...result.rows[0], defaultPin });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Parents — full CRUD. opt_in_status is set explicitly by the principal per
// parent (matching how teacher WhatsApp numbers work in classNotes.js —
// principal vouches, opt-in is immediate) rather than defaulting to
// OPTED_OUT with no way to ever flip it.
router.get('/parents', requireAuth, requirePrincipal, async (req, res) => {
  const { search } = req.query;
  try {
    const params = [req.user.school_id];
    let searchFilter = '';
    if (search) {
      params.push(`%${search}%`);
      searchFilter = `AND (p.name ILIKE $${params.length} OR p.phone ILIKE $${params.length})`;
    }
    const result = await pool.query(
      `SELECT p.*, COUNT(s.id) AS child_count
       FROM parents p LEFT JOIN students s ON s.parent_id = p.id
       WHERE p.school_id = $1 ${searchFilter}
       GROUP BY p.id ORDER BY p.name`,
      params
    );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/parents', requireAuth, requirePrincipal, async (req, res) => {
  const { name, phone, preferred_language, opt_in } = req.body;
  if (!name || !phone) return res.status(400).json({ error: 'name and phone are required' });
  const normalizedPhone = normalizePhone(phone);
  if (!normalizedPhone) {
    return res.status(400).json({ error: 'phone must be a valid Indian mobile number (10 digits, optionally with +91)' });
  }
  try {
    // opt_in defaults to true — the "Add parent" modal checkbox is checked by
    // default, so a principal has to make an explicit choice to uncheck it.
    const optInStatus = opt_in === false ? 'OPTED_OUT' : 'OPTED_IN';
    const result = await pool.query(
      `INSERT INTO parents (school_id, name, phone, preferred_language, opt_in_status) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [req.user.school_id, name, normalizedPhone, preferred_language || 'hi', optInStatus]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch('/parents/:id', requireAuth, requirePrincipal, async (req, res) => {
  const { name, phone, preferred_language, opt_in } = req.body;
  const optInStatus = opt_in === undefined ? null : (opt_in ? 'OPTED_IN' : 'OPTED_OUT');
  // Same rule as PATCH /teachers/:id — only validate when phone was actually
  // provided; reject outright rather than silently COALESCE-ing back to the
  // old value on an unparseable one.
  let normalizedPhone;
  if (phone !== undefined) {
    normalizedPhone = normalizePhone(phone);
    if (!normalizedPhone) {
      return res.status(400).json({ error: 'phone must be a valid Indian mobile number (10 digits, optionally with +91)' });
    }
  }
  try {
    const result = await pool.query(
      `UPDATE parents SET
         name = COALESCE($1, name), phone = COALESCE($2, phone), preferred_language = COALESCE($3, preferred_language),
         opt_in_status = COALESCE($4, opt_in_status)
       WHERE id = $5 AND school_id = $6 RETURNING *`,
      [name, normalizedPhone, preferred_language, optInStatus, req.params.id, req.user.school_id]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Parent not found' });
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/parents/:id', requireAuth, requirePrincipal, async (req, res) => {
  try {
    const result = await pool.query('DELETE FROM parents WHERE id = $1 AND school_id = $2 RETURNING id, name', [req.params.id, req.user.school_id]);
    if (result.rowCount > 0) {
      await audit({ schoolId: req.user.school_id, actorType: 'user', actorId: req.user.teacher_id, action: 'parent.deleted', entityType: 'parent', entityId: result.rows[0].id, detail: { name: result.rows[0].name } });
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
