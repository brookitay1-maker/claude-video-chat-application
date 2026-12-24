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

export function ClaudeNotices({ active, trouble, status, alert, dismiss }: { active: boolean; trouble: string; status: string; alert?: Correction; dismiss(): void }) {
  return (
    <>
      {active && (
        <div className="claude" role="status">
          <span className="dot" aria-hidden />
          {status || trouble || "Claude בשיחה. הדברים מתומללים. אמרו ״קלוד״ ושאלו"}
        </div>
      )}
      {alert && (
        <div className="fix" role="alert">
          <p className="muted">{alert.speaker}: ״{alert.quote}״</p>
          <p><strong>Claude:</strong> {alert.correction}</p>
          <button onClick={dismiss}>הבנתי</button>
        </div>
      )}
    </>
  );
}
