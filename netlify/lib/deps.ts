import { anthropicBrain } from "./claude.ts";
import { type Deps, internalSignature } from "./core.ts";
import { livekitRooms } from "./livekit.ts";
import { blobKv } from "./store.ts";

/** Without these nobody can open or join a call, so say so instead of failing with a vague error. */
export function notReady(): Response | null {
  const missing = ["HOST_PASSWORD", "LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"].filter((k) => !process.env[k]);
  if (!missing.length) return null;
  console.error(`Missing environment variables: ${missing.join(", ")}`);
  return Response.json({ error: "site is not set up yet" }, { status: 503 });
}

/** Until LiveKit is connected, calls run directly between browsers. */
export const directMode = () => !process.env.LIVEKIT_URL;

export function deps(): Deps {
  const e = process.env;
  return {
    kv: blobKv(),
    rooms: livekitRooms(),
    brain: anthropicBrain(),
    async sttToken() {
      const r = await fetch(`${e.ELEVENLABS_BASE_URL ?? "https://api.elevenlabs.io"}/v1/single-use-token/realtime_scribe`, {
        method: "POST",
        headers: { "xi-api-key": e.ELEVENLABS_API_KEY ?? "" },
      });
      if (!r.ok) throw new Error(`ElevenLabs token request failed: ${r.status}`);
      return ((await r.json()) as { token: string }).token;
    },
    async startSummary(id, origin) {
      const r = await fetch(new URL("/api/internal/summarize", origin), {
        method: "POST",
        headers: { "content-type": "application/json", "x-signature": internalSignature(id, e.LIVEKIT_API_SECRET!) },
        body: JSON.stringify({ id }),
      });
      if (!r.ok) throw new Error(`could not start summary: ${r.status}`);
    },
    config: {
      hostPassword: e.HOST_PASSWORD,
      apiKey: e.API_KEY,
      sttModel: e.STT_MODEL || "scribe_v2_realtime",
      sttUrl: e.STT_WS_URL,
      checkEveryMs: (Number(e.CHECK_INTERVAL_SECONDS) || 20) * 1000,
    },
    now: Date.now,
  };
}
