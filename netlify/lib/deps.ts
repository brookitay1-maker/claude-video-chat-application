import { anthropicBrain } from "./claude.ts";
import { type Deps, internalSignature, runSummary } from "./core.ts";
import { capped, cappedHearing, directRooms } from "./direct.ts";
import { transcribe } from "./hear.ts";
import { livekitRooms } from "./livekit.ts";
import { openKv } from "./store.ts";
import type { Meeting } from "./types.ts";

/** Without these nobody can open or join a call, so say so instead of failing with a vague error. */
export function notReady(): Response | null {
  const missing = ["HOST_PASSWORD", "LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"].filter((k) => !process.env[k]);
  if (!missing.length) return null;
  console.error(`Missing environment variables: ${missing.join(", ")}`);
  return Response.json({ error: "site is not set up yet" }, { status: 503 });
}

/** Until LiveKit is connected, calls run directly between browsers. */
export const directMode = () => !process.env.LIVEKIT_URL;

/** Where there are no background functions, the host sets this to keep working after the answer was sent. */
export const host: { after?: (work: Promise<unknown>) => void } = {};

/** Netlify supplies Claude by itself. Elsewhere it needs a key, and without one the calls work without Claude. */
export const aiReady = () => !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_BASE_URL);

export function deps(direct = false): Deps {
  const e = process.env;
  const kv = openKv();
  const limits = { checks: Number(e.DAILY_CHECKS ?? 40), summaries: Number(e.DAILY_SUMMARIES ?? 10), answers: Number(e.DAILY_ANSWERS ?? 60) };
  return {
    kv,
    rooms: direct ? directRooms(kv, Date.now) : livekitRooms(),
    brain: direct ? capped(anthropicBrain(), kv, Date.now, limits) : anthropicBrain(),
    transcribe: cappedHearing(transcribe, kv, Date.now, Number(e.DAILY_SPEECH_MINUTES ?? 60) * 60),
    async sttToken() {
      const r = await fetch(`${e.ELEVENLABS_BASE_URL ?? "https://api.elevenlabs.io"}/v1/single-use-token/realtime_scribe`, {
        method: "POST",
        headers: { "xi-api-key": e.ELEVENLABS_API_KEY ?? "" },
      });
      if (!r.ok) throw new Error(`ElevenLabs token request failed: ${r.status}`);
      return ((await r.json()) as { token: string }).token;
    },
    async startSummary(id, origin) {
      if (!aiReady()) return runSummary(id, deps(direct), 0); // nothing was transcribed, so this only closes the call
      if (host.after) return host.after(runSummary(id, deps(direct)));
      const m = (await kv.get<Meeting>(`meeting/${id}`))!.value;
      const r = await fetch(new URL("/api/internal/summarize", origin), {
        method: "POST",
        headers: { "content-type": "application/json", "x-signature": internalSignature(id, m.hostKeyHash) },
        body: JSON.stringify({ id }),
      });
      if (!r.ok) throw new Error(`could not start summary: ${r.status}`);
    },
    config: {
      hostPassword: e.HOST_PASSWORD,
      apiKey: e.API_KEY,
      sttModel: e.STT_MODEL || "scribe_v2_realtime",
      sttUrl: e.STT_WS_URL,
      checkEveryMs: (Number(e.CHECK_INTERVAL_SECONDS) || (direct ? 30 : 20)) * 1000,
    },
    now: Date.now,
  };
}
