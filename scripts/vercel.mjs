// Builds the site for Vercel (Build Output API): static files plus one function for the API.
// Claude is not included there, so the voice models are not downloaded.
import { execFileSync } from "node:child_process";
import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { build } from "esbuild";

const run = (...a) => execFileSync("npx", a, { stdio: "inherit" });
run("tsc", "-p", ".");
run("vite", "build");

const out = ".vercel/output", fn = `${out}/functions/api.func`;
await rm(out, { recursive: true, force: true });
await mkdir(fn, { recursive: true });
await cp("dist", `${out}/static`, { recursive: true });
await build({
  entryPoints: ["netlify/vercel.ts"], outfile: `${fn}/index.mjs`, bundle: true, platform: "node", target: "node22", format: "esm",
  // Some dependencies are CommonJS and call require().
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
});
const json = (path, value) => writeFile(path, JSON.stringify(value, null, 2));
await json(`${fn}/.vc-config.json`, { runtime: "nodejs22.x", handler: "index.mjs", launcherType: "Nodejs", shouldAddHelpers: false, maxDuration: 60, regions: ["fra1"] });
await json(`${out}/config.json`, {
  version: 3,
  routes: [
    {
      src: "/(.*)", continue: true,
      headers: {
        "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY",
        "Permissions-Policy": "camera=(self), microphone=(self), display-capture=(self)",
      },
    },
    { src: "/api/.*", dest: "/api" },
    { handle: "filesystem" },
    { src: "/.*", dest: "/index.html" },
  ],
});
