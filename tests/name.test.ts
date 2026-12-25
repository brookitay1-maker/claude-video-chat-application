import { expect, it } from "vitest";
import { isOnlyName, isStop, opensWithName, sameWords, surelyAsked } from "../netlify/lib/name.ts";

it("knows when to be silent", () => {
  for (const t of ["לא", "לא!", "ביי", "ביי ביי קלוד", "קלוד, לא", "קלוד תפסיק לדבר", "עצור", "לא לא לא", "די, מספיק", "שקט בבקשה", "לא, תודה", "stop"]) expect(isStop(t), t).toBe(true);
  for (const t of ["לא הבנתי את זה", "קלוד", "תודה", "טוב", "קלוד מה הבירה של צרפת", "אני לא חושב שזה מספיק טוב לנו", ""]) expect(isStop(t), t).toBe(false);
});
it("tells a call from talk about Claude", () => {
  expect(isOnlyName("היי קלוד")).toBe(true);
  expect(isOnlyName("קלוד סכם")).toBe(false);
  expect(opensWithName("קלוד, מה השעה?")).toBe(true);
  expect(opensWithName("אתמול דיברתי עם קלוד")).toBe(false);
});
it("tells a request from a remark that opens with the name", () => {
  for (const t of ["קלוד, מה השעה?", "היי קלוד, תסכם את השיחה", "קלוד אתה שומע?", "קלוד יש לך רעיון?"]) expect(surelyAsked(t), t).toBe(true);
  for (const t of ["קלוד אמר קודם שזה נכון", "קלוד ממש עוזר לי", "תשאל את קלוד", "קלוד תודה", "קלוד"]) expect(surelyAsked(t), t).toBe(false);
});
it("recognizes one question heard by two phones", () => {
  expect(sameWords("קלוד מה הבירה של צרפת", "קלאוד, מה הבירה של צרפת?")).toBe(true);
  expect(sameWords("קלוד מה הבירה של צרפת", "קלוד תסכם את השיחה")).toBe(false);
});
