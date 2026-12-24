import { api } from "./api.ts";

/** Saves this person's spoken lines, then asks the server to check them. */
export class Uploader {
  private outbox: { id: string; text: string; at: number }[] = [];
  private sending = false;
  private stopped = false;
  private checkTimer?: ReturnType<typeof setTimeout>;

  constructor(private meetingId: string, private token: string) {}

  add(line: { id: string; text: string; at: number }) {
    this.outbox.push(line);
    void this.flush();
  }

  /** No more checks; lines that were already spoken are still saved. */
  stop() {
    this.stopped = true;
    clearTimeout(this.checkTimer);
  }

  private async flush() {
    if (this.sending || !this.outbox.length) return;
    this.sending = true;
    const batch = this.outbox.slice(0, 50);
    try {
      await api.transcript(this.meetingId, this.token, batch.map(({ id, text, at }) => ({ id, text, ageMs: Date.now() - at })));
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
      const r = await api.check(this.meetingId, this.token).catch(() => null);
      if (r?.retryInMs) this.check(r.retryInMs + Math.random() * 1000);
    }, delay);
  }
}
