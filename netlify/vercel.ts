import { waitUntil } from "@vercel/functions";
import create from "./functions/create.ts";
import meeting from "./functions/meeting.ts";
import { host } from "./lib/deps.ts";
import { notSetUp, serve } from "./lib/node.ts";
import { storageReady } from "./lib/store.ts";

/** Vercel runs the API as one function, and Claude's voice as another; `scripts/vercel.mjs` builds them. */
host.after = waitUntil;

export default serve(async (req) => {
  const { pathname } = new URL(req.url);
  if (!storageReady()) return notSetUp();
  if (pathname === "/api/meetings") return create(req);
  if (/^\/api\/meetings\/[^/]+(\/[^/]+)?$/.test(pathname)) return meeting(req);
  return Response.json({ error: "not found" }, { status: 404 });
});
