// School scoping and role checks from the Dec 11 security review.
//
// The middleware tests always run. The database tests run only when
// DATABASE_URL points at a throwaway Postgres with schema.sql applied
// (npm run migrate); they create two schools and try to reach across.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
import { requireStaff, requireRoles } from '../middleware/auth.js';
import pool from '../config/db.js';

function run(mw, user) {
  let status = 200;
  let nextCalled = false;
  const res = { status(c) { status = c; return this; }, json() { return this; } };
  mw({ user }, res, () => { nextCalled = true; });
  return { status, nextCalled };
}

test('requireStaff keeps student logins out and lets staff through', () => {
  assert.equal(run(requireStaff, { role: 'student', student_id: 1, school_id: 1 }).status, 403);
  assert.equal(run(requireStaff, undefined).status, 403);
  for (const role of ['teacher', 'principal', 'accountant', 'librarian', 'operator']) {
    assert.equal(run(requireStaff, { role, teacher_id: 1, school_id: 1 }).nextCalled, true, role);
  }
});

test('requireRoles allows only the listed roles', () => {
  const mw = requireRoles('teacher', 'principal');
  assert.equal(run(mw, { role: 'teacher' }).nextCalled, true);
  assert.equal(run(mw, { role: 'principal' }).nextCalled, true);
  assert.equal(run(mw, { role: 'student' }).status, 403);
  assert.equal(run(mw, { role: 'accountant' }).status, 403);
});

// ---------------- Database-backed checks ----------------

const DB = !!process.env.DATABASE_URL;
const skip = DB ? false : 'needs DATABASE_URL (throwaway Postgres with schema.sql)';
const ctx = {};

async function call(app, method, path, token, body) {
  const server = app.listen(0);
  try {
    const { port } = server.address();
    const r = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  } finally {
    server.close();
  }
}

before(async () => {
  if (!DB) return;
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'tenant-test-secret';
  const tag = `tenant${Date.now()}`;
  const mk = async (n) => {
    const s = (await pool.query(`INSERT INTO schools (name) VALUES ($1) RETURNING id`, [`${tag} school ${n}`])).rows[0].id;
    const p = (await pool.query(
      `INSERT INTO teachers (school_id, name, email, phone, password_hash, role) VALUES ($1,$2,$3,'9000000000','x','principal') RETURNING id`,
      [s, `P${n}`, `${tag}p${n}@t.test`])).rows[0].id;
    const t = (await pool.query(
      `INSERT INTO teachers (school_id, name, email, phone, password_hash, role) VALUES ($1,$2,$3,'9000000001','x','teacher') RETURNING id`,
      [s, `T${n}`, `${tag}t${n}@t.test`])).rows[0].id;
    const st = (await pool.query(`INSERT INTO students (school_id, name) VALUES ($1,$2) RETURNING id`, [s, `S${n}`])).rows[0].id;
    await pool.query(
      `INSERT INTO student_profiles (school_id, student_id, blood_group, medical_notes) VALUES ($1,$2,'B+',$3)`,
      [s, st, `notes for school ${n}`]
    );
    const sign = (payload) => jwt.sign({ ...payload, school_id: s }, process.env.JWT_SECRET);
    return {
      school: s, principal: p, teacher: t, student: st,
      principalToken: sign({ teacher_id: p, role: 'principal' }),
      studentToken: sign({ student_id: st, role: 'student' }),
    };
  };
  ctx.a = await mk('A');
  ctx.b = await mk('B');
  ctx.schools = [ctx.a.school, ctx.b.school];

  const { default: profiles } = await import('../routes/profiles.js');
  const { default: payroll } = await import('../routes/payroll.js');
  const { default: finance } = await import('../routes/finance.js');
  const app = express();
  app.use(express.json());
  app.use('/api/profiles', profiles);
  app.use('/api/payroll', payroll);
  app.use('/api/finance', finance);
  ctx.app = app;
});

after(async () => {
  if (DB && ctx.schools) await pool.query('DELETE FROM schools WHERE id = ANY($1::int[])', [ctx.schools]);
  await pool.end();
});

test('a principal cannot read or change another school\'s student profile', { skip }, async () => {
  const { app, a, b } = ctx;
  const patch = await call(app, 'PATCH', `/api/profiles/students/${b.student}`, a.principalToken, { medical_notes: 'overwritten' });
  assert.equal(patch.status, 403);
  assert.equal(patch.body.medical_notes, undefined);
  const row = (await pool.query('SELECT medical_notes FROM student_profiles WHERE student_id = $1', [b.student])).rows[0];
  assert.equal(row.medical_notes, 'notes for school B');

  const get = await call(app, 'GET', `/api/profiles/students/${b.student}`, a.principalToken);
  assert.equal(get.status, 404);

  const learn = await call(app, 'PUT', `/api/profiles/students/${b.student}/learning`, a.principalToken, { summary: 'x' });
  assert.equal(learn.status, 403);
});

test('a principal still edits their own school\'s student profile', { skip }, async () => {
  const { app, a } = ctx;
  const r = await call(app, 'PATCH', `/api/profiles/students/${a.student}`, a.principalToken, { blood_group: 'O+' });
  assert.equal(r.status, 200);
  assert.equal(r.body.blood_group, 'O+');
  assert.equal(r.body.medical_notes, 'notes for school A');
});

test('a principal cannot change another school\'s teacher profile', { skip }, async () => {
  const { app, a, b } = ctx;
  const r = await call(app, 'PATCH', `/api/profiles/teachers/${b.teacher}`, a.principalToken, { blood_group: 'AB-' });
  assert.equal(r.status, 404);
  const n = (await pool.query('SELECT COUNT(*)::int AS n FROM teacher_profiles WHERE teacher_id = $1', [b.teacher])).rows[0].n;
  assert.equal(n, 0);
  const own = await call(app, 'PATCH', `/api/profiles/teachers/${a.teacher}`, a.principalToken, { blood_group: 'A+' });
  assert.equal(own.status, 200);
});

test('salary can only be set for staff of the caller\'s school', { skip }, async () => {
  const { app, a, b } = ctx;
  const cross = await call(app, 'POST', '/api/payroll/salary', a.principalToken, { teacher_id: b.teacher, monthly_amount: 99999 });
  assert.equal(cross.status, 404);
  const n = (await pool.query('SELECT COUNT(*)::int AS n FROM teacher_salary WHERE teacher_id = $1', [b.teacher])).rows[0].n;
  assert.equal(n, 0);
  const own = await call(app, 'POST', '/api/payroll/salary', a.principalToken, { teacher_id: a.teacher, monthly_amount: 25000 });
  assert.equal(own.status, 201);
  assert.equal(Number(own.body.monthly_amount), 25000);
});

test('payroll ignores a salary row that belongs to another school', { skip }, async () => {
  const { app, a, b } = ctx;
  // A row planted before this fix: school A's id on school B's teacher.
  await pool.query(`INSERT INTO teacher_salary (school_id, teacher_id, monthly_amount) VALUES ($1,$2,1)`, [a.school, b.teacher]);
  const list = await call(app, 'GET', '/api/payroll/salary', b.principalToken);
  assert.equal(list.status, 200);
  const row = list.body.find((r) => r.teacher_id === b.teacher);
  assert.equal(row.monthly_amount, null);
  // School B's principal can still set the real salary over the planted row.
  const fix = await call(app, 'POST', '/api/payroll/salary', b.principalToken, { teacher_id: b.teacher, monthly_amount: 30000 });
  assert.equal(fix.status, 201);
  assert.equal(fix.body.school_id, b.school);
});

test('students cannot record fee payments, and staff cannot record them across schools', { skip }, async () => {
  const { app, a, b } = ctx;
  const byStudent = await call(app, 'POST', '/api/finance/fee/collect', a.studentToken, { student_id: a.student, amount_paid: 5000, payment_mode: 'cash' });
  assert.equal(byStudent.status, 403);
  const cross = await call(app, 'POST', '/api/finance/fee/collect', a.principalToken, { student_id: b.student, amount_paid: 5000, payment_mode: 'cash' });
  assert.equal(cross.status, 404);
  const n = (await pool.query('SELECT COUNT(*)::int AS n FROM student_payment_history WHERE student_id = ANY($1::int[])', [[a.student, b.student]])).rows[0].n;
  assert.equal(n, 0);
  const own = await call(app, 'POST', '/api/finance/fee/collect', a.principalToken, { student_id: a.student, amount_paid: 5000, payment_mode: 'cash' });
  assert.equal(own.status, 200);
});
