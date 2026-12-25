import type { Deps } from "./core.ts";
import type { Correction, Meeting, SpeakerLog } from "./types.ts";

/** Short things Claude says without thinking. They leave out its name, so that hearing them back never wakes it. */
export const PHRASES: Record<string, string> = {
  checking: "טוב, אני בודק.",
};

/**
 * The sound of something Claude already said in this call. It only takes the id of the line,
 * never free text, so nobody can use the site to voice words of their own.
 */
export async function sayRoute(req: Request, id: string, d: Pick<Deps, "kv" | "rooms">, voice: (text: string) => Promise<Buffer>): Promise<Response> {
  const fail = (status: number, error: string) => Response.json({ error }, { status });
  if (req.method !== "POST") return fail(405, "method not allowed");
  const m = (await d.kv.get<Meeting>(`meeting/${id}`))?.value;
  if (!m) return fail(404, "meeting not found");
  if (!(await d.rooms.verify(req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "", id))) return fail(401, "not in this meeting");
  const line = String(((await req.json().catch(() => null)) as { line?: unknown } | null)?.line ?? "");

  const phrase = Object.hasOwn(PHRASES, line);
  const text = phrase ? PHRASES[line]
    : (await d.kv.get<SpeakerLog>(`transcript/${id}/claude`))?.value.lines.find((l) => l.id === line)?.text
      ?? (await d.kv.get<Correction[]>(`corrections/${id}`))?.value.find((c) => c.id === line)?.correction;
  if (!text) return fail(404, "no such line");

  if (!/[א-ת]/.test(text)) return fail(422, "not in Hebrew"); // the browser's own voice reads other languages

  // Everyone in the call asks for the same sound, so it is made once.
  const key = phrase ? `voice/phrase/${Buffer.from(text).toString("base64url").slice(-60)}` : `voice/${id}/${line}`;
  const kept = (await d.kv.get<string>(key))?.value;
  const sound = kept ? Buffer.from(kept, "base64") : await voice(text.slice(0, 700));
  if (!kept) await d.kv.set(key, sound.toString("base64")).catch((e) => console.error("could not keep the sound", e)); // still worth hearing
  return new Response(new Uint8Array(sound), { headers: { "content-type": "audio/wav", "cache-control": "no-store" } });
}
