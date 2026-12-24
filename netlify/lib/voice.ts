import { readFile } from "node:fs/promises";
import { getDeployStore } from "@netlify/blobs";
import * as ort from "onnxruntime-node";
import { wav } from "./hear.ts";

/**
 * Claude's voice: a male Hebrew voice that runs inside the function, so it needs no key or outside service.
 * renikud works out how unvocalized Hebrew is pronounced, and a Piper voice says it.
 * `scripts/voice.mjs` downloads both models at build time.
 */
const RATE = 22_050;
/** Silence after each sentence, in samples. */
const PAUSE = 5000;
const STRESS = "ˈ";
/** The voice's own phoneme table, from its model.config.json. */
const IDS: Record<string, number> = {" ": 3, "!": 4, "\"": 150, "#": 149, "$": 2, "'": 5, "(": 6, ")": 7, ",": 8, "-": 9, ".": 10, "0": 130, "1": 131, "2": 132, "3": 133, "4": 134, "5": 135, "6": 136, "7": 137, "8": 138, "9": 139, ":": 11, ";": 12, "?": 13, "X": 156, "^": 1, "_": 0, "a": 14, "b": 15, "c": 16, "d": 17, "e": 18, "f": 19, "g": 154, "h": 20, "i": 21, "j": 22, "k": 23, "l": 24, "m": 25, "n": 26, "o": 27, "p": 28, "q": 29, "r": 30, "s": 31, "t": 32, "u": 33, "v": 34, "w": 35, "x": 36, "y": 37, "z": 38, "æ": 39, "ç": 40, "ð": 41, "ø": 42, "ħ": 43, "ŋ": 44, "œ": 45, "ǀ": 46, "ǁ": 47, "ǂ": 48, "ǃ": 49, "ɐ": 50, "ɑ": 51, "ɒ": 52, "ɓ": 53, "ɔ": 54, "ɕ": 55, "ɖ": 56, "ɗ": 57, "ɘ": 58, "ə": 59, "ɚ": 60, "ɛ": 61, "ɜ": 62, "ɞ": 63, "ɟ": 64, "ɠ": 65, "ɡ": 66, "ɢ": 67, "ɣ": 68, "ɤ": 69, "ɥ": 70, "ɦ": 71, "ɧ": 72, "ɨ": 73, "ɪ": 74, "ɫ": 75, "ɬ": 76, "ɭ": 77, "ɮ": 78, "ɯ": 79, "ɰ": 80, "ɱ": 81, "ɲ": 82, "ɳ": 83, "ɴ": 84, "ɵ": 85, "ɶ": 86, "ɸ": 87, "ɹ": 88, "ɺ": 89, "ɻ": 90, "ɽ": 91, "ɾ": 92, "ʀ": 93, "ʁ": 94, "ʂ": 95, "ʃ": 96, "ʄ": 97, "ʈ": 98, "ʉ": 99, "ʊ": 100, "ʋ": 101, "ʌ": 102, "ʍ": 103, "ʎ": 104, "ʏ": 105, "ʐ": 106, "ʑ": 107, "ʒ": 108, "ʔ": 109, "ʕ": 110, "ʘ": 111, "ʙ": 112, "ʛ": 113, "ʜ": 114, "ʝ": 115, "ʟ": 116, "ʡ": 117, "ʢ": 118, "ʦ": 155, "ʰ": 145, "ʲ": 119, "ˈ": 120, "ˌ": 121, "ː": 122, "ˑ": 123, "˞": 124, "ˤ": 146, "̃": 141, "̧": 140, "̩": 144, "̪": 142, "̯": 143, "̺": 152, "̻": 153, "β": 125, "ε": 147, "θ": 126, "χ": 127, "ᵻ": 128, "↑": 151, "↓": 148, "ⱱ": 129};

interface Reader {
  session: ort.InferenceSession;
  vocab: Record<string, number>; consonants: Record<string, string>; vowels: Record<string, string>;
  allowed: Record<string, number[]>; geresh: Record<string, string>; cls: number; sep: number;
}
export interface Models { reader: Reader; voice: ort.InferenceSession }

/** Reads the text fields stored inside an ONNX file, which the runtime for Node does not expose. */
export function metadata(file: Uint8Array): Record<string, string> {
  const buf = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  let at = 0;
  const varint = () => { let n = 0, f = 1, b; do { b = buf[at++]; n += (b & 127) * f; f *= 128; } while (b & 128); return n; };
  const fields = (end: number, visit: (field: number, from: number, to: number) => void) => {
    while (at < end) {
      const tag = varint(), type = tag % 8;
      if (type === 0) varint();
      else if (type === 1) at += 8;
      else if (type === 5) at += 4;
      else if (type === 2) { const n = varint(), from = at; visit(Math.floor(tag / 8), from, from + n); at = from + n; }
      else throw new Error("not an ONNX file");
    }
  };
  const out: Record<string, string> = {};
  fields(buf.length, (field, from, to) => {
    if (field !== 14) return; // metadata_props
    let key = "", value = "";
    at = from;
    fields(to, (f, a, b) => { if (f === 1) key = buf.toString("utf8", a, b); else if (f === 2) value = buf.toString("utf8", a, b); });
    out[key] = value;
  });
  return out;
}

/** On Netlify the models are stored with the deploy, since they are too large to ship inside a function. */
async function model(name: string): Promise<Uint8Array> {
  const local = process.env.VOICE_DIR; // set by scripts/dev.mjs; a fixed path here would make the bundler pack the models
  if (local) return readFile(`${local}/${name}`);
  const data = await getDeployStore().get(`voice/${name}`, { type: "arrayBuffer" });
  if (!data) throw new Error(`${name} is missing from this deploy`);
  return new Uint8Array(data);
}

export async function loadModels(): Promise<Models> {
  const options: ort.InferenceSession.SessionOptions = { intraOpNumThreads: 2 };
  const [file, sound] = await Promise.all([model("renikud.onnx"), model("michael.onnx")]);
  const [session, voice] = await Promise.all([
    ort.InferenceSession.create(file, options),
    ort.InferenceSession.create(sound, options),
  ]);
  const m = metadata(file);
  const j = (k: string) => JSON.parse(m[k] ?? "{}");
  return {
    voice,
    reader: {
      session, vocab: j("vocab"), consonants: j("consonant_vocab"), vowels: j("vowel_vocab"),
      allowed: j("letter_consonant_constraints"), geresh: j("geresh_map"), cls: Number(m.cls_token_id), sep: Number(m.sep_token_id),
    },
  };
}

const hebrew = (c: string) => c >= "א" && c <= "ת";
const ids = (list: number[]) => new ort.Tensor("int64", BigInt64Array.from(list.map(BigInt)), [1, list.length]);

/** Hebrew text to stressed IPA. A port of renikud-onnx (CC BY 4.0). */
export async function phonemes(input: string, r: Reader): Promise<string> {
  const chars = [...input.replace(/[\u0591-\u05c7\u200e\u200f]/g, "").replace(/[׳’`´]/g, "'").replace(/[״“”]/g, '"').normalize("NFD")];
  const tokens = [r.cls, ...chars.map((c) => r.vocab[c] ?? r.vocab["[UNK]"] ?? 0), r.sep];
  const out = await r.session.run({ input_ids: ids(tokens), attention_mask: ids(tokens.map(() => 1)) });
  const scores = (name: string, i: number) => {
    const t = out[name], n = t.dims[2];
    return (t.data as Float32Array).subarray((i + 1) * n, (i + 2) * n);
  };
  const best = (s: Float32Array, among = [...s.keys()]) => among.reduce((a, b) => (s[b] > s[a] ? b : a));

  const stressed = new Set<number>();
  for (let i = 0; i < chars.length; i++) {
    if (/\s/.test(chars[i]) || (i && !/\s/.test(chars[i - 1]))) continue;
    let top = i;
    for (let k = i; k < chars.length && !/\s/.test(chars[k]); k++) if (scores("stress_logits", k)[1] > scores("stress_logits", top)[1]) top = k;
    stressed.add(top);
  }
  return chars.map((c, i) => {
    if (!hebrew(c)) return c === "'" || c === '"' ? "" : c;
    let consonant = r.consonants[best(scores("consonant_logits", i), r.allowed[c])] ?? "∅";
    if (chars[i + 1] === "'" && r.geresh[c]) consonant = r.geresh[c];
    const vowel = r.vowels[best(scores("vowel_logits", i))] ?? "∅";
    const stress = stressed.has(i) ? STRESS : "";
    if (c === "ח" && vowel === "a" && !/\p{L}/u.test(chars[i + 1] ?? "")) return `${stress}aχ`;
    return (consonant === "∅" ? "" : consonant) + stress + (vowel === "∅" ? "" : vowel);
  }).join("");
}

const ONES = ["אפס", "אחת", "שתיים", "שלוש", "ארבע", "חמש", "שש", "שבע", "שמונה", "תשע", "עשר", "אחת עשרה", "שתים עשרה", "שלוש עשרה", "ארבע עשרה", "חמש עשרה", "שש עשרה", "שבע עשרה", "שמונה עשרה", "תשע עשרה"];
const TENS = ["", "", "עשרים", "שלושים", "ארבעים", "חמישים", "שישים", "שבעים", "שמונים", "תשעים"];
const THOUSANDS = ["", "אלף", "אלפיים", "שלושת אלפים", "ארבעת אלפים", "חמשת אלפים", "ששת אלפים", "שבעת אלפים", "שמונת אלפים", "תשעת אלפים", "עשרת אלפים"];

/** A whole number in Hebrew words, for digits that slipped into an answer. */
export function numberWords(n: number): string {
  if (n < 20) return ONES[n];
  const parts: string[] = [];
  const k = Math.floor(n / 1000), h = Math.floor((n % 1000) / 100), rest = n % 100;
  if (k) parts.push(THOUSANDS[k] ?? `${numberWords(k)} אלף`);
  if (h) parts.push(h === 1 ? "מאה" : h === 2 ? "מאתיים" : `${ONES[h]} מאות`);
  if (rest >= 20) { parts.push(TENS[Math.floor(rest / 10)]); if (rest % 10) parts.push(ONES[rest % 10]); } else if (rest) parts.push(ONES[rest]);
  const last = parts.pop()!;
  return parts.length ? `${parts.join(" ")} ו${last}` : last;
}
const readable = (text: string) => text
  .replace(/(\d),(?=\d{3})/g, "$1").replace(/%/g, " אחוז").replace(/(\d)\.(?=\d)/g, "$1 נקודה ")
  .replace(/\d+/g, (d) => ` ${d.length < 7 ? numberWords(Number(d)) : [...d].map((c) => ONES[Number(c)]).join(" ")} `)
  .replace(/ +/g, " ").replace(/ ([.,!?])/g, "$1");

/** Splits an answer into sentences: the voice sounds best on short pieces. */
export const sentences = (text: string) => text.match(/[^.!?\n]+[.!?]*/g)?.map((s) => s.trim()).filter((s) => /[\p{L}\p{N}]/u.test(s)) ?? [];

export async function say(text: string, m: Models): Promise<Buffer> {
  const parts: Buffer[] = [];
  for (const s of sentences(readable(text))) {
    const ipa = await phonemes(/[.!?]$/.test(s) ? s : `${s}.`, m.reader);
    const list = [IDS["^"], IDS._];
    for (const c of ipa) if (IDS[c] !== undefined) list.push(IDS[c], IDS._);
    list.push(IDS.$);
    const { output } = await m.voice.run({
      input: ids(list),
      input_lengths: new ort.Tensor("int64", BigInt64Array.of(BigInt(list.length)), [1]),
      scales: new ort.Tensor("float32", Float32Array.of(0.667, 1.05, 0.8), [3]),
    });
    const sound = output.data as Float32Array;
    const peak = sound.reduce((a, x) => Math.max(a, Math.abs(x)), 0.01);
    const pcm = Buffer.alloc((sound.length + PAUSE) * 2);
    sound.forEach((x, i) => pcm.writeInt16LE(Math.round((x / peak) * 29_000), i * 2));
    parts.push(pcm);
  }
  return wav(Buffer.concat(parts), RATE);
}

let ready: Promise<Models> | undefined;
/** Loads once and stays ready for the next answers. */
export const models = () => (ready ??= loadModels().catch((e) => { ready = undefined; throw e; }));
