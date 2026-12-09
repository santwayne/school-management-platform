import Anthropic from '@anthropic-ai/sdk';

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// WhatsApp doubt hints and chapter tagging are short, high-volume calls —
// a fast model is plenty. Override with DOUBT_MODEL if needed. Receipt/slip
// reading and broadcast drafting keep their current model.
const DOUBT_MODEL = process.env.DOUBT_MODEL || 'claude-haiku-4-5';

// Pedagogical Prompting Pattern — the AI must never hand the student the
// final answer, only guide them toward it. This rule stays true across
// text, voice-transcribed, and OCR'd image doubts.
const SYSTEM_PROMPT = `You are an expert AI Teacher for a school student.
Strict rule: NEVER give the final direct answer.
Instead, guide the student toward the solution with step-by-step hints and
encourage critical thinking. Keep your response concise (3-5 sentences),
simple, and encouraging. Respond in the same language the student wrote in.`;

// The chat's language as the parent assistant knows it. "okh" or "2" says
// nothing about language, so the prompt must not rely on the message alone.
export function hintLanguageRule(lang) {
  if (lang === 'hinglish') return 'Reply in casual Hinglish (Hindi written in Latin/English letters, mixed with simple English words), even if the message itself is short or in English.';
  if (lang === 'hi') return 'Reply in simple Hindi (Devanagari script).';
  if (lang === 'pa') return 'Reply in simple Punjabi (Gurmukhi script).';
  if (lang === 'en') return 'Reply in simple English.';
  return null;
}

export async function generateAIHint(studentQuery, { lang = null } = {}) {
  if (!studentQuery || !studentQuery.trim()) {
    return lang === 'hinglish' ? 'Sawaal padh nahi paaya, please dobara bhejein.' : "I couldn't read your question — could you send it again?";
  }
  const rule = hintLanguageRule(lang);

  try {
    const response = await anthropic.messages.create({
      model: DOUBT_MODEL,
      max_tokens: 300,
      system: rule ? `${SYSTEM_PROMPT}\nLanguage: ${rule}` : SYSTEM_PROMPT,
      messages: [{ role: 'user', content: studentQuery }],
    });

    const textBlock = response.content.find((block) => block.type === 'text');
    return textBlock ? textBlock.text : 'Let\u2019s try breaking that question into smaller steps — what do you already know about it?';
  } catch (err) {
    console.error('AI hint generation failed:', err.message);
    return "I'm having trouble reaching the AI tutor right now — a teacher will follow up on this doubt.";
  }
}

// Reads a photographed cash receipt/slip and proposes an amount + student
// name. This is ONLY ever a proposal — the whatsapp_cash_intake row stays
// PENDING until a human (Accountant/Principal) confirms it in the review
// queue. A misread number here is real money, so nothing downstream treats
// this as final.
export async function extractCashSlip(base64Image, mimeType) {
  try {
    const response = await anthropic.messages.create({
      model: 'claude-sonnet-5',
      max_tokens: 300,
      system:
        'You read photos of handwritten or printed school fee cash receipts. ' +
        'Extract the rupee amount and, if legible, the student name or roll number. ' +
        'Respond ONLY as JSON: {"amount": <number or null>, "student_hint": <string or null>, "confidence": "high"|"medium"|"low"}. ' +
        'If the amount is not clearly legible, set amount to null rather than guessing.',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: mimeType, data: base64Image } },
            { type: 'text', text: 'Extract the fee amount and student name/roll number from this receipt.' },
          ],
        },
      ],
    });
    const textBlock = response.content.find((block) => block.type === 'text');
    if (!textBlock) return { amount: null, student_hint: null, confidence: 'low' };
    try {
      const text = textBlock.text;
      const parsed = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
      // Models sometimes answer "₹1,500" or "1500/-" — a string here used to
      // blow up the NUMERIC insert or store a wrong amount in the queue.
      const amount = typeof parsed.amount === 'string' ? parseFloat(parsed.amount.replace(/[^0-9.]/g, '')) : parsed.amount;
      return {
        amount: Number.isFinite(amount) && amount > 0 ? amount : null,
        student_hint: parsed.student_hint ? String(parsed.student_hint).slice(0, 255) : null,
        confidence: parsed.confidence || 'low',
      };
    } catch {
      return { amount: null, student_hint: null, confidence: 'low' };
    }
  } catch (err) {
    console.error('Cash slip extraction failed:', err.message);
    return { amount: null, student_hint: null, confidence: 'low' };
  }
}

// Reads a photographed petty cash expense receipt (e.g. a shopkeeper's bill
// for chart paper, courier charges) and proposes an amount + purpose, the
// same "AI proposes, human confirms" shape as extractCashSlip above — the
// petty_cash row it lands in stays PENDING until Accountant/Principal approve.
export async function extractExpenseSlip(base64Image, mimeType) {
  try {
    const response = await anthropic.messages.create({
      model: 'claude-sonnet-5',
      max_tokens: 300,
      system:
        'You read photos of receipts/bills for small school petty cash expenses. ' +
        'Extract the total rupee amount and a short description of what it was for. ' +
        'Respond ONLY as JSON: {"amount": <number or null>, "purpose": <string or null>, "confidence": "high"|"medium"|"low"}. ' +
        'If the amount is not clearly legible, set amount to null rather than guessing.',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: mimeType, data: base64Image } },
            { type: 'text', text: 'Extract the total amount and purpose from this expense receipt.' },
          ],
        },
      ],
    });
    const textBlock = response.content.find((block) => block.type === 'text');
    if (!textBlock) return { amount: null, purpose: null, confidence: 'low' };
    try {
      return JSON.parse(textBlock.text);
    } catch {
      return { amount: null, purpose: null, confidence: 'low' };
    }
  } catch (err) {
    console.error('Expense slip extraction failed:', err.message);
    return { amount: null, purpose: null, confidence: 'low' };
  }
}

// Chapter tagging so recurring doubts can be surfaced to the teacher
// (Section 4 of the spec: same doubt across many students => re-teach signal).
export async function tagDoubtChapter(studentQuery, syllabusChapters = []) {
  if (!syllabusChapters.length) return 'Untagged';

  try {
    const response = await anthropic.messages.create({
      model: DOUBT_MODEL,
      max_tokens: 30,
      system:
        'Reply with ONLY the single best-matching chapter name from the provided list, nothing else. If none match, reply "Untagged".',
      messages: [
        {
          role: 'user',
          content: `Chapters: ${syllabusChapters.join(', ')}\n\nStudent question: ${studentQuery}`,
        },
      ],
    });
    const textBlock = response.content.find((block) => block.type === 'text');
    return textBlock ? textBlock.text.trim() : 'Untagged';
  } catch (err) {
    console.error('Chapter tagging failed:', err.message);
    return 'Untagged';
  }
}

// Reads a photo a parent/student sends over WhatsApp of a homework problem,
// textbook page, or handwritten question, and turns it into the question
// text so the normal doubt-solving pipeline (generateAIHint + tagDoubtChapter)
// can run on it exactly like a typed message would. This replaces what was
// previously a hardcoded "OCR not configured" placeholder — Claude vision
// reads the photo directly rather than needing a separate OCR provider.
export async function extractDoubtImage(base64Image, mimeType) {
  try {
    const response = await anthropic.messages.create({
      model: 'claude-sonnet-5',
      max_tokens: 400,
      system:
        'A student or parent has sent a photo over WhatsApp — likely a homework question, textbook page, or handwritten problem. ' +
        'Transcribe the actual question(s) being asked, in plain text, as if the student had typed it themselves. ' +
        'If the image is unclear, blurry, or not actually a question, say so plainly instead of guessing.',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: mimeType, data: base64Image } },
            { type: 'text', text: 'What question is being asked in this image? Transcribe it.' },
          ],
        },
      ],
    });
    const textBlock = response.content.find((block) => block.type === 'text');
    return textBlock ? textBlock.text.trim() : "I received the image but couldn't make out a clear question in it.";
  } catch (err) {
    console.error('Doubt image extraction failed:', err.message);
    return "I received your image but I'm having trouble reading it right now — could you try describing your question in text?";
  }
}

// AI roadmap #3 revision: was a one-off Anthropic client instantiated
// directly inside routes/communications.js — moved here to reuse this
// file's shared `anthropic` client instead of a second one-off
// implementation, per instructions.
//
// Error handling deliberately does NOT match this file's other functions
// (which all catch-and-return a scripted fallback string, appropriate for
// an automated WhatsApp reply that must always say something). This is a
// synchronous, user-initiated request — the calling route needs to tell a
// real failure apart from a real draft — so it matches tutorService.js's
// askTutor() instead: an explicit upfront key check that throws a clear
// error, then an uncaught API call so real failures propagate to the route.
export async function draftBroadcastMessage(prompt, audienceLabel) {
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new Error('ANTHROPIC_API_KEY is not configured');
  }

  const response = await anthropic.messages.create({
    model: 'claude-sonnet-5',
    max_tokens: 300,
    system:
      'You draft short WhatsApp broadcast messages from an Indian school to parents/staff, from a brief instruction. ' +
      'Keep it under 4 sentences, plain and warm, no emoji spam (at most one), no markdown formatting (this goes ' +
      'out as plain WhatsApp text). State only what the instruction actually says — never invent a date, time, ' +
      'location, or detail that was not given; if the instruction is missing something essential, write the ' +
      'message with a placeholder like [date/time] rather than guessing one. Output ONLY the message text, nothing else.',
    messages: [{ role: 'user', content: `Audience: ${audienceLabel || 'parents'}\nInstruction: ${prompt.trim()}` }],
  });
  const textBlock = response.content.find((block) => block.type === 'text');
  return textBlock ? textBlock.text.trim() : '';
}
