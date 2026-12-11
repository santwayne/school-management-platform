import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import pool from '../config/db.js';
import { patternKeyOf } from '../utils/opsPattern.js';
import { summarize, suggestionFor, canQuiet, askText, AUTO_ALLOWED, AUTO_NOTE } from '../services/aiOperator.js';
import { hasAction } from '../services/opsService.js';

after(async () => {
  await pool.end();
});

const row = (over = {}) => ({
  id: Math.floor(Math.random() * 1e9),
  source: 'attendance',
  severity: 'medium',
  title: 'Attendance not marked for 3 classes',
  dedupe_key: 'attendance_not_marked:2026-12-10',
  status: 'open',
  resolved_by: null,
  resolution_note: null,
  suggested_action: null,
  created_at: new Date('2026-12-10T05:00:00Z'),
  ...over,
});

test('items that differ only by date, id or phone share one pattern', () => {
  const a = patternKeyOf({ source: 'attendance', dedupe_key: 'attendance_not_marked:2026-12-10' });
  const b = patternKeyOf({ source: 'attendance', dedupe_key: 'attendance_not_marked:2026-12-11' });
  assert.equal(a, b);
  assert.equal(a, 'attendance|attendance_not_marked:*');
  assert.equal(
    patternKeyOf({ source: 'whatsapp_staff', dedupe_key: 'staff_wa_undelivered:fee_reminder:+919812345678' }),
    'whatsapp_staff|staff_wa_undelivered:fee_reminder:*'
  );
  // Without a dedupe key: source + title with numbers removed.
  assert.equal(
    patternKeyOf({ source: 'billing', title: '3 payments of ₹4,500 failed' }),
    patternKeyOf({ source: 'billing', title: '12 payments of ₹900 failed' })
  );
  assert.notEqual(patternKeyOf({ source: 'a', dedupe_key: 'x:1' }), patternKeyOf({ source: 'b', dedupe_key: 'x:1' }));
});

test('summarize counts what the operator did with each kind of item', () => {
  const op = 7;
  const rows = [
    row({ status: 'dismissed', resolved_by: op }),
    row({ status: 'dismissed', resolved_by: op, dedupe_key: 'attendance_not_marked:2026-12-11' }),
    row({ status: 'resolved', resolved_by: op, dedupe_key: 'attendance_not_marked:2026-12-12' }),
    row({ status: 'resolved', resolved_by: null, resolution_note: 'Recovered automatically', dedupe_key: 'attendance_not_marked:2026-12-13' }),
    row({ status: 'dismissed', resolution_note: 'Closed by the AI operator: you agreed', dedupe_key: 'attendance_not_marked:2026-12-14' }),
    row({ status: 'resolved', resolution_note: `${AUTO_NOTE} (you approved)`, dedupe_key: 'attendance_not_marked:2026-12-15' }),
    row({ id: 42, status: 'open', dedupe_key: 'attendance_not_marked:2026-12-16' }),
    row({ status: 'resolved', resolved_by: op, resolution_note: 'Done on WhatsApp', dedupe_key: 'attendance_not_marked:2026-12-17' }),
  ];
  const s = summarize(rows, new Set([42])).get('attendance|attendance_not_marked:*');
  assert.equal(s.seen, 8);
  assert.equal(s.dismissed, 2);
  assert.equal(s.handled, 1);
  assert.equal(s.autoClosed, 1);
  assert.equal(s.quieted, 1);
  assert.equal(s.autoDone, 1);
  assert.equal(s.acted, 2); // the action ran from the inbox (id 42) and on WhatsApp
});

test('asks to quiet only a low / medium kind that is always dismissed and never acted on', () => {
  const dismissedFive = Array.from({ length: 5 }, (_, i) => row({ source: 'progress_notes', dedupe_key: `progress_notes:2026-${i + 1}`, status: 'dismissed', resolved_by: 3 }));
  const s = summarize(dismissedFive).get('progress_notes|progress_notes:*');
  assert.deepEqual(suggestionFor(s, null), { ask: 'quiet' });

  // Four is not enough yet.
  assert.equal(suggestionFor(summarize(dismissedFive.slice(1)).get(s.key), null), null);
  // One real fix in the window means it matters.
  const withFix = summarize([...dismissedFive, row({ source: 'progress_notes', dedupe_key: 'progress_notes:2026-9', status: 'resolved', resolved_by: 3 })]).get(s.key);
  assert.equal(suggestionFor(withFix, null), null);
  // Ever high in the window: never quiet.
  const wasHigh = summarize([...dismissedFive, row({ source: 'progress_notes', dedupe_key: 'progress_notes:2026-9', severity: 'high', status: 'dismissed', resolved_by: 3 })]).get(s.key);
  assert.equal(suggestionFor(wasHigh, null), null);
  // Already asked, declined recently, or already quiet: no new question.
  assert.equal(suggestionFor(s, { mode: 'watch', asked_kind: 'quiet' }), null);
  assert.equal(suggestionFor(s, { mode: 'watch', declined_until: new Date(Date.now() + 86400000) }), null);
  assert.deepEqual(suggestionFor(s, { mode: 'watch', declined_until: new Date(Date.now() - 1000) }), { ask: 'quiet' });
  assert.equal(suggestionFor(s, { mode: 'quiet' }), null);
});

test('safety, complaints, a parent waiting for a person and money are never quieted', () => {
  for (const [source, key] of [
    ['parent_assistant', 'safety:12'],
    ['parent_assistant', 'complaint:12'],
    ['parent_assistant', 'parent_takeover:12'],
    ['admission', 'admission_callback:4'],
    ['payslip', 'payroll:2026-11'],
    ['billing', 'billing:3:payment'],
    ['ai_operator', 'ai_operator:quiet:x'],
  ]) {
    const rows = Array.from({ length: 6 }, (_, i) => row({ source, dedupe_key: key.replace(/\d+/, String(i + 1)), status: 'dismissed', resolved_by: 3 }));
    const s = [...summarize(rows).values()][0];
    assert.equal(canQuiet(s), false, `${source} ${key}`);
    assert.equal(suggestionFor(s, null), null, `${source} ${key}`);
  }
});

test('offers to do an action automatically only for allowed actions the operator always runs', () => {
  const action = { label: 'Tell the class teachers', action: 'attention.notify_teachers', params: { period: '2026-W49' } };
  const weeks = Array.from({ length: 4 }, (_, i) => row({ id: 100 + i, source: 'early_warning', dedupe_key: null, title: `${i + 3} students may need attention this week`, suggested_action: action, status: 'resolved', resolved_by: 3 }));
  const acted = new Set(weeks.map((w) => w.id));
  const s = [...summarize(weeks, acted).values()][0];
  assert.deepEqual(suggestionFor(s, null), { ask: 'auto', action: 'attention.notify_teachers', label: 'Tell the class teachers' });

  // One dismissal: the operator does not always want it.
  const mixed = [...summarize([...weeks, row({ source: 'early_warning', dedupe_key: null, title: '2 students may need attention this week', suggested_action: action, status: 'dismissed', resolved_by: 3 })], acted).values()][0];
  assert.equal(suggestionFor(mixed, null)?.ask, undefined);

  // Payroll approval is never offered, however often it was approved.
  const pay = { label: 'Approve payroll', action: 'payroll.approve', params: { run_id: 1 } };
  const runs = Array.from({ length: 6 }, (_, i) => row({ id: 200 + i, source: 'payslip', dedupe_key: `payroll:2026-0${i + 1}`, suggested_action: pay, status: 'resolved', resolved_by: 3 }));
  const ps = [...summarize(runs, new Set(runs.map((r) => r.id))).values()][0];
  assert.equal(suggestionFor(ps, null), null);
  assert.equal(AUTO_ALLOWED.has('payroll.approve'), false);
  assert.equal(AUTO_ALLOWED.has('parent.takeover'), false);
});

test('the questions say what happens on approve and on dismiss', () => {
  const s = { sampleTitle: 'Progress notes are ready to review', seen: 7, dismissed: 6, acted: 5 };
  const q = askText('quiet', s);
  assert.match(q.title, /close by themselves/);
  assert.match(q.body, /6 times/);
  assert.match(q.body, /high or critical still reaches you/);
  assert.match(q.body, /Dismiss this to keep seeing them/);
  const a = askText('auto', s, 'Tell the class teachers');
  assert.match(a.title, /Tell the class teachers/);
  assert.match(a.body, /stops by itself/);
});

test('the answers are registered one-tap actions', () => {
  assert.equal(hasAction('ai_operator.quiet'), true);
  assert.equal(hasAction('ai_operator.auto'), true);
});
