import type { Config } from "@netlify/functions";
import { createMeeting } from "../lib/core.ts";
import { aiReady, deps, directMode, notReady } from "../lib/deps.ts";
import { createDirect } from "../lib/direct.ts";
import { openKv } from "../lib/store.ts";

export default async (req: Request) => {
  if (req.method === "GET") return Response.json({ mode: directMode() ? "direct" : "livekit", ai: aiReady() }, { headers: { "cache-control": "no-store" } });
  if (req.method === "POST" && directMode()) return createDirect(req, openKv(), Date.now());
  return notReady() ?? createMeeting(req, deps());
};

// The limit slows down password guessing and mass creation of calls.
export const config: Config = {
  path: "/api/meetings",
  rateLimit: { windowSize: 60, windowLimit: 20, aggregateBy: ["ip", "domain"] },
};
