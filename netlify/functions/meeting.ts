import type { Config } from "@netlify/functions";
import { meetingRoute } from "../lib/core.ts";
import { aiReady, deps, notReady } from "../lib/deps.ts";
import { DIRECT_ACTIONS, directRoute } from "../lib/direct.ts";
import { openKv } from "../lib/store.ts";
import type { Meeting } from "../lib/types.ts";

export default async (req: Request) => {
  const [, , , id, action = ""] = new URL(req.url).pathname.split("/");
  try {
    const kv = openKv();
    const m = (await kv.get<Meeting>(`meeting/${id}`))?.value;
    if (!m) return Response.json({ error: "meeting not found" }, { status: 404 });
    if (m.mode === "direct") {
      if (DIRECT_ACTIONS.includes(action)) return await directRoute(req, m, action, kv, Date.now());
      if (action === "claude" && !aiReady()) return Response.json({ error: "Claude is not available on this site" }, { status: 503 });
      return await meetingRoute(req, id, action, deps(true));
    }
    return notReady() ?? (await meetingRoute(req, id, action, deps()));
  } catch (e) {
    console.error(e);
    return Response.json({ error: "server error" }, { status: 500 });
  }
};

export const config: Config = { path: ["/api/meetings/:id", "/api/meetings/:id/:action"] };
