// Full call with real browsers and a real LiveKit server. ElevenLabs and Claude are replaced by local stand-ins.
// Usage: LIVEKIT_BIN=/path/to/livekit-server node tests/e2e.mjs [screenshot-dir]
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { WebSocketServer } from "ws";
const { chromium } = createRequire(import.meta.url)("playwright");
const shots = process.argv[2];
const calls = { check: [], summary: [] };
let sttSessions = 0;

const readBody = async (q) => { let b = ""; for await (const c of q) b += c; return b; };
const reply = (out) => ({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-6", stop_reason: "end_turn", stop_sequence: null, content: [{ type: "text", text: JSON.stringify(out) }], usage: { input_tokens: 1, output_tokens: 1 } });
const mock = createServer(async (q, s) => {
  const raw = await readBody(q);
  s.setHeader("content-type", "application/json");
  if (q.url.startsWith("/v1/single-use-token/realtime_scribe")) return s.end(JSON.stringify({ token: "stt" }));
  const b = JSON.parse(raw), content = b.messages[0].content;
  let m;
  if (content.includes("<said by=")) {
    m = reply({ addressed: true, answer: "הבירה של צרפת היא פריז." });
  } else if (content.includes("<new_lines>")) {
    calls.check.push(b);
    const id = calls.check.length === 1 && content.match(/\[([^\]]+)\] /)?.[1];
    m = reply({ corrections: id ? [{ lineId: id, quote: "מלחמת העצמאות הייתה ב-1950", correction: "מלחמת העצמאות התחילה ב-1947 והסתיימה ב-1949." }] : [] });
  } else {
    calls.summary.push(b);
    m = reply({ overview: "דיברנו על לוח הזמנים והסכמנו על תאריך השקה.", topics: [{ title: "לוח זמנים", points: ["ההשקה תהיה בינואר"] }], decisions: ["משיקים ב-15 בינואר"], actionItems: [{ task: "לשלוח הזמנות", owner: "דנה", due: "יום ראשון" }], openQuestions: [] });
  }
  s.setHeader("content-type", "text/event-stream");
  const ev = (type, d) => s.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
  ev("message_start", { message: { ...m, content: [], stop_reason: null } });
  ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: m.content[0].text } });
  ev("content_block_stop", { index: 0 });
  ev("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
  ev("message_stop", {});
  s.end();
}).listen(8898);
new WebSocketServer({ server: mock }).on("connection", (ws) => {
  sttSessions++;
  ws.send(JSON.stringify({ message_type: "session_started", session_id: "s", config: {} }));
  let n = 0;
  ws.on("message", (d) => {
    assert.equal(Buffer.from(JSON.parse(d).audio_base_64, "base64").length, 3200);
    if (++n % 40 === 15) ws.send(JSON.stringify({ message_type: "committed_transcript", text: `מלחמת העצמאות הייתה ב-1950 (${sttSessions}/${n})` }));
  });
});

const secret = "secretsecretsecretsecretsecretsecret";
const lk = spawn(process.env.LIVEKIT_BIN, ["--dev", "--keys", `devkey: ${secret}`, "--node-ip", "127.0.0.1"], { stdio: "ignore" });
const dev = spawn("node", ["scripts/dev.mjs"], {
  stdio: ["ignore", "pipe", "inherit"],
  env: { ...process.env, HOST_PASSWORD: "pw", API_KEY: "key", LIVEKIT_URL: "ws://localhost:7880", LIVEKIT_API_KEY: "devkey", LIVEKIT_API_SECRET: secret, ELEVENLABS_API_KEY: "x", ELEVENLABS_BASE_URL: "http://localhost:8898", STT_WS_URL: "ws://localhost:8898", ANTHROPIC_API_KEY: "x", ANTHROPIC_BASE_URL: "http://localhost:8898", CHECK_INTERVAL_SECONDS: "3" },
});
let browser;
try {
  await new Promise((ok, no) => { dev.stdout.on("data", (d) => String(d).includes("Open http") && ok()); dev.on("exit", () => no(new Error("dev server exited"))); });
  browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"] });
  const errors = [];
  const open = async (url, opts = {}) => {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 760 }, permissions: ["camera", "microphone", "clipboard-read", "clipboard-write"], ...opts })).newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(url);
    return page;
  };
  const shot = (p, name) => shots && p.screenshot({ path: `${shots}/${name}.png` });
  const host = await open("http://localhost:5173/");
  await shot(host, "home");
  await host.getByLabel("שם השיחה").fill("פגישת השקה");
  await host.getByLabel("סיסמת מארח").fill("wrong");
  await host.getByRole("button", { name: "פתיחת שיחה" }).click();
  await host.getByText("הסיסמה שגויה").waitFor();
  await host.getByLabel("סיסמת מארח").fill("pw");
  await host.getByRole("button", { name: "פתיחת שיחה" }).click();
  await host.waitForURL("**/m/*");
  await host.getByRole("button", { name: "העתקת קישור להזמנה" }).click();
  await host.getByRole("button", { name: "הקישור הועתק" }).waitFor();
  const link = await host.evaluate(() => navigator.clipboard.readText());
  assert.equal(link, host.url());
  const enter = async (p, name) => {
    await p.getByPlaceholder("השם שלך").fill(name);
    await p.waitForTimeout(800);
    if (name === "נועם") await shot(p, "join");
    await p.getByRole("button", { name: "כניסה לשיחה" }).click();
    await p.locator(".controls").waitFor();
  };
  await enter(host, "נועם");
  const guests = await Promise.all(["דנה", "יוסי", "מאיה", "אורי"].map(async (n, i) => {
    const p = await open(link, i === 3 ? { viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true } : {});
    await enter(p, n);
    return p;
  }));
  const guest = guests[0];
  await host.getByText("5 בשיחה").waitFor();
  await guest.waitForFunction(() => [...document.querySelectorAll("video")].filter((v) => v.videoWidth > 0).length >= 5);
  await guest.waitForFunction(() => [...document.querySelectorAll("audio")].filter((a) => a.srcObject?.getAudioTracks().length).length >= 4);
  console.log("ok: 5 people see and hear each other");
  assert.equal(await guest.getByRole("button", { name: "צירוף Claude" }).count(), 0);
  assert.equal(sttSessions, 0);

  await host.getByRole("button", { name: "צירוף Claude" }).click();
  await guest.locator(".tile.claude", { hasText: "מקשיב ומתמלל" }).waitFor();
  await guest.locator(".claude.speaking").getByText("1947").waitFor();
  await shot(guest, "correction"); await shot(guests[3], "mobile");
  await guest.getByRole("button", { name: /^צ׳אט/ }).click();
  await guest.getByLabel("הודעה").fill("קלוד, מה הבירה של צרפת?");
  await guest.getByRole("button", { name: "שליחה" }).click();
  await Promise.all([host, guest].map((p) => p.locator(".claude.speaking").getByText("פריז").waitFor()));
  await guest.getByRole("button", { name: /^צ׳אט/ }).click();
  console.log("ok: Claude answers a question from the chat, on every screen");
  console.log("ok: everyone is told Claude is in, and sees the correction");
  await guest.getByRole("button", { name: "תמלול" }).click();
  await guest.locator(".list p").nth(4).waitFor();
  await guest.getByRole("button", { name: /צ׳אט/ }).click();
  await guest.getByLabel("הודעה").fill("שלום לכולם");
  await guest.getByRole("button", { name: "שליחה" }).click();
  await host.getByRole("button", { name: "צ׳אט (2)" }).click();
  await host.locator(".panel").getByText("שלום לכולם").waitFor();
  console.log("ok: live transcript and chat");
  await shot(host, "host");
  for (const p of [host, guest, guests[3]]) {
    assert.deepEqual(await p.evaluate(() => {
      const w = document.documentElement.clientWidth;
      return [...document.querySelectorAll("button, input")].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.left < -1 || r.right > w + 1); }).map((e) => e.textContent);
    }), [], "controls must stay on screen");
  }

  const late = await open(link);
  await enter(late, "מאחרת");
  await late.getByRole("button", { name: "תמלול" }).click();
  await late.locator(".list p").nth(3).waitFor();
  console.log("ok: a latecomer sees what was said");

  host.on("dialog", (d) => d.accept());
  await host.getByRole("button", { name: "סיום לכולם" }).click();
  await guest.waitForURL("**/summary");
  await guest.getByText("משיקים ב-15 בינואר").waitFor({ timeout: 30000 });
  await shot(guest, "summary");
  assert.equal(calls.summary.length, 1);
  console.log("ok: call ended for everyone and the summary was written");
  const id = link.split("/").pop();
  const viaApi = await (await fetch(`http://localhost:8899/api/meetings/${id}/result`)).json();
  assert.equal(viaApi.status, "done"); assert.equal(viaApi.corrections.length, 1);
  const again = () => fetch("http://localhost:8899/api/meetings", { method: "POST", headers: { authorization: "Bearer key" }, body: "{}" }).then((r) => r.json());
  assert.notEqual((await again()).id, (await again()).id, "every call gets its own link");
  assert.deepEqual(errors, []);
  console.log(`ok: API result. ${viaApi.transcript.length} lines, ${sttSessions} transcription sessions, ${calls.check.length} checks`);
} finally {
  await browser?.close();
  dev.kill(); lk.kill(); mock.closeAllConnections(); mock.close();
}
process.exit();
