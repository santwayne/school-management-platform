// E2E for the Dec 2026 WhatsApp bug reports (parent assistant + operator
// notifications). THROWAWAY database only:
//   E2E_DATABASE_URL=postgres://... REDIS_URL=redis://127.0.0.1:6390 node tests/e2e-whatsappFixes.mjs
// Mock Meta Graph API + mock Sarvam; nothing leaves the machine.
import http from 'http';

const DB = process.env.E2E_DATABASE_URL || 'postgres://w:w@127.0.0.1:5432/waynur';
process.env.DATABASE_URL = DB;
process.env.REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:6390';
process.env.WHATSAPP_API_BASE = 'http://127.0.0.1:9981';
process.env.SARVAM_STT_URL = 'http://127.0.0.1:9981/stt';
process.env.SARVAM_API_KEY = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'e2e-secret';
process.env.OPS_ALERT_PUSH = '1';
process.env.OPS_QUIET_HOURS = 'off';
delete process.env.ANTHROPIC_API_KEY;

let fails = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- Mock Graph API + Sarvam ----
const sent = [];
let failTemplates = new Set();
let transcript = 'Aarav kal nahi aayega';
const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/stt') return res.end(JSON.stringify({ transcript, language_code: 'hi-IN' }));
    if (req.method === 'GET' && req.url.startsWith('/media-')) return res.end(JSON.stringify({ url: 'http://127.0.0.1:9981/file', mime_type: 'audio/ogg; codecs=opus' }));
    if (req.method === 'GET' && req.url === '/file') return res.end('OggS-fake-audio');
    const j = body ? JSON.parse(body) : {};
    if (j.type === 'template' && failTemplates.has(j.template.name)) {
      res.statusCode = 404;
      return res.end(JSON.stringify({ error: { message: `(#132001) Template name does not exist in the translation`, code: 132001 } }));
    }
    sent.push(j);
    res.end(JSON.stringify({ messages: [{ id: `wamid.${sent.length}` }] }));
  });
});
await new Promise((r) => mock.listen(9981, r));

const { default: pool } = await import('../config/db.js');
const { connection } = await import('../config/queue.js');
const { encryptSecret } = await import('../utils/secretBox.js');
await import('../routes/payrollRuns.js'); // registers payroll.approve
await import('../routes/ops.js'); // registers automation.run_now
const { handleParentMessage } = await import('../services/parentAssistant.js');
const { handleTeacherMessage } = await import('../services/teacherWhatsapp.js');
const { raiseException } = await import('../services/opsService.js');
const { recordStaffDeliveryStatus } = await import('../services/staffAlerts.js');
const { runDeliveryWatchdog, runAttendanceNotMarkedCheck, expireStaleItems } = await import('../services/opsAlerts.js');
const { sendPlanWhatsApp } = await import('../services/dailyPlan.js');
const { default: whatsappRouter } = await import('../routes/whatsapp.js');

const q = (sql, p) => pool.query(sql, p);
const lastTo = (digits) => sent.filter((m) => m.to === digits).at(-1);
const textOf = (m) => m?.text?.body || m?.template?.components?.find((c) => c.type === 'body')?.parameters?.map((p) => p.text).join(' | ') || '';

// ---- Seed ----
const sch = (await q(`INSERT INTO schools (name, plan, plan_state) VALUES ('Waynur Public School E2E', 'ai', 'legacy') RETURNING id`)).rows[0].id;
await q(`INSERT INTO school_settings (school_id, whatsapp_connected, whatsapp_phone_number_id, operator_digest_phone, principal_digest_phone, attendance_method)
         VALUES ($1, TRUE, 'PHONEID-E2E', '+918725837692', '+917087064479', 'manual')`, [sch]);
await q(`INSERT INTO school_whatsapp_credentials (school_id, access_token_enc) VALUES ($1, $2)`, [sch, encryptSecret('tok')]);
const principal = (await q(`INSERT INTO teachers (school_id, name, email, password_hash, role) VALUES ($1, 'Principal Kaur', 'p@e2e.test', 'x', 'principal') RETURNING id`, [sch])).rows[0].id;
await q(`INSERT INTO teachers (school_id, name, email, password_hash, role) VALUES ($1, 'john', 'john@e2e.test', 'x', 'operator')`, [sch]);
const ct = (await q(`INSERT INTO teachers (school_id, name, email, password_hash, role, whatsapp_number, whatsapp_opt_in_status) VALUES ($1, 'Amanpreet Singh', 'a@e2e.test', 'x', 'teacher', '+919000000001', 'OPTED_IN') RETURNING id`, [sch])).rows[0].id;
const cls = (await q(`INSERT INTO classes (school_id, name, class_teacher_id) VALUES ($1, '6A', $2) RETURNING id`, [sch, ct])).rows[0].id;
const cls2 = (await q(`INSERT INTO classes (school_id, name) VALUES ($1, '7B') RETURNING id`, [sch])).rows[0].id;
const parent = (await q(`INSERT INTO parents (school_id, name, phone, opt_in_status) VALUES ($1, 'Rajesh', '+919988584930', 'OPTED_IN') RETURNING id, school_id, name, phone, preferred_language`, [sch])).rows[0];
const aarav = (await q(`INSERT INTO students (school_id, name, class_id, parent_id) VALUES ($1, 'Aarav Sharma', $2, $3) RETURNING id`, [sch, cls, parent.id])).rows[0].id;
await q(`INSERT INTO students (school_id, name, class_id) VALUES ($1, 'Riya', $2)`, [sch, cls2]);

const PARENT = '919988584930';
const TEACHER = '919000000001';
const OPERATOR = '918725837692';
const PRINCIPAL = '917087064479';

// ---------- Bug 2 + bug 4: "kl aarav nhi aagega" ----------
let n = sent.length;
await handleParentMessage({ parent, text: 'kl aarav nhi aagega', waMessageId: 'in-1' });
const leave = await q(`SELECT from_date::text, to_date::text FROM student_leave_requests WHERE student_id = $1`, [aarav]);
ok(leave.rowCount === 1, 'bug 2: "kl aarav nhi aagega" creates a leave application');
ok(/chutti ki application bhej di gayi/.test(textOf(lastTo(PARENT))), `bug 2: parent gets the Hinglish confirmation ("${textOf(lastTo(PARENT)).slice(0, 60)}")`);
ok(lastTo(TEACHER)?.template?.name === 'parent_message_alert' && /leave for Aarav/.test(textOf(lastTo(TEACHER))), 'bug 4: class teacher gets a parent_message_alert for the leave');

// ---------- Bug 3: okh keeps Hinglish ----------
await handleParentMessage({ parent, text: 'fees kitni baaki hai', waMessageId: 'in-2' });
await handleParentMessage({ parent, text: 'okh', waMessageId: 'in-3' });
ok(textOf(lastTo(PARENT)) === '🙏', 'bug 3: "okh" gets 🙏, not a tutor reply');
await q(`UPDATE parent_conversations SET state_expires_at = NOW() - INTERVAL '1 hour' WHERE parent_id = $1`, [parent.id]);
const out = await handleParentMessage({ parent, text: '2+2=?', waMessageId: 'in-4' });
ok(out.handled === false && out.lang === 'hinglish', `bug 3: after 30 min the doubt bot still gets lang=hinglish (got ${out.lang})`);

// ---------- Bug 4: talk to teacher / complaint ----------
await handleParentMessage({ parent, text: 'class teacher se baat karni hai', waMessageId: 'in-5' });
ok(/wants to talk/.test(textOf(lastTo(TEACHER))), 'bug 4: "class teacher se baat karni hai" reaches the class teacher on WhatsApp');
await handleParentMessage({ parent, text: 'shikayat karni hai bus driver rude tha', waMessageId: 'in-6' });
await sleep(300);
ok(/Complaint from Rajesh/.test(sent.filter((m) => m.to === PRINCIPAL).map(textOf).join(' ')), 'bug 4: complaint reaches the principal number');
ok(/Complaint from Rajesh/.test(sent.filter((m) => m.to === OPERATOR).map(textOf).join(' ')), 'bug 4: complaint reaches the operator number');

// Template not approved yet → falls back to text and is logged, not silent.
failTemplates = new Set(['parent_message_alert']);
await handleParentMessage({ parent, text: 'teacher se milna hai', waMessageId: 'in-7' });
failTemplates = new Set();
const fb = await q(`SELECT status FROM staff_whatsapp_messages WHERE school_id = $1 AND kind = 'parent_alert' ORDER BY id DESC LIMIT 1`, [sch]);
ok(fb.rows[0]?.status === 'sent' && lastTo(TEACHER)?.type === 'text', 'bug 4: template missing → plain text fallback, logged');

// ---------- Bug 1: voice note through the real webhook handler ----------
async function webhook(message, from = PARENT) {
  const layer = whatsappRouter.stack.find((l) => l.route?.path === '/webhook' && l.route.methods.post);
  const handler = layer.route.stack.at(-1).handle;
  const req = { body: { entry: [{ changes: [{ value: { metadata: { phone_number_id: 'PHONEID-E2E' }, messages: [{ from, id: `wa-${Math.random()}`, ...message }] } }] }] }, get: () => '', rawBody: null };
  let status = null;
  const res = { sendStatus: (s) => (status = s) };
  // bypass signature check for the test
  process.env.WHATSAPP_APP_SECRET = 's';
  const crypto = await import('crypto');
  req.rawBody = Buffer.from(JSON.stringify(req.body));
  req.get = () => `sha256=${crypto.createHmac('sha256', 's').update(req.rawBody).digest('hex')}`;
  await handler(req, res);
  return status;
}
await q(`DELETE FROM student_leave_requests WHERE student_id = $1`, [aarav]);
transcript = 'Aarav kal nahi aayega';
await webhook({ type: 'audio', audio: { id: 'media-1', mime_type: 'audio/ogg; codecs=opus' } });
ok((await q(`SELECT 1 FROM student_leave_requests WHERE student_id = $1`, [aarav])).rowCount === 1, 'bug 1: voice note "Aarav kal nahi aayega" creates the leave');
ok(/chutti ki application/.test(textOf(lastTo(PARENT))), 'bug 1: and the confirmation comes back in Hinglish');
transcript = '';
await webhook({ type: 'audio', audio: { id: 'media-2' } });
ok(/likh ke bhejein/.test(textOf(lastTo(PARENT))), 'bug 1: unclear voice note → "please likh ke bhejein"');

// ---------- W-03/W-04: instant push of a high item ----------
const run = (await q(`INSERT INTO payroll_runs (school_id, period, working_days, totals) VALUES ($1, '2026-11', 26, '{"staff":1,"net":27200}') RETURNING id`, [sch])).rows[0].id;
n = sent.length;
const excId = await raiseException({ schoolId: sch, source: 'payslip', severity: 'high', title: 'Approve payroll for Nov 2026: 1 staff, ₹27,200', body: '26 working days.', entityType: 'payroll_run', entityId: run, suggestedAction: { label: 'Approve payroll', action: 'payroll.approve', params: { run_id: run } }, dedupeKey: 'payroll:2026-11' });
await sleep(500);
const push = sent.slice(n).find((m) => m.to === OPERATOR && m.template?.name === 'ops_alert');
ok(Boolean(push), 'W-03: high item pushed to the operator instantly (ops_alert template)');
ok(push?.template.components.some((c) => c.type === 'button' && c.parameters[0].payload === `APPROVE:${excId}`), 'W-09: alert carries Approve / Snooze / Done button payloads');

// ---------- W-02: replies ----------
const fromOp = (text) => handleTeacherMessage({ schoolId: sch, fromCandidates: ['+918725837692', '918725837692'], fromPhone: OPERATOR, message: { type: 'text', id: `op-${Math.random()}`, text: { body: text } } });
const fromPr = (text) => handleTeacherMessage({ schoolId: sch, fromCandidates: ['+917087064479', '917087064479'], fromPhone: PRINCIPAL, message: { type: 'text', id: `pr-${Math.random()}`, text: { body: text } } });
await q(`INSERT INTO fee_collectors (school_id, name, whatsapp_number) VALUES ($1, 'john', '+918725837692')`, [sch]).catch(() => {});
ok(await fromOp('approve payroll for 2026-11 | 1'), 'W-02: operator reply is handled by the ops router (not the receipt flow)');
ok(/Only the principal can approve payroll/.test(textOf(lastTo(OPERATOR))), 'W-02: operator is told only the principal can approve payroll');
ok(!/cash receipt/.test(sent.filter((m) => m.to === OPERATOR).map(textOf).join(' ')), 'W-02: no "send a photo of the cash receipt" reply');
await sendPlanWhatsApp(sch, new Date().toISOString().slice(0, 10), { schoolName: 'E2E', items: [{ key: `inbox:${excId}`, kind: 'inbox', title: 'Approve payroll for Nov 2026', link: '/admin/payroll' }, { key: 'admissions', kind: 'admissions', title: 'Call back 2 enquiries' }] });
await fromPr('approve 1');
ok(/Approve 2026-11 payroll: ₹27,200 for 1 staff\? .*Reply YES/s.test(textOf(lastTo(PRINCIPAL))), `W-02: "approve 1" asks to confirm with the amount ("${textOf(lastTo(PRINCIPAL)).slice(0, 70)}")`);
await fromPr('YES');
const approved = await q(`SELECT status FROM payroll_runs WHERE id = $1`, [run]);
ok(approved.rows[0].status === 'approved', 'W-02: YES → payroll approved');
ok((await q(`SELECT status FROM ops_exceptions WHERE id = $1`, [excId])).rows[0].status === 'resolved', 'W-02: the inbox item is closed');
ok((await q(`SELECT 1 FROM audit_log WHERE school_id = $1 AND action = 'whatsapp.staff_reply'`, [sch])).rowCount >= 2, 'W-10: incoming staff replies are logged');
await fromOp('LIST');
ok(/Open items|Nothing open/.test(textOf(lastTo(OPERATOR))), 'W-02: LIST returns the open items');
await fromOp('how many students in 6A?'); // falls to Ask AI (no key → error message), must not throw
ok(true, 'W-02: free text goes to Ask AI without crashing');

// ---------- W-05: parent delivery failure ----------
const notif = (await q(`INSERT INTO dashboard_notifications (school_id, trigger_event, recipient_type, recipient_id, student_id, channel_used, whatsapp_status, whatsapp_message_id) VALUES ($1, 'homework_assigned', 'parent', $2, $3, 'whatsapp', 'sent', 'wamid.hw1') RETURNING id`, [sch, parent.id, aarav])).rows[0].id;
n = sent.length;
const statusLayer = { body: { entry: [{ changes: [{ value: { statuses: [{ id: 'wamid.hw1', status: 'failed', errors: [{ code: 131026, title: 'Message Undeliverable.' }] }] } }] }] } };
{
  const crypto = await import('crypto');
  const layer = whatsappRouter.stack.find((l) => l.route?.path === '/webhook' && l.route.methods.post);
  const req = { body: statusLayer.body, rawBody: Buffer.from(JSON.stringify(statusLayer.body)) };
  req.get = () => `sha256=${crypto.createHmac('sha256', 's').update(req.rawBody).digest('hex')}`;
  await layer.route.stack.at(-1).handle(req, { sendStatus: () => {} });
}
await sleep(500);
const undel = await q(`SELECT title, severity FROM ops_exceptions WHERE school_id = $1 AND source = 'parent_delivery'`, [sch]);
ok(undel.rows[0]?.severity === 'high' && /Rajesh \(parent of Aarav Sharma\)/.test(undel.rows[0].title), `W-05: failed parent message → High item naming parent + child ("${undel.rows[0]?.title}")`);
ok(sent.slice(n).some((m) => m.to === OPERATOR && m.template?.name === 'ops_alert'), 'W-05: and the operator gets a WhatsApp alert');

// ---------- W-10: staff status webhook ----------
const daily = (await q(`SELECT wa_message_id FROM staff_whatsapp_messages WHERE school_id = $1 AND kind = 'daily_plan' LIMIT 1`, [sch])).rows[0];
await recordStaffDeliveryStatus({ id: daily.wa_message_id, status: 'delivered' });
ok((await q(`SELECT status FROM staff_whatsapp_messages WHERE wa_message_id = $1`, [daily.wa_message_id])).rows[0].status === 'delivered', 'W-10: plan message shows delivered');

// ---------- W-01: watchdog ----------
const t815 = new Date(new Date().toISOString().slice(0, 10) + 'T02:50:00Z'); // 8:20 AM IST today
n = sent.length;
await runDeliveryWatchdog(t815);
ok(sent.slice(n).some((m) => m.template?.name === 'ops_daily_digest'), 'W-01: report missing at 8:15 → watchdog sends it');
n = sent.length;
await runDeliveryWatchdog(t815);
ok(!sent.slice(n).some((m) => m.template?.name === 'ops_daily_digest'), 'W-01: and only once per day');
await q(`UPDATE school_settings SET digest_enabled = FALSE WHERE school_id = $1`, [sch]);
const { runDailyDigest } = await import('../services/dailyDigest.js');
const r = await runDailyDigest();
ok((await q(`SELECT detail->>'error' AS e FROM audit_log WHERE school_id = $1 AND action = 'ops.digest_skipped' ORDER BY id DESC LIMIT 1`, [sch])).rows[0]?.e?.includes('turned off'), 'W-01: a turned-off report is logged with its reason');
ok(r.skipped >= 1 && r.reasons.length >= 1, 'W-01: the run returns skip reasons for the heartbeat');

// ---------- W-08: attendance not marked ----------
const t1005 = new Date(new Date().toISOString().slice(0, 10) + 'T04:35:00Z'); // 10:05 IST
const dow = new Date(t1005.getTime() + 5.5 * 3600e3).getUTCDay();
if (dow !== 0) {
  await runAttendanceNotMarkedCheck(t1005);
  const att = await q(`SELECT title FROM ops_exceptions WHERE school_id = $1 AND source = 'attendance'`, [sch]);
  ok(/6A, 7B/.test(att.rows[0]?.title || ''), `W-08: "${att.rows[0]?.title}"`);
}

// ---------- W-07: auto-expire ----------
const old = (await q(`INSERT INTO ops_exceptions (school_id, source, severity, title, last_seen_at) VALUES ($1, 'admissions', 'high', 'No campus visit slots', NOW() - INTERVAL '57 days') RETURNING id`, [sch])).rows[0].id;
await expireStaleItems({ force: true });
ok((await q(`SELECT status FROM ops_exceptions WHERE id = $1`, [old])).rows[0].status === 'resolved', 'W-07: a 57-day-old item closes itself');


// ---------- Sweep (Dec 10): attendance, notices ----------
async function callRoute(router, method, path, user, body) {
  const layer = router.stack.find((l) => l.route?.path === path && l.route.methods[method]);
  const handler = layer.route.stack.at(-1).handle;
  let code = 200; let json = null;
  const res = { status(c) { code = c; return this; }, json(j) { json = j; return this; }, sendStatus(c) { code = c; return this; } };
  await handler({ user, body, params: {}, query: {} }, res);
  return { code, json };
}
const { default: attendanceRouter } = await import('../routes/attendance.js');
const teacherUser = { school_id: sch, teacher_id: ct, role: 'teacher' };
n = sent.length;
await callRoute(attendanceRouter, 'post', '/mark', teacherUser, { records: [{ student_id: aarav, status: 'absent' }] });
const firstAlerts = sent.slice(n).filter((m) => m.template?.name === 'student_absence_alert').length;
await callRoute(attendanceRouter, 'post', '/mark', teacherUser, { records: [{ student_id: aarav, status: 'absent' }] });
const allAlerts = sent.slice(n).filter((m) => m.template?.name === 'student_absence_alert').length;
ok(firstAlerts === 1 && allAlerts === 1, `sweep: saving the register twice sends ONE absence alert (got ${allAlerts})`);
const log = (await q(`SELECT nl.id, nl.attendance_id FROM notification_log nl JOIN attendance a ON a.id = nl.attendance_id WHERE a.student_id = $1 ORDER BY nl.id DESC LIMIT 1`, [aarav])).rows[0];
await callRoute(attendanceRouter, 'post', '/mark', teacherUser, { records: [{ student_id: aarav, status: 'present' }] });
const { handleEscalation } = await import('../workers/attendanceWorker.js');
const esc = await handleEscalation({ attendanceId: log.attendance_id, parentId: parent.id, parentPhone: parent.phone, studentName: 'Aarav', notificationLogId: log.id });
ok(esc?.skipped === 'no longer absent', `sweep: corrected to present → no voice call (${JSON.stringify(esc)})`);

const { default: commsRouter } = await import('../routes/communications.js');
n = sent.length;
await callRoute(commsRouter, 'post', '/send', { school_id: sch, teacher_id: principal, role: 'principal' }, { audience: 'all_parents', message: 'Kal school band rahega' });
ok(sent.slice(n).some((m) => m.template?.name === 'school_notice'), 'sweep: broadcasts go as the school_notice template');
failTemplates = new Set(['school_notice']);
n = sent.length;
await callRoute(commsRouter, 'post', '/send', { school_id: sch, teacher_id: principal, role: 'principal' }, { audience: 'all_parents', message: 'Fallback test' });
failTemplates = new Set();
ok(sent.slice(n).some((m) => m.type === 'text' && /Fallback test/.test(m.text.body)), 'sweep: template not approved yet → plain text fallback');

// sync failure in notificationService → inbox item naming the parent
failTemplates = new Set(['homework_assigned_alert']);
const { send: notify } = await import('../services/notificationService.js');
await q(`DELETE FROM ops_exceptions WHERE school_id = $1 AND source = 'parent_delivery'`, [sch]);
await notify({ schoolId: sch, triggerEvent: 'homework_assigned', recipients: [{ type: 'parent', studentId: aarav }], variables: { title: 'Ch 4', subject: 'Maths', due_date: '12 Dec' } });
failTemplates = new Set();
ok((await q(`SELECT 1 FROM ops_exceptions WHERE school_id = $1 AND source = 'parent_delivery'`, [sch])).rowCount === 1, 'sweep: a refused send (not only a late "failed") becomes an inbox item');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
await pool.end();
connection.disconnect();
mock.close();
process.exit(fails ? 1 : 0);
