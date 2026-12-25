/** Speech recognition spells the name in several ways. Claude itself decides whether it was really spoken to. */
export const CLAUDE_NAME = /(^|[^א-ת])[והלבש]?(קלוד|קלאוד|קלווד|קלוּד)(?![א-ת])|\bclaude\b|\bcloud\b/i;

const bareWords = (text: string) => (text.replace(/[\u0591-\u05c7]/g, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !CLAUDE_NAME.test(w));

const STOP = new Set(["עצור", "תעצור", "עצרי", "תעצרי", "עוצר", "תפסיק", "הפסק", "תפסיקי", "מספיק", "שקט", "בשקט", "שתוק", "תשתוק", "סטופ", "ביי", "להתראות", "stop", "bye", "quiet"]);
/** These stop Claude only when nothing else was said, since they also open ordinary sentences. */
const SHORT_STOP = new Set([...STOP, "לא", "די", "רגע", "תודה", "טוב", "אוקיי", "אוקי", "no"]);
const POLITE = new Set(["תודה", "טוב", "אוקיי", "אוקי"]);

/** "No", "bye", "stop talking": Claude must be silent at once. */
export function isStop(text: string): boolean {
  const w = bareWords(text);
  if (!w.length || w.length > 4) return false;
  return w.some((x) => STOP.has(x)) || (w.every((x) => SHORT_STOP.has(x)) && !w.every((x) => POLITE.has(x)));
}
const HELLO = new Set(["היי", "הי", "הלו", "שלום", "אתה", "hey", "hi", "hello"]);
/** Only the name was said, so the question comes next. */
export const isOnlyName = (text: string) => CLAUDE_NAME.test(text) && bareWords(text).every((w) => HELLO.has(w));
/** The sentence opens with the name, so it is surely meant for Claude and not about it. */
export const opensWithName = (text: string) => CLAUDE_NAME.test(text.trim().split(/\s+/).slice(0, 2).join(" "));

const ASKING = new Set(["מה", "מי", "איפה", "איך", "למה", "מתי", "כמה", "האם", "איזה", "איזו", "אילו", "אתה", "לך", "יש", "בבקשה", "what", "who", "where", "how", "why", "when", "can", "please"]);
/** The words right after the name speak to Claude: a question, "you", or a request such as "tell me". */
export function surelyAsked(text: string): boolean {
  const [next = ""] = bareWords(text).filter((w) => !HELLO.has(w) || w === "אתה");
  return opensWithName(text) && (ASKING.has(next) || (/^ת[א-ת]{2,}$/.test(next) && !/^(תודה|תמיד|תוך|תחת)$/.test(next)));
}
/** Two phones in one room both hear the same question. */
export function sameWords(a: string, b: string): boolean {
  const x = new Set(bareWords(a)), y = new Set(bareWords(b));
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared > 0 && shared / Math.min(x.size, y.size) >= 0.6;
}
