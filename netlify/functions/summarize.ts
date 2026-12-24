import type { Config } from "@netlify/functions";
import { runSummary, validSignature } from "../lib/core.ts";
import { deps } from "../lib/deps.ts";

export default async (req: Request) => {
  const { id } = (await req.json()) as { id: string };
  if (!validSignature(id, process.env.LIVEKIT_API_SECRET!, req.headers.get("x-signature") ?? "")) return;
  await runSummary(id, deps());
};

export const config: Config = { path: "/api/internal/summarize", background: true };
