import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { parseOpsCommand, deliveryFailureHint, istNow, isQuietHours, istDayStart } from '../services/opsAlerts.js';
import { schoolAutomationStatus } from '../utils/automationStatus.js';
import { fallbackDigestLine, digestSkipReason } from '../services/dailyDigest.js';
import { buildTemplateComponents } from '../services/whatsappService.js';
import pool from '../config/db.js';
import { connection } from '../config/queue.js';

after(async () => {
  await pool.end();
  connection.disconnect();
});

test('W-02: reply commands parse the way operators actually type them', () => {
  assert.deepEqual(parseOpsCommand('approve payroll for 2026-11 | 3'), { op: 'approve', n: 3, keyword: 'payroll' });
  assert.deepEqual(parseOpsCommand('approve 2'), { op: 'approve', n: 2, keyword: null });
  assert.deepEqual(parseOpsCommand('APPROVE #12'), { op: 'approve', n: 12, keyword: null });
  assert.deepEqual(parseOpsCommand('2 approve'), { op: 'approve', n: 2 });
  assert.deepEqual(parseOpsCommand('yes 5'), { op: 'approve', n: 5, keyword: null });
  assert.deepEqual(parseOpsCommand('no 5'), { op: 'reject', n: 5, keyword: null });
  assert.deepEqual(parseOpsCommand('snooze 3'), { op: 'snooze', n: 3, keyword: null });
  assert.deepEqual(parseOpsCommand('done 1'), { op: 'done', n: 1, keyword: null });
  assert.deepEqual(parseOpsCommand('open 4'), { op: 'open', n: 4, keyword: null });
  assert.deepEqual(parseOpsCommand('approve payroll'), { op: 'approve', n: null, keyword: 'payroll' });
  assert.deepEqual(parseOpsCommand('YES'), { op: 'confirm' });
  assert.deepEqual(parseOpsCommand('haan'), { op: 'confirm' });
  assert.deepEqual(parseOpsCommand('no'), { op: 'cancel' });
  assert.deepEqual(parseOpsCommand('LIST'), { op: 'list' });
  assert.deepEqual(parseOpsCommand('help'), { op: 'help' });
  // Ordinary chat goes to Ask AI, not a command.
  for (const t of ['ok thanks', 'no problem', 'yes sure', 'how many students were absent today?', 'draft a notice for PTM', '']) assert.equal(parseOpsCommand(t), null, t);
});

test('W-05: delivery failure hints explain Meta error codes', () => {
  assert.match(deliveryFailureHint('Message Undeliverable', 131026), /not on WhatsApp/);
  assert.match(deliveryFailureHint('Message undeliverable.'), /blocked/);
  assert.match(deliveryFailureHint('x', 131049), /not a wrong number/);
});

test('IST helpers for the watchdog and quiet hours', () => {
  const t = new Date('2026-12-09T02:50:00Z'); // 8:20 AM IST Wednesday
  assert.deepEqual(istNow(t), { date: '2026-12-09', hour: 8, minute: 20, dow: 3 });
  assert.equal(isQuietHours(t), false);
  assert.equal(isQuietHours(new Date('2026-12-09T16:00:00Z')), true); // 9:30 PM IST
  assert.equal(istDayStart(t).toISOString(), '2026-12-08T18:30:00.000Z');
});

test('W-11 / W-12: the report line has a fixed order and states open issues first', () => {
  const facts = {
    alerts_sent: 0, alerts_failed: 0, fees_collected: 0, payments_count: 0, exceptions_opened: 0, exceptions_resolved: 0,
    automations_failed: 0, integrations_down: [], open_total: 8, open_by_severity: { high: 4, medium: 4 },
  };
  const en = fallbackDigestLine(facts, 'en');
  assert.ok(en.startsWith('Open issues now: 8 (4 high, 4 medium)'), en);
  assert.match(en, /Reply LIST/);
  assert.ok(fallbackDigestLine(facts, 'hinglish').startsWith('Abhi open issues: 8'));
  assert.ok(!en.includes('\n'));
});

test('W-01: a school is never skipped without a reason', () => {
  assert.match(digestSkipReason({ enabled: false }), /turned off/);
  assert.match(digestSkipReason({ enabled: true, whatsapp_connected: true }), /No operator or principal/);
  assert.match(digestSkipReason({ enabled: true, operator_digest_phone: '+918725837692', whatsapp_connected: false }), /not connected/);
  assert.equal(digestSkipReason({ enabled: true, operator_digest_phone: '+918725837692', whatsapp_connected: true }), null);
});

test('W-06: "Working" only when it worked for this school', () => {
  const now = new Date('2026-12-09T12:00:00Z');
  const base = { light: 'green', stale: false, last_run_at: now };
  assert.equal(schoolAutomationStatus({ ...base, automation_key: 'gps_poll', expected_interval_minutes: 5 }, { gpsBuses: 0 }, now).light, 'off');
  assert.equal(schoolAutomationStatus({ ...base, automation_key: 'teacher_attendance_rollup', expected_interval_minutes: 1440 }, { biometric: false }, now).light, 'off');
  const absence = schoolAutomationStatus({ ...base, automation_key: 'attendance_alert', expected_interval_minutes: null }, { schoolRun: { status: 'success', started_at: new Date(now - 63 * 86400000) } }, now);
  assert.equal(absence.light, 'quiet');
  assert.match(absence.status_note, /63 days/);
  const digest = schoolAutomationStatus({ ...base, automation_key: 'ops_daily_digest', expected_interval_minutes: 1440 }, { schoolRun: { status: 'success', started_at: now }, lastDelivered: new Date('2026-12-01T02:30:00Z'), digestEnabled: true }, now);
  assert.equal(digest.light, 'red');
  assert.match(digest.status_note, /Not delivered since/);
  const fine = schoolAutomationStatus({ ...base, automation_key: 'ops_daily_digest', expected_interval_minutes: 1440 }, { schoolRun: { status: 'success', started_at: now }, lastDelivered: new Date(now - 3600000), digestEnabled: true }, now);
  assert.equal(fine.light, 'green');
  assert.equal(schoolAutomationStatus({ ...base, automation_key: 'principal_daily_plan', expected_interval_minutes: 2160 }, { hasAi: false }, now).light, 'off');
});

test('W-09: alert template carries quick-reply button payloads', () => {
  const c = buildTemplateComponents(['High', 'Payroll', 'details', 'https://waynur.com/ops/inbox?focus=1'], { buttons: ['APPROVE:1', 'SNOOZE:1', 'DONE:1'] });
  assert.equal(c.length, 4);
  assert.deepEqual(c[1], { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: 'APPROVE:1' }] });
  assert.equal(buildTemplateComponents([], {}).length, 0);
});
