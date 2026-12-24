import { api, type Correction } from "./api.ts";

// Speech recognition spells the name in several ways. The server decides whether Claude was really spoken to.
const NAME = /(^|[^א-ת])[והלבש]?(קלוד|קלאוד|קלווד|קלוּד)(?![א-ת])|\bclaude\b|\bcloud\b/i;
const FOLLOW_UP_MS = 20_000;
const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

let voices: SpeechSynthesisVoice[] = [];
const loadVoices = () => { voices = globalThis.speechSynthesis?.getVoices() ?? []; };
loadVoices();
globalThis.speechSynthesis?.addEventListener?.("voiceschanged", loadVoices);

let spoken = new Set<string>();
let echoUntil = 0;

/** Reads an answer aloud, if this device has a voice for its language. */
export function speak(text: string) {
  const synth = globalThis.speechSynthesis;
  if (!synth) return;
  if (!voices.length) loadVoices();
  const hebrew = /[א-ת]/.test(text);
  const voice = voices.find((v) => (hebrew ? /^(he|iw)/i : /^en/i).test(v.lang));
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

/** Passes on what this person says to Claude: sentences with its name, and a reply right after an answer. */
export class Asker {
  private followUntil = 0;
  private busy = false;

  constructor(private o: { meetingId: string; token: string; onStatus(s: string): void; onAnswer(a: Correction): void }) {}

  /** Typed messages always need the name, since the chat is mostly for the other people. */
  async hear(text: string, typed = false) {
    if (this.busy || !(NAME.test(text) || (!typed && Date.now() < this.followUntil))) return;
    this.busy = true;
    this.followUntil = 0;
    this.o.onStatus("Claude חושב…");
    let status = "";
    try {
      const r = await api.ask(this.o.meetingId, this.o.token, text);
      if (r.answer) {
        this.o.onAnswer(r.answer);
        this.followUntil = Date.now() + FOLLOW_UP_MS;
      } else if (r.limit) status = "Claude הגיע למכסת התשובות להיום";
    } catch (e) {
      console.warn(e);
      status = "Claude לא הצליח לענות. נסו שוב";
    }
    this.busy = false;
    this.o.onStatus(status);
    if (status) setTimeout(() => !this.busy && this.o.onStatus(""), 6000);
  }
}
