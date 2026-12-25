import { CLAUDE_NAME, isOnlyName, isStop, surelyAsked } from "../netlify/lib/name.ts";
import { api, type Correction } from "./api.ts";

const FOLLOW_UP_MS = 12_000;

/** Passes on what this person says to Claude: sentences with its name, or the one that follows when only the name was said. */
export class Asker {
  private followUntil = 0;
  private busy = false;
  private next?: { text: string; typed: boolean };
  private clear?: ReturnType<typeof setTimeout>;

  constructor(private o: { meetingId: string; token: string; onStatus(s: string): void; onAnswer(a: Correction): void; onChecking?(): void }) {}

  private status(text: string, ms = 0) {
    clearTimeout(this.clear);
    this.o.onStatus(text);
    if (ms) this.clear = setTimeout(() => this.o.onStatus(""), ms);
  }

  /** Typed messages always need the name, since the chat is mostly for the other people. */
  async hear(text: string, typed = false) {
    if (isStop(text)) {
      this.followUntil = 0;
      this.next = undefined;
      if (!this.busy) this.status("");
      return;
    }
    // "Claude..." and a pause: wait for the question, without a trip to the server.
    if (isOnlyName(text)) {
      this.followUntil = Date.now() + FOLLOW_UP_MS;
      if (!this.busy) this.status("כן? אני מקשיב…", FOLLOW_UP_MS);
      return;
    }
    if (!CLAUDE_NAME.test(text)) {
      if (typed || Date.now() >= this.followUntil) return;
      text = `קלוד, ${text}`;
    }
    this.followUntil = 0;
    // Asked while still thinking about the last question: answer that one first, then the newest.
    if (this.busy) { this.next = { text, typed }; return; }
    this.busy = true;
    this.status("חושב…");
    if (surelyAsked(text)) this.o.onChecking?.();
    let problem = "";
    try {
      const r = await api.ask(this.o.meetingId, this.o.token, text, typed);
      if (r.answer) this.o.onAnswer(r.answer);
      else if (r.limit) problem = "הגעתי למכסת התשובות להיום";
    } catch (e) {
      console.warn(e);
      problem = "לא הצלחתי לענות. נסו שוב";
    }
    this.busy = false;
    this.status(problem, problem ? 6000 : 0);
    const next = this.next;
    this.next = undefined;
    if (next) void this.hear(next.text, next.typed);
  }
}
