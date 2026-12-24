const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

let voices: SpeechSynthesisVoice[] = [];
const loadVoices = () => { voices = globalThis.speechSynthesis?.getVoices() ?? []; };
loadVoices();
globalThis.speechSynthesis?.addEventListener?.("voiceschanged", loadVoices);

let spoken = new Set<string>();
let echoUntil = 0;

/** Says a correction aloud, if this device has a voice for its language. */
export function speak(text: string) {
  const synth = globalThis.speechSynthesis;
  if (!synth) return;
  if (!voices.length) loadVoices();
  const voice = voices.find((v) => (/[א-ת]/.test(text) ? /^(he|iw)/i : /^en/i).test(v.lang));
  if (!voice) return;
  const u = new SpeechSynthesisUtterance(text);
  u.voice = voice;
  u.lang = voice.lang;
  spoken = new Set(words(text));
  echoUntil = Date.now() + 60_000;
  u.onend = u.onerror = () => { echoUntil = Date.now() + 5000; };
  synth.cancel();
  synth.speak(u);
}
export const hush = () => globalThis.speechSynthesis?.cancel();

/** True when the microphone only picked up Claude's own voice from the speakers. */
export function isEcho(text: string): boolean {
  if (Date.now() > echoUntil) return false;
  const w = words(text);
  return w.length > 0 && w.filter((x) => spoken.has(x)).length / w.length >= 0.7;
}
