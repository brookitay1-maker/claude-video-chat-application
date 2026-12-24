import type { RealtimeConnection } from "@elevenlabs/client";
import { api } from "./api.ts";

const RATE = 16_000;
const CHUNK = 1600; // 100 ms
const SPEECH_LEVEL = 0.012;
const PRE_ROLL = 8; // chunks kept from just before speech starts
const IDLE_CHUNKS = 120; // close the session after 12 s of silence
const MAX_QUEUE = 300; // at most 30 s waiting for a connection

const WORKLET = `
class Tap extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Int16Array(${CHUNK}); this.n = 0; this.sum = 0; }
  process([input]) {
    const ch = input[0];
    if (ch) for (const s of ch) {
      const v = Math.max(-1, Math.min(1, s));
      this.buf[this.n++] = v * 32767; this.sum += v * v;
      if (this.n === ${CHUNK}) {
        const pcm = this.buf.slice();
        this.port.postMessage({ pcm, level: Math.sqrt(this.sum / ${CHUNK}) }, [pcm.buffer]);
        this.n = 0; this.sum = 0;
      }
    }
    return true;
  }
}
registerProcessor("tap", Tap);`;

const base64 = (pcm: Int16Array) => {
  let s = "";
  for (const b of new Uint8Array(pcm.buffer)) s += String.fromCharCode(b);
  return btoa(s);
};

interface Options {
  meetingId: string;
  token: string;
  language: string;
  onLine(line: { id: string; text: string }): void;
  onTrouble(trouble: boolean): void;
}

/**
 * Transcribes this person's own microphone. A transcription session is open only
 * while they are talking, so a large call uses a few sessions instead of one each.
 */
export class Transcriber {
  private ctx?: AudioContext;
  private source?: MediaStreamAudioSourceNode;
  private tap?: AudioWorkletNode;
  private track?: MediaStreamTrack;
  private conn?: RealtimeConnection;
  private state: "idle" | "connecting" | "open" = "idle";
  private queue: string[] = [];
  private quiet = 0;
  private retryAt = 0;
  private failures = 0;
  private stopped = false;
  private speechAt = 0;
  private outbox: { id: string; text: string; at: number }[] = [];
  private sending = false;
  private checkTimer?: ReturnType<typeof setTimeout>;

  constructor(private o: Options) {}

  async listen(track: MediaStreamTrack | undefined) {
    if (track === this.track) return;
    this.track = track;
    this.source?.disconnect();
    this.source = undefined;
    if (!track) return;
    if (!this.ctx) {
      const ctx = (this.ctx = new AudioContext({ sampleRate: RATE }));
      const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
      await ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      if (this.stopped) return;
      this.tap = new AudioWorkletNode(ctx, "tap", { numberOfOutputs: 0 });
      this.tap.port.onmessage = (e) => this.onAudio(e.data.pcm, e.data.level);
    }
    void this.ctx.resume();
    if (this.track !== track || !this.tap) return;
    this.source = this.ctx.createMediaStreamSource(new MediaStream([track]));
    this.source.connect(this.tap);
  }

  private onAudio(pcm: Int16Array, level: number) {
    if (this.stopped) return;
    const speech = level > SPEECH_LEVEL;
    this.quiet = speech ? 0 : this.quiet + 1;
    if (speech && !this.speechAt) this.speechAt = Date.now();
    if (this.quiet > IDLE_CHUNKS) this.speechAt = 0; // it was noise, not a sentence
    if (this.state === "open") {
      this.send(base64(pcm));
      if (this.quiet > IDLE_CHUNKS) this.disconnect();
      return;
    }
    this.queue.push(base64(pcm));
    // While nobody talks, keep only the last moment so the first word is not cut off.
    const keep = this.state === "connecting" || this.quiet < IDLE_CHUNKS ? MAX_QUEUE : PRE_ROLL;
    if (this.queue.length > keep) this.queue.splice(0, this.queue.length - keep);
    if (this.state === "idle" && speech && Date.now() >= this.retryAt) void this.connect();
  }

  private send(audioBase64: string, commit = false) {
    try {
      this.conn?.send({ audioBase64, commit, sampleRate: RATE });
    } catch {
      this.disconnect();
    }
  }

  private async connect() {
    this.state = "connecting";
    try {
      const [{ token, model, baseUri }, { Scribe, AudioFormat, CommitStrategy, RealtimeEvents }] = await Promise.all([
        api.sttToken(this.o.meetingId, this.o.token),
        import("@elevenlabs/client"),
      ]);
      if (this.stopped) return;
      const conn = (this.conn = Scribe.connect({
        token,
        modelId: model,
        audioFormat: AudioFormat.PCM_16000,
        sampleRate: RATE,
        commitStrategy: CommitStrategy.VAD,
        vadSilenceThresholdSecs: 0.8,
        ...(this.o.language !== "auto" && { languageCode: this.o.language }),
        ...(baseUri && { baseUri }),
      }));
      conn.on(RealtimeEvents.SESSION_STARTED, () => {
        if (this.conn !== conn) return;
        this.state = "open";
        this.failures = 0;
        this.o.onTrouble(false);
        for (const a of this.queue.splice(0)) this.send(a);
      });
      conn.on(RealtimeEvents.COMMITTED_TRANSCRIPT, (m) => this.onText(m.text));
      conn.on(RealtimeEvents.ERROR, (e) => {
        console.warn("transcription error", e);
        if (this.conn === conn) this.fail();
      });
      conn.on(RealtimeEvents.CLOSE, () => {
        if (this.conn !== conn) return;
        if (this.state === "connecting") this.fail();
        else this.disconnect();
      });
    } catch (e) {
      console.warn("transcription unavailable", e);
      this.fail();
    }
  }

  private fail() {
    this.disconnect();
    this.failures++;
    this.retryAt = Date.now() + Math.min(30_000, 1000 * 2 ** this.failures);
    if (this.failures >= 2) this.o.onTrouble(true);
  }

  private disconnect() {
    const c = this.conn;
    this.conn = undefined;
    this.state = "idle";
    c?.close();
  }

  private onText(raw: string) {
    const text = raw.trim();
    const at = this.speechAt || Date.now();
    this.speechAt = 0;
    if (!text) return;
    const line = { id: crypto.randomUUID(), text, at };
    this.outbox.push(line);
    this.o.onLine(line);
    void this.flush();
  }

  private async flush() {
    if (this.sending || !this.outbox.length) return;
    this.sending = true;
    const batch = this.outbox.slice(0, 50);
    try {
      await api.transcript(this.o.meetingId, this.o.token, batch.map(({ id, text, at }) => ({ id, text, ageMs: Date.now() - at })));
      this.outbox.splice(0, batch.length);
      this.sending = false;
      if (this.outbox.length) void this.flush();
      else this.check();
    } catch {
      setTimeout(() => { this.sending = false; void this.flush(); }, 3000);
    }
  }

  private check(delay = 0) {
    clearTimeout(this.checkTimer);
    if (this.stopped) return;
    this.checkTimer = setTimeout(async () => {
      const r = await api.check(this.o.meetingId, this.o.token).catch(() => null);
      if (r?.retryInMs) this.check(r.retryInMs + Math.random() * 1000);
    }, delay);
  }

  /** Stops listening, but first saves the sentence that was being said. */
  async stop() {
    this.stopped = true;
    clearTimeout(this.checkTimer);
    this.source?.disconnect();
    if (this.conn && this.state === "open" && this.speechAt) {
      this.send(base64(new Int16Array(CHUNK)), true);
      await new Promise((r) => setTimeout(r, 2500));
    }
    this.disconnect();
    void this.ctx?.close();
  }
}
