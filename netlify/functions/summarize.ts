import type { Config } from "@netlify/functions";
import { runSummary, validSignature } from "../lib/core.ts";
import { deps } from "../lib/deps.ts";
import { blobKv } from "../lib/store.ts";
import type { Meeting } from "../lib/types.ts";

export default async (req: Request) => {
  const { id } = (await req.json()) as { id: string };
  const m = (await blobKv().get<Meeting>(`meeting/${id}`))?.value;
  if (!m || !validSignature(id, m.hostKeyHash, req.headers.get("x-signature") ?? "")) return;
  await runSummary(id, deps(m.mode === "direct"));
};

export const config: Config = { path: "/api/internal/summarize", background: true };
