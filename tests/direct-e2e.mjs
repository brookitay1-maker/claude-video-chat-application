// A direct call between real browsers. Usage: node tests/direct-e2e.mjs [site-url] [screenshot-dir]
// Without a URL it starts the local dev server.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
const [site = "", shots] = process.argv.slice(2);
let dev, mock;
if (!site) {
  mock = createServer(async (q, s) => {
    let raw = ""; for await (const c of q) raw += c;
    const content = JSON.parse(raw).messages[0].content;
    const out = content.includes("<said by=") ? { addressed: true, answer: "הבירה של צרפת היא פריז." } : content.includes("<new_lines>")
      ? { corrections: (content.includes("1945") ? [] : [...content.matchAll(/\[([^\]]+)\] .*1965/g)]).slice(0, 1).map((m) => ({ lineId: m[1], quote: "1965", correction: "המלחמה הסתיימה ב-1945." })) }
      : { overview: "סיכום לדוגמה", topics: [], decisions: [], actionItems: [], openQuestions: [] };
    s.setHeader("content-type", "text/event-stream");
    const ev = (type, d) => s.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
    ev("message_start", { message: { id: "m", type: "message", role: "assistant", model: "claude-opus-5-6", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: JSON.stringify(out) } });
    ev("content_block_stop", { index: 0 });
    ev("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
    ev("message_stop", {});
    s.end();
  }).listen(8898);
}
if (!site) {
  dev = spawn("node", ["scripts/dev.mjs"], { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, LIVEKIT_URL: "", ANTHROPIC_API_KEY: "x", ANTHROPIC_BASE_URL: "http://localhost:8898", CHECK_INTERVAL_SECONDS: "3" } });
  await new Promise((ok, no) => { dev.stdout.on("data", (d) => String(d).includes("Open http") && ok()); dev.on("exit", () => no(new Error("dev server exited"))); });
}
const MOCK_SPEECH = !site || process.argv.includes("--mock-speech");
const base = site || "http://localhost:5173";
const browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--auto-select-desktop-capture-source=Entire screen"] });
try {
  const errors = [];
  const open = async (url, opts = {}) => {
    const p = await (await browser.newContext({ viewport: { width: 1200, height: 720 }, permissions: ["camera", "microphone", "clipboard-read", "clipboard-write"], ...opts })).newPage();
    p.setDefaultTimeout(25_000);
    // Test browsers have no speech service, so a stand-in "hears" two sentences.
    if (MOCK_SPEECH) await p.addInitScript(() => {
      window.__said = []; // the lines whose sound was fetched and played
      const get = window.fetch, start = AudioBufferSourceNode.prototype.start;
      window.fetch = (u, o) => { if (String(u).startsWith("/api/say/")) window.__said.push(JSON.parse(o.body).line); return get(u, o); };
      window.__played = window.__live = 0;
      AudioBufferSourceNode.prototype.start = function (...a) { window.__played++; window.__live++; this.addEventListener("ended", () => window.__live--); return start.apply(this, a); };
      window.SpeechRecognition = window.webkitSpeechRecognition = class {
        start(track) {
          if (track && track.kind !== "audio") throw new Error("wrong track");
          window.__say = (t) => this.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: t } }] });
          if (window.__spoke) return; window.__spoke = true;
          const say = (t, ms) => setTimeout(() => this.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: t } }] }), ms);
          say("מלחמת העולם השנייה הסתיימה בשנת 1965", 500);
          say("סיכמנו שדנה שולחת את ההצעה ללקוח עד יום ראשון", 1200);
        }
        stop() { setTimeout(() => this.onend?.(), 10); }
      };
    });
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    return p;
  };
  const enter = async (p, name) => {
    await p.getByPlaceholder("השם שלך").click(); // a real click fails if something covers the field
    await p.getByPlaceholder("השם שלך").fill(name);
    await p.waitForTimeout(500);
    await p.getByRole("button", { name: "כניסה לשיחה" }).click();
    await p.locator(".controls").waitFor();
  };
  const playing = (p, n) => p.waitForFunction((n) => [...document.querySelectorAll(".tile video")].filter((v) => v.videoWidth > 0 && v.currentTime > 0.3 && !v.paused).length === n, n);
  const host = await open(base);
  await host.getByRole("button", { name: "פתיחת שיחה" }).click();
  await host.waitForURL("**/m/*");
  await host.getByRole("button", { name: "העתקת קישור להזמנה" }).click();
  await host.getByRole("button", { name: "הקישור הועתק" }).waitFor();
  const link = await host.evaluate(() => navigator.clipboard.readText());
  const phone = await open(link, { viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true });
  await phone.getByRole("button", { name: "כניסה לשיחה" }).click();
  await phone.getByText("כתבו את השם שלכם").waitFor();
  assert.equal(await phone.evaluate(() => {
    const r = document.getElementById("username").getBoundingClientRect();
    return r.top >= 0 && r.bottom <= innerHeight && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.id;
  }), "username", "the name field must be visible and uncovered on a phone");
  if (shots) await phone.screenshot({ path: `${shots}/prejoin.png`, fullPage: true });
  await phone.close();
  console.log("ok: a phone shows the name field and explains what is missing");
  await enter(host, "נועם");
  const t = Date.now();
  const [b, c] = await Promise.all([["דנה", {}], ["יוסי", { viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true }]].map(async ([n, o]) => { const p = await open(link, o); await enter(p, n); return p; }));
  await Promise.all([host, b, c].map((p) => playing(p, 3)));
  console.log(`ok: 3 people connected with only the link (${((Date.now() - t) / 1000).toFixed(1)} s)`);
  const heard = await b.evaluate(async () => {
    const ctx = new AudioContext(); let max = 0;
    for (const v of document.querySelectorAll(".tile audio")) {
      if (!v.srcObject.getAudioTracks().length) continue;
      const a = ctx.createAnalyser(); ctx.createMediaStreamSource(v.srcObject).connect(a);
      const d = new Float32Array(a.fftSize);
      for (let i = 0; i < 25; i++) { a.getFloatTimeDomainData(d); max = Math.max(max, ...d.map(Math.abs)); await new Promise((r) => setTimeout(r, 100)); }
    }
    return max;
  });
  assert.ok(heard > 0.01, "sound must arrive");
  console.log("ok: sound arrives");
  if (shots) { await b.screenshot({ path: `${shots}/direct.png` }); await c.screenshot({ path: `${shots}/direct-mobile.png` }); }
  await b.getByRole("button", { name: "השתקה" }).click();
  await host.getByText("דנה · מושתק").waitFor();
  await b.getByRole("button", { name: "כיבוי מצלמה" }).click();
  await host.locator(".tile .initial").waitFor();
  await b.getByRole("button", { name: "הפעלת מצלמה" }).click();
  await host.locator(".tile .initial").waitFor({ state: "detached" });
  await b.getByRole("button", { name: "צ׳אט" }).click();
  await b.getByLabel("הודעה").fill("שלום");
  await b.getByRole("button", { name: "שליחה" }).click();
  await host.getByRole("button", { name: "צ׳אט (1)" }).waitFor();
  console.log("ok: mute, camera and chat");
  await c.getByRole("button", { name: "יציאה" }).click();
  await host.getByText("2 בשיחה").waitFor();
  await b.getByRole("button", { name: "כיבוי מצלמה" }).click();
  await c.getByRole("button", { name: "חזרה לשיחה" }).click();
  await enter(c, "יוסי");
  // Someone whose camera was off from the start must still be heard.
  await c.waitForFunction(() => {
    const a = [...document.querySelectorAll(".tile audio")];
    return a.length === 2 && a.every((x) => x.currentTime > 0.5 && !x.paused && !x.muted && x.srcObject.getAudioTracks()[0].readyState === "live");
  });
  assert.equal(await c.locator(".tile .initial").count(), 1);
  console.log("ok: a person with the camera off is heard");
  await b.getByRole("button", { name: "הפעלת מצלמה" }).click();
  await playing(host, 3);
  console.log("ok: leaving and coming back with the same link");
  assert.equal(await b.getByRole("button", { name: "צירוף Claude" }).count(), 0);
  await b.getByRole("button", { name: "צ׳אט" }).click();
  await host.getByRole("button", { name: "צירוף Claude" }).click();
  await b.locator(".tile.claude").waitFor(); // may already be speaking
  await b.getByRole("button", { name: "תמלול" }).click();
  await b.locator(".list p", { hasText: "1965" }).first().waitFor();
  await b.locator(".claude.speaking").waitFor({ timeout: 45_000 });
  console.log("ok: Claude corrects:", await b.locator(".claude .says").innerText());
  assert.equal(await b.locator(".claude .tag").innerText(), "קלוד");
  assert.equal(await b.evaluate(() => window.__said?.length ?? 0), 0, "Claude does not speak unless called");
  if (shots) { await b.screenshot({ path: `${shots}/direct-claude.png` }); await c.screenshot({ path: `${shots}/claude-mobile.png` }); }
  if (MOCK_SPEECH) {
    const t0 = Date.now();
    await c.evaluate(() => window.__say("קלוד מה הבירה של צרפת"));
    await Promise.all([host, b, c].map((p) => p.locator(".claude.speaking", { hasText: "פריז" }).waitFor()));
    console.log(`ok: Claude answers when called, on every screen (${((Date.now() - t0) / 1000).toFixed(1)} s):`, await b.locator(".claude .says").innerText());
    for (const p of [host, b, c]) assert.equal(await p.evaluate(() => window.__said.filter((l) => l !== "checking").length), 1, "an answer is spoken once");
    for (const p of [host, b, c]) await p.waitForFunction(() => window.__played === window.__said.length); // everyone hears all of it
    assert.equal(await b.locator(".list p", { hasText: "פריז" }).count(), 1);
    if (shots) await c.screenshot({ path: `${shots}/answer.png` });
    const all = (f, arg) => Promise.all([host, b, c].map((p) => p.waitForFunction(f, arg)));
    await all(() => window.__live === 0);
    const before = await b.evaluate(() => window.__played);
    await c.evaluate(() => window.__say("זה משפט רגיל אחרי התשובה"));
    await b.waitForTimeout(1500);
    assert.equal(await b.evaluate(() => window.__played), before, "an ordinary sentence gets no answer");
    await c.evaluate(() => window.__say("קלוד מה הבירה של צרפת"));
    await all((n) => window.__live === 1 && window.__said.filter((l) => l !== "checking").length === 2 && window.__played === window.__said.length);
    const t1 = Date.now();
    await c.evaluate(() => window.__say("לא"));
    await c.waitForFunction(() => window.__live === 0, null, { polling: 20 });
    const own = Date.now() - t1;
    await all(() => window.__live === 0);
    console.log(`ok: "no" silences Claude in ${own} ms, and for everyone in ${Date.now() - t1} ms`);
  }
  host.on("dialog", (d) => d.accept());
  await host.getByRole("button", { name: "סיום לכולם" }).click();
  await b.waitForURL("**/summary");
  await b.locator(".lead").waitFor({ timeout: 90_000 });
  console.log("ok: summary:", (await b.locator("main").innerText()).slice(0, 700));
  let sent;
  host.on("request", (r) => { if (r.method() === "POST" && r.url().endsWith("/api/meetings")) sent = r.postDataJSON(); });
  await host.goto(base);
  await host.getByRole("checkbox", { name: /קלוד יזכור/ }).waitFor();
  if (shots) await host.screenshot({ path: `${shots}/home2.png` });
  await host.getByRole("button", { name: "פתיחת שיחה" }).click();
  await host.waitForURL("**/m/*");
  assert.equal(sent.previous.length, 1);
  assert.ok(link.endsWith(sent.previous[0].id));
  await host.goto(base);
  await host.getByRole("checkbox", { name: /קלוד יזכור/ }).uncheck();
  await host.getByRole("button", { name: "פתיחת שיחה" }).click();
  await host.waitForURL("**/m/*");
  assert.equal(sent.previous, undefined);
  console.log("ok: the next call remembers this one, unless switched off");
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  dev?.kill(); mock?.close();
}
process.exit();
