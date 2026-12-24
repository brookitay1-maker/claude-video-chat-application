import { useEffect, useState } from "react";
import { api, ApiError, hostKey, type Result } from "./api.ts";

const time = (t: number) => new Date(t).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" });
const task = (a: { task: string; owner: string | null; due: string | null }) =>
  a.task + ([a.owner, a.due].filter(Boolean).length ? ` (${[a.owner, a.due].filter(Boolean).join(", ")})` : "");

function asText(r: Result) {
  const s = r.summary;
  const list = (title: string, items: string[]) => (items.length ? [`\n${title}`, ...items.map((i) => `- ${i}`)] : []);
  return [
    r.title, new Date(r.createdAt).toLocaleString("he-IL"),
    ...(s ? ["\nסיכום", s.overview, ...s.topics.flatMap((t) => list(t.title, t.points)), ...list("החלטות", s.decisions),
      ...list("משימות", s.actionItems.map(task)), ...list("שאלות פתוחות", s.openQuestions)] : []),
    ...list("תיקונים של Claude", r.corrections.map((c) => `${c.speaker}: "${c.quote}". ${c.correction}`)),
    "\nתמלול", ...r.transcript.map((l) => `[${time(l.t)}] ${l.name}: ${l.text}`),
  ].join("\n");
}

function Items({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return <section><h2>{title}</h2><ul>{items.map((x, i) => <li key={i} dir="auto">{x}</li>)}</ul></section>;
}

export function SummaryPage({ id }: { id: string }) {
  const [r, setR] = useState<Result>();
  const [error, setError] = useState("");
  const [round, setRound] = useState(0);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>, gone = false;
    const load = () => api.result(id).then((x) => {
      if (gone) return;
      setR(x); setError(""); document.title = x.title;
      if (x.status === "summarizing") timer = setTimeout(load, 3000);
    }).catch((e) => {
      if (gone) return;
      const missing = e instanceof ApiError && e.status === 404;
      setError(missing ? "הקישור לא תקין." : "אין חיבור לשרת. מנסה שוב…");
      if (!missing) timer = setTimeout(load, 5000);
    });
    void load();
    return () => { gone = true; clearTimeout(timer); };
  }, [id, round]);

  if (!r) return <main className="page">{error ? <p role="alert" className="error">{error}</p> : "טוען…"}</main>;

  const finish = () => api.end(id).then(() => setRound(round + 1)).catch(() => setError("הפעולה נכשלה. נסו שוב."));
  const download = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["\ufeff" + asText(r)], { type: "text/plain;charset=utf-8" }));
    a.download = `${r.title.replace(/[\\/:*?"<>|]/g, " ")}.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const s = r.summary;
  return (
    <main className="page summary">
      <header>
        <h1>{r.title}</h1>
        <p className="muted">{new Date(r.createdAt).toLocaleString("he-IL", { dateStyle: "long", timeStyle: "short" })}</p>
      </header>
      {error && <p role="alert" className="error">{error}</p>}
      {r.status === "open" && <div className="stack"><p>השיחה עדיין פתוחה. הסיכום ייכתב כשהמארח יסיים אותה.</p>
        <a href={`/m/${id}`}>חזרה לשיחה</a>{hostKey(id) && <button className="primary" onClick={finish}>סיום השיחה וכתיבת סיכום</button>}</div>}
      {r.status === "summarizing" && <p role="status">Claude כותב את הסיכום. הדף יתעדכן לבד.</p>}
      {r.status === "failed" && <div className="stack"><p className="error">כתיבת הסיכום נכשלה. התמלול נשמר.</p>
        {hostKey(id) && <button className="primary" onClick={finish}>ניסיון נוסף</button>}</div>}
      {r.status === "done" && !s && <p>אין סיכום, כי שום דבר לא תומלל בשיחה הזאת.</p>}
      {s && <>
        <p className="lead" dir="auto">{s.overview}</p>
        <Items title="החלטות" items={s.decisions} />
        <Items title="משימות" items={s.actionItems.map(task)} />
        {s.topics.map((t, i) => <Items key={i} title={t.title} items={t.points} />)}
        <Items title="שאלות פתוחות" items={s.openQuestions} />
      </>}
      {r.corrections.length > 0 && <section><h2>תיקונים של Claude</h2>
        {r.corrections.map((c) => <p key={c.id} dir="auto" className="corrected"><span className="muted">{c.speaker}: ״{c.quote}״</span><br />{c.correction}</p>)}</section>}
      {r.transcript.length > 0 && <>
        <button onClick={download}>הורדת הסיכום והתמלול</button>
        <details><summary>התמלול המלא</summary>
          {r.transcript.map((l) => <p key={l.id} dir="auto"><span className="muted">{time(l.t)}</span> <b>{l.name}</b> {l.text}</p>)}</details>
      </>}
      {hostKey(id) && r.status !== "open" && <a href="/">פתיחת שיחה חדשה עם קישור חדש</a>}
    </main>
  );
}
