// A call on the Vercel build, against a real Redis. Usage: node scripts/vercel.mjs && node tests/vercel-e2e.mjs
// Needs redis-server. A small bridge speaks Upstash's HTTP format to it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { connect } from "node:net";
const { chromium } = createRequire(import.meta.url)("playwright");

const redis = spawn("redis-server", ["--port", "6399", "--save", "", "--appendonly", "no"], { stdio: "ignore" });
await new Promise((ok) => setTimeout(ok, 800));
let commands = 0;

/** Reads one Redis reply; null when it has not fully arrived. */
function parse(b) {
  let i = 0;
  const short = new Error("short");
  const line = () => {
    const e = b.indexOf("\r\n", i);
    if (e < 0) throw short;
    const l = b.toString("utf8", i, e);
    i = e + 2;
    return l;
  };
  const value = () => {
    const l = line(), rest = l.slice(1);
    if (l[0] === ":") return Number(rest);
    if (l[0] === "+") return rest;
    if (l[0] === "-") return { error: rest };
    if (l[0] === "$") {
      const n = Number(rest);
      if (n < 0) return null;
      if (b.length < i + n + 2) throw short;
      const v = b.toString("utf8", i, i + n);
      i += n + 2;
      return v;
    }
    return Array.from({ length: Number(rest) }, value);
  };
  try { return { value: value() }; } catch (e) { if (e === short) return null; throw e; }
}
const command = (args) => new Promise((ok, no) => {
  const c = connect(6399);
  let got = Buffer.alloc(0);
  c.on("data", (d) => {
    got = Buffer.concat([got, d]);
    const r = parse(got);
    if (r) { c.end(); ok(r.value); }
  });
  c.on("error", no);
  c.write(`*${args.length}\r\n${args.map((a) => `$${Buffer.byteLength(String(a))}\r\n${a}\r\n`).join("")}`);
});

const upstash = createServer(async (q, s) => {
  commands++;
  const all = [];
  for await (const c of q) all.push(c);
  if (q.headers.authorization !== "Bearer test") return s.writeHead(401).end("{}");
  const result = await command(JSON.parse(Buffer.concat(all).toString()));
  if (result?.error) return s.writeHead(400).end(JSON.stringify(result));
  s.end(JSON.stringify({ result }));
}).listen(8897);

for (const k of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "GEMINI_API_KEY", "GOOGLE_GEMINI_BASE_URL", "LIVEKIT_URL"]) delete process.env[k];
const { default: say } = await import("../.vercel/output/functions/say.func/index.mjs");
const { default: api } = await import("../.vercel/output/functions/api.func/index.mjs");
/** Stands in for Anthropic and Google: everything else about the build is real. */
const get = globalThis.fetch;
globalThis.fetch = async (u, o) => {
  const url = String(u?.url ?? u);
  if (url.startsWith("https://generativelanguage.googleapis.com/")) {
    assert.equal(o.headers["x-goog-api-key"], "g-test");
    return Response.json({ candidates: [{ content: { parts: [{ text: '{"text":"קלוד מה הבירה של צרפת"}' }] } }] });
  }
  if (!url.startsWith("https://api.anthropic.com/")) return get(u, o);
  assert.equal(new Headers(o.headers).get("authorization"), "Bearer a-test");
  const content = JSON.parse(o.body).messages[0].content;
  const out = content.includes("<said by=") ? { addressed: true, answer: "הבירה של צרפת היא פריז." }
    : content.includes("<new_lines>") ? { corrections: [] } : { overview: "דיברו על צרפת.", topics: [], decisions: [], actionItems: [], openQuestions: [] };
  const ev = (type, d) => `event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`;
  return new Response([
    ev("message_start", { message: { id: "m", type: "message", role: "assistant", model: "claude-opus-5-6", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } }),
    ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } }),
    ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: JSON.stringify(out) } }),
    ev("content_block_stop", { index: 0 }), ev("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } }), ev("message_stop", {}),
  ].join(""), { headers: { "content-type": "text/event-stream" } });
};

/** The same site after the owner adds keys: a computer whose recognition is refused, so the server listens, answers aloud and sums up. */
async function withClaude(open, enter) {
  process.env.ANTHROPIC_API_KEY = "a-test";
  process.env.GEMINI_API_KEY = "g-test";
  const p = await open(base);
  const sounds = [];
  p.on("response", async (r) => { if (r.url().includes("/api/say/")) sounds.push([r.status(), r.headers()["content-type"], (await r.body()).length]); });
  await p.getByRole("button", { name: "פתיחת שיחה" }).click();
  await p.waitForURL(/\/m\//);
  await p.addInitScript(() => {
    window.SpeechRecognition = window.webkitSpeechRecognition = class {
      start() { setTimeout(() => { this.onerror?.({ error: "not-allowed" }); this.onend?.(); }, 100); }
      stop() {}
    };
  });
  await p.reload();
  await enter(p, "דנה");
  if (!(await p.locator(".tile.claude").count())) await p.getByRole("button", { name: "צירוף Claude" }).click();
  await p.locator(".claude", { hasText: "פריז" }).waitFor({ timeout: 20_000 });
  console.log("ok: with keys, the server hears a computer whose recognition was refused, and Claude answers");
  await p.waitForFunction(() => performance.getEntriesByType("resource").some((x) => x.name.includes("/api/say/")));
  for (let i = 0; i < 100 && sounds.length < 2; i++) await p.waitForTimeout(100);
  assert.ok(sounds.length >= 1 && sounds.every(([s, t, n]) => s === 200 && t === "audio/wav" && n > 20_000), JSON.stringify(sounds));
  console.log("ok: Claude's own voice is packed and speaks", JSON.stringify(sounds));
  await p.getByRole("button", { name: "השתקה" }).click(); // the fake microphone would keep asking
  await p.waitForTimeout(1500);
  p.on("dialog", (d) => d.accept());
  await p.getByRole("button", { name: "סיום לכולם" }).click();
  await p.waitForURL(/summary/);
  await p.getByText("דיברו על צרפת.").waitFor({ timeout: 20_000 });
  console.log("ok: summary after the call");
}
const TYPES = { html: "text/html", js: "text/javascript", css: "text/css", svg: "image/svg+xml" };
const web = createServer(async (q, s) => {
  const path = new URL(q.url, "http://x").pathname;
  if (path.startsWith("/api/say/")) return say(q, s);
  if (path.startsWith("/api/")) return api(q, s);
  const file = await readFile(`.vercel/output/static${path}`).catch(() => null);
  s.writeHead(200, { "content-type": file ? TYPES[path.split(".").pop()] ?? "application/octet-stream" : "text/html" });
  s.end(file ?? await readFile(".vercel/output/static/index.html"));
}).listen(5199);
const base = "http://localhost:5199";
const browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] });
let failed = false;
try {
  assert.equal((await fetch(`${base}/api/meetings`)).status, 503);
  console.log("ok: without storage the site says so");
  process.env.KV_REST_API_URL = "http://localhost:8897";
  process.env.KV_REST_API_TOKEN = "test";
  assert.deepEqual(await (await fetch(`${base}/api/meetings`)).json(), { mode: "direct", ai: false });

  const errors = [];
  const open = async (url, camera) => {
    // https in links comes from the real site; here the page is plain http on localhost.
    const p = await (await browser.newContext({ permissions: ["camera", "microphone"] })).newPage();
    p.setDefaultTimeout(20_000);
    // "missing": there is no camera, or it was refused. "stuck": nobody answered the question about the camera.
    if (camera) await p.addInitScript((camera) => {
      const m = navigator.mediaDevices, get = m.getUserMedia.bind(m);
      m.getUserMedia = (c) => !c.video ? get(c) : camera === "stuck" ? new Promise(() => {}) : Promise.reject(new DOMException("Requested device not found", "NotFoundError"));
    }, camera);
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    return p;
  };
  const enter = async (p, name) => {
    await p.locator("#username").fill(name);
    await p.getByRole("button", { name: "כניסה לשיחה" }).click();
    await p.getByRole("button", { name: "יציאה" }).waitFor();
  };
  const a = await open(base);
  await a.getByRole("button", { name: "פתיחת שיחה" }).click();
  await a.waitForURL(/\/m\//);
  const link = a.url(), id = link.split("/m/")[1];
  await enter(a, "דנה");
  assert.equal(await a.getByText(/Claude|קלוד/).count(), 0);
  const b = await open(link, "missing"), c = await open(link, "stuck");
  await enter(b, "אבי");
  await b.getByText("המצלמה לא זמינה, אבל שומעים אתכם").waitFor();
  await enter(c, "מיכל");
  for (const p of [a, b, c]) {
    await p.waitForFunction(() => {
      const s = [...document.querySelectorAll(".tile audio")];
      return s.length === 2 && s.every((x) => x.currentTime > 0.5 && !x.paused);
    });
  }
  for (const p of [a, b, c]) {
    const loud = await p.evaluate(() => Promise.all([...document.querySelectorAll(".tile audio")].map(async (x) => {
      const ctx = new AudioContext(), n = ctx.createAnalyser(), d = new Float32Array(n.fftSize);
      ctx.createMediaStreamSource(x.srcObject).connect(n);
      let max = 0;
      for (let i = 0; i < 25; i++) { n.getFloatTimeDomainData(d); max = Math.max(max, ...d.map(Math.abs)); await new Promise((r) => setTimeout(r, 100)); }
      return max;
    })));
    assert.ok(loud.length === 2 && loud.every((x) => x > 0.01), `sound must arrive from everyone: ${loud}`);
  }
  console.log("ok: 3 people hear each other: one has no camera, and one never answered the question about it");
  await a.getByRole("button", { name: /^צ׳אט/ }).click();
  await a.getByLabel("הודעה").fill("שלום לכולם");
  await a.getByRole("button", { name: "שליחה" }).click();
  await b.getByRole("button", { name: "צ׳אט (1)" }).waitFor();
  console.log("ok: chat");
  const denied = await a.evaluate(async (id) => (await fetch(`/api/meetings/${id}/claude`, {
    method: "POST", headers: { "x-host-key": localStorage.getItem(`host-key:${id}`) }, body: '{"active":true}',
  })).status, id);
  assert.equal(denied, 503);
  await a.waitForTimeout(12_000); // let the quick connecting phase pass
  const from = commands;
  await a.waitForTimeout(15_000);
  console.log(`ok: ${Math.round(((commands - from) * 240) / 3)} storage commands per person per hour`);
  a.on("dialog", (d) => d.accept());
  await a.getByRole("button", { name: "סיום לכולם" }).click();
  for (const p of [a, b, c]) await p.getByRole("heading", { name: "השיחה הסתיימה" }).waitFor();
  assert.equal((await (await fetch(`${base}/api/meetings/${id}`)).json()).status, "done");
  console.log("ok: ending for everyone");
  await withClaude(open, enter);
  assert.deepEqual(errors, []);
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await browser.close();
  web.close();
  upstash.close();
  redis.kill();
}
process.exit(failed ? 1 : 0);
