import pool from '../config/db.js';

// Tenant checks. Student and teacher ids are global sequential integers, and
// several tables use a global UNIQUE (student_id / teacher_id) as their upsert
// target, so an id from the request must be checked against the caller's own
// school before anything is written for it.

function toIds(ids) {
  const list = (Array.isArray(ids) ? ids : [ids]).map((v) => Number(v));
  if (list.length === 0 || list.some((n) => !Number.isInteger(n) || n <= 0)) return null;
  return [...new Set(list)];
}

async function allIn(table, schoolId, ids, db) {
  if (!schoolId) return false;
  const list = toIds(ids);
  if (!list) return false;
  const { rows } = await db.query(
    `SELECT COUNT(*)::int AS n FROM ${table} WHERE school_id = $1 AND id = ANY($2::int[])`,
    [schoolId, list]
  );
  return rows[0].n === list.length;
}

// True only if every id is a student of this school.
export function studentsInSchool(schoolId, ids, db = pool) {
  return allIn('students', schoolId, ids, db);
}

// True only if every id is a staff member (teachers table) of this school.
export function teachersInSchool(schoolId, ids, db = pool) {
  return allIn('teachers', schoolId, ids, db);
}
