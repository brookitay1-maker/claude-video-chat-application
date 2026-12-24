import type { Correction, Status, Summary } from "../netlify/lib/types.ts";

export type { Correction, Summary };
export interface Info { id: string; title: string; language: string; createdAt: number; endedAt: number | null; claude: boolean; status: Status }
export interface Result extends Info {
  summary: Summary | null;
  corrections: Correction[];
  transcript: { id: string; t: number; name: string; text: string }[];
}
export interface Joined { token: string; url: string; participants: number; claude: boolean; title: string; language: string }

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
const host = (id: string) => ({ "x-host-key": hostKey(id) ?? "" });
const inCall = (token: string) => ({ authorization: `Bearer ${token}` });

export const api = {
  async create(b: { password: string; title: string; language: string }) {
    const m = await post<Info & { hostKey: string }>("", b);
    localStorage.setItem(hostKeyName(m.id), m.hostKey);
    return m;
  },
  info: (id: string) => call<Info>(`/${id}`),
  result: (id: string) => call<Result>(`/${id}/result`),
  join: (id: string, name: string) => post<Joined>(`/${id}/join`, { name }),
  claude: (id: string, active: boolean) => post<{ claude: boolean }>(`/${id}/claude`, { active }, host(id)),
  end: (id: string) => post<Info>(`/${id}/end`, {}, host(id)),
  sttToken: (id: string, token: string) => post<{ token: string; model: string; baseUri: string | null }>(`/${id}/stt-token`, {}, inCall(token)),
  transcript: (id: string, token: string, lines: { id: string; text: string; ageMs: number }[]) =>
    post(`/${id}/transcript`, { lines }, inCall(token), true),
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
