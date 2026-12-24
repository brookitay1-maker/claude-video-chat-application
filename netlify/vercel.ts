import type { IncomingMessage, ServerResponse } from "node:http";
import create from "./functions/create.ts";
import meeting from "./functions/meeting.ts";
import { storageReady } from "./lib/store.ts";

/** Vercel runs the whole API as one function; `scripts/vercel.mjs` builds it. */
const MAX_BODY = 4_000_000;

async function answer(req: Request): Promise<Response> {
  const { pathname } = new URL(req.url);
  if (!storageReady()) {
    console.error("Redis is not connected: add Upstash for Redis under Storage, then redeploy.");
    return Response.json({ error: "site is not set up yet" }, { status: 503 });
  }
  if (pathname === "/api/meetings") return create(req);
  if (/^\/api\/meetings\/[^/]+(\/[^/]+)?$/.test(pathname)) return meeting(req);
  return Response.json({ error: "not found" }, { status: 404 });
}

export default async function handler(q: IncomingMessage, s: ServerResponse) {
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of q) {
      if ((size += c.length) > MAX_BODY) { s.writeHead(413).end(); return; }
      chunks.push(c);
    }
    const headers = new Headers();
    for (const [k, v] of Object.entries(q.headers)) if (v !== undefined) headers.set(k, String(v));
    const url = new URL(q.url ?? "/", `https://${q.headers["x-forwarded-host"] ?? q.headers.host}`);
    const r = await answer(new Request(url, { method: q.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined }));
    s.writeHead(r.status, { "cache-control": "no-store", ...Object.fromEntries(r.headers) }).end(Buffer.from(await r.arrayBuffer()));
  } catch (e) {
    console.error(e);
    if (!s.headersSent) s.writeHead(500, { "content-type": "application/json" });
    s.end('{"error":"server error"}');
  }
}
