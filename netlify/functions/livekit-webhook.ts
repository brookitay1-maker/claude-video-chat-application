import type { Config } from "@netlify/functions";
import { webhook } from "../lib/core.ts";
import { deps } from "../lib/deps.ts";

export default (req: Request) => webhook(req, deps());

export const config: Config = { path: "/api/livekit-webhook", method: "POST" };
