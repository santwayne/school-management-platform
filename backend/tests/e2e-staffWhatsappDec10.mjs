// E2E for the Dec 10 staff WhatsApp bug report (opt-in UI, staff routing,
// principal name/number, duplicate ops alert). THROWAWAY database only:
//   E2E_DATABASE_URL=postgres://... REDIS_URL=redis://127.0.0.1:6390 node tests/e2e-staffWhatsappDec10.mjs
// Mock Meta Graph API; nothing leaves the machine.
import http from 'http';
import crypto from 'crypto';

const DB = process.env.E2E_DATABASE_URL || 'postgres://w:w@127.0.0.1:5432/waynur';
process.env.DATABASE_URL = DB;
process.env.REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:6390';
process.env.WHATSAPP_API_BASE = 'http://127.0.0.1:9982';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'e2e-secret';
process.env.OPS_ALERT_PUSH = '1';
process.env.OPS_QUIET_HOURS = 'off';
process.env.WHATSAPP_APP_SECRET = 's';
delete process.env.ANTHROPIC_API_KEY;

let fails = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const sent = [];
const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', async () => {
    res.setHeader('Content-Type', 'application/json');
    const j = body ? JSON.parse(body) : {};
    sent.push(j);
    await sleep(150); // a slow Meta, so overlapping sends really overlap
    res.end(JSON.stringify({ messages: [{ id: `wamid.${sent.length}` }] }));
  });
});
await new Promise((r) => mock.listen(9982, r));

const { default: pool } = await import('../config/db.js');
const { connection } = await import('../config/queue.js');
const { encryptSecret } = await import('../utils/secretBox.js');
const { default: whatsappRouter } = await import('../routes/whatsapp.js');
const { setStaffWhatsApp, bulkOptInStaff } = await import('../services/staffWhatsappOptIn.js');
const { notifyStaff } = await import('../services/staffAlerts.js');
const { raiseException } = await import('../services/opsService.js');
const { pushExceptionAlert, pushPendingAlerts } = await import('../services/opsAlerts.js');

const q = (sql, p) => pool.query(sql, p);
const to = (d) => sent.filter((m) => m.to === d);
const textOf = (m) => m?.text?.body || m?.template?.components?.find((c) => c.type === 'body')?.parameters?.map((p) => p.text).join(' | ') || '';

const sch = (await q(`INSERT INTO schools (name, plan, plan_state) VALUES ('Dec10 E2E School', 'ai', 'legacy') RETURNING id`)).rows[0].id;
await q(`INSERT INTO school_settings (school_id, whatsapp_connected, whatsapp_phone_number_id, operator_digest_phone, principal_digest_phone)
         VALUES ($1, TRUE, 'PHONEID-DEC10', '+918725837692', '+918725837692')`, [sch]);
await q(`INSERT INTO school_whatsapp_credentials (school_id, access_token_enc) VALUES ($1, $2)`, [sch, encryptSecret('tok')]);
await q(`INSERT INTO teachers (school_id, name, email, password_hash, role, phone) VALUES ($1, 'Dr. Harpreet Kaur', 'hk@dec10.test', 'x', 'principal', '+919814000001')`, [sch]);
await q(`INSERT INTO teachers (school_id, name, email, password_hash, role, phone) VALUES ($1, 'john', 'john@dec10.test', 'x', 'operator', '+918725837692')`, [sch]);
const aman = (await q(`INSERT INTO teachers (school_id, name, email, password_hash, role, phone) VALUES ($1, 'Amanpreet Singh', 'am@dec10.test', 'x', 'teacher', '+918264161658') RETURNING id`, [sch])).rows[0].id;
const skk = (await q(`INSERT INTO teachers (school_id, name, email, password_hash, role, phone) VALUES ($1, 'skk', 'skk@dec10.test', 'x', 'teacher', '+919000000002') RETURNING id`, [sch])).rows[0].id;
const cls = (await q(`INSERT INTO classes (school_id, name, class_teacher_id) VALUES ($1, '6A', $2) RETURNING id`, [sch, aman])).rows[0].id;

async function webhook(text, from) {
  const layer = whatsappRouter.stack.find((l) => l.route?.path === '/webhook' && l.route.methods.post);
  const handler = layer.route.stack.at(-1).handle;
  const req = { body: { entry: [{ changes: [{ value: { metadata: { phone_number_id: 'PHONEID-DEC10' }, messages: [{ from, id: `wa-${Math.random()}`, type: 'text', text: { body: text } }] } }] }] } };
  req.rawBody = Buffer.from(JSON.stringify(req.body));
  req.get = () => `sha256=${crypto.createHmac('sha256', 's').update(req.rawBody).digest('hex')}`;
  let status = null;
  await handler(req, { sendStatus: (s) => (status = s) });
  return status;
}

// ---------- Bug 2 ----------
// A stale fake enquiry from before the fix.
await q(`INSERT INTO admission_enquiries (school_id, source, phone, stage) VALUES ($1, 'whatsapp', '+918264161658', 'qualifying')`, [sch]);
await webhook('hello', '918264161658');
const reply = textOf(to('918264161658').at(-1));
ok(/Namaste Amanpreet Singh/.test(reply) && /HOMEWORK/.test(reply), `bug 2: teacher "hello" gets the staff menu ("${reply.slice(0, 50)}…")`);
ok(!/admission/i.test(reply), 'bug 2: not the admission assistant');
const enq = await q(`SELECT stage, lost_reason FROM admission_enquiries WHERE school_id = $1`, [sch]);
ok(enq.rows.every((e) => e.stage === 'lost' && e.lost_reason === 'staff number') && enq.rowCount === 1, 'bug 2: the fake enquiry is closed and no new one is created');
let t = (await q(`SELECT whatsapp_opt_in_status, whatsapp_number FROM teachers WHERE id = $1`, [aman])).rows[0];
ok(t.whatsapp_opt_in_status === 'OPTED_IN' && t.whatsapp_number === '+918264161658', 'bug 2: auto opt-in on first message, with the number they wrote from');
ok(/alerts are now ON/.test(reply), 'bug 2: and the reply says so');

await webhook('STOP', '918264161658');
t = (await q(`SELECT whatsapp_opt_in_status, whatsapp_opted_out_self FROM teachers WHERE id = $1`, [aman])).rows[0];
ok(t.whatsapp_opt_in_status === 'OPTED_OUT' && t.whatsapp_opted_out_self, 'staff STOP opts them out and is remembered');
await webhook('hello again', '918264161658');
t = (await q(`SELECT whatsapp_opt_in_status FROM teachers WHERE id = $1`, [aman])).rows[0];
ok(t.whatsapp_opt_in_status === 'OPTED_OUT' && /Reply START/.test(textOf(to('918264161658').at(-1))), 'after their STOP, a new message does not opt them back in');

// ---------- Bug 1 ----------
const bulk = await bulkOptInStaff({ schoolId: sch });
ok(bulk.skipped.some((s) => s.name === 'Amanpreet Singh' && /STOP/.test(s.reason)), 'bug 1: "opt in all" skips staff who replied STOP');
ok((await q(`SELECT whatsapp_opt_in_status, whatsapp_number FROM teachers WHERE id = $1`, [skk])).rows[0].whatsapp_number === '+919000000002', 'bug 1: "opt in all" uses the phone as WhatsApp number');
await q(`INSERT INTO ops_exceptions (school_id, source, severity, title, dedupe_key) VALUES ($1, 'whatsapp_staff', 'medium', 'Class teacher Amanpreet Singh could not be told on WhatsApp', $2)`, [sch, `staff_no_wa:${aman}`]);
await setStaffWhatsApp({ schoolId: sch, teacherId: aman, optIn: true, by: 'principal' });
t = (await q(`SELECT whatsapp_opt_in_status, whatsapp_opted_out_self FROM teachers WHERE id = $1`, [aman])).rows[0];
ok(t.whatsapp_opt_in_status === 'OPTED_IN' && !t.whatsapp_opted_out_self, 'bug 1: Edit staff toggle opts in');
ok((await q(`SELECT status FROM ops_exceptions WHERE dedupe_key = $1`, [`staff_no_wa:${aman}`])).rows[0].status === 'resolved', 'bug 1: the "could not be told" inbox item closes itself');

let n = sent.length;
await notifyStaff({ schoolId: sch, audience: ['class_teacher'], kind: 'talk_to_teacher', classId: cls, summary: 'Rajesh wants to talk' });
ok(sent.slice(n).some((m) => m.to === '918264161658'), 'bug 1: parent message now reaches the class teacher');

// ---------- Bug 3 ----------
n = sent.length;
await notifyStaff({ schoolId: sch, audience: ['principal'], kind: 'complaint', summary: 'Shikayat krni hai' });
const toOp = sent.slice(n).filter((m) => m.to === '918725837692').map(textOf).join(' ');
ok(/john/.test(toOp) && !/Harpreet/.test(toOp), `bug 3: principal number = john's phone → greets john, not Dr. Harpreet Kaur ("${toOp.slice(0, 40)}")`);

// ---------- Bug 4 ----------
await q(`UPDATE school_settings SET principal_digest_phone = '+919814000001' WHERE school_id = $1`, [sch]);
n = sent.length;
const exc = await raiseException({ schoolId: sch, source: 'attendance', severity: 'high', title: 'Attendance not marked by 10 AM: 6A', body: '1 class', dedupeKey: 'attendance_not_marked:2026-12-10' });
// The health loop sweep right after, while the instant push is still sending.
await Promise.all([pushPendingAlerts(), pushExceptionAlert(exc)]);
await sleep(600);
const alerts = sent.slice(n).filter((m) => m.to === '918725837692' && m.template?.name === 'ops_alert');
ok(alerts.length === 1, `bug 4: one ops_alert for the item, not ${alerts.length}`);
n = sent.length;
await pushExceptionAlert(exc, { force: true });
ok(sent.slice(n).filter((m) => m.to === '918725837692').length === 0, 'bug 4: even a forced re-push skips a number already alerted today');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
await pool.end();
connection.disconnect();
mock.close();
process.exit(fails ? 1 : 0);
