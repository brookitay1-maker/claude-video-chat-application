import { api, type Seat } from "./api.ts";

const ICE: RTCConfiguration = { iceServers: [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }] };
const FAST_MS = 1200, SLOW_MS = 5000;
const CONNECT_TIMEOUT_MS = 20_000;

export interface Person { pid: string; name: string; stream: MediaStream; state: "connecting" | "connected" | "failed"; mic: boolean; cam: boolean }
export interface Local { audio: MediaStreamTrack | null; video: MediaStreamTrack | null; mic: boolean; cam: boolean }

interface Link {
  person: Person;
  pc: RTCPeerConnection;
  channel: RTCDataChannel;
  started: number;
  tries: number;
}

/** Connects this browser directly to everyone else in the call. */
export class Mesh {
  private links = new Map<string, Link>();
  private out: { to: string; data: string }[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private busyUntil = Date.now() + 15_000;
  private polling = false;
  private missed = 0;

  constructor(
    private id: string,
    private seat: Seat,
    private local: Local,
    private on: { people(p: Person[]): void; chat(name: string, text: string): void; offline(off: boolean): void; lost(): void; line(name: string, l: { id: string; text: string }): void; server(m: any): void },
  ) {}

  start() { this.stopped = false; void this.poll(); }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    for (const l of this.links.values()) l.pc.close();
    this.links.clear();
  }

  setLocal(next: Local) {
    this.local = next;
    for (const l of this.links.values()) {
      this.attach(l);
      this.sendState(l);
    }
  }

  /** Claude's answer is waiting on the server: fetch it now instead of at the next poll. */
  poke() { this.tell({ poke: true }); }
  say(text: string) { this.tell({ chat: text }); }
  line(l: { id: string; text: string }) { this.tell({ line: { id: l.id, text: l.text } }); }

  private tell(m: unknown) {
    for (const l of this.links.values()) if (l.channel.readyState === "open") l.channel.send(JSON.stringify(m));
  }

  private emit() { this.on.people([...this.links.values()].map((l) => ({ ...l.person }))); }

  private soon(ms: number) {
    clearTimeout(this.timer);
    if (!this.stopped) this.timer = setTimeout(() => void this.poll(), ms);
  }

  private async poll() {
    if (this.polling || this.stopped) return;
    this.polling = true;
    const out = this.out.splice(0);
    try {
      const r = await api.signal(this.id, this.seat, out);
      this.on.offline(false);
      this.missed = 0;
      if (!this.stopped) await this.handle(r);
    } catch (e) {
      this.out.unshift(...out);
      if ((e as { status?: number }).status === 401) {
        this.stop();
        this.on.lost();
      } else if (++this.missed >= 3) this.on.offline(true);
    }
    this.polling = false;
    const connecting = [...this.links.values()].some((l) => l.person.state === "connecting");
    this.soon(this.out.length ? 50 : connecting || Date.now() < this.busyUntil ? FAST_MS : SLOW_MS);
  }

  private async handle(r: Awaited<ReturnType<typeof api.signal>>) {
    const here = new Map(r.peers.map((p) => [p.pid, p]));
    for (const [pid, l] of this.links) {
      if (!here.has(pid) && l.person.state !== "connected") this.drop(pid);
    }
    for (const m of r.messages) {
      try {
        if (m.from === "claude") { this.on.server(JSON.parse(m.data)); continue; } // only the server can use this name
        await this.receive(m.from, JSON.parse(m.data), here.get(m.from)?.name ?? "אורח");
      } catch (e) {
        console.warn("bad connection details", e);
      }
    }
    for (const p of r.peers) {
      const l = this.links.get(p.pid);
      // Whoever came later makes the call, so two people never call each other at once.
      const mine = this.seat.order > p.order || (this.seat.order === p.order && this.seat.pid > p.pid);
      if (!mine) continue;
      const stale = l && l.person.state === "connecting" && Date.now() - l.started > CONNECT_TIMEOUT_MS;
      if (!l) await this.offer(p.pid, p.name, 0);
      else if (stale || l.person.state === "failed") {
        if (l.tries < 3) await this.offer(p.pid, p.name, l.tries + 1);
        else if (l.person.state !== "failed") { l.person.state = "failed"; this.emit(); }
      }
    }
  }

  private open(pid: string, name: string, tries: number): Link {
    this.links.get(pid)?.pc.close();
    const pc = new RTCPeerConnection(ICE);
    const link: Link = {
      pc, tries, started: Date.now(),
      channel: pc.createDataChannel("app", { negotiated: true, id: 0 }),
      person: { pid, name, stream: new MediaStream(), state: "connecting", mic: true, cam: true },
    };
    this.links.set(pid, link);
    pc.ontrack = (e) => { link.person.stream.addTrack(e.track); this.emit(); };
    pc.onconnectionstatechange = () => {
      if (this.links.get(pid) !== link) return;
      if (pc.connectionState === "connected") { link.person.state = "connected"; link.tries = 0; }
      if (pc.connectionState === "failed") { link.person.state = "failed"; this.busyUntil = Date.now() + 30_000; this.soon(0); }
      this.emit();
    };
    link.channel.onopen = () => this.sendState(link);
    link.channel.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (typeof m.chat === "string") this.on.chat(name, m.chat.slice(0, 2000));
      if (typeof m.line?.text === "string") this.on.line(name, { id: String(m.line.id), text: m.line.text.slice(0, 4000) });
      if (m.poke) this.soon(0);
      if (m.bye) return this.drop(pid);
      if (m.state) { link.person.mic = !!m.state.mic; link.person.cam = !!m.state.cam; this.emit(); }
    };
    this.emit();
    return link;
  }

  private drop(pid: string) {
    this.links.get(pid)?.pc.close();
    this.links.delete(pid);
    this.emit();
  }

  bye() { for (const l of this.links.values()) if (l.channel.readyState === "open") l.channel.send(JSON.stringify({ bye: true })); }

  private sendState(l: Link) {
    if (l.channel.readyState === "open") l.channel.send(JSON.stringify({ state: { mic: this.local.mic, cam: this.local.cam } }));
  }

  private attach(l: Link) {
    for (const t of l.pc.getTransceivers()) {
      const kind = t.receiver.track.kind as "audio" | "video";
      void t.sender.replaceTrack(this.local[kind]).catch((e) => console.warn(e));
    }
  }

  private async offer(pid: string, name: string, tries: number) {
    const l = this.open(pid, name, tries);
    l.pc.addTransceiver("audio", { direction: "sendrecv" });
    l.pc.addTransceiver("video", { direction: "sendrecv", sendEncodings: [{ maxBitrate: 700_000 }] });
    this.attach(l);
    await l.pc.setLocalDescription();
    await this.post(pid, l);
  }

  private async receive(from: string, d: RTCSessionDescriptionInit, name: string) {
    if (d.type === "answer") {
      const l = this.links.get(from);
      if (l?.pc.signalingState === "have-local-offer") await l.pc.setRemoteDescription(d);
      return;
    }
    const l = this.open(from, name, 0);
    await l.pc.setRemoteDescription(d);
    for (const t of l.pc.getTransceivers()) t.direction = "sendrecv";
    this.attach(l);
    await l.pc.setLocalDescription();
    await this.post(from, l);
  }

  /** Sends everything in one message, once the browser has found its network addresses. */
  private async post(to: string, l: Link) {
    await new Promise<void>((ok) => {
      if (l.pc.iceGatheringState === "complete") return ok();
      const t = setTimeout(ok, 2000);
      l.pc.addEventListener("icegatheringstatechange", () => { if (l.pc.iceGatheringState === "complete") { clearTimeout(t); ok(); } });
    });
    if (l.pc.localDescription) this.out.push({ to, data: JSON.stringify(l.pc.localDescription) });
  }
}
