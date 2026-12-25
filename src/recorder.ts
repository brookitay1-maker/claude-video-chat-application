import { api, ApiError } from "./api.ts";
import { heard, interrupt, isTalking } from "./speak.ts";
import { Uploader } from "./uploader.ts";

const RATE = 16_000;
const CHUNK_MS = 100;
const PRE_ROLL = 4; // chunks kept from just before speech starts
const PAUSE = 7; // quiet chunks that end a sentence
const MIN_LOUD = 3; // shorter sounds are clicks and taps
const MIN_LOUD_OVER = 2; // a short "no" while Claude is talking
const OVER_LEVEL = 0.03; // louder than what is left of Claude's own voice in the microphone
const MAX_CHUNKS = 150;

const WORKLET = `
class Mic extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(Math.round(sampleRate * ${CHUNK_MS / 1000})); this.n = 0; }
  process([input]) {
    if (input[0]) for (const s of input[0]) {
      this.buf[this.n++] = s;
      if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice()); this.n = 0; }
    }
    return true;
  }
}
registerProcessor("mic", Mic);`;

/** Finds sentences in a stream of short sound chunks. */
export class Sentences {
  private chunks: Float32Array[] = [];
  private loud = 0;
  private quiet = 0;
  private noise = 0.004;
  private over = 0;
  private overHeard = false;

  constructor(private talking = () => false, private onOver = () => {}) {}

  /** Returns a sentence when one has just ended. */
  push(chunk: Float32Array): Float32Array[] | null {
    const level = Math.sqrt(chunk.reduce((a, s) => a + s * s, 0) / chunk.length);
    // Background noise is learned quickly when it drops and slowly when it rises, so talking does not count as noise.
    this.noise = level < this.noise ? this.noise * 0.7 + level * 0.3 : Math.min(0.02, this.noise * 1.01 + 0.00001);
    const speech = level > Math.max(0.006, this.noise * 2.5);
    this.over = speech && level > OVER_LEVEL && this.talking() ? this.over + 1 : 0;
    if (this.over === MIN_LOUD_OVER) { this.overHeard = true; this.onOver(); }
    this.chunks.push(chunk);
    if (speech) { this.loud++; this.quiet = 0; } else this.quiet++;
    if (!this.loud) { if (this.chunks.length > PRE_ROLL) this.chunks.shift(); return null; }
    return this.quiet >= PAUSE || this.chunks.length >= MAX_CHUNKS ? this.flush() : null;
  }
  flush(): Float32Array[] | null {
    const done = this.loud >= (this.overHeard ? MIN_LOUD_OVER : MIN_LOUD) ? this.chunks : null;
    this.chunks = [];
    this.loud = this.quiet = 0;
    this.overHeard = false;
    return done;
  }
}

/** Joins chunks into 16 kHz, 16-bit sound. */
export function toPcm(chunks: Float32Array[], rate: number): Uint8Array {
  const all = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.length; }
  const step = rate / RATE, out = new DataView(new ArrayBuffer(Math.floor(all.length / step) * 2));
  for (let i = 0; i < out.byteLength / 2; i++) {
    const from = Math.floor(i * step), to = Math.max(from + 1, Math.floor((i + 1) * step));
    let sum = 0;
    for (let j = from; j < to; j++) sum += all[j];
    out.setInt16(i * 2, Math.max(-1, Math.min(1, sum / (to - from))) * 32767, true);
  }
  return new Uint8Array(out.buffer);
}

const base64 = (b: Uint8Array) => {
  let s = "";
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return btoa(s);
};

export interface SpeechOptions {
  meetingId: string;
  token: string;
  onLine(l: { id: string; text: string }): void;
  onTrouble(message: string): void;
  onHearing(on: boolean): void;
}

/** Records this person's sentences and has the server write them down. Works where the browser has no speech recognition. */
export class RecordedSpeech {
  private ctx?: AudioContext;
  private node?: AudioWorkletNode;
  private source?: MediaStreamAudioSourceNode;
  private track: MediaStreamTrack | null = null;
  private sentences = new Sentences(isTalking, interrupt);
  private work: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  private stopped = false;
  private uploader: Uploader;
  private wake = () => void this.ctx?.resume();

  constructor(private o: SpeechOptions) { this.uploader = new Uploader(o.meetingId, o.token); }

  async listen(track: MediaStreamTrack | null) {
    if (track === this.track || this.stopped) return;
    this.track = track;
    this.source?.disconnect();
    this.source = undefined;
    this.finish();
    if (!track) return;
    try {
      if (!this.ctx) {
        const ctx = (this.ctx = new AudioContext());
        addEventListener("pointerdown", this.wake); // some phones start sound only after a touch
        const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
        await ctx.audioWorklet.addModule(url);
        URL.revokeObjectURL(url);
        if (this.stopped) return;
        this.node = new AudioWorkletNode(ctx, "mic", { numberOfOutputs: 0 });
        this.node.port.onmessage = (e) => { const s = this.sentences.push(e.data); if (s) this.send(s); };
      }
      this.wake();
      if (this.track !== track || !this.node) return;
      this.source = this.ctx.createMediaStreamSource(new MediaStream([track]));
      this.source.connect(this.node);
    } catch (e) {
      console.warn("recording failed", e);
      this.o.onTrouble("לא הצלחתי לשמוע את המיקרופון שלך. נסו לרענן את הדף");
    }
  }

  private finish() { const s = this.sentences.flush(); if (s) this.send(s); }

  private send(chunks: Float32Array[]) {
    const at = Date.now() - chunks.length * CHUNK_MS;
    const audio = base64(toPcm(chunks, this.ctx!.sampleRate));
    this.waiting++;
    this.o.onHearing(true);
    // One at a time, so sentences stay in order.
    this.work = this.work.then(async () => {
      try {
        const r = await api.hear(this.o.meetingId, this.o.token, audio);
        this.o.onTrouble(r.limit ? "התמלול הגיע למכסה להיום. אפשר לכתוב לי בצ׳אט" : "");
        if (heard(r.text)) {
          const line = { id: crypto.randomUUID(), text: r.text, at };
          this.uploader.add(line);
          this.o.onLine(line);
        }
      } catch (e) {
        console.warn("transcription failed", e);
        if (!(e instanceof ApiError && e.status === 409)) this.o.onTrouble("לא הצלחתי לתמלל. נסו שוב, או כתבו לי בצ׳אט");
      }
      if (!--this.waiting) this.o.onHearing(false);
    });
  }

  stop() {
    if (this.stopped) return; // leaving and ending can both get here
    this.finish(); // the last sentence is still written down
    this.stopped = true;
    this.uploader.stop();
    this.source?.disconnect();
    removeEventListener("pointerdown", this.wake);
    void this.ctx?.close();
  }
}
