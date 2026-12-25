import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { type Brain, DailyLimit, type PastCall } from "./claude.ts";
import { CLAUDE_NAME, sameWords } from "./name.ts";
import { BYTES_PER_SECOND, MAX_SECONDS } from "./hear.ts";
import type { Rooms } from "./livekit.ts";
import { type Kv, update } from "./store.ts";
import type { CheckState, Correction, Line, Meeting, SpeakerLog, SpokenLine } from "./types.ts";

export interface Deps {
  kv: Kv;
  rooms: Rooms;
  brain: Brain;
  sttToken(): Promise<string>;
  /** Writes down recorded speech, for browsers that cannot do it themselves. */
  transcribe(pcm: Buffer, ongoing: boolean): Promise<string>;
  /** Starts the background summary for a meeting. */
  startSummary(id: string, origin: string): Promise<void>;
  config: { hostPassword?: string; apiKey?: string; sttModel: string; sttUrl?: string; checkEveryMs: number };
  now(): number;
}

const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "cache-control": "no-store" } });
const fail = (status: number, error: string) => json({ error }, status);

export const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const same = (a: string, b: string) => timingSafeEqual(Buffer.from(sha(a)), Buffer.from(sha(b)));
const bearer = (req: Request) => req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const body = async (req: Request): Promise<Record<string, unknown>> => {
  try {
    const b = await req.json();
    return b && typeof b === "object" ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

const K = {
  meeting: (id: string) => `meeting/${id}`,
  log: (id: string, who: string) => `transcript/${id}/${who}`,
  corrections: (id: string) => `corrections/${id}`,
  check: (id: string) => `check/${id}`,
};

/** Claude's answers are kept as lines of a speaker with this id; people's ids are random hex. */
const CLAUDE = "claude";

/** Lines spoken just before the end may arrive a little late. */
const LATE_MS = 60_000;

const hasApiKey = (req: Request, d: Deps) => !!d.config.apiKey && same(bearer(req), d.config.apiKey);
const isHost = (req: Request, m: Meeting, d: Deps) =>
  hasApiKey(req, d) || same(sha(req.headers.get("x-host-key") ?? ""), m.hostKeyHash);

const publicMeeting = (m: Meeting) => ({
  id: m.id, mode: m.mode, title: m.title, language: m.language, createdAt: m.createdAt, endedAt: m.endedAt ?? null, claude: m.claude, status: m.status,
});

export async function createMeeting(req: Request, d: Deps): Promise<Response> {
  if (req.method !== "POST") return fail(405, "method not allowed");
  const b = await body(req);
  const passwordOk = !!d.config.hostPassword && typeof b.password === "string" && same(b.password, d.config.hostPassword);
  if (!passwordOk && !hasApiKey(req, d)) return fail(401, "wrong password");
  const id = randomBytes(16).toString("base64url");
  const hostKey = randomBytes(24).toString("base64url");
  const m: Meeting = {
    id,
    title: text(b.title, 120) || "שיחה חדשה",
    language: b.language === "en" || b.language === "auto" ? b.language : "he",
    createdAt: d.now(),
    hostKeyHash: sha(hostKey),
    claude: b.claude === true,
    status: "open",
    previous: await ownPrevious(b.previous, d.kv),
  };
  await d.kv.set(K.meeting(id), m, null);
  return json({ ...publicMeeting(m), link: new URL(`/m/${id}`, req.url).href, hostKey }, 201);
}

async function transcript(id: string, kv: Kv): Promise<SpokenLine[]> {
  const prefix = `transcript/${id}/`;
  const logs = await Promise.all((await kv.list(prefix)).map(async (key) => {
    const log = await kv.get<SpeakerLog>(key);
    return (log?.value.lines ?? []).map((l) => ({ ...l, identity: key.slice(prefix.length), name: log!.value.name }));
  }));
  return logs.flat().sort((a, b) => a.t - b.t);
}

async function append(id: string, who: string, name: string, lines: Line[], kv: Kv) {
  const key = K.log(id, who);
  if (!(await kv.get(key)) && (await kv.set(key, { name, lines }, null))) return;
  await update<SpeakerLog>(kv, key, (log) => {
    const have = new Set(log.lines.map((l) => l.id));
    const add = lines.filter((l) => !have.has(l.id));
    return add.length ? { ...log, lines: [...log.lines, ...add] } : null;
  });
}

const MAX_PREVIOUS = 5;

/** Picks the host's latest calls in which something was said. The host key proves that each one is theirs. */
export async function ownPrevious(claimed: unknown, kv: Kv): Promise<string[]> {
  const list = (Array.isArray(claimed) ? claimed.slice(-30) : []).filter((c) => typeof c?.id === "string" && /^[\w-]{22}$/.test(c.id) && typeof c.key === "string");
  const mine = await Promise.all(list.map(async (c) => {
    const m = (await kv.get<Meeting>(K.meeting(c.id)))?.value;
    if (!m || !m.hostKeyHash || !same(sha(c.key), m.hostKeyHash)) return null;
    return (await kv.list(`transcript/${c.id}/`)).length ? m : null;
  }));
  return mine.filter((m) => m !== null).sort((a, b) => a.createdAt - b.createdAt).slice(-MAX_PREVIOUS).map((m) => m.id);
}

/** Short notes on earlier calls: the summary, or the talk itself if the call was never ended. */
async function pastCalls(m: Meeting, kv: Kv): Promise<PastCall[]> {
  const calls = await Promise.all((m.previous ?? []).map(async (id) => {
    const p = (await kv.get<Meeting>(K.meeting(id)))?.value;
    if (!p) return null;
    const lines = await transcript(id, kv);
    const told = lines.filter((l) => CLAUDE_NAME.test(l.text)).slice(0, 8).map((l) => `${l.name}: ${l.text}`);
    const s = p.summary;
    const notes = s
      ? [s.overview, ...s.decisions.map((d) => `Decision: ${d}`), ...s.actionItems.map((a) => `Task: ${[a.task, a.owner, a.due].filter(Boolean).join(", ")}`), ...told]
      : [...told, ...lines.slice(-25).map((l) => `${l.name}: ${l.text}`)];
    return { title: p.title, date: new Date(p.createdAt).toISOString().slice(0, 10), notes: notes.join("\n").slice(0, 1200) };
  }));
  return calls.filter((c) => c !== null);
}

const SAME_ROOM_MS = 8000;
/** False when someone else just asked the same thing: two devices in one room heard one question. */
async function firstToAsk(id: string, who: string, said: string, d: Deps): Promise<boolean> {
  const key = `asked/${id}`, mine = { who, said, t: d.now() };
  if (await d.kv.set(key, [mine], null)) return true;
  let first = true;
  await update<(typeof mine)[]>(d.kv, key, (all) => {
    const recent = all.filter((x) => mine.t - x.t < SAME_ROOM_MS);
    first = !recent.some((x) => x.who !== who && sameWords(x.said, said));
    return first ? [...recent, mine] : null;
  });
  return first;
}

/** What Claude keeps in mind however long the call gets: how it opened, and whatever people told Claude. */
const remembered = (lines: SpokenLine[]) => lines.filter((l, i) => i < 20 || CLAUDE_NAME.test(l.text)).slice(0, 80);

const corrections = async (id: string, kv: Kv) => (await kv.get<Correction[]>(K.corrections(id)))?.value ?? [];

export async function finish(id: string, d: Deps, origin: string): Promise<Meeting | null> {
  let started = false;
  const m = await update<Meeting>(d.kv, K.meeting(id), (x) => {
    // A background function lives at most 15 minutes; after that a stuck summary may be retried.
    const stuck = x.status === "summarizing" && d.now() - (x.endedAt ?? 0) > 16 * 60_000;
    started = x.status === "open" || x.status === "failed" || stuck;
    return started ? { ...x, status: "summarizing", endedAt: x.endedAt ?? d.now() } : null;
  });
  if (m && started) {
    try {
      await d.rooms.close(id);
      await d.startSummary(id, origin);
    } catch (e) {
      console.error("could not finish the meeting", e);
      return update<Meeting>(d.kv, K.meeting(id), (x) => ({ ...x, status: "failed" }));
    }
  }
  return m;
}

export async function meetingRoute(req: Request, id: string, action: string, d: Deps): Promise<Response> {
  const found = await d.kv.get<Meeting>(K.meeting(id));
  if (!found) return fail(404, "meeting not found");
  const m = found.value;

  if (req.method === "GET") {
    if (action === "") return json(publicMeeting(m));
    if (action === "result") {
      const [lines, fixes] = await Promise.all([transcript(id, d.kv), corrections(id, d.kv)]);
      return json({
        ...publicMeeting(m),
        summary: m.summary ?? null,
        corrections: fixes,
        transcript: lines.map(({ id, t, name, text }) => ({ id, t, name, text })),
      });
    }
    return fail(404, "not found");
  }
  if (req.method !== "POST") return fail(405, "method not allowed");

  switch (action) {
    case "join": {
      if (m.status !== "open") return fail(410, "meeting ended");
      const name = text((await body(req)).name, 60);
      if (!name) return fail(400, "name is required");
      const [token, participants] = await Promise.all([
        d.rooms.token(id, randomBytes(8).toString("hex"), name),
        d.rooms.count(id),
      ]);
      return json({ token, url: d.rooms.url, participants, claude: m.claude, title: m.title, language: m.language });
    }
    case "claude": {
      if (!isHost(req, m, d)) return fail(403, "host only");
      const on = (await body(req)).active === true;
      const next = await update<Meeting>(d.kv, K.meeting(id), (x) => (x.status === "open" ? { ...x, claude: on } : null));
      if (next?.status !== "open") return fail(410, "meeting ended");
      await d.rooms.setClaude(id, on);
      return json({ claude: on });
    }
    case "end": {
      if (!isHost(req, m, d)) return fail(403, "host only");
      return json(publicMeeting((await finish(id, d, new URL(req.url).origin))!), 202);
    }
  }

  // Everything below is called by people inside the call, using their call token.
  const who = await d.rooms.verify(bearer(req), id);
  if (!who) return fail(401, "not in this meeting");

  switch (action) {
    case "stt-token": {
      if (!m.claude || m.status !== "open") return fail(409, "claude is not in the meeting");
      return json({ token: await d.sttToken(), model: d.config.sttModel, baseUri: d.config.sttUrl ?? null });
    }
    case "transcript": {
      const late = m.endedAt ? d.now() - m.endedAt > LATE_MS : false;
      if (late) return fail(410, "meeting ended");
      const raw = (await body(req)).lines;
      const lines: Line[] = (Array.isArray(raw) ? raw.slice(0, 50) : []).flatMap((l) => {
        const lid = text(l?.id, 40), t = text(l?.text, 4000);
        const age = Math.min(Math.max(Number(l?.ageMs) || 0, 0), 600_000);
        return lid && t ? [{ id: lid, t: d.now() - age, text: t }] : [];
      });
      if (!lines.length) return fail(400, "no lines");
      await append(id, who.identity, who.name, lines, d.kv);
      return json({ saved: lines.length });
    }
    case "hear": {
      if (!m.claude || m.status !== "open") return fail(409, "claude is not in the meeting");
      const b = await body(req);
      const pcm = Buffer.from(typeof b.audio === "string" ? b.audio : "", "base64");
      if (!pcm.length || pcm.length % 2 || pcm.length > MAX_SECONDS * BYTES_PER_SECOND) return fail(400, "bad audio");
      try {
        return json({ text: text(await d.transcribe(pcm, (await d.kv.list(`transcript/${id}/`)).length > 0), 1000) });
      } catch (e) {
        if (e instanceof DailyLimit) return json({ text: "", limit: true });
        console.error("transcription failed", e);
        return fail(502, "could not transcribe");
      }
    }
    case "ask": {
      if (!m.claude || m.status !== "open") return fail(409, "claude is not in the meeting");
      const b = await body(req);
      const said = text(b.text, 1000);
      if (!said) return fail(400, "text is required");
      if (b.typed !== true && !(await firstToAsk(id, who.identity, said, d))) return json({ answer: null });
      const before = await transcript(id, d.kv);
      // Spoken words reach the transcript by themselves; typed ones are added here so Claude remembers them too.
      if (b.typed === true) await append(id, who.identity, who.name, [{ id: randomBytes(8).toString("hex"), t: d.now(), text: said }], d.kv);
      let reply: string | null;
      try {
        reply = await d.brain.answer({ title: m.title, background: remembered(before), past: await pastCalls(m, d.kv), ongoing: before.some((l) => l.identity === CLAUDE) }, before.slice(-60), who.name, said);
      } catch (e) {
        if (e instanceof DailyLimit) return json({ answer: null, limit: true });
        console.error("answer failed", e);
        return fail(502, "claude could not answer");
      }
      if (!reply) return json({ answer: null });
      const line: Line = { id: randomBytes(8).toString("hex"), t: d.now(), text: reply };
      await append(id, CLAUDE, "קלוד", [line], d.kv);
      const answer: Correction = { id: line.id, t: line.t, speaker: who.name, quote: said, correction: reply };
      await d.rooms.send(id, "answer", answer);
      return json({ answer });
    }
    case "check":
      return m.claude && m.status === "open" ? check(m, d) : json({ checked: false });
  }
  return fail(404, "not found");
}

/** At most one check runs at a time, whoever asks for it. */
async function check(m: Meeting, d: Deps): Promise<Response> {
  const id = m.id;
  const key = K.check(id);
  const start = d.now();
  const cur = await d.kv.get<CheckState>(key);
  if (cur && cur.value.nextAt > start) return json({ checked: false, retryInMs: cur.value.nextAt - start });
  const seen = cur?.value.seen ?? {};
  // The lease outlives the function's time limit, so a crashed check frees itself.
  if (!(await d.kv.set(key, { nextAt: start + 32_000, seen }, cur?.etag ?? null))) {
    return json({ checked: false, retryInMs: d.config.checkEveryMs });
  }

  const all = await transcript(id, d.kv);
  const position: Record<string, number> = {};
  const isNew = all.map((l) => (position[l.identity] = (position[l.identity] ?? 0) + 1) > (seen[l.identity] ?? 0));
  const fresh = all.filter((l, i) => isNew[i] && l.identity !== CLAUDE);
  const release = (s: Record<string, number>) => d.kv.set(key, { nextAt: start + d.config.checkEveryMs, seen: s });

  if (!fresh.length) {
    await release(seen);
    return json({ checked: true, corrections: 0 });
  }
  try {
    const found = await d.brain.check({ title: m.title, background: remembered(all), past: await pastCalls(m, d.kv) }, all.filter((_, i) => !isNew[i]).slice(-30), fresh, await corrections(id, d.kv));
    if (found.length) {
      const stamped = found.map((c) => ({ ...c, t: d.now() }));
      await d.kv.set(K.corrections(id), [...(await corrections(id, d.kv)), ...stamped]);
      for (const c of stamped) await d.rooms.send(id, "correction", c);
    }
    await release(position);
    return json({ checked: true, corrections: found.length });
  } catch (e) {
    console.error("check failed", e);
    await release(seen); // the same lines are tried again next time
    return json({ checked: false, retryInMs: d.config.checkEveryMs });
  }
}

export async function runSummary(id: string, d: Deps, settleMs = 8000): Promise<void> {
  await new Promise((r) => setTimeout(r, settleMs)); // let the last spoken lines arrive
  const m = (await d.kv.get<Meeting>(K.meeting(id)))?.value;
  if (!m || m.status !== "summarizing") return;
  try {
    const lines = await transcript(id, d.kv);
    const summary = lines.length ? await d.brain.summarize(m.title, m.language, lines, await corrections(id, d.kv)) : undefined;
    await update<Meeting>(d.kv, K.meeting(id), (x) => ({ ...x, status: "done", summary }));
  } catch (e) {
    console.error("summary failed", e);
    await update<Meeting>(d.kv, K.meeting(id), (x) => ({ ...x, status: "failed" }));
  }
}

export async function webhook(req: Request, d: Deps): Promise<Response> {
  try {
    const id = await d.rooms.finishedRoom(await req.text(), req.headers.get("authorization"));
    if (id) await finish(id, d, new URL(req.url).origin);
    return json({ ok: true });
  } catch (e) {
    console.error("webhook rejected", e);
    return fail(401, "invalid webhook");
  }
}

export const internalSignature = (id: string, secret: string) =>
  createHmac("sha256", secret).update(`summarize:${id}`).digest("hex");
export const validSignature = (id: string, secret: string, given: string) => !!secret && same(internalSignature(id, secret), given);
