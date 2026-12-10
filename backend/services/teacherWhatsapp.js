import pool from '../config/db.js';
import { sendTextMessage, downloadMedia } from './whatsappService.js';
import { createHomework, homeworkOptions, shareHomework, HomeworkError } from './homeworkService.js';
import { shareLessonPlan } from './lessonPlanService.js';
import { storeTeachingMedia, MediaError, TEACHING_MEDIA_TYPES } from './teachingMedia.js';
import { parseTeacherCommand, matchClassSubject } from '../utils/teacherCommand.js';
import { AssistantError, chat, decideAction } from './assistantService.js';
import { handleOpsReply } from './opsAlerts.js';
import { logStaffInbound } from './staffAlerts.js';
import { consentKeyword } from '../utils/consent.js';
import { findStaffByPhone, shouldAutoOptIn, staffAutoOptInEnabled, setStaffWhatsApp, closeStaffEnquiries } from './staffWhatsappOptIn.js';

const HELP =
  'To create homework or a lesson plan, send:\n' +
  'HOMEWORK 7A Maths: Chapter 4 exercises\nSolve Q1-10\ndue 20/10/2026\n\n' +
  'or LESSON PLAN 7A Maths: Fractions intro\n\n' +
  'Attach a photo or document with the message to include it. ' +
  'Then reply SHARE HW <number> or SHARE LP <number> to send it to the class (this can be done once).';

// Teachers can create homework / lesson plans and share them from WhatsApp.
// Returns true when the sender is a registered teacher/principal number and
// the message was handled (the webhook then stops); false lets the normal
// parent/collector flow continue. Nothing here sends to a class until the
// teacher explicitly replies SHARE — drafts are saved first.
export async function handleTeacherMessage({ schoolId, fromCandidates, fromPhone, message }) {
  // Bug 2 (Dec 10): staff were matched on the WhatsApp number only. Most
  // staff records just have a phone, so a teacher's "hello" was treated as
  // a new number and answered by the admission assistant (and created a
  // fake enquiry). Match the plain phone too, any staff role, opted in or not.
  const teacher = await findStaffByPhone(schoolId, fromCandidates);

  // W-02: the numbers in Control Center → Daily report get the daily report,
  // the plan and every alert, so their replies are ops commands / Ask AI —
  // checked BEFORE the fee-collector (receipt photo) flow, which used to
  // grab "approve payroll ... | 3" and ask for a cash slip.
  const opsRole = teacher && ['principal', 'operator'].includes(teacher.role) ? teacher.role : await digestRole(schoolId, fromCandidates);
  if (opsRole) {
    const handled = await handleOpsNumberMessage({ schoolId, fromCandidates, fromPhone, message, role: opsRole, teacher });
    if (handled !== null) return handled;
  }
  if (!teacher) return false;
  const user = { school_id: schoolId, role: teacher.role, teacher_id: teacher.id };

  const text = message.type === 'text' ? message.text?.body : message[message.type]?.caption;
  const canTeach = ['teacher', 'principal'].includes(teacher.role);
  const command = canTeach ? parseTeacherCommand(text) : null;

  const reply = (body) => sendTextMessage(schoolId, fromPhone, body).catch((e) => console.error('[teacherWhatsapp] reply failed:', e.message));

  if (!command) {
    // A staff member who is also a parent here, or a fee collector sending a
    // receipt, keeps the existing parent / collector handling.
    const other = await pool.query(
      `SELECT EXISTS (SELECT 1 FROM parents WHERE school_id = $1 AND phone = ANY($2::text[])) AS parent,
              EXISTS (SELECT 1 FROM fee_collectors WHERE school_id = $1 AND whatsapp_number = ANY($2::text[])) AS collector`,
      [schoolId, fromCandidates]
    );
    if (other.rows[0]?.parent || other.rows[0]?.collector) return false;
    return handleStaffChat({ schoolId, fromCandidates, fromPhone, message, text, teacher, canTeach, reply });
  }

  try {
    if (command.type === 'share') {
      if (command.kind === 'homework') {
        await shareHomework(user, command.id);
        await reply(`Homework #${command.id} is being sent to the class.`);
      } else {
        const out = await shareLessonPlan(user, command.id);
        await reply(out.status === 200 ? `Lesson plan #${command.id} is being sent to the class.` : out.body.error);
      }
      return true;
    }

    if (command.error === 'missing_title') return (await reply(`Please add a title after a colon.\n\n${HELP}`), true);
    if (command.error === 'bad_due') return (await reply('I could not read the due date — use due 2026-10-20 or due 20/10/2026.'), true);

    const options = await homeworkOptions(user);
    const match = matchClassSubject(command.header, options);
    if (!match) {
      const list = options.slice(0, 8).map((o) => `${o.class_name} ${o.subject_name}`).join(', ');
      await reply(`I could not tell which class and subject you meant. Try e.g. "${command.kind === 'homework' ? 'HOMEWORK' : 'LESSON PLAN'} ${options[0]?.class_name || '7A'} ${options[0]?.subject_name || 'Maths'}: title". You teach: ${list || 'no classes yet'}.`);
      return true;
    }

    let attachment = null;
    const media = message.type === 'image' || message.type === 'document' ? message[message.type] : null;
    if (media) {
      const { buffer, mimeType } = await downloadMedia(schoolId, media.id).catch(() => ({ buffer: null }));
      const mime = media.mime_type || mimeType;
      if (!buffer || !TEACHING_MEDIA_TYPES[mime]) {
        await reply('I could not use that attachment (send a JPG, PNG, PDF, Word, PowerPoint or Excel file). Nothing was saved.');
        return true;
      }
      attachment = await storeTeachingMedia({ schoolId, buffer: Buffer.from(buffer), mimeType: mime, originalName: media.filename || 'attachment' });
    }

    if (command.kind === 'homework') {
      const hw = await createHomework(user, {
        class_id: match.class_id,
        subject_id: match.subject_id,
        title: command.title,
        description: command.details,
        due_date: command.dueDate,
        attachment_url: attachment?.url,
        attachment_name: attachment?.name,
        source: 'whatsapp',
      });
      await reply(`Homework saved for ${match.class_name} ${match.subject_name}: "${hw.title}"${attachment ? ' with your attachment' : ''}.\nReply SHARE HW ${hw.id} to send it to the class (can be done once).`);
    } else {
      const { rows } = await pool.query(
        `INSERT INTO lesson_plans (school_id, class_id, subject_id, teacher_id, title, content, attachment_url, attachment_name, plan_date, source)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'whatsapp') RETURNING id, title`,
        [schoolId, match.class_id, match.subject_id, teacher.id, command.title.slice(0, 255), command.details || null, attachment?.url || null, attachment?.name || null, command.dueDate]
      );
      await reply(`Lesson plan saved for ${match.class_name} ${match.subject_name}: "${rows[0].title}"${attachment ? ' with your attachment' : ''}.\nReply SHARE LP ${rows[0].id} to send it to the class (can be done once).`);
    }
  } catch (err) {
    if (err instanceof HomeworkError || err instanceof MediaError) await reply(err.message);
    else {
      console.error('[teacherWhatsapp] failed:', err);
      await reply('Sorry, something went wrong and nothing was saved. Please try again or use the Teacher Portal.');
    }
  }
  return true;
}

// Any other message from a staff number (bug 2): never the admission
// assistant. Handles STOP / START, opts them in automatically on their
// first message (school setting, on by default — never after their own
// STOP), closes any enquiry their number created, and answers with what
// they can do here.
async function handleStaffChat({ schoolId, fromCandidates, fromPhone, message, text, teacher, canTeach, reply }) {
  await logStaffInbound({ schoolId, phone: fromPhone, body: text || `[${message.type}]`, waMessageId: message.id, role: teacher.role });
  await closeStaffEnquiries(schoolId, fromCandidates).catch((err) => console.error('[teacherWhatsapp] enquiry close failed:', err.message));

  const keyword = message.type === 'text' ? consentKeyword(text || '') : null;
  if (keyword) {
    const optIn = keyword === 'start';
    await setStaffWhatsApp({ schoolId, teacherId: teacher.id, optIn, whatsappNumber: optIn ? fromCandidates[0] : undefined, by: 'staff_keyword' });
    await reply(optIn
      ? 'WhatsApp messages from the school are turned on again. You will get parent messages and school alerts here. Reply STOP to turn them off.'
      : 'Okay, the school will not send you WhatsApp messages any more. Reply START any time to turn them back on.');
    return true;
  }

  let optedInNow = false;
  if (shouldAutoOptIn({ autoOptInEnabled: await staffAutoOptInEnabled(schoolId), status: teacher.whatsapp_opt_in_status, optedOutSelf: teacher.whatsapp_opted_out_self })) {
    // The number they wrote from is the one to use.
    await setStaffWhatsApp({ schoolId, teacherId: teacher.id, optIn: true, whatsappNumber: fromCandidates[0], by: 'staff_message' });
    optedInNow = true;
  }

  const school = await pool.query('SELECT name FROM schools WHERE id = $1', [schoolId]);
  const lines = [`Namaste ${teacher.name}! This is the ${school.rows[0]?.name || 'school'} Waynur number for staff.`];
  if (optedInNow) lines.push('WhatsApp alerts are now ON for you: parent messages for your class and school alerts will come here. Reply STOP to turn them off.');
  else if (teacher.whatsapp_opt_in_status !== 'OPTED_IN') lines.push('WhatsApp alerts are OFF for you. Reply START to get parent messages and school alerts here.');
  lines.push('');
  lines.push(canTeach ? HELP : 'For fees, library and records please use the Waynur app. School alerts for you will come on this number.');
  await reply(lines.join('\n'));
  return true;
}

export const APPROVAL_REPLY_RE = /^\s*(approve|yes|reject|no)\s+#?(\d+)\s*$/i;

// 'principal' | 'operator' when the number is one of the school's Daily
// report numbers (they need not be saved on a staff record).
async function digestRole(schoolId, fromCandidates) {
  const s = await pool.query(
    `SELECT CASE WHEN principal_digest_phone = ANY($2::text[]) THEN 'principal'
                 WHEN operator_digest_phone = ANY($2::text[]) THEN 'operator' END AS role
       FROM school_settings WHERE school_id = $1`,
    [schoolId, fromCandidates]
  );
  return s.rows[0]?.role || null;
}

// Messages from the principal / operator (staff record or Daily report
// number). Returns true (handled), false (let the webhook carry on, e.g. a
// receipt photo from a number that is also a fee collector) or null (not
// for this handler: a teacher's homework command).
async function handleOpsNumberMessage({ schoolId, fromCandidates, fromPhone, message, role, teacher }) {
  // Acts as the matching account: the staff record that sent it, else the
  // school's principal (principal number) or operator account.
  let user = teacher && ['principal', 'operator'].includes(teacher.role) ? { school_id: schoolId, role: teacher.role, teacher_id: teacher.id } : null;
  if (!user) {
    const acct = await pool.query(
      `SELECT id, role FROM teachers WHERE school_id = $1 AND role IN ('principal', 'operator') ORDER BY (role = $2) DESC, id LIMIT 1`,
      [schoolId, role]
    );
    if (!acct.rowCount) return null;
    user = { school_id: schoolId, role: acct.rows[0].role, teacher_id: acct.rows[0].id };
  }

  const buttonPayload = message.type === 'button' ? message.button?.payload || message.button?.text
    : message.type === 'interactive' ? message.interactive?.button_reply?.id || message.interactive?.list_reply?.id : null;
  const text = message.type === 'text' ? message.text?.body?.trim() : buttonPayload ? null : message[message.type]?.caption?.trim();
  await logStaffInbound({ schoolId, phone: fromPhone, body: text || (buttonPayload ? `[button] ${buttonPayload}` : `[${message.type}]`), waMessageId: message.id, role: user.role });

  if (buttonPayload) {
    await handleOpsReply({ schoolId, phone: fromPhone, user, role: user.role, buttonPayload });
    return true;
  }

  if (message.type !== 'text') {
    // A photo from a number that is also a fee collector is a receipt.
    const collector = await pool.query('SELECT 1 FROM fee_collectors WHERE school_id = $1 AND whatsapp_number = ANY($2::text[])', [schoolId, fromCandidates]);
    if (collector.rowCount) return false;
    // A principal who also teaches can still send "HOMEWORK ..." with a photo.
    if (teacher && teacher.role !== 'operator' && parseTeacherCommand(text)) return null;
    await sendTextMessage(schoolId, fromPhone, 'Send me a text message: reply LIST for open items, APPROVE 2 / DONE 2, or ask about any record.').catch(() => {});
    return true;
  }
  if (!text) return true;
  if (teacher && teacher.role !== 'operator' && parseTeacherCommand(text)) return null;

  // Ops commands first (LIST, APPROVE 2, YES, SNOOZE 2, DONE 2, OPEN 2...).
  if (await handleOpsReply({ schoolId, phone: fromPhone, user, role: user.role, text })) return true;
  // Everything else: the school's AI assistant, as promised on the Ask AI page.
  await handleAssistantMessage({ schoolId, fromPhone, user, text });
  return true;
}

// ---------- Principal / operator ↔ AI assistant on WhatsApp ----------

// WhatsApp text: **bold** -> *bold*, split into <= 4000 character messages.
export function toWhatsAppText(text) {
  const t = String(text).replace(/\*\*([^*]+)\*\*/g, '*$1*').replace(/^#{1,6}\s+/gm, '');
  const chunks = [];
  let rest = t;
  while (rest.length > 4000) {
    const cut = rest.lastIndexOf('\n', 4000) > 2000 ? rest.lastIndexOf('\n', 4000) : 4000;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

async function handleAssistantMessage({ schoolId, fromPhone, user, text }) {
  const send = async (body) => {
    for (const part of toWhatsAppText(body)) await sendTextMessage(schoolId, fromPhone, part).catch((e) => console.error('[assistant whatsapp] send failed:', e.message));
  };
  try {
    const decision = APPROVAL_REPLY_RE.exec(text);
    if (decision) {
      const approve = /^(approve|yes)$/i.test(decision[1]);
      const out = await decideAction({ user, actionId: Number(decision[2]), approve });
      return send(approve ? `Approved #${decision[2]}. ${out.result ? `Result: ${out.result}` : 'Done.'}`.trim() : `Okay, #${decision[2]} cancelled.`);
    }
    // Continue today's WhatsApp conversation if there is a recent one.
    const recent = await pool.query(
      `SELECT id FROM assistant_conversations WHERE school_id = $1 AND user_id = $2 AND title LIKE 'WhatsApp:%' AND updated_at > NOW() - INTERVAL '4 hours' ORDER BY updated_at DESC LIMIT 1`,
      [schoolId, user.teacher_id]
    );
    const r = await chat({ user, conversationId: recent.rows[0]?.id, message: text, channel: 'whatsapp' });
    let out = r.reply;
    for (const d of r.documents) out += `\n\nDocument ready: "${d.title}". Open Control Center → Ask AI to download the PDF.`;
    for (const a of r.actions) out += `\n\nNeeds your OK: ${a.summary}\nReply APPROVE ${a.id} or NO ${a.id}.`;
    await send(out);
  } catch (err) {
    if (err instanceof AssistantError) return send(err.message);
    console.error('[assistant whatsapp] failed:', err);
    await send('Sorry, I hit a problem answering that. Please try again in a moment.');
  }
}
