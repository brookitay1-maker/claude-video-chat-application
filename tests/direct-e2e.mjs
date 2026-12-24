// A direct call between real browsers. Usage: node tests/direct-e2e.mjs [site-url] [screenshot-dir]
// Without a URL it starts the local dev server.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
const [site = "", shots] = process.argv.slice(2);
let dev;
if (!site) {
  dev = spawn("node", ["scripts/dev.mjs"], { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, LIVEKIT_URL: "" } });
  await new Promise((ok, no) => { dev.stdout.on("data", (d) => String(d).includes("Open http") && ok()); dev.on("exit", () => no(new Error("dev server exited"))); });
}
const base = site || "http://localhost:5173";
const browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--auto-select-desktop-capture-source=Entire screen"] });
try {
  const errors = [];
  const open = async (url, opts = {}) => {
    const p = await (await browser.newContext({ viewport: { width: 1200, height: 720 }, permissions: ["camera", "microphone", "clipboard-read", "clipboard-write"], ...opts })).newPage();
    p.setDefaultTimeout(25_000);
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    return p;
  };
  const enter = async (p, name) => {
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
  await enter(host, "נועם");
  const t = Date.now();
  const [b, c] = await Promise.all([["דנה", {}], ["יוסי", { viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true }]].map(async ([n, o]) => { const p = await open(link, o); await enter(p, n); return p; }));
  await Promise.all([host, b, c].map((p) => playing(p, 3)));
  console.log(`ok: 3 people connected with only the link (${((Date.now() - t) / 1000).toFixed(1)} s)`);
  const heard = await b.evaluate(async () => {
    const ctx = new AudioContext(); let max = 0;
    for (const v of document.querySelectorAll(".tile video:not([muted])")) {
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
  await c.getByRole("button", { name: "חזרה לשיחה" }).click();
  await enter(c, "יוסי");
  await playing(host, 3);
  console.log("ok: leaving and coming back with the same link");
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  dev?.kill();
}
process.exit();
