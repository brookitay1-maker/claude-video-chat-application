// Builds the site for Vercel (Build Output API): static files one function for the API and one for Claude's voice.
// Claude takes part once ANTHROPIC_API_KEY is set there. GEMINI_API_KEY adds hearing people who join from a phone.
import { execFileSync } from "node:child_process";
import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { build } from "esbuild";

const run = (cmd, ...a) => execFileSync(cmd, a, { stdio: "inherit" });
run("npx", "tsc", "-p", ".");
run("npx", "vite", "build");

const out = ".vercel/output", fn = `${out}/functions/api.func`, voice = `${out}/functions/say.func`;
await rm(out, { recursive: true, force: true });
await mkdir(fn, { recursive: true });
await mkdir(voice, { recursive: true });
await cp("dist", `${out}/static`, { recursive: true });
const bundle = (from, to) => build({
  entryPoints: [from], outfile: `${to}/index.mjs`, bundle: true, external: ["onnxruntime-node"], platform: "node", target: "node22", format: "esm",
  // Some dependencies are CommonJS and call require().
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
});
await bundle("netlify/vercel.ts", fn);
await bundle("netlify/vercel-say.ts", voice);
// Only the Linux build of the runtime is needed, and a function may take up 250 MB.
for (const name of ["onnxruntime-node", "onnxruntime-common"]) {
  await cp(`node_modules/${name}`, `${voice}/node_modules/${name}`, {
    recursive: true, filter: (p) => !/napi-v6\/(darwin|win32|linux\/arm64)|providers_|\.map$/.test(p),
  });
}
try {
  run("node", "scripts/voice.mjs");
  await cp("voice", `${voice}/voice`, { recursive: true });
} catch (e) {
  console.warn("Claude's voice could not be downloaded; people will hear their device's own voice instead.", e.message);
}
const json = (path, value) => writeFile(path, JSON.stringify(value, null, 2));
for (const f of [fn, voice]) await json(`${f}/.vc-config.json`, { runtime: "nodejs22.x", handler: "index.mjs", launcherType: "Nodejs", shouldAddHelpers: false, maxDuration: 300, regions: ["fra1"] });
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
    { src: "/api/say/.*", dest: "/say" },
    { src: "/api/.*", dest: "/api" },
    { handle: "filesystem" },
    { src: "/.*", dest: "/index.html" },
  ],
});
