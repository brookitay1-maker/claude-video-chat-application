import { expect, it } from "vitest";
import { capped, cappedHearing, createDirect, directRooms, directRoute, MAX_PEOPLE } from "../netlify/lib/direct.ts";
import { DailyLimit } from "../netlify/lib/claude.ts";
import type { Kv } from "../netlify/lib/store.ts";
import type { Meeting } from "../netlify/lib/types.ts";

const topic = { title: "", background: [], past: [] };
const data = new Map<string, unknown>();
const kv: Kv = {
  async get(k) { return data.has(k) ? { value: structuredClone(data.get(k)) as any } : null; },
  async set(k, v, etag) { if (etag === null && data.has(k)) return false; data.set(k, structuredClone(v)); return true; },
  async list(p) { return [...data.keys()].filter((k) => k.startsWith(p)); },
  async del(k) { data.delete(k); },
};
const req = (b: unknown) => new Request("https://x.test/api/meetings", { method: "POST", body: JSON.stringify(b) });
const setup = async () => {
  const { id } = await (await createDirect(req({ title: "t" }), kv, 0)).json();
  const m = (await kv.get<Meeting>(`meeting/${id}`))!.value;
  return async (action: string, b: unknown, now = 1000) => {
    const r = await directRoute(req(b), m, action, kv, now);
    return { status: r.status, data: await r.json() };
  };
};

it("passes a message to its addressee once, with the true sender", async () => {
  const call = await setup();
  const a = (await call("enter", { name: "a" })).data, b = (await call("enter", { name: "b" })).data;
  await call("signal", { ...a, out: [{ to: b.pid, data: "hello", from: "forged" }] });
  const got = (await call("signal", b)).data;
  expect(got.messages).toEqual([{ from: a.pid, data: "hello" }]);
  expect(got.peers.map((p: any) => p.name)).toEqual(["a"]);
  expect(JSON.stringify(got)).not.toContain(a.secret);
  expect((await call("signal", b)).data.messages).toEqual([]);
});
it("rejects a seat without its secret", async () => {
  const call = await setup();
  const a = (await call("enter", { name: "a" })).data;
  expect((await call("signal", { pid: a.pid })).status).toBe(401);
  expect((await call("leave", { pid: a.pid, secret: "x" })).status).toBe(401);
});
it("limits the size, and frees seats of people who left or vanished", async () => {
  const call = await setup();
  const seats = [];
  for (let i = 0; i < MAX_PEOPLE; i++) seats.push((await call("enter", { name: `p${i}` })).data);
  expect((await call("enter", { name: "extra" })).status).toBe(409);
  await call("leave", seats[0]);
  expect((await call("enter", { name: "extra" })).status).toBe(200);
  expect((await call("enter", { name: "later" }, 60_000)).status).toBe(200);
});
it("lets only the server speak as Claude, and knows callers by their seat", async () => {
  const call = await setup();
  const a = (await call("enter", { name: "a" })).data;
  const id = [...data.keys()].find((k) => k.endsWith(a.pid))!.split("/")[1];
  const rooms = directRooms(kv, () => 1000);
  expect(await rooms.verify(`${a.pid}:${a.secret}`, id)).toEqual({ identity: a.pid, name: "a" });
  expect(await rooms.verify(`${a.pid}:nope`, id)).toBeNull();
  await rooms.send(id, "correction", { x: 1 });
  expect((await call("signal", a)).data.messages).toEqual([{ from: "claude", data: '{"correction":{"x":1}}' }]);
});
it("stops calling Claude after the daily limit", async () => {
  let calls = 0;
  const brain = capped({ check: async () => { calls++; return []; }, answer: async () => { calls++; return "a"; }, summarize: async () => { calls++; return {} as any; } }, kv, () => 0, { checks: 2, summaries: 1, answers: 1 });
  for (let i = 0; i < 5; i++) await brain.check(topic, [], [], []);
  expect(calls).toBe(2);
  await brain.summarize("", "", [], []);
  await expect(brain.summarize("", "", [], [])).rejects.toThrow("limit");
  expect(await brain.answer(topic, [], "", "")).toBe("a");
  await expect(brain.answer(topic, [], "", "")).rejects.toBeInstanceOf(DailyLimit);
  const ongoing = { ...topic, ongoing: true }; // a call in progress goes on, up to three times the limit
  for (let i = 0; i < 2; i++) expect(await brain.answer(ongoing, [], "", "")).toBe("a");
  await expect(brain.answer(ongoing, [], "", "")).rejects.toBeInstanceOf(DailyLimit);
});
it("stops transcribing at the daily limit", async () => {
  data.clear();
  let day = 0, heard = 0;
  const hear = cappedHearing(async () => { heard++; return "x"; }, kv, () => day, 10);
  const six = Buffer.alloc(6 * 32_000);
  await hear(six);
  await expect(hear(six)).rejects.toBeInstanceOf(DailyLimit);
  expect(heard).toBe(1);
  await hear(six, true);
  expect(heard).toBe(2);
  day = 86_400_000;
  expect(await hear(six)).toBe("x");
});
