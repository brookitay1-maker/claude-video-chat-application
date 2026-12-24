import type { LocalUserChoices } from "@livekit/components-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { api, copyInvite, type Seat } from "./api.ts";
import { type Local, Mesh, type Person } from "./mesh.ts";

const AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
const VIDEO = { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24 } };

async function capture(kind: "audio" | "video", deviceId?: string): Promise<MediaStreamTrack> {
  const base = { ...(kind === "audio" ? AUDIO : VIDEO), ...(deviceId && deviceId !== "default" && { deviceId }) };
  const s = await navigator.mediaDevices.getUserMedia({ [kind]: base });
  return s.getTracks()[0];
}

function Tile({ stream, name, me, mic, cam, note, contain }: { stream: MediaStream; name: string; me?: boolean; mic: boolean; cam: boolean; note?: string; contain?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [blocked, setBlocked] = useState(false);
  const play = () => ref.current?.play().then(() => setBlocked(false)).catch((e) => e.name === "NotAllowedError" && setBlocked(true));
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream;
    void play();
  });
  return (
    <div className="tile">
      <video ref={ref} autoPlay playsInline muted={me} className={`${me && !contain ? "mirror" : ""} ${contain ? "contain" : ""}`} hidden={!cam} />
      {!cam && <div className="initial" aria-hidden>{name.slice(0, 1)}</div>}
      <span className="tag">{name}{me && " (אני)"}{!mic && " · מושתק"}</span>
      {note && <span className="wait">{note}</span>}
      {blocked && <button className="wait" onClick={play}>לחצו כדי לשמוע</button>}
    </div>
  );
}

export default function DirectCall({ id, title, seat, choices }: { id: string; title: string; seat: Seat; choices: LocalUserChoices }) {
  const [people, setPeople] = useState<Person[]>([]);
  const [local, setLocal] = useState<Local>({ audio: null, video: null, mic: false, cam: false });
  const [mine] = useState(() => new MediaStream());
  const [sharing, setSharing] = useState(false);
  const [offline, setOffline] = useState(false);
  const [note, setNote] = useState("");
  const [chat, setChat] = useState<{ name: string; text: string }[]>([]);
  const [open, setOpen] = useState(false);
  const [read, setRead] = useState(0);
  const [left, setLeft] = useState<"" | "left" | "lost">("");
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
  }

  useEffect(() => {
    const m = (mesh.current = new Mesh(id, seat, now.current, {
      people: setPeople, offline: setOffline,
      chat: (name, text) => setChat((c) => [...c, { name, text }]),
      lost: () => setLeft("lost"),
    }));
    let gone = false;
    const tracks = [choices.audioEnabled && capture("audio", choices.audioDeviceId), choices.videoEnabled && capture("video", choices.videoDeviceId)];
    Promise.allSettled(tracks).then(([a, v]) => {
      const audio = a.status === "fulfilled" && a.value ? a.value : null;
      const video = v.status === "fulfilled" && v.value ? v.value : null;
      if (gone) { audio?.stop(); video?.stop(); return; }
      if (a.status === "rejected" || v.status === "rejected") setNote("אין גישה למצלמה או למיקרופון. בדקו את הרשאות הדפדפן.");
      camera.current = video;
      apply({ audio, video, mic: !!audio, cam: !!video });
      m.start();
    });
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
  function leave() {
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
    setChat((c) => [...c, { name: choices.username, text }]);
    e.currentTarget.reset();
  }

  if (left) {
    return (
      <main className="page narrow stack">
        <h1>{left === "left" ? "יצאת מהשיחה" : "החיבור לשיחה נותק"}</h1>
        <button className="primary" onClick={() => location.reload()}>חזרה לשיחה</button>
        <a href="/">פתיחת שיחה חדשה עם קישור חדש</a>
      </main>
    );
  }
  const unread = chat.length - read;
  return (
    <div className="call" data-lk-theme="default">
      <header className="bar">
        <strong className="title">{title}</strong>
        <span className="muted">{people.length + 1} בשיחה</span>
        {offline && <span className="error">מתחבר מחדש…</span>}
        <button onClick={async () => (await copyInvite(id)) && setNote("הקישור הועתק. שלחו אותו למי שתרצו לצרף.")}>העתקת קישור</button>
      </header>
      <div className="middle">
        <section className="stage">
          <div className="tiles" data-count={people.length + 1}>
            <Tile stream={mine} name={choices.username} me mic={local.mic} cam={local.cam} contain={sharing} />
            {people.map((p) => (
              <Tile key={p.pid} stream={p.stream} name={p.name} mic={p.mic} cam={p.cam} contain
                note={p.state === "connecting" ? "מתחבר…" : p.state === "failed" ? "החיבור לא הצליח. נסו רשת אחרת, למשל נתונים סלולריים" : undefined} />
            ))}
          </div>
          {people.length === 0 && <div className="note" role="status">אתם לבד כאן. העתיקו את הקישור ושלחו אותו.</div>}
          {note && <div className="note" role="status">{note}</div>}
        </section>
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
        <button aria-pressed={open} onClick={() => setOpen(!open)}>צ׳אט{!open && unread > 0 && ` (${unread})`}</button>
        <button className="danger" onClick={leave}>יציאה</button>
      </footer>
    </div>
  );
}
