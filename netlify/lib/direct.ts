import { randomBytes } from "node:crypto";
import type { Kv } from "./store.ts";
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
  const title = text((await body(req)).title, 120) || "שיחה חדשה";
  const m: Meeting = { id, title, language: "he", createdAt: now, hostKeyHash: "", claude: false, status: "open", mode: "direct" };
  await kv.set(`meeting/${id}`, m, null);
  return json({ id, title, mode: "direct", link: new URL(`/m/${id}`, req.url).href }, 201);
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

export async function directRoute(req: Request, m: Meeting, action: string, kv: Kv, now: number): Promise<Response> {
  if (req.method === "GET" && action === "") {
    return json({ id: m.id, title: m.title, status: m.status, claude: false, mode: "direct", createdAt: m.createdAt, endedAt: null, language: m.language });
  }
  if (req.method !== "POST") return json({ error: "not found" }, 404);
  const b = await body(req);

  if (action === "enter") {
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
