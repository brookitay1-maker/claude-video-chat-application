import { afterEach, beforeEach, expect, it, vi } from "vitest";
const ask = vi.fn();
vi.mock("../src/api.ts", () => ({ api: { ask: (...a: unknown[]) => ask(...a) } }));
const { Asker } = await import("../src/ask.ts");

let status: string[], answers: unknown[], checking: number, a: InstanceType<typeof Asker>;
const said = () => ask.mock.calls.map((c) => c[2]);
beforeEach(() => {
  vi.useFakeTimers();
  ask.mockReset().mockResolvedValue({ answer: { id: "1" } });
  status = []; answers = []; checking = 0;
  a = new Asker({ meetingId: "m", token: "t", onStatus: (s) => status.push(s), onAnswer: (x) => answers.push(x), onChecking: () => checking++ });
});
afterEach(() => vi.useRealTimers());

it("waits for the question when someone says the name and pauses", async () => {
  await a.hear("קלוד");
  expect(ask).not.toHaveBeenCalled();
  expect(status.at(-1)).toContain("מקשיב");
  await a.hear("מה הבירה של צרפת");
  await a.hear("אוקיי בוא נמשיך");
  expect(said()).toEqual(["קלוד, מה הבירה של צרפת"]);
});
it("stops waiting after a while", async () => {
  await a.hear("היי קלוד");
  vi.advanceTimersByTime(13_000);
  expect(status.at(-1)).toBe("");
  await a.hear("מה עושים היום");
  expect(ask).not.toHaveBeenCalled();
});
it("ignores talk that does not name it", async () => {
  for (const t of ["מה הבירה של צרפת", "מה דעתך דנה?"]) await a.hear(t);
  expect(ask).not.toHaveBeenCalled();
});
it("says it is checking only for a real request", async () => {
  await a.hear("קלוד אמר קודם שזה נכון");
  expect(checking).toBe(0);
  await a.hear("קלוד, מה השעה");
  expect(checking).toBe(1);
});
it("does not lose a question asked while it is thinking", async () => {
  let done!: (v: unknown) => void;
  ask.mockReturnValueOnce(new Promise((ok) => (done = ok)));
  const first = a.hear("קלוד, מה השעה");
  await a.hear("קלוד, ומה התאריך");
  expect(said()).toHaveLength(1);
  done({ answer: { id: "0" } });
  await first;
  await vi.runAllTimersAsync();
  expect(said()).toEqual(["קלוד, מה השעה", "קלוד, ומה התאריך"]);
  expect(answers).toHaveLength(2);
});
it("drops a waiting question on stop", async () => {
  let done!: (v: unknown) => void;
  ask.mockReturnValueOnce(new Promise((ok) => (done = ok)));
  const first = a.hear("קלוד, מה השעה");
  await a.hear("קלוד, ומה התאריך");
  await a.hear("עצור");
  done({ answer: null });
  await first;
  expect(ask).toHaveBeenCalledTimes(1);
});
