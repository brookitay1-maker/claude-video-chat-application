import { CLAUDE_NAME, isStop } from "../netlify/lib/name.ts";

const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

let voices: SpeechSynthesisVoice[] = [];
const loadVoices = () => { voices = globalThis.speechSynthesis?.getVoices() ?? []; };
loadVoices();
globalThis.speechSynthesis?.addEventListener?.("voiceschanged", loadVoices);

let ctx: AudioContext | undefined;
/** Phones only allow sound after a touch, so every touch makes sure it is on. */
const unlock = () => { ctx ??= new AudioContext(); if (ctx.state !== "running") void ctx.resume().catch(() => {}); };
globalThis.addEventListener?.("pointerdown", unlock);
globalThis.addEventListener?.("pointerup", unlock);

let spoken = new Set<string>();
let echoUntil = 0;
let playing: AudioBufferSourceNode | undefined;
let talking = false;
let quiet = false;
let paused: ReturnType<typeof setTimeout> | undefined;
let mayPause = true;
let turn = 0;
let queue: Promise<void> = Promise.resolve();

/** Plays Claude's own voice, or this device's voice if that one could not be loaded. Sentences never overlap. */
export function speak(text: string, load: () => Promise<ArrayBuffer>) {
  if (quiet) return; // told to stop: silent until someone calls Claude again
  const mine = turn;
  const sound = load();
  sound.catch(() => {}); // handled below, when its turn comes
  queue = queue.then(async () => {
    if (mine !== turn) return;
    try {
      const data = await sound;
      if (mine !== turn) return;
      unlock();
      const buffer = await ctx!.decodeAudioData(data);
      if (mine !== turn) return;
      expectEcho(text);
      await new Promise<void>((done) => {
        const s = (playing = ctx!.createBufferSource());
        s.buffer = buffer;
        s.connect(ctx!.destination);
        s.onended = () => done();
        s.start();
        talking = mayPause = true;
        // If the phone blocks the sound, later answers must not wait for this one forever.
        setTimeout(done, buffer.duration * 1000 + 10_000);
      });
    } catch (e) {
      console.warn("Claude's voice did not load", e);
      if (mine === turn) await deviceSpeak(text);
    }
    talking = false;
    echoUntil = Date.now() + 5000;
  });
}

function expectEcho(text: string) {
  spoken = new Set([...(Date.now() < echoUntil ? spoken : []), ...words(text)]);
  echoUntil = Date.now() + 60_000;
}

function deviceSpeak(text: string): Promise<void> {
  const synth = globalThis.speechSynthesis;
  if (!voices.length) loadVoices();
  const voice = voices.find((v) => (/[א-ת]/.test(text) ? /^(he|iw)/i : /^en/i).test(v.lang));
  if (!synth || !voice) return Promise.resolve();
  const u = new SpeechSynthesisUtterance(text);
  u.voice = voice;
  u.lang = voice.lang;
  expectEcho(text);
  return new Promise((done) => {
    u.onend = u.onerror = () => done();
    setTimeout(done, 40_000);
    synth.cancel();
    synth.speak(u);
  });
}

/** Stops Claude at once and drops whatever was waiting. */
export function hush() {
  resume();
  turn++;
  try { playing?.stop(); } catch { /* already over */ }
  globalThis.speechSynthesis?.cancel();
}

const resume = () => {
  if (!paused) return;
  clearTimeout(paused);
  paused = undefined;
  void ctx?.resume().catch(() => {});
};

export const isTalking = () => talking;

/**
 * Someone started to speak over Claude: it goes silent right away, before their words are known.
 * If it was not a request to stop, it goes on from the same place. One false alarm per answer is
 * enough, so that a phone that hears its own speaker does not make Claude stutter.
 */
export function interrupt() {
  if (!talking || paused || !mayPause || !ctx) return;
  mayPause = false;
  void ctx.suspend().catch(() => {});
  paused = setTimeout(resume, 5000);
}

/** Every sentence of anyone in the call passes here. "Stop" silences Claude; its name lets it talk again. */
export function obey(text: string) {
  if (isStop(text)) { quiet = true; hush(); }
  else if (CLAUDE_NAME.test(text)) quiet = false;
}

/** Decides about words from this device's microphone. False means it was only Claude's own voice. */
export function heard(text: string): boolean {
  if (isStop(text)) { obey(text); return true; }
  resume();
  if (!text || isEcho(text)) return false;
  obey(text);
  return true;
}

/** True when the microphone only picked up Claude's own voice from the speakers. */
export function isEcho(text: string): boolean {
  if (Date.now() > echoUntil || CLAUDE_NAME.test(text)) return false; // Claude never says its own name
  const w = words(text);
  return w.length > 0 && w.filter((x) => spoken.has(x)).length / w.length >= 0.7;
}
