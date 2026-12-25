import { isStop } from "../netlify/lib/name.ts";
import { RecordedSpeech, type SpeechOptions } from "./recorder.ts";
import { heard, obey } from "./speak.ts";
import { Uploader } from "./uploader.ts";

interface Recognition extends EventTarget {
  lang: string; continuous: boolean; interimResults: boolean;
  start(track?: MediaStreamTrack): void;
  stop(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}
const Engine = (globalThis as any).SpeechRecognition ?? (globalThis as any).webkitSpeechRecognition;

/** Transcribes this person's microphone with the browser's own speech recognition, so no key is needed. */
export class BrowserSpeech {
  static supported = !!Engine;
  private rec?: Recognition;
  private track: MediaStreamTrack | null = null;
  private wanted = false;
  private stopped = false;
  private failures = 0;
  private uploader: Uploader;

  constructor(private o: { meetingId: string; token: string; onLine(l: { id: string; text: string }): void; onTrouble(t: boolean): void }) {
    this.uploader = new Uploader(o.meetingId, o.token);
  }

  /** Listens only while the microphone is on. */
  listen(track: MediaStreamTrack | null) {
    this.wanted = !!track && !!Engine && !this.stopped;
    if (track !== this.track) { this.track = track; this.rec?.stop(); }
    if (this.wanted && !this.rec) this.begin();
    if (!this.wanted) this.rec?.stop();
  }

  private begin() {
    const rec: Recognition = (this.rec = new Engine());
    rec.lang = "he-IL";
    rec.continuous = true;
    rec.interimResults = true; // so that "stop" works before the sentence is over
    let at = Date.now();
    rec.onresult = (e) => {
      this.failures = 0;
      this.o.onTrouble(false);
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const text = e.results[i][0].transcript.replace(/[\u200e\u200f]/g, "").trim();
        if (!e.results[i].isFinal) { if (isStop(text)) obey(text); continue; }
        if (!heard(text)) continue;
        const line = { id: crypto.randomUUID(), text, at };
        this.uploader.add(line);
        this.o.onLine(line);
      }
      at = Date.now();
    };
    rec.onerror = (e) => {
      if (e.error === "no-speech" || e.error === "aborted") return;
      console.warn("speech recognition:", e.error);
      const refused = e.error === "not-allowed" || e.error === "service-not-allowed" || e.error === "language-not-supported";
      if (refused) this.wanted = false; // it will not try again, so do not wait for a second failure
      if (++this.failures >= 2 || refused) this.o.onTrouble(true);
    };
    // The browser ends the session every so often; keep going while the microphone is on.
    rec.onend = () => {
      this.rec = undefined;
      if (this.wanted) setTimeout(() => this.wanted && !this.rec && this.begin(), Math.min(15_000, 300 * 2 ** this.failures));
    };
    try {
      if (this.track) rec.start(this.track); else rec.start();
    } catch {
      try { rec.start(); } catch { this.rec = undefined; this.o.onTrouble(true); }
    }
  }

  stop() {
    this.stopped = true;
    this.wanted = false;
    this.rec?.stop(); // the last sentence still arrives, and is saved
    this.uploader.stop();
  }
}

// On phones a page cannot both be in a call and use the browser's recognition: it stays silent without an error.
const PHONE = /Android|iPhone|iPad|Mobile|SamsungBrowser/i.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

/** Uses the browser's free recognition where it works, and the server everywhere else. */
export class Speech {
  private engine: BrowserSpeech | RecordedSpeech;
  private track: MediaStreamTrack | null = null;
  private stopped = false;

  constructor(o: SpeechOptions) {
    this.engine = BrowserSpeech.supported && !PHONE
      ? new BrowserSpeech({ ...o, onTrouble: (bad) => {
          if (!bad || this.stopped || this.engine instanceof RecordedSpeech) return;
          this.engine.stop();
          this.engine = new RecordedSpeech(o);
          void this.engine.listen(this.track);
        } })
      : new RecordedSpeech(o);
  }
  listen(track: MediaStreamTrack | null) { this.track = track; void this.engine.listen(track); }
  stop() { this.stopped = true; this.engine.stop(); }
}
