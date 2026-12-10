import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { shouldAutoOptIn, phoneCandidates } from '../services/staffWhatsappOptIn.js';
import { digestNumberWarnings, nameForNumber, staffForNumber, samePhone } from '../utils/staffNumbers.js';
import pool from '../config/db.js';
import { connection } from '../config/queue.js';

after(async () => {
  await pool.end();
  connection.disconnect();
});

const staff = [
  { id: 1, name: 'Dr. Harpreet Kaur', role: 'principal', phone: '+919814000001', whatsapp_number: null },
  { id: 2, name: 'john', role: 'operator', phone: '+918725837692', whatsapp_number: '+918725837692' },
  { id: 3, name: 'Amanpreet Singh', role: 'teacher', phone: '+918264161658', whatsapp_number: null },
];

test('Bug 2: a staff number is found by phone even without a WhatsApp number', () => {
  assert.deepEqual(phoneCandidates('918264161658').sort(), ['+918264161658', '918264161658'].sort());
  assert.equal(staffForNumber(staff, '918264161658')?.name, 'Amanpreet Singh');
  assert.equal(staffForNumber(staff, '+91 82641 61658')?.name, 'Amanpreet Singh');
  assert.equal(staffForNumber(staff, '9999999999'), null);
});

test('Bug 2: auto opt-in on first message, never after their own STOP', () => {
  assert.equal(shouldAutoOptIn({ autoOptInEnabled: true, status: 'OPTED_OUT', optedOutSelf: false }), true);
  assert.equal(shouldAutoOptIn({ autoOptInEnabled: true, status: 'OPTED_OUT', optedOutSelf: true }), false);
  assert.equal(shouldAutoOptIn({ autoOptInEnabled: false, status: 'OPTED_OUT', optedOutSelf: false }), false);
  assert.equal(shouldAutoOptIn({ autoOptInEnabled: true, status: 'OPTED_IN', optedOutSelf: false }), false);
});

test('Bug 3: the name always belongs to the number it is sent to', () => {
  // Principal number set to the operator's phone: greet john, not the principal.
  assert.equal(nameForNumber(staff, '+918725837692', 'principal'), 'john');
  assert.equal(nameForNumber(staff, '+919814000001', 'principal'), 'Dr. Harpreet Kaur');
  assert.equal(nameForNumber(staff, '+919000000000', 'principal'), 'Principal');
  assert.ok(samePhone('9814000001', '+91 98140 00001'));
});

test('Bug 3: Daily report settings warn when a number belongs to someone else', () => {
  const w = digestNumberWarnings({ operatorPhone: '+918725837692', principalPhone: '+918725837692', staff });
  assert.match(w.principal.warning, /belongs to john \(Operator\), not the principal/);
  assert.equal(w.principal.suggested_phone, '+919814000001');
  assert.match(w.operator.warning, /same/);

  const ok = digestNumberWarnings({ operatorPhone: '+918725837692', principalPhone: '+919814000001', staff });
  assert.equal(ok.principal.warning, null);
  assert.equal(ok.principal.owner.name, 'Dr. Harpreet Kaur');
  assert.equal(ok.operator.warning, null);

  const unknown = digestNumberWarnings({ operatorPhone: null, principalPhone: '+919000000000', staff });
  assert.match(unknown.principal.warning, /not on any staff record/);
  assert.match(unknown.operator.warning, /No operator number set/);
});
