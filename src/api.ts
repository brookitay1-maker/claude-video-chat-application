import type { Correction, Status, Summary } from "../netlify/lib/types.ts";

export type { Correction, Summary };
export interface Info { id: string; title: string; language: string; createdAt: number; endedAt: number | null; claude: boolean; status: Status; mode?: "direct" }
export interface Result extends Info {
  summary: Summary | null;
  corrections: Correction[];
  transcript: { id: string; t: number; name: string; text: string }[];
}
export interface Joined { token: string; url: string; participants: number; claude: boolean; title: string; language: string }

/** A place in a direct call. */
export interface Seat { pid: string; secret: string; order: number }

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(`/api/meetings${path}`, init);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(r.status, data.error ?? r.statusText);
  return data as T;
}
const post = <T,>(path: string, body: unknown = {}, headers: Record<string, string> = {}, keepalive = false) =>
  call<T>(path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers }, keepalive });

const hostKeyName = (id: string) => `host-key:${id}`;
export const hostKey = (id: string) => localStorage.getItem(hostKeyName(id));
/** Calls opened from this browser, oldest first. */
export function myCalls(): { id: string; key: string }[] {
  let order: string[] = [];
  try { order = JSON.parse(localStorage.getItem("my-calls") ?? "[]"); } catch { /* start over */ }
  const all = Object.keys(localStorage).filter((k) => k.startsWith("host-key:")).map((k) => k.slice(9));
  return [...all.filter((id) => !order.includes(id)), ...order].slice(-30).flatMap((id) => { const key = hostKey(id); return key ? [{ id, key }] : []; });
}
const host = (id: string) => ({ "x-host-key": hostKey(id) ?? "" });
const inCall = (token: string) => ({ authorization: `Bearer ${token}` });

export const api = {
  async create(b: { password?: string; title: string; language?: string; previous?: { id: string; key: string }[] }) {
    const m = await post<Info & { hostKey?: string }>("", b);
    if (m.hostKey) {
      const order = [...myCalls().map((c) => c.id), m.id];
      localStorage.setItem(hostKeyName(m.id), m.hostKey);
      localStorage.setItem("my-calls", JSON.stringify(order.slice(-30)));
    }
    return m;
  },
  mode: () => call<{ mode: "direct" | "livekit"; ai: boolean }>(""),
  enter: (id: string, name: string) => post<Seat>(`/${id}/enter`, { name }),
  signal: (id: string, seat: Seat, out: { to: string; data: string }[]) =>
    post<{ peers: { pid: string; name: string; order: number }[]; messages: { from: string; data: string }[] }>(`/${id}/signal`, { ...seat, out }),
  leave: (id: string, seat: Seat) => post(`/${id}/leave`, seat, {}, true),
  info: (id: string) => call<Info>(`/${id}`),
  result: (id: string) => call<Result>(`/${id}/result`),
  join: (id: string, name: string) => post<Joined>(`/${id}/join`, { name }),
  claude: (id: string, active: boolean) => post<{ claude: boolean }>(`/${id}/claude`, { active }, host(id)),
  end: (id: string) => post<Info>(`/${id}/end`, {}, host(id)),
  sttToken: (id: string, token: string) => post<{ token: string; model: string; baseUri: string | null }>(`/${id}/stt-token`, {}, inCall(token)),
  transcript: (id: string, token: string, lines: { id: string; text: string; ageMs: number }[]) =>
    post(`/${id}/transcript`, { lines }, inCall(token), true),
  hear: (id: string, token: string, audio: string) => post<{ text: string; limit?: boolean }>(`/${id}/hear`, { audio }, inCall(token)),
  ask: (id: string, token: string, text: string, typed: boolean) => post<{ answer: Correction | null; limit?: boolean }>(`/${id}/ask`, { text, typed }, inCall(token)),
  /** The sound of a line Claude said, or of one of its fixed phrases. */
  async say(id: string, token: string, line: string): Promise<ArrayBuffer> {
    const r = await fetch(`/api/say/${id}`, { method: "POST", body: JSON.stringify({ line }), headers: { "content-type": "application/json", ...inCall(token) } });
    if (!r.ok) throw new ApiError(r.status, r.statusText);
    return r.arrayBuffer();
  },
  check: (id: string, token: string) => post<{ checked: boolean; retryInMs?: number }>(`/${id}/check`, {}, inCall(token)),
};

/** Copies the invite link; falls back to showing it where the clipboard is blocked. */
export async function copyInvite(id: string): Promise<boolean> {
  const link = `${location.origin}/m/${id}`;
  try {
    await navigator.clipboard.writeText(link);
    return true;
  } catch {
    prompt("העתיקו את הקישור:", link);
    return false;
  }
}
