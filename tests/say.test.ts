import { expect, it } from "vitest";
import { sayRoute } from "../netlify/lib/say.ts";
import { numberWords, sentences } from "../netlify/lib/voice.ts";

const data = new Map<string, unknown>([
  ["meeting/m", { id: "m" }],
  ["transcript/m/claude", { name: "קלוד", lines: [{ id: "a1", t: 0, text: "פריז." }, { id: "en", t: 0, text: "Paris." }] }],
  ["corrections/m", [{ id: "c1", correction: "זה היה ביוני." }]],
  ["transcript/m/other", { name: "דנה", lines: [{ id: "x1", t: 0, text: "סוד" }] }],
]);
const kv = { get: async (k: string) => (data.has(k) ? { value: data.get(k), etag: "e" } : null), set: async (k: string, v: unknown) => { data.set(k, v); return true; } } as any;
const rooms = { verify: async (t: string) => (t === "ok" ? { identity: "p", name: "p" } : null) } as any;
const made: string[] = [];
const call = (line: unknown, token = "ok") => sayRoute(new Request("http://x/api/say/m", { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ line }) }), "m", { kv, rooms }, async (t) => { made.push(t); return Buffer.from(`sound:${t}`); });

it("voices answers, corrections and fixed phrases, each only once", async () => {
  for (const line of ["a1", "a1", "c1", "checking", "checking"]) expect((await call(line)).status).toBe(200);
  expect(await (await call("a1")).text()).toBe("sound:פריז.");
  expect(made).toHaveLength(3);
});
it("voices nothing else", async () => {
  expect((await call("a1", "bad")).status).toBe(401);
  for (const line of ["x1", "כל טקסט", "toString", null]) expect((await call(line)).status).toBe(404);
  expect((await call("en")).status).toBe(422);
});
it("reads numbers as words", () => {
  expect(numberWords(1945)).toBe("אלף תשע מאות ארבעים וחמש");
  expect(numberWords(50_000)).toBe("חמישים אלף");
  expect(numberWords(2026)).toBe("אלפיים עשרים ושש");
  expect(numberWords(100)).toBe("מאה");
  expect(sentences("טוב. מה? ...")).toEqual(["טוב.", "מה?"]);
});
