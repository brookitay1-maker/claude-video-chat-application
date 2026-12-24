import { expect, it } from "vitest";
import { createDirect, directRoute, MAX_PEOPLE } from "../netlify/lib/direct.ts";
import type { Kv } from "../netlify/lib/store.ts";
import type { Meeting } from "../netlify/lib/types.ts";

const data = new Map<string, unknown>();
const kv: Kv = {
  async get(k) { return data.has(k) ? { value: structuredClone(data.get(k)) as any } : null; },
  async set(k, v) { data.set(k, structuredClone(v)); return true; },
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
