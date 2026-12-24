import { randomBytes } from "node:crypto";
import { type Brain, DailyLimit } from "./claude.ts";
import { ownPrevious, sha } from "./core.ts";
import { BYTES_PER_SECOND } from "./hear.ts";
import type { Rooms } from "./livekit.ts";
import { type Kv, update } from "./store.ts";
import type { Meeting } from "./types.ts";

/**
 * Calls without a video provider: browsers connect straight to each other, and this
 * only passes their connection details along. Fits small calls, since each person
 * uploads their video once per other participant.
 */
export const MAX_PEOPLE = 6;
/** Someone who stopped polling for this long is gone. */
const GONE_MS = 30_000;
const TOUCH_MS = 8_000;

interface Peer { name: string; secret: string; order: number; seen: number }

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });
const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const body = async (req: Request): Promise<Record<string, any>> => {
  try { return ((await req.json()) as Record<string, any>) ?? {}; } catch { return {}; }
};

const peerPrefix = (id: string) => `peer/${id}/`;
const mailPrefix = (id: string, pid: string) => `mail/${id}/${pid}/`;

export async function createDirect(req: Request, kv: Kv, now: number): Promise<Response> {
  const id = randomBytes(16).toString("base64url");
  const hostKey = randomBytes(24).toString("base64url");
  const b = await body(req);
  const title = text(b.title, 120) || "שיחה חדשה";
  const m: Meeting = { id, title, language: "he", createdAt: now, hostKeyHash: sha(hostKey), claude: false, status: "open", mode: "direct", previous: await ownPrevious(b.previous, kv) };
  await kv.set(`meeting/${id}`, m, null);
  return json({ id, title, mode: "direct", link: new URL(`/m/${id}`, req.url).href, hostKey }, 201);
}

async function livePeers(id: string, kv: Kv, now: number) {
  const keys = await kv.list(peerPrefix(id));
  const all = await Promise.all(keys.map(async (key) => {
    const p = await kv.get<Peer>(key);
    if (!p) return null;
    if (now - p.value.seen > GONE_MS) { await kv.del(key); return null; }
    return { pid: key.slice(peerPrefix(id).length), name: p.value.name, order: p.value.order };
  }));
  return all.filter((p) => p !== null);
}

export const DIRECT_ACTIONS = ["enter", "signal", "leave"];

export async function directRoute(req: Request, m: Meeting, action: string, kv: Kv, now: number): Promise<Response> {
  if (req.method !== "POST") return json({ error: "not found" }, 404);
  const b = await body(req);

  if (action === "enter") {
    if (m.status !== "open") return json({ error: "meeting ended" }, 410);
    const name = text(b.name, 60);
    if (!name) return json({ error: "name is required" }, 400);
    if ((await livePeers(m.id, kv, now)).length >= MAX_PEOPLE) return json({ error: "full" }, 409);
    const pid = randomBytes(8).toString("hex"), secret = randomBytes(16).toString("hex");
    await kv.set(peerPrefix(m.id) + pid, { name, secret, order: now, seen: now } satisfies Peer, null);
    return json({ pid, secret, order: now });
  }

  const pid = text(b.pid, 16);
  const key = peerPrefix(m.id) + pid;
  const me = /^[0-9a-f]{16}$/.test(pid) ? (await kv.get<Peer>(key))?.value : undefined;
  if (!me || me.secret !== b.secret) return json({ error: "not in this meeting" }, 401);

  if (action === "leave") {
    await kv.del(key);
    return json({ ok: true });
  }
  if (action === "signal") {
    const out = (Array.isArray(b.out) ? b.out.slice(0, 20) : []).filter((x: any) =>
      /^[0-9a-f]{16}$/.test(x?.to) && typeof x?.data === "string" && x.data.length < 40_000);
    await Promise.all(out.map((x: any) =>
      kv.set(`${mailPrefix(m.id, x.to)}${now}-${randomBytes(4).toString("hex")}`, { from: pid, data: x.data })));
    if (now - me.seen > TOUCH_MS) await kv.set(key, { ...me, seen: now });
    const [peers, mail] = await Promise.all([livePeers(m.id, kv, now), kv.list(mailPrefix(m.id, pid))]);
    const messages = await Promise.all(mail.sort().map(async (k) => {
      const v = (await kv.get<{ from: string; data: string }>(k))?.value;
      await kv.del(k);
      return v;
    }));
    return json({ peers: peers.filter((p) => p.pid !== pid), messages: messages.filter(Boolean) });
  }
  return json({ error: "not found" }, 404);
}

/** Lets the shared meeting logic (transcript, corrections, summary) work for direct calls. */
export function directRooms(kv: Kv, now: () => number): Rooms {
  const broadcast = async (id: string, data: unknown) => {
    const t = now();
    await Promise.all((await livePeers(id, kv, t)).map((p) =>
      kv.set(`${mailPrefix(id, p.pid)}${t}-${randomBytes(4).toString("hex")}`, { from: "claude", data: JSON.stringify(data) })));
  };
  return {
    url: "",
    token: async () => { throw new Error("direct calls have no provider token"); },
    async verify(token, id) {
      const [pid, secret] = token.split(":");
      if (!/^[0-9a-f]{16}$/.test(pid)) return null;
      const p = (await kv.get<Peer>(peerPrefix(id) + pid))?.value;
      return p && p.secret === secret ? { identity: pid, name: p.name } : null;
    },
    count: async (id) => (await livePeers(id, kv, now())).length,
    setClaude: (id, on) => broadcast(id, { claude: on }),
    send: (id, topic, payload) => broadcast(id, { [topic]: payload }),
    close: (id) => broadcast(id, { ended: true }),
    finishedRoom: async () => null,
  };
}

/**
 * A call that Claude already takes part in is not cut off in the middle when the day's limit is reached:
 * the limit only keeps it out of new calls. This many times the limit is the end for everyone.
 */
const ONGOING = 3;

/** Without a host password anyone can open a call, so Claude's daily work is capped to protect the owner's credits. */
export function capped(brain: Brain, kv: Kv, now: () => number, limits: { checks: number; summaries: number; answers: number }): Brain {
  const take = async (kind: keyof typeof limits, limit = limits[kind]) => {
    const key = `usage/${new Date(now()).toISOString().slice(0, 10)}/${kind}`;
    if (await kv.set(key, 1, null)) return limit > 0;
    let ok = false;
    await update<number>(kv, key, (n) => ((ok = n < limit) ? n + 1 : null));
    return ok;
  };
  return {
    check: async (...a) => ((await take("checks")) ? brain.check(...a) : []),
    async answer(...a) {
      if (!(await take("answers", limits.answers * (a[0].ongoing ? ONGOING : 1)))) throw new DailyLimit();
      return brain.answer(...a);
    },
    async summarize(...a) {
      if (!(await take("summaries"))) throw new Error("daily summary limit reached");
      return brain.summarize(...a);
    },
  };
}

/** Limits how many seconds of speech are transcribed per day, for the whole site. */
export function cappedHearing(hear: (pcm: Buffer) => Promise<string>, kv: Kv, now: () => number, maxSeconds: number) {
  return async (pcm: Buffer, ongoing = false): Promise<string> => {
    const limit = maxSeconds * (ongoing ? ONGOING : 1);
    const seconds = Math.ceil(pcm.length / BYTES_PER_SECOND);
    const key = `usage/${new Date(now()).toISOString().slice(0, 10)}/speech`;
    if (seconds > limit) throw new DailyLimit();
    if (!(await kv.set(key, seconds, null))) {
      let ok = false;
      await update<number>(kv, key, (n) => ((ok = n + seconds <= limit) ? n + seconds : null));
      if (!ok) throw new DailyLimit();
    }
    return hear(pcm);
  };
}
