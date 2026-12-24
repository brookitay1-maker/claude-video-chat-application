/** 16 kHz, 16-bit, mono sound. */
export const BYTES_PER_SECOND = 32_000;
export const MAX_SECONDS = 20;

export function wav(pcm: Buffer, rate = BYTES_PER_SECOND / 2): Buffer {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

const PROMPT = `Transcribe the speech in this recording from a video call, word for word, in the language spoken (usually Hebrew, written in Hebrew letters). Do not translate, answer, summarize or add anything. One participant is an AI named קלוד (Claude), so if that name is clearly said, write it as קלוד. If there is no clear speech, only noise, music, breathing or silence, return empty text.`;

// The second one takes over if the first is withdrawn.
const MODELS = ["gemini-3-flash-preview", "gemini-3.8-flash"];

/** Turns a few seconds of speech into text. Netlify's AI Gateway supplies the key and address. */
export async function transcribe(pcm: Buffer): Promise<string> {
  const e = process.env;
  const base = (e.GOOGLE_GEMINI_BASE_URL ?? "https://generativelanguage.googleapis.com").replace(/\/$/, "");
  const data = wav(pcm).toString("base64");
  let problem = "";
  for (const model of MODELS) {
    const r = await fetch(`${base}/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": e.GEMINI_API_KEY ?? "" },
      signal: AbortSignal.timeout(12_000),
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: PROMPT }, { inlineData: { mimeType: "audio/wav", data } }] }],
        generationConfig: {
          maxOutputTokens: 2000,
          responseMimeType: "application/json",
          responseSchema: { type: "OBJECT", properties: { text: { type: "STRING" } }, required: ["text"] },
          thinkingConfig: { thinkingLevel: model === MODELS[0] ? "minimal" : "low" },
        },
      }),
    });
    if (r.ok) {
      const parts: { text?: string; thought?: boolean }[] = ((await r.json()) as any).candidates?.[0]?.content?.parts ?? [];
      const out = parts.filter((p) => !p.thought).map((p) => p.text ?? "").join("");
      return out ? String(JSON.parse(out).text ?? "").trim() : "";
    }
    problem = `${model}: ${r.status} ${(await r.text()).slice(0, 300)}`;
    if (r.status !== 400 && r.status !== 404) break;
  }
  throw new Error(`transcription failed: ${problem}`);
}
