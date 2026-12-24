import type { Config } from "@netlify/functions";
import { createMeeting } from "../lib/core.ts";
import { deps, notReady } from "../lib/deps.ts";

export default async (req: Request) => notReady() ?? createMeeting(req, deps());

// The limit slows down password guessing.
export const config: Config = {
  path: "/api/meetings",
  rateLimit: { windowSize: 60, windowLimit: 10, aggregateBy: ["ip", "domain"] },
};
