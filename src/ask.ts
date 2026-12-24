import { CLAUDE_NAME, isOnlyName, isStop, opensWithName } from "../netlify/lib/name.ts";
import { api, type Correction } from "./api.ts";

const FOLLOW_UP_MS = 20_000;

/** Passes on what this person says to Claude: sentences with its name, or the one that follows when only the name was said. */
export class Asker {
  private followUntil = 0;
  private busy = false;

  constructor(private o: { meetingId: string; token: string; onStatus(s: string): void; onAnswer(a: Correction): void; onChecking?(): void }) {}

  /** Typed messages always need the name, since the chat is mostly for the other people. */
  async hear(text: string, typed = false) {
    if (isStop(text)) { this.followUntil = 0; return; }
    if (this.busy || !(CLAUDE_NAME.test(text) || (!typed && Date.now() < this.followUntil))) return;
    this.busy = true;
    this.followUntil = 0;
    this.o.onStatus("חושב…");
    let status = "";
    if (opensWithName(text) && !isOnlyName(text)) this.o.onChecking?.();
    try {
      const r = await api.ask(this.o.meetingId, this.o.token, text, typed);
      if (r.answer) {
        this.o.onAnswer(r.answer);
        if (isOnlyName(text)) this.followUntil = Date.now() + FOLLOW_UP_MS;
      } else if (r.limit) status = "הגעתי למכסת התשובות להיום";
    } catch (e) {
      console.warn(e);
      status = "לא הצלחתי לענות. נסו שוב";
    }
    this.busy = false;
    this.o.onStatus(status);
    if (status) setTimeout(() => !this.busy && this.o.onStatus(""), 6000);
  }
}
