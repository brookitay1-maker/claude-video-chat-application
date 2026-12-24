// Downloads Claude's voice. Runs before the build, so the models are not kept in the repository.
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";

const FILES = [
  // Hebrew pronunciation, CC BY 4.0: https://huggingface.co/renikud/renikud
  ["renikud.onnx", "renikud/renikud", "a59c632c8cbac0f8c63f298cad77ef3a3a2547c9", "8b881a3a8f00283d86c6d1feea44d37e09c1ea6609a4de7d820d937e7f3dbbca"],
  // A male Hebrew voice, for non-commercial use only: https://huggingface.co/Phonikud/phonikud-tts-checkpoints
  ["michael.onnx", "Phonikud/phonikud-tts-checkpoints", "ff64ba389a3833c49a85c58fc51a7060a6984b87", "d2824d46ecd7ca8a206686d818d3178effe4661ce78bdb4e754eed32fe604320"],
];
const good = (b, sum) => createHash("sha256").update(b).digest("hex") === sum;

await mkdir("voice", { recursive: true });
await Promise.all(FILES.map(async ([name, repo, rev, sum]) => {
  const old = await readFile(`voice/${name}`).catch(() => null);
  if (old && good(old, sum)) return;
  const url = `https://huggingface.co/${repo}/resolve/${rev}/${name === "renikud.onnx" ? "model.onnx" : name}`;
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`${url}: ${r.status}`);
      const b = Buffer.from(await r.arrayBuffer());
      if (!good(b, sum)) throw new Error(`${name} is not the expected file`);
      await writeFile(`voice/${name}`, b);
      return;
    } catch (e) {
      if (attempt === 4) throw e;
      await new Promise((ok) => setTimeout(ok, attempt * 3000));
    }
  }
}));

// Netlify uploads this folder to the storage of the new deploy.
if (process.env.NETLIFY) {
  await mkdir(".netlify/blobs/deploy/voice", { recursive: true });
  for (const [name] of FILES) await copyFile(`voice/${name}`, `.netlify/blobs/deploy/voice/${name}`);
}
