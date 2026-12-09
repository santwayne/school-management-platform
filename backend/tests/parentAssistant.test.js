import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { keywordIntent, parseLeaveDates, certificateType, resolveChild, replyLanguage } from '../services/parentAssistant.js';
import pool from '../config/db.js';
import { connection } from '../config/queue.js';

after(async () => {
  await pool.end();
  connection.disconnect();
});

test('keywordIntent routes common parent messages', () => {
  const cases = {
    'fees kitni baaki hai?': 'fee_balance',
    'payment link bhejo': 'pay_now',
    'receipt chahiye': 'fee_receipt',
    'aaj ka homework kya hai': 'homework_today',
    'attendance batao': 'attendance',
    'result aa gaya?': 'results',
    'Aman kal nahi aayega': 'leave_request',
    'chutti kab hai': 'holidays_events',
    'bus kahan hai': 'bus_location',
    'TC chahiye': 'certificate_request',
    'class teacher se baat karni hai': 'talk_to_teacher',
    'mujhe shikayat karni hai': 'complaint',
    'menu': 'menu',
    'thank you': 'thanks',
  };
  for (const [text, want] of Object.entries(cases)) assert.equal(keywordIntent(text), want, text);
  assert.equal(keywordIntent('photosynthesis kya hota hai?'), null, 'subject questions go to the doubt bot');
});

test('safety always wins over other keywords', () => {
  assert.equal(keywordIntent('bus mein ek ladka use maarta hai'), 'safety');
  assert.equal(keywordIntent('my son is being bullied, fees bhi pending hai'), 'safety');
  assert.equal(keywordIntent('उसे किसी ने मारा'), 'safety');
});

test('parseLeaveDates', () => {
  const today = '2026-09-24';
  assert.deepEqual(parseLeaveDates('kal nahi aayega', today), { from: '2026-09-25', to: '2026-09-25' });
  assert.deepEqual(parseLeaveDates('aaj nahi aayegi', today), { from: '2026-09-24', to: '2026-09-24' });
  assert.deepEqual(parseLeaveDates('parso', today), { from: '2026-09-26', to: '2026-09-26' });
  assert.deepEqual(parseLeaveDates('kal se 3 din nahi aayega', today), { from: '2026-09-25', to: '2026-09-27' });
  assert.deepEqual(parseLeaveDates('28/9 to 30/9', today), { from: '2026-09-28', to: '2026-09-30' });
  assert.deepEqual(parseLeaveDates('5/1', today), { from: '2027-01-05', to: '2027-01-05' }, 'past date means next year');
  assert.equal(parseLeaveDates('nahi aayega', today), null);
  assert.equal(parseLeaveDates('45/13', today), null);
});

test('certificateType', () => {
  assert.equal(certificateType('TC chahiye'), 'leaving_certificate');
  assert.equal(certificateType('character certificate'), 'character_certificate');
  assert.equal(certificateType('bonafide'), 'bonafide');
  assert.equal(certificateType('certificate chahiye'), 'bonafide');
});

test('resolveChild', () => {
  const kids = [{ id: 1, name: 'Aman Singh' }, { id: 2, name: 'Riya Singh' }];
  assert.equal(resolveChild([kids[0]], 'fees?', null).child.id, 1);
  assert.equal(resolveChild(kids, 'Riya ki fees', null).child.id, 2);
  assert.equal(resolveChild(kids, 'fees?', 1).child.id, 1, 'remembers the child from earlier');
  assert.equal(resolveChild(kids, 'fees?', null).ask, true);
  assert.equal(resolveChild(kids, 'Aman aur Riya dono ki fees', null).ask, true, 'both named: ask');
});

test('replyLanguage keeps the conversation language for short messages', () => {
  assert.equal(replyLanguage('attendance batao', null, 'hi'), 'hinglish');
  assert.equal(replyLanguage('menu', null, 'hi'), 'hinglish');
  assert.equal(replyLanguage('menu', null, 'en'), 'en');
  assert.equal(replyLanguage('1', 'en', 'hi'), 'en');
  assert.equal(replyLanguage('When is the next holiday?', 'hinglish', 'hi'), 'en');
  assert.equal(replyLanguage('फीस कितनी है', null, 'en'), 'hi');
});

test('Punjabi parents get full Punjabi copy for every message', async () => {
  const { copy } = await import('../services/parentAssistant.js');
  const pa = copy('pa');
  const en = copy('en');
  for (const key of Object.keys(en)) {
    assert.ok(key in pa, `missing Punjabi key ${key}`);
  }
  assert.match(pa.menu, /[਀-੿]/);
  assert.match(pa.fee_due('Aman', '₹500', null), /[਀-੿]/);
  assert.notEqual(pa.safety, copy('hi').safety);
});

// ---------- Dec 2026 bug report: WhatsApp spellings, voice, "okh" ----------
import { normalizeParentText, isAckMessage } from '../utils/parentText.js';
import { hintLanguageRule } from '../services/aiService.js';
import { langFromSarvam, transcriptUsable } from '../services/speechToText.js';

test('bug 2: SMS / Hinglish spellings of a leave request are understood', () => {
  const today = '2026-12-09';
  const cases = [
    ['kl aarav nhi aagega', '2026-12-10'],
    ['aj beta ni ayega', '2026-12-09'],
    ['parso riya school nahi jayegi', '2026-12-11'],
    ['Aarav kal nahi aayega', '2026-12-10'],
    ['kal nai aaega', '2026-12-10'],
    ['aarav kal absent hoga', '2026-12-10'],
    ["he won't come tomorrow", '2026-12-10'],
    ['kal aarav nahi aa payega', '2026-12-10'],
    ['आरव कल नहीं आएगा', '2026-12-10'],
    ['ਅਰਵ ਕੱਲ੍ਹ ਨਹੀਂ ਆਵੇਗਾ', '2026-12-10'],
  ];
  for (const [text, date] of cases) {
    assert.equal(keywordIntent(text), 'leave_request', text);
    assert.deepEqual(parseLeaveDates(text, today), { from: date, to: date }, text);
  }
  assert.equal(normalizeParentText('kl aarav nhi aagega'), 'kal aarav nahi aayega');
  // Still not a leave: holidays, homework, timetable.
  assert.equal(keywordIntent('chutti kab hai'), 'holidays_events');
  assert.equal(keywordIntent('aaj ka homework kya hai'), 'homework_today');
});

test('bug 3: "okh", "hmm", "ji" are acknowledgements and never switch the language', () => {
  for (const t of ['okh', 'ok', 'okk', 'Ok.', 'hmm', 'hmmm', 'ji', 'theek hai', 'thik h', 'achha', '👍', '🙏', 'ok ji', 'thank you']) {
    assert.ok(isAckMessage(t), t);
    assert.equal(keywordIntent(t), 'thanks', t);
  }
  for (const t of ['ok fees kitni hai', 'photosynthesis kya hota hai', '1']) assert.equal(isAckMessage(t), false, t);
  assert.equal(replyLanguage('okh', 'hinglish', 'en'), 'hinglish');
  assert.equal(replyLanguage('👍', 'pa', null), 'pa');
  assert.equal(replyLanguage('okh', null, null), 'hinglish');
  assert.match(hintLanguageRule('hinglish'), /Hinglish/);
  assert.equal(hintLanguageRule(null), null);
});

test('bug 1: speech-to-text helpers', () => {
  assert.equal(langFromSarvam('pa-IN'), 'pa');
  assert.equal(langFromSarvam('hi-IN'), 'hinglish');
  assert.equal(langFromSarvam('en-IN'), 'en');
  assert.equal(langFromSarvam(null), null);
  assert.equal(transcriptUsable(''), false);
  assert.equal(transcriptUsable(' . '), false);
  assert.equal(transcriptUsable('Aarav kal nahi aayega'), true);
});
