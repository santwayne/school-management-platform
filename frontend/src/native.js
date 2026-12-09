// Bridges for the Waynur Android app (mobile/, Capacitor). The app opens the
// live waynur.com inside a WebView and injects window.Capacitor; on the
// website none of this exists and every function here is a no-op / false.

export const inApp = () => Boolean(window.Capacitor?.isNativePlatform?.());

const plugin = (name) => window.Capacitor?.Plugins?.[name];

// Phone back button: go back a page; close the app only on a first screen.
export function setupNative() {
  const App = plugin('App');
  if (!inApp() || !App) return;
  const firstScreens = ['/', '/app', '/login', '/student', '/teacher', '/dashboard'];
  App.addListener('backButton', ({ canGoBack }) => {
    if (canGoBack && !firstScreens.includes(window.location.pathname)) window.history.back();
    else App.exitApp();
  });
}

// ------------------------------------------------------------------
// Voice for the AI Tutor inside the app.
// Android's WebView has no Web Speech API (no SpeechRecognition), so in the
// app the mic uses the phone's own speech recogniser and the reply is read
// with the phone's own text-to-speech, through two Capacitor plugins.
// Same as on the website: on-device only, no cloud STT/TTS cost.
// ------------------------------------------------------------------
export function nativeVoiceAvailable() {
  return inApp() && Boolean(plugin('SpeechRecognition')) && Boolean(plugin('TextToSpeech'));
}

// Listens once and resolves with the text the student said ('' if nothing).
// Throws Error('permission') if the mic permission is refused.
export async function nativeListen(lang = 'en-IN') {
  const SR = plugin('SpeechRecognition');
  const { available } = await SR.available();
  if (!available) throw new Error('unavailable');
  let perm = await SR.checkPermissions();
  if (perm.speechRecognition !== 'granted') perm = await SR.requestPermissions();
  if (perm.speechRecognition !== 'granted') throw new Error('permission');
  const res = await SR.start({ language: lang, maxResults: 1, partialResults: false, popup: false });
  return (res?.matches?.[0] || '').trim();
}

export async function nativeStopListening() {
  try { await plugin('SpeechRecognition')?.stop(); } catch { /* already stopped */ }
}

// Resolves when the phone has finished reading the text aloud.
export async function nativeSpeak(text, lang = 'en-IN') {
  const TTS = plugin('TextToSpeech');
  try { await TTS.stop(); } catch { /* nothing playing */ }
  await TTS.speak({ text, lang, rate: 1.0 });
}

export async function nativeStopSpeaking() {
  try { await plugin('TextToSpeech')?.stop(); } catch { /* nothing playing */ }
}
