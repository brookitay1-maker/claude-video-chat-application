import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMeeting, type Deps, internalSignature, meetingRoute, runSummary, validSignature } from "../netlify/lib/core.ts";
import { DailyLimit } from "../netlify/lib/claude.ts";
import type { Kv } from "../netlify/lib/store.ts";

function memoryKv(): Kv {
  const data = new Map<string, { v: string; e: number }>();
  let n = 0;
  return {
    async get(k) { const r = data.get(k); return r ? { value: JSON.parse(r.v), etag: String(r.e) } : null; },
    async set(k, v, etag) {
      const cur = data.get(k);
      if (etag === null && cur) return false;
      if (etag && String(cur?.e) !== etag) return false;
      data.set(k, { v: JSON.stringify(v), e: ++n });
      return true;
    },
    async del(k) { data.delete(k); },
    async list(p) { return [...data.keys()].filter((k) => k.startsWith(p)); },
  };
}

let d: Deps, clock: number;
const summary = { overview: "סיכום", topics: [], decisions: [], actionItems: [], openQuestions: [] };
const post = (b: unknown = {}, headers: Record<string, string> = {}) =>
  new Request("https://x.test/api", { method: "POST", body: JSON.stringify(b), headers });
const as = (who: string) => ({ authorization: `Bearer tok-${who}` });

beforeEach(() => {
  clock = 1_000_000;
  d = {
    kv: memoryKv(),
    rooms: {
      url: "wss://lk",
      token: async (_r, i) => `tok-${i}`,
      verify: async (t) => (t.startsWith("tok-") ? { identity: t.slice(4), name: t.slice(4).toUpperCase() } : null),
      count: async () => 3,
      setClaude: vi.fn(async () => {}), send: vi.fn(async () => {}), close: vi.fn(async () => {}),
      finishedRoom: async () => null,
    },
    brain: { check: vi.fn(async () => []), answer: vi.fn(async () => "תשובה"), summarize: vi.fn(async () => summary) },
    sttToken: async () => "stt",
    transcribe: vi.fn(async () => " שלום "),
    startSummary: vi.fn(async () => {}),
    config: { hostPassword: "pw", apiKey: "key", sttModel: "m", checkEveryMs: 20_000 },
    now: () => clock,
  };
});

const create = async (b: object = { password: "pw", claude: true }) => (await createMeeting(post(b), d)).json();
const call = async (id: string, action: string, b?: unknown, h?: Record<string, string>) => {
  const r = await meetingRoute(post(b, h), id, action, d);
  return { status: r.status, data: await r.json() };
};
const say = (id: string, who: string, lid: string, text: string) => call(id, "transcript", { lines: [{ id: lid, text }] }, as(who));
const result = async (id: string) => (await meetingRoute(new Request("https://x.test"), id, "result", d)).json();

describe("access", () => {
  it("needs the password or the API key to create a meeting", async () => {
    expect((await createMeeting(post({ password: "no" }), d)).status).toBe(401);
    expect((await createMeeting(post({}), d)).status).toBe(401);
    expect((await createMeeting(post({}, { authorization: "Bearer key" }), d)).status).toBe(201);
    d.config.hostPassword = d.config.apiKey = undefined;
    expect((await createMeeting(post({ password: "" }), d)).status).toBe(401);
  });
  it("lets only the host control Claude and end the call", async () => {
    const m = await create();
    for (const a of ["claude", "end"]) expect((await call(m.id, a, { active: true }, as("dana"))).status).toBe(403);
    expect((await call(m.id, "claude", { active: false }, { "x-host-key": m.hostKey })).data).toEqual({ claude: false });
  });
  it("never exposes the host key hash", async () => {
    const m = await create();
    expect(JSON.stringify(await result(m.id))).not.toContain("hostKey");
  });
  it("rejects people outside the call and unknown meetings", async () => {
    const m = await create();
    for (const a of ["stt-token", "transcript", "ask", "check", "hear"]) expect((await call(m.id, a)).status).toBe(401);
    expect((await call("nope", "join", { name: "a" })).status).toBe(404);
  });
  it("gives no transcription token when Claude is out", async () => {
    const m = await create({ password: "pw" });
    expect((await call(m.id, "stt-token", {}, as("a"))).status).toBe(409);
  });
  it("signs the background call", () => {
    expect(validSignature("a", "s", internalSignature("a", "s"))).toBe(true);
    expect(validSignature("b", "s", internalSignature("a", "s"))).toBe(false);
  });
});

describe("transcript", () => {
  it("merges speakers in time order and ignores repeated deliveries", async () => {
    const m = await create();
    await say(m.id, "a", "1", "first"); clock += 1000;
    await say(m.id, "b", "2", "second"); clock += 1000;
    await say(m.id, "a", "3", "third"); await say(m.id, "a", "3", "third");
    expect((await result(m.id)).transcript.map((l: any) => `${l.name}:${l.text}`)).toEqual(["A:first", "B:second", "A:third"]);
  });
  it("keeps lines from people talking at once", async () => {
    const m = await create();
    await Promise.all(Array.from({ length: 30 }, (_, i) => say(m.id, `p${i}`, `l${i}`, "hi")));
    expect((await result(m.id)).transcript).toHaveLength(30);
  });
});

describe("corrections", () => {
  it("checks each line once, one check at a time", async () => {
    const m = await create();
    await say(m.id, "a", "1", "one");
    const [x, y] = await Promise.all([call(m.id, "check", {}, as("a")), call(m.id, "check", {}, as("b"))]);
    expect([x.data.checked, y.data.checked].sort()).toEqual([false, true]);
    clock += 20_000;
    await say(m.id, "a", "2", "two");
    await call(m.id, "check", {}, as("a"));
    const second = vi.mocked(d.brain.check).mock.calls[1];
    expect([second[1], second[2]].map((ls) => ls.map((l) => l.text))).toEqual([["one"], ["two"]]);
  });
  it("stays silent when nothing is wrong, and speaks when something is", async () => {
    const m = await create();
    await say(m.id, "a", "1", "ok");
    await call(m.id, "check", {}, as("a"));
    expect(d.rooms.send).not.toHaveBeenCalled();
    clock += 20_000;
    vi.mocked(d.brain.check).mockResolvedValue([{ id: "2", speaker: "A", quote: "q", correction: "c" }]);
    await say(m.id, "a", "2", "wrong");
    await call(m.id, "check", {}, as("a"));
    expect(d.rooms.send).toHaveBeenCalledWith(m.id, "correction", expect.objectContaining({ correction: "c" }));
    expect((await result(m.id)).corrections).toHaveLength(1);
    clock += 20_000;
    await say(m.id, "b", "3", "wrong again");
    await call(m.id, "check", {}, as("b"));
    expect(vi.mocked(d.brain.check).mock.calls[2][3]).toMatchObject([{ correction: "c" }]); // so it is not repeated
  });
  it("tries the same lines again after a failure", async () => {
    const m = await create();
    vi.mocked(d.brain.check).mockRejectedValueOnce(new Error("busy"));
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    await say(m.id, "a", "1", "one");
    expect((await call(m.id, "check", {}, as("a"))).data.checked).toBe(false);
    clock += 20_000;
    await call(m.id, "check", {}, as("a"));
    expect(vi.mocked(d.brain.check).mock.calls[1][2]).toHaveLength(1);
  });
});

describe("one question heard by two devices", () => {
  it("is answered once, and a different question still is", async () => {
    const m = await create({ password: "pw", claude: true });
    expect((await call(m.id, "ask", { text: "קלוד מה הבירה של צרפת" }, as("a"))).data.answer).not.toBeNull();
    expect((await call(m.id, "ask", { text: "קלאוד מה הבירה של צרפת" }, as("b"))).data.answer).toBeNull();
    expect((await call(m.id, "ask", { text: "קלוד תסכם את הפגישה" }, as("b"))).data.answer).not.toBeNull();
    clock += 9000;
    expect((await call(m.id, "ask", { text: "קלוד מה הבירה של צרפת" }, as("b"))).data.answer).not.toBeNull();
    expect(d.brain.answer).toHaveBeenCalledTimes(3);
  });
});

describe("hearing", () => {
  const audio = (seconds: number) => Buffer.alloc(seconds * 32_000).toString("base64");
  it("writes down speech only while Claude is in the call, and only short recordings", async () => {
    const m = await create({ password: "pw", claude: true }), off = await create({ password: "pw", claude: false });
    expect((await call(m.id, "hear", { audio: audio(2) }, as("a"))).data).toEqual({ text: "שלום" });
    expect((await call(off.id, "hear", { audio: audio(2) }, as("a"))).status).toBe(409);
    for (const bad of [audio(21), "", 5]) expect((await call(m.id, "hear", { audio: bad }, as("a"))).status).toBe(400);
  });
});

describe("asking Claude", () => {
  it("answers everyone, keeps the answer, and never fact-checks itself", async () => {
    const m = await create();
    await say(m.id, "a", "1", "context");
    const r = await call(m.id, "ask", { text: "קלוד, מה השעה?" }, as("a"));
    expect(r.data.answer).toMatchObject({ speaker: "A", correction: "תשובה" });
    expect(vi.mocked(d.brain.answer).mock.calls[0][1].map((l) => l.text)).toEqual(["context"]);
    expect(d.rooms.send).toHaveBeenCalledWith(m.id, "answer", expect.objectContaining({ correction: "תשובה" }));
    await call(m.id, "ask", { text: "ועוד" }, as("a"));
    expect((await result(m.id)).transcript.filter((l: any) => l.name === "קלוד")).toHaveLength(2);
    await call(m.id, "check", {}, as("a"));
    expect(vi.mocked(d.brain.check).mock.calls[0][2].map((l) => l.text)).toEqual(["context"]);
  });
  it("remembers what it was told, by voice or in the chat, however long the call gets", async () => {
    const m = await create({ password: "pw", claude: true, title: "תקציב" });
    for (let i = 0; i < 30; i++) { clock += 10; await say(m.id, "b", `x${i}`, `filler ${i}`); }
    clock += 10; await say(m.id, "a", "told", "קלוד, ההשקה במרץ");
    clock += 10; await call(m.id, "ask", { text: "claude, the budget is 50", typed: true }, as("a"));
    for (let i = 0; i < 60; i++) { clock += 10; await say(m.id, "b", `y${i}`, `more ${i}`); }
    await call(m.id, "check", {}, as("a"));
    const topic = vi.mocked(d.brain.check).mock.calls[0][0];
    expect(topic.title).toBe("תקציב");
    const texts = topic.background.map((l) => l.text);
    expect(texts).toEqual(expect.arrayContaining(["filler 0", "קלוד, ההשקה במרץ", "claude, the budget is 50"]));
    expect(texts).not.toContain("more 5");
  });
  it("stays silent when not addressed, out of the call, or over the limit", async () => {
    const m = await create();
    vi.mocked(d.brain.answer).mockResolvedValueOnce(null);
    expect((await call(m.id, "ask", { text: "הענן" }, as("a"))).data).toEqual({ answer: null });
    vi.mocked(d.brain.answer).mockRejectedValueOnce(new DailyLimit());
    expect((await call(m.id, "ask", { text: "קלוד" }, as("a"))).data).toEqual({ answer: null, limit: true });
    expect(d.rooms.send).not.toHaveBeenCalled();
    await call(m.id, "claude", { active: false }, { "x-host-key": m.hostKey });
    expect((await call(m.id, "ask", { text: "קלוד" }, as("a"))).status).toBe(409);
  });
});

describe("memory between calls", () => {
  it("draws only on earlier calls whose host key is right, and keeps that private", async () => {
    const first = await create({ password: "pw", claude: true, title: "ראשונה" });
    await say(first.id, "a", "1", "קלוד, התקציב 50");
    const other = await create({ password: "pw", title: "של מישהו אחר" });
    await say(other.id, "z", "1", "סוד");
    const empty = await create();
    clock += 1000;
    const next = await create({ password: "pw", claude: true, previous: [{ id: first.id, key: first.hostKey }, { id: other.id, key: first.hostKey }, { id: empty.id, key: empty.hostKey }, { id: "../x", key: "y" }, null] } as any);
    await call(next.id, "ask", { text: "קלוד מה התקציב" }, as("a"));
    const { past } = vi.mocked(d.brain.answer).mock.calls[0][0];
    expect(past.map((p) => p.title)).toEqual(["ראשונה"]);
    expect(past[0].notes).toContain("התקציב 50");
    expect(JSON.stringify([next, await result(next.id)])).not.toContain(first.id);

    await call(first.id, "end", {}, { "x-host-key": first.hostKey });
    await runSummary(first.id, d, 0);
    await call(next.id, "ask", { text: "קלוד" }, as("a"));
    expect(vi.mocked(d.brain.answer).mock.calls[1][0].past[0].notes).toContain("סיכום");
  });
  it("remembers nothing unless asked to", async () => {
    const m = await create();
    await call(m.id, "ask", { text: "קלוד" }, as("a"));
    expect(vi.mocked(d.brain.answer).mock.calls[0][0].past).toEqual([]);
  });
});

describe("ending", () => {
  it("closes the room, summarizes once and blocks new joins", async () => {
    const m = await create();
    const h = { "x-host-key": m.hostKey };
    await say(m.id, "a", "1", "one");
    await call(m.id, "end", {}, h); await call(m.id, "end", {}, h);
    expect(d.rooms.close).toHaveBeenCalledTimes(1);
    expect(d.startSummary).toHaveBeenCalledTimes(1);
    expect((await call(m.id, "join", { name: "x" })).status).toBe(410);
    expect((await say(m.id, "a", "2", "late words")).status).toBe(200);
    await runSummary(m.id, d, 0);
    expect(await result(m.id)).toMatchObject({ status: "done", summary, transcript: [{}, {}] });
    clock += 61_000;
    expect((await say(m.id, "a", "3", "too late")).status).toBe(410);
  });
  it("can be retried when the summary fails", async () => {
    const m = await create();
    const h = { "x-host-key": m.hostKey };
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(d.brain.summarize).mockRejectedValueOnce(new Error("down"));
    await say(m.id, "a", "1", "one");
    await call(m.id, "end", {}, h);
    await runSummary(m.id, d, 0);
    expect((await result(m.id)).status).toBe("failed");
    await call(m.id, "end", {}, h);
    await runSummary(m.id, d, 0);
    expect((await result(m.id)).status).toBe("done");
  });
  it("does not call Claude for a silent meeting", async () => {
    const m = await create();
    await call(m.id, "end", {}, { "x-host-key": m.hostKey });
    await runSummary(m.id, d, 0);
    expect(d.brain.summarize).not.toHaveBeenCalled();
    expect(await result(m.id)).toMatchObject({ status: "done", summary: null });
  });
});
