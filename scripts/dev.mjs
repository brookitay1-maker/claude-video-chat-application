// Runs the site and its functions locally, without a Netlify account.
// Usage: put the variables from .env.example in .env, then `npm run dev`.
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { setEnvironmentContext } from "@netlify/blobs";
import { BlobsServer } from "@netlify/blobs/server";
import { createServer as createVite } from "vite";

if (existsSync(".env")) process.loadEnvFile(".env");
const API = Number(process.env.API_PORT ?? 8899);
const WEB = Number(process.env.PORT ?? 5173);
process.env.VOICE_DIR ??= "voice"; // from `node scripts/voice.mjs`
process.env.API_ORIGIN = `http://localhost:${API}`;

const blobs = new BlobsServer({ directory: ".dev-blobs", token: "dev" });
const { port } = await blobs.start();
setEnvironmentContext({ edgeURL: `http://localhost:${port}`, uncachedEdgeURL: `http://localhost:${port}`, siteID: "dev", token: "dev" });

const load = (name) => import(`../netlify/functions/${name}.ts`);
const [create, meeting, summarize, hook, say] = await Promise.all(["create", "meeting", "summarize", "livekit-webhook", "say"].map(load));
const route = (p) =>
  p === "/api/meetings" ? create : p === "/api/internal/summarize" ? summarize : p === "/api/livekit-webhook" ? hook : p.startsWith("/api/say/") ? say
    : /^\/api\/meetings\/[^/]+(\/[^/]+)?$/.test(p) ? meeting : null;

createServer(async (q, s) => {
  const chunks = [];
  for await (const c of q) chunks.push(c);
  const url = new URL(q.url, process.env.API_ORIGIN);
  const fn = route(url.pathname);
  if (!fn) return s.writeHead(404).end();
  const req = new Request(url, { method: q.method, headers: q.headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
  if (fn.config.background) {
    s.writeHead(202).end();
    return Promise.resolve(fn.default(req)).catch(console.error);
  }
  try {
    const r = await fn.default(req);
    s.writeHead(r.status, Object.fromEntries(r.headers)).end(Buffer.from(await r.arrayBuffer()));
  } catch (e) {
    console.error(e);
    s.writeHead(500).end();
  }
}).listen(API);

const vite = await createVite({ server: { port: WEB, strictPort: true } });
await vite.listen();
console.log(`Open http://localhost:${WEB}`);
