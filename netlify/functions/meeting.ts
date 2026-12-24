import type { Config } from "@netlify/functions";
import { meetingRoute } from "../lib/core.ts";
import { deps, notReady } from "../lib/deps.ts";

export default async (req: Request) => {
  const [, , , id, action = ""] = new URL(req.url).pathname.split("/");
  try {
    return notReady() ?? (await meetingRoute(req, id, action, deps()));
  } catch (e) {
    console.error(e);
    return Response.json({ error: "server error" }, { status: 500 });
  }
};

export const config: Config = { path: ["/api/meetings/:id", "/api/meetings/:id/:action"] };
