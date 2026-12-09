// Parents type on WhatsApp the way people text: "kl aarav nhi aagega",
// "aj beta ni ayega", "okh". The intent keywords and the leave-date parser
// were written for full spellings ("kal nahi aayega"), so a short spelling
// fell through to the AI classifier, which called it a homework doubt.
//
// normalizeParentText() rewrites the common SMS / Hinglish short forms to
// the full spelling BEFORE intent and date matching. The original text is
// still what gets logged and shown to staff.

const REPLACEMENTS = [
  // not
  [/\b(nhi|nahin|nhin|nahee|nai|ni|nahi+)\b/g, 'nahi'],
  // tomorrow / today / day after
  [/\b(kl|kall|kaal)\b/g, 'kal'],
  [/\b(aj|aaj+)\b/g, 'aaj'],
  [/\b(parson|parsoon|prso)\b/g, 'parso'],
  // will come (m / f), incl. Punjabi "aavega / auga"
  [/\b(aagega|aayega|ayega|aega|aaega|aayga|ayga|aaygaa|aavega|avega|auga|aauga)\b/g, 'aayega'],
  [/\b(aagegi|aayegi|ayegi|aegi|aaegi|aaygi|aygi|aavegi|avegi|augi|aaugi)\b/g, 'aayegi'],
  // will go (m / f)
  [/\b(jayega|jaega|jaayega|jaaega|jaayga|jayga|javega|jauga)\b/g, 'jayega'],
  [/\b(jayegi|jaegi|jaayegi|jaaegi|jaaygi|jaygi|javegi|jaugi)\b/g, 'jayegi'],
  // leave
  [/\b(chuti|chhuti|chhutti|chutthi|chhuttee)\b/g, 'chutti'],
  [/\b(lv)\b/g, 'leave'],
  // school
  [/\b(skool|skul|scl)\b/g, 'school'],
];

export function normalizeParentText(text) {
  let t = String(text || '').toLowerCase().replace(/\s+/g, ' ').trim();
  for (const [re, to] of REPLACEMENTS) t = t.replace(re, to);
  return t;
}

// A message that only acknowledges ("ok", "okh", "hmm", "ji", "theek hai",
// a thumbs-up). It carries no language of its own and needs only a 🙏 back.
const ACK_RE = /^(ok+h?|okay+|okie|okey|k+|kk+|hm+|hmm+|ji+|ji haan|haan ji|han ji|haan|ha+n|achha+|acha+|accha+|achcha|thik|theek|thik hai|theek hai|thik h|theek h|thik he|theek he|done|noted|sure|thanks|thank you|thank u|thanku|thnx|thx|ty|shukriya|dhanyavaad|dhanyawad|dhanyvad|👍|🙏|👌|🙂|😊|✅)([\s.!,🙏👍]*|\s+(ji|sir|madam|mam|maam))*$/iu;

export function isAckMessage(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  if (/^\p{Extended_Pictographic}+$/u.test(t.replace(/\s/g, ''))) return true;
  return ACK_RE.test(t);
}
