// A phone user speaks to Claude, from sound to answer, with no speech recognition in the browser.
// Usage: node tests/voice-e2e.mjs [site-url]. Without a URL it runs locally against stand-ins.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const { chromium } = createRequire(import.meta.url)("playwright");
const [site = ""] = process.argv.slice(2);
const WEB = 5183, MOCK = 8888;
let dev, mock;
const sounds = [];
if (!site) {
  mock = createServer(async (q, s) => {
    let raw = ""; for await (const c of q) raw += c;
    const b = JSON.parse(raw);
    if (q.url.includes(":generateContent")) {
      const w = Buffer.from(b.contents[0].parts[1].inlineData.data, "base64");
      let sum = 0; for (let i = 44; i < w.length; i += 2) sum += w.readInt16LE(i) ** 2;
      sounds.push({ head: w.toString("latin1", 0, 4), seconds: (w.length - 44) / 32_000, level: Math.sqrt(sum / ((w.length - 44) / 2)) / 32768 });
      return s.setHeader("content-type", "application/json").end(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ text: "קלוד מה הבירה של צרפת" }) }] } }] }));
    }
    const out = b.messages[0].content.includes("<said by=") ? { addressed: true, answer: "פריז." } : { corrections: [] };
    s.setHeader("content-type", "text/event-stream");
    const ev = (type, d) => s.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
    ev("message_start", { message: { id: "m", type: "message", role: "assistant", model: "m", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: JSON.stringify(out) } });
    ev("content_block_stop", { index: 0 });
    ev("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
    ev("message_stop", {});
    s.end();
  }).listen(MOCK);
  const at = `http://localhost:${MOCK}`;
  dev = spawn("node", ["scripts/dev.mjs"], { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, PORT: WEB, API_PORT: 8889, LIVEKIT_URL: "", ANTHROPIC_API_KEY: "x", ANTHROPIC_BASE_URL: at, GEMINI_API_KEY: "x", GOOGLE_GEMINI_BASE_URL: at } });
  await new Promise((ok, no) => { dev.stdout.on("data", (d) => String(d).includes("Open http") && ok()); dev.on("exit", () => no(new Error("dev server exited"))); });
}
const base = site || `http://localhost:${WEB}`;
const wav = fileURLToPath(new URL("fixtures/question.wav", import.meta.url));
const browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${wav}%noloop`] });
try {
  const p = await (await browser.newContext({
    viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true, permissions: ["camera", "microphone"],
    userAgent: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/31.0 Chrome/148.0.0.0 Mobile Safari/537.36",
  })).newPage();
  p.setDefaultTimeout(25_000);
  // Like the real phone: recognition exists, but never hears anything.
  await p.addInitScript(() => { window.SpeechRecognition = window.webkitSpeechRecognition = class { start() {} stop() {} };
    // What the phone would play: how long each sound is and how loud it gets.
    window.played = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...a) {
      window.played.push({ seconds: this.buffer.duration, peak: this.buffer.getChannelData(0).reduce((m, x) => Math.max(m, Math.abs(x)), 0), state: this.context.state });
      return start.apply(this, a);
    };
  });
  let ended = 0;
  p.on("response", async (r) => { if (r.url().includes("/api/say/")) console.log("voice:", r.status(), r.request().postData());
    if (r.url().endsWith("/hear")) { ended ||= Date.now(); console.log("heard:", r.status(), await r.text().catch(() => "")); } });
  await p.goto(base);
  await p.getByRole("button", { name: "פתיחת שיחה" }).click();
  await p.waitForURL("**/m/*");
  await p.getByPlaceholder("השם שלך").fill("נועם");
  await p.getByRole("button", { name: "כניסה לשיחה" }).click();
  await p.getByRole("button", { name: "צירוף Claude" }).click();
  await p.locator(".claude.speaking", { hasText: "פריז" }).waitFor({ timeout: 45_000 });
  console.log(`ok: a phone user asked aloud and Claude answered ${((Date.now() - ended) / 1000).toFixed(1)} s after the words arrived:`, await p.locator(".claude .says").innerText());
  if (!site) for (const s of sounds) assert.ok(s.head === "RIFF" && s.seconds > 0.5 && s.seconds < 8 && s.level > 0.005, JSON.stringify(s));
  // "I'm checking", and the answer itself. Nothing before Claude was called.
  await p.waitForFunction(() => window.played.length >= 2, null, { timeout: 25_000 });
  const played = await p.evaluate(() => window.played);
  assert.equal(played.length, 2);
  console.log("spoken aloud:", JSON.stringify(played));
  for (const s of played) assert.ok(s.seconds > 0.4 && s.peak > 0.3 && s.state === "running", JSON.stringify(s));
  p.on("dialog", (d) => d.accept());
} finally {
  await browser.close();
  dev?.kill(); mock?.close();
}
process.exit();
