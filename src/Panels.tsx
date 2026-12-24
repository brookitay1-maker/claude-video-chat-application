import { useEffect, useRef } from "react";
import type { Correction } from "./api.ts";

export interface Entry { id: string; name: string; text: string; correction?: boolean }

export function useStickToEnd(count: number) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.scrollTo({ top: ref.current.scrollHeight }); }, [count]);
  return ref;
}

export function TranscriptPanel({ entries, active }: { entries: Entry[]; active: boolean }) {
  const list = useStickToEnd(entries.length);
  return (
    <aside className="panel" aria-label="תמלול">
      <h2>תמלול</h2>
      <div className="list" ref={list}>
        {entries.length === 0 && <p className="muted">{active ? "התמלול יופיע כאן כשמישהו ידבר." : "Claude לא בשיחה."}</p>}
        {entries.map((e) => <p key={e.id} dir="auto" className={e.correction ? "corrected" : ""}><b>{e.name}</b> {e.text}</p>)}
      </div>
    </aside>
  );
}

/** Claude as a member of the call. It speaks only when called by name, and shows a correction in writing when someone gets a fact wrong. */
export function ClaudeTile({ trouble, status, alert, onQuiet }: { trouble: string; status: string; alert?: Correction; onQuiet(): void }) {
  return (
    <div className={`tile claude ${alert ? "speaking" : ""}`}>
      <svg className="logo" viewBox="0 0 24 24" aria-hidden>
        <path fill="#D97757" fillRule="evenodd" clipRule="evenodd" d="M20.998 10.949H24v3.102h-3v3.028h-1.487V20H18v-2.921h-1.487V20H15v-2.921H9V20H7.488v-2.921H6V20H4.487v-2.921H3V14.05H0V10.95h3V5h17.998v5.949zM6 10.949h1.488V8.102H6v2.847zm10.51 0H18V8.102h-1.49v2.847z" />
      </svg>
      <p className="says" role="status" dir="auto">{status || (alert?.correction ?? (trouble || "מקשיב ומתמלל. אמרו ״קלוד״ ושאלו"))}</p>
      {alert && <button onClick={onQuiet}>שקט, קלוד</button>}
      <span className="tag">קלוד</span>
    </div>
  );
}
