import axios from 'axios';

// ------------------------------------------------------------------
// Parent voice notes → text (bug 1).
//
// Sarvam's speech-to-text handles Hindi, Punjabi, English and Hinglish and
// accepts WhatsApp's OGG/Opus voice notes as they are. "translit" mode
// writes the words in Latin letters ("Aarav kal nahi aayega"), which is
// what the parent assistant's keywords and the Hinglish replies expect;
// the detected language comes back too (pa-IN → Punjabi replies).
//
// Env: SARVAM_API_KEY (required), SARVAM_STT_MODEL (default saaras:v4),
// SARVAM_STT_MODE (default translit; "transcribe" keeps the native script).
// ------------------------------------------------------------------

const URL = () => process.env.SARVAM_STT_URL || 'https://api.sarvam.ai/speech-to-text';

export function sttConfigured() {
  return Boolean(process.env.SARVAM_API_KEY);
}

// Sarvam language code → the parent assistant's language key.
export function langFromSarvam(code) {
  const c = String(code || '').toLowerCase();
  if (c.startsWith('pa')) return 'pa';
  if (c.startsWith('en')) return 'en';
  if (c.startsWith('hi')) return 'hinglish';
  return null;
}

// Returns { text, lang } or { text: '', error }. Never throws.
export async function transcribeVoiceNote(buffer, mimeType = 'audio/ogg') {
  if (!sttConfigured()) return { text: '', error: 'SARVAM_API_KEY is not set' };
  if (!buffer || !buffer.byteLength) return { text: '', error: 'empty audio' };
  try {
    const form = new FormData();
    const type = String(mimeType || 'audio/ogg').split(';')[0];
    const ext = type.includes('mpeg') ? 'mp3' : type.includes('mp4') || type.includes('m4a') ? 'm4a' : type.includes('amr') ? 'amr' : type.includes('wav') ? 'wav' : 'ogg';
    form.append('file', new Blob([Buffer.from(buffer)], { type }), `voice.${ext}`);
    form.append('model', process.env.SARVAM_STT_MODEL || 'saaras:v4');
    form.append('mode', process.env.SARVAM_STT_MODE || 'translit');
    form.append('language_code', 'unknown');
    const { data } = await axios.post(URL(), form, {
      headers: { 'api-subscription-key': process.env.SARVAM_API_KEY },
      timeout: 30000,
      maxBodyLength: 20 * 1024 * 1024,
    });
    const text = String(data?.transcript || '').trim();
    return { text, lang: langFromSarvam(data?.language_code), languageCode: data?.language_code || null };
  } catch (err) {
    const reason = err.response?.data?.error?.message || err.response?.data?.message || err.message;
    console.error('[speechToText] Sarvam STT failed:', reason);
    return { text: '', error: String(reason).slice(0, 300) };
  }
}

// A transcript too short or empty to act on ("", "hmm", noise).
export function transcriptUsable(text) {
  const t = String(text || '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return t.length >= 2;
}
