import type { LocalUserChoices } from "@livekit/components-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { api, copyInvite, type Correction, hostKey, type Seat } from "./api.ts";
import { Asker } from "./ask.ts";
import { type Local, Mesh, type Person } from "./mesh.ts";
import { ClaudeTile, type Entry, TranscriptPanel } from "./Panels.tsx";
import { PHRASES } from "../netlify/lib/say.ts";
import { hush, obey, speak } from "./speak.ts";
import { Speech } from "./speech.ts";

const AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
const VIDEO = { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24 } };

async function capture(kind: "audio" | "video", deviceId?: string): Promise<MediaStreamTrack> {
  const base = { ...(kind === "audio" ? AUDIO : VIDEO), ...(deviceId && deviceId !== "default" && { deviceId }) };
  const s = await navigator.mediaDevices.getUserMedia({ [kind]: base });
  return s.getTracks()[0];
}

function Tile({ stream, name, me, mic, cam, note, contain }: { stream: MediaStream; name: string; me?: boolean; mic: boolean; cam: boolean; note?: string; contain?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const sound = useRef<HTMLAudioElement>(null);
  const [blocked, setBlocked] = useState(false);
  const play = () => sound.current?.play().then(() => setBlocked(false)).catch((e) => e.name === "NotAllowedError" && setBlocked(true));
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream;
    ref.current?.play().catch(() => {});
    // The voice has its own player: a video element stays silent until a picture arrives, so with the camera off nobody was heard.
    const a = sound.current, track = stream.getAudioTracks()[0];
    if (!a || !track) return;
    if ((a.srcObject as MediaStream | null)?.getAudioTracks()[0] !== track) a.srcObject = new MediaStream([track]);
    if (a.paused) void play();
  });
  return (
    <div className="tile">
      <video ref={ref} autoPlay playsInline muted className={`${me && !contain ? "mirror" : ""} ${contain ? "contain" : ""}`} hidden={!cam} />
      {!me && <audio ref={sound} autoPlay />}
      {!cam && <div className="initial" aria-hidden>{name.slice(0, 1)}</div>}
      <span className="tag">{name}{me && " (אני)"}{!mic && " · מושתק"}</span>
      {note && <span className="wait">{note}</span>}
      {blocked && <button className="wait" onClick={play}>לחצו כדי לשמוע</button>}
    </div>
  );
}

export default function DirectCall({ id, title, claude: withClaude, ai, seat, choices }: { id: string; title: string; claude: boolean; ai: boolean; seat: Seat; choices: LocalUserChoices }) {
  const [people, setPeople] = useState<Person[]>([]);
  const [local, setLocal] = useState<Local>({ audio: null, video: null, mic: false, cam: false });
  const [mine] = useState(() => new MediaStream());
  const [sharing, setSharing] = useState(false);
  const [offline, setOffline] = useState(false);
  const [note, setNote] = useState("");
  const [chat, setChat] = useState<{ name: string; text: string }[]>([]);
  const [panel, setPanel] = useState<"" | "chat" | "transcript">("");
  const open = panel === "chat";
  const [claude, setClaude] = useState(withClaude);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [alert, setAlert] = useState<Correction>();
  const [trouble, setTrouble] = useState("");
  const [hearing, setHearing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const asker = useRef<Asker>(undefined);
  const heardAnswers = useRef(new Set<string>());
  const speech = useRef<Speech>(undefined);
  const isHost = !!hostKey(id);
  const addEntry = (e: Entry) => setEntries((all) => (all.some((x) => x.id === e.id) ? all : [...all, e]));
  const say = (text: string, line: string) => speak(text, () => api.say(id, `${seat.pid}:${seat.secret}`, line));
  function showAnswer(a: Correction) {
    if (heardAnswers.current.has(a.id)) return; // the asker gets it twice: directly and with everyone else
    heardAnswers.current.add(a.id);
    addEntry({ id: a.id, name: "קלוד", text: a.correction, correction: true });
    setAlert(a);
    say(a.correction, a.id);
  }
  const toggle = (p: "chat" | "transcript") => setPanel(panel === p ? "" : p);
  const [read, setRead] = useState(0);
  const [left, setLeft] = useState<"" | "left" | "lost" | "ended">("");
  const mesh = useRef<Mesh>(undefined);
  const now = useRef(local);
  const camera = useRef<MediaStreamTrack | null>(null);
  const list = useRef<HTMLDivElement>(null);

  function apply(next: Local) {
    now.current = next;
    for (const t of mine.getTracks()) if (t !== next.video) mine.removeTrack(t);
    if (next.video && !mine.getTracks().includes(next.video)) mine.addTrack(next.video);
    setLocal(next);
    mesh.current?.setLocal(next);
    speech.current?.listen(next.mic ? next.audio : null);
  }

  useEffect(() => {
    const m = (mesh.current = new Mesh(id, seat, now.current, {
      people: setPeople, offline: setOffline,
      chat: (name, text) => { obey(text); setChat((c) => [...c, { name, text }]); },
      lost: () => setLeft("lost"),
      line: (name, l) => { obey(l.text); addEntry({ ...l, name }); },
      server(msg) {
        if (typeof msg.claude === "boolean") setClaude(msg.claude);
        if (msg.correction) {
          const c = msg.correction as Correction;
          addEntry({ id: `c-${c.id}`, name: "קלוד", text: c.correction, correction: true });
          setAlert(c);
        }
        if (msg.answer) showAnswer(msg.answer);
        if (msg.ended) {
          speech.current?.stop();
          setNote("המארח סיים את השיחה.");
          setTimeout(finished, 2500);
        }
      },
    }));
    let gone = false;
    // Everything starts by itself: a camera that is missing, busy or waiting for permission must not keep anyone from being heard.
    m.start();
    const heard = choices.audioEnabled ? capture("audio", choices.audioDeviceId).then((audio) => {
      if (gone || now.current.audio) return audio.stop();
      apply({ ...now.current, audio, mic: true });
    }) : Promise.resolve();
    heard.catch(() => setNote("אין גישה למיקרופון, ולכן לא שומעים אתכם. בדקו את הרשאות הדפדפן."));
    if (choices.videoEnabled) capture("video", choices.videoDeviceId).then((video) => {
      if (gone || now.current.video) return video.stop();
      camera.current = video;
      apply({ ...now.current, video, cam: true });
    }).catch(() => heard.then(() => { if (!gone && choices.audioEnabled) setNote("המצלמה לא זמינה, אבל שומעים אתכם."); }).catch(() => {}));
    const bye = () => { m.bye(); void api.leave(id, seat).catch(() => {}); };
    addEventListener("pagehide", bye);
    return () => {
      gone = true;
      removeEventListener("pagehide", bye);
      m.stop();
      now.current.audio?.stop();
      now.current.video?.stop();
      camera.current?.stop();
    };
  }, []);

  useEffect(() => {
    if (!claude) return;
    api.result(id).then((r) => {
      const fixes = r.corrections.map((c) => ({ t: c.t, id: `c-${c.id}`, name: "קלוד", text: c.correction, correction: true }));
      const old = [...r.transcript, ...fixes].sort((a, b) => a.t - b.t);
      setEntries((cur) => [...old, ...cur.filter((n) => !old.some((o) => o.id === n.id))]);
    }).catch(() => {});
    const token = `${seat.pid}:${seat.secret}`;
    asker.current = new Asker({ meetingId: id, token, onStatus: setStatus, onAnswer(a) { showAnswer(a); mesh.current?.poke(); }, onChecking: () => say(PHRASES.checking, "checking") });
    const s = (speech.current = new Speech({
      meetingId: id, token, onTrouble: setTrouble, onHearing: setHearing,
      onLine(l) { addEntry({ ...l, name: choices.username }); mesh.current?.line(l); void asker.current?.hear(l.text); },
    }));
    s.listen(now.current.mic ? now.current.audio : null);
    return () => { s.stop(); hush(); setAlert(undefined); setStatus(""); speech.current = asker.current = undefined; setTrouble(""); setHearing(false); };
  }, [claude]);
  useEffect(() => {
    if (!alert) return;
    const t = setTimeout(() => setAlert(undefined), 20_000);
    return () => clearTimeout(t);
  }, [alert]);
  async function hostAction(fn: () => Promise<unknown>) {
    setBusy(true);
    try { await fn(); } catch { setNote("הפעולה נכשלה. נסו שוב."); }
    setBusy(false);
  }

  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight }); if (open) setRead(chat.length); }, [chat, open]);
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(""), 6000);
    return () => clearTimeout(t);
  }, [note]);

  async function toggleMic() {
    const l = now.current;
    try {
      const audio = l.audio ?? (await capture("audio", choices.audioDeviceId));
      audio.enabled = !l.mic;
      apply({ ...now.current, audio, mic: !l.mic });
    } catch { setNote("אין גישה למיקרופון. בדקו את הרשאות הדפדפן."); }
  }
  async function toggleCam() {
    if (sharing) return stopShare();
    try {
      if (now.current.cam) {
        camera.current?.stop();
        camera.current = null;
        apply({ ...now.current, video: null, cam: false });
      } else {
        camera.current = await capture("video", choices.videoDeviceId);
        apply({ ...now.current, video: camera.current, cam: true });
      }
    } catch { setNote("אין גישה למצלמה. בדקו את הרשאות הדפדפן."); }
  }
  function stopShare() {
    if (now.current.video !== camera.current) now.current.video?.stop();
    setSharing(false);
    apply({ ...now.current, video: camera.current, cam: !!camera.current });
  }
  async function toggleShare() {
    if (sharing) return stopShare();
    try {
      const [screen] = (await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 15 } })).getVideoTracks();
      screen.onended = stopShare;
      setSharing(true);
      apply({ ...now.current, video: screen, cam: true });
    } catch { /* the person closed the picker */ }
  }
  /** Without Claude there is no summary to show. */
  function finished() {
    if (ai) return location.assign(`/m/${id}/summary`);
    leave();
    setLeft("ended");
  }
  function leave() {
    speech.current?.stop();
    mesh.current?.bye();
    mesh.current?.stop();
    for (const t of [now.current.audio, now.current.video, camera.current]) t?.stop();
    void api.leave(id, seat).catch(() => {});
    setLeft("left");
  }
  function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const text = String(new FormData(e.currentTarget).get("text")).trim();
    if (!text) return;
    mesh.current?.say(text);
    obey(text);
    void asker.current?.hear(text, true);
    setChat((c) => [...c, { name: choices.username, text }]);
    e.currentTarget.reset();
  }

  if (left) {
    return (
      <main className="page narrow stack">
        <h1>{left === "ended" ? "השיחה הסתיימה" : left === "left" ? "יצאת מהשיחה" : "החיבור לשיחה נותק"}</h1>
        {left !== "ended" && <button className="primary" onClick={() => location.reload()}>חזרה לשיחה</button>}
        {claude && <a href={`/m/${id}/summary`}>לדף הסיכום</a>}
        <a href="/">פתיחת שיחה חדשה עם קישור חדש</a>
      </main>
    );
  }
  const unread = chat.length - read;
  return (
    <div className="call" data-lk-theme="default">
      <header className="bar">
        <strong className="title">{title}</strong>
        <span className="muted">{people.length + 1 + (claude ? 1 : 0)} בשיחה</span>
        {offline && <span className="error">מתחבר מחדש…</span>}
        <button onClick={async () => (await copyInvite(id)) && setNote("הקישור הועתק. שלחו אותו למי שתרצו לצרף.")}>העתקת קישור</button>
      </header>
      <div className="middle">
        <section className="stage">
          <div className="tiles" data-count={people.length + 1 + (claude ? 1 : 0)}>
            <Tile stream={mine} name={choices.username} me mic={local.mic} cam={local.cam} contain={sharing} />
            {people.map((p) => (
              <Tile key={p.pid} stream={p.stream} name={p.name} mic={p.mic} cam={p.cam} contain
                note={p.state === "connecting" ? "מתחבר…" : p.state === "failed" ? "החיבור לא הצליח. נסו רשת אחרת, למשל נתונים סלולריים" : undefined} />
            ))}
            {claude && <ClaudeTile alert={alert} status={status || (hearing && !alert ? "שומע אתכם…" : "")} trouble={trouble} onQuiet={hush} />}
          </div>
          {people.length === 0 && <div className="note" role="status">אתם לבד כאן. העתיקו את הקישור ושלחו אותו.</div>}
          {note && <div className="note" role="status">{note}</div>}
        </section>
        {panel === "transcript" && <TranscriptPanel entries={entries} active={claude} />}
        {open && (
          <aside className="panel" aria-label="צ׳אט">
            <h2>צ׳אט</h2>
            <div className="list" ref={list}>
              {chat.length === 0 && <p className="muted">עוד אין הודעות. ההודעות נמחקות בסוף השיחה.</p>}
              {chat.map((c, i) => <p key={i} dir="auto"><b>{c.name}</b> {c.text}</p>)}
            </div>
            <form onSubmit={send} className="row"><input name="text" aria-label="הודעה" autoComplete="off" maxLength={2000} /><button className="primary">שליחה</button></form>
          </aside>
        )}
      </div>
      <footer className="controls">
        <button className={local.mic ? "" : "off"} aria-pressed={local.mic} onClick={toggleMic}>{local.mic ? "השתקה" : "הפעלת מיקרופון"}</button>
        <button className={local.cam ? "" : "off"} aria-pressed={local.cam && !sharing} onClick={toggleCam}>{local.cam && !sharing ? "כיבוי מצלמה" : "הפעלת מצלמה"}</button>
        {"getDisplayMedia" in (navigator.mediaDevices ?? {}) && <button aria-pressed={sharing} onClick={toggleShare}>{sharing ? "עצירת שיתוף" : "שיתוף מסך"}</button>}
        <button aria-pressed={open} onClick={() => toggle("chat")}>צ׳אט{!open && unread > 0 && ` (${unread})`}</button>
        {claude && <button aria-pressed={panel === "transcript"} onClick={() => toggle("transcript")}>תמלול</button>}
        {isHost && ai && (
          <button className="accent" disabled={busy} onClick={() => hostAction(async () => setClaude((await api.claude(id, !claude)).claude))}>
            {claude ? "הוצאת Claude" : "צירוף Claude"}
          </button>
        )}
        <button className={isHost ? "" : "danger"} onClick={leave}>יציאה</button>
        {isHost && (
          <button className="danger" disabled={busy} onClick={() => confirm("לסיים את השיחה לכולם?") && hostAction(async () => {
            await api.end(id);
            speech.current?.stop();
            setTimeout(finished, 1500);
          })}>סיום לכולם</button>
        )}
      </footer>
    </div>
  );
}
