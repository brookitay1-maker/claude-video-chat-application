import { expect, it, vi } from "vitest";
vi.mock("../src/uploader.ts", () => ({ Uploader: class {} }));
vi.mock("../src/speak.ts", () => ({ isEcho: () => false }));
const { Sentences, toPcm } = await import("../src/recorder.ts");

const tone = (level: number) => Float32Array.from({ length: 1600 }, (_, i) => level * Math.SQRT2 * Math.sin(i / 3));
const run = (levels: number[]) => { const s = new Sentences(); return levels.flatMap((l) => { const d = s.push(tone(l)); return d ? [d.length] : []; }); };
const many = (n: number, l: number) => Array<number>(n).fill(l);

it("cuts speech into sentences at pauses, keeping the start", () => {
  expect(run([...many(20, 0.001), ...many(10, 0.05), ...many(10, 0.001), ...many(8, 0.05), ...many(10, 0.001)])).toEqual([21, 18]);
});
it("hears quiet speech, and ignores clicks and steady noise", () => {
  expect(run([...many(20, 0.0005), ...many(10, 0.01), ...many(10, 0.0005)])).toHaveLength(1);
  expect(run([...many(20, 0.001), 0.2, ...many(20, 0.001)])).toEqual([]);
  expect(run(many(100, 0.005))).toEqual([]);
});
it("sends a long talk in parts", () => {
  expect(run(many(320, 0.1))).toEqual([150, 150]);
});
it("converts to 16 kHz", () => {
  expect(toPcm([new Float32Array(48_000).fill(0.5)], 48_000).length).toBe(32_000);
});
