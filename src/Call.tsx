import {
  CarouselLayout, FocusLayout, FocusLayoutContainer, GridLayout, isTrackReference, LiveKitRoom, type LocalUserChoices, MediaDeviceMenu,
  ParticipantTile, RoomAudioRenderer, StartAudio, TrackToggle, useChat, useConnectionState, useDataChannel, useParticipants,
  useRoomContext, useRoomInfo, useTracks,
} from "@livekit/components-react";
import { ConnectionState, DisconnectReason, type RoomOptions, RoomEvent, Track } from "livekit-client";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type Correction, hostKey, type Joined } from "./api.ts";
import { Transcriber } from "./transcriber.ts";

/** From this size on, people enter muted: one open microphone can spoil the sound for everyone. */
const BIG_CALL = 10;

interface Entry { id: string; name: string; text: string; correction?: boolean }

export default function Call({ id, call, choices }: { id: string; call: Joined; choices: LocalUserChoices }) {
  const [left, setLeft] = useState<"" | "left" | "failed">("");
  const options = useMemo<RoomOptions>(() => ({
    // Each viewer downloads only what is on their screen, at the size it is shown.
    adaptiveStream: true,
    dynacast: true,
    publishDefaults: { simulcast: true, red: true, dtx: true },
    audioCaptureDefaults: { deviceId: choices.audioDeviceId, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    videoCaptureDefaults: { deviceId: choices.videoDeviceId },
  }), [choices]);
  const big = call.participants >= BIG_CALL;

  if (left) {
    return (
      <main className="page narrow stack">
        <h1>{left === "left" ? "יצאת מהשיחה" : "החיבור לשיחה נותק"}</h1>
        <button className="primary" onClick={() => location.reload()}>חזרה לשיחה</button>
        <a href={`/m/${id}/summary`}>לדף הסיכום</a>
      </main>
    );
  }
  return (
    <LiveKitRoom
      data-lk-theme="default" className="call" token={call.token} serverUrl={call.url} options={options}
      audio={choices.audioEnabled && !big} video={choices.videoEnabled}
      onDisconnected={(reason) => {
        if (reason === DisconnectReason.ROOM_DELETED) setTimeout(() => location.assign(`/m/${id}/summary`), 3500);
        else setLeft(reason === DisconnectReason.CLIENT_INITIATED ? "left" : "failed");
      }}
    >
      <Stage id={id} call={call} enteredMuted={big && choices.audioEnabled} />
      <RoomAudioRenderer />
      <StartAudio label="לחצו כדי לשמוע את השיחה" />
    </LiveKitRoom>
  );
}

function useClaude(id: string, call: Joined) {
  const room = useRoomContext();
  const { metadata } = useRoomInfo();
  const active = useMemo(() => {
    try { return metadata ? !!JSON.parse(metadata).claude : call.claude; } catch { return call.claude; }
  }, [metadata, call.claude]);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [alert, setAlert] = useState<Correction>();
  const [trouble, setTrouble] = useState(false);
  const add = useCallback((e: Entry) => setEntries((all) => (all.some((x) => x.id === e.id) ? all : [...all, e])), []);

  useEffect(() => {
    if (!active) return;
    api.result(id).then((r) => {
      const fixes = r.corrections.map((c) => ({ t: c.t, id: `c-${c.id}`, name: "Claude", text: c.correction, correction: true }));
      const old = [...r.transcript, ...fixes].sort((a, b) => a.t - b.t);
      setEntries((now) => [...old, ...now.filter((n) => !old.some((o) => o.id === n.id))]);
    }).catch(() => {});
  }, [id, active]);

  const { send } = useDataChannel("line", (m) => {
    try {
      const { id, text } = JSON.parse(new TextDecoder().decode(m.payload));
      if (m.from) add({ id: String(id), name: m.from.name || "אורח", text: String(text) });
    } catch { /* ignore malformed messages */ }
  });
  useDataChannel("correction", (m) => {
    if (m.from) return; // only the server speaks for Claude, never another participant
    const c = JSON.parse(new TextDecoder().decode(m.payload)) as Correction;
    add({ id: `c-${c.id}`, name: "Claude", text: c.correction, correction: true });
    setAlert(c);
  });
  useEffect(() => {
    if (!alert) return;
    const t = setTimeout(() => setAlert(undefined), 15_000);
    return () => clearTimeout(t);
  }, [alert]);

  const sendRef = useRef(send);
  sendRef.current = send;
  useEffect(() => {
    if (!active) return;
    const tr = new Transcriber({
      meetingId: id, token: call.token, language: call.language, onTrouble: setTrouble,
      onLine(line) {
        add({ ...line, name: room.localParticipant.name || "אני" });
        void sendRef.current(new TextEncoder().encode(JSON.stringify(line)), { reliable: true }).catch(() => {});
      },
    });
    const follow = () => {
      const mic = room.localParticipant.getTrackPublication(Track.Source.Microphone)?.track;
      void tr.listen(mic?.mediaStreamTrack).catch((e) => { console.warn(e); setTrouble(true); });
    };
    follow();
    const events = [RoomEvent.LocalTrackPublished, RoomEvent.LocalTrackUnpublished, RoomEvent.ActiveDeviceChanged, RoomEvent.TrackUnmuted, RoomEvent.Reconnected] as const;
    for (const e of events) room.on(e, follow);
    return () => {
      for (const e of events) room.off(e, follow);
      setTrouble(false);
      void tr.stop();
    };
  }, [active, id, call, room, add]);

  return { active, entries, alert, dismiss: () => setAlert(undefined), trouble };
}

function Stage({ id, call, enteredMuted }: { id: string; call: Joined; enteredMuted: boolean }) {
  const isHost = !!hostKey(id);
  const connection = useConnectionState();
  const claude = useClaude(id, call);
  const people = useParticipants();
  const chat = useChat();
  const [panel, setPanel] = useState<"" | "chat" | "transcript">("");
  const [read, setRead] = useState(0);
  const [note, setNote] = useState(enteredMuted ? "השיחה גדולה, אז נכנסת במיקרופון מושתק." : "");
  const [busy, setBusy] = useState(false);
  const room = useRoomContext();
  const unread = panel === "chat" ? 0 : chat.chatMessages.length - read;

  const toggle = (p: "chat" | "transcript") => { setRead(chat.chatMessages.length); setPanel(panel === p ? "" : p); };
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(""), 6000);
    return () => clearTimeout(t);
  }, [note]);

  async function hostAction(fn: () => Promise<unknown>) {
    setBusy(true);
    try { await fn(); } catch { setNote("הפעולה נכשלה. נסו שוב."); }
    setBusy(false);
  }
  async function copyLink() {
    const link = `${location.origin}/m/${id}`;
    try { await navigator.clipboard.writeText(link); setNote("הקישור הועתק."); } catch { prompt("העתיקו את הקישור:", link); }
  }

  return (
    <>
      <header className="bar">
        <strong className="title">{call.title}</strong>
        <span className="muted">{people.length + (claude.active ? 1 : 0)} בשיחה</span>
        {connection === ConnectionState.Reconnecting && <span className="error">מתחבר מחדש…</span>}
        <button onClick={copyLink}>העתקת קישור</button>
      </header>

      <div className="middle">
        <section className="stage">
          <Tiles />
          {claude.active && (
            <div className="claude" role="status">
              <span className="dot" aria-hidden />
              {claude.trouble ? "Claude בשיחה, אבל התמלול שלך לא עובד כרגע" : "Claude בשיחה. הדברים מתומללים"}
            </div>
          )}
          {claude.alert && (
            <div className="fix" role="alert">
              <p className="muted">{claude.alert.speaker}: ״{claude.alert.quote}״</p>
              <p><strong>Claude:</strong> {claude.alert.correction}</p>
              <button onClick={claude.dismiss}>הבנתי</button>
            </div>
          )}
          {note && <div className="note" role="status">{note}</div>}
        </section>
        {panel === "chat" && <Chat chat={chat} />}
        {panel === "transcript" && <TranscriptPanel entries={claude.entries} active={claude.active} />}
      </div>

      <footer className="controls">
        <div className="pair">
          <TrackToggle source={Track.Source.Microphone}>מיקרופון</TrackToggle>
          <MediaDeviceMenu kind="audioinput" aria-label="בחירת מיקרופון" />
        </div>
        <div className="pair">
          <TrackToggle source={Track.Source.Camera}>מצלמה</TrackToggle>
          <MediaDeviceMenu kind="videoinput" aria-label="בחירת מצלמה" />
        </div>
        {"getDisplayMedia" in (navigator.mediaDevices ?? {}) && (
          <TrackToggle source={Track.Source.ScreenShare} captureOptions={{ audio: true, selfBrowserSurface: "exclude" }}>שיתוף מסך</TrackToggle>
        )}
        <button className="lk-button" aria-pressed={panel === "chat"} onClick={() => toggle("chat")}>צ׳אט{unread > 0 && ` (${unread})`}</button>
        {claude.active && <button className="lk-button" aria-pressed={panel === "transcript"} onClick={() => toggle("transcript")}>תמלול</button>}
        {isHost && (
          <button className="lk-button accent" disabled={busy} onClick={() => hostAction(() => api.claude(id, !claude.active))}>
            {claude.active ? "הוצאת Claude" : "צירוף Claude"}
          </button>
        )}
        <button className="lk-button" onClick={() => room.disconnect()}>יציאה</button>
        {isHost && (
          <button className="lk-button danger" disabled={busy} onClick={() => confirm("לסיים את השיחה לכולם?") && hostAction(() => api.end(id))}>
            סיום לכולם
          </button>
        )}
      </footer>
    </>
  );
}

function Tiles() {
  const tracks = useTracks(
    [{ source: Track.Source.Camera, withPlaceholder: true }, { source: Track.Source.ScreenShare, withPlaceholder: false }],
    { onlySubscribed: false },
  );
  const screen = tracks.find((t) => isTrackReference(t) && t.source === Track.Source.ScreenShare);
  if (!screen) return <GridLayout tracks={tracks}><ParticipantTile /></GridLayout>;
  return (
    <FocusLayoutContainer>
      <CarouselLayout tracks={tracks.filter((t) => t !== screen)}><ParticipantTile /></CarouselLayout>
      <FocusLayout trackRef={screen} />
    </FocusLayoutContainer>
  );
}

function useStickToEnd(count: number) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.scrollTo({ top: ref.current.scrollHeight }); }, [count]);
  return ref;
}

function Chat({ chat }: { chat: ReturnType<typeof useChat> }) {
  const list = useStickToEnd(chat.chatMessages.length);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const text = String(new FormData(form).get("text")).trim();
    if (text) void chat.send(text).then(() => form.reset());
  }
  return (
    <aside className="panel" aria-label="צ׳אט">
      <h2>צ׳אט</h2>
      <div className="list" ref={list}>
        {chat.chatMessages.length === 0 && <p className="muted">עוד אין הודעות. ההודעות נמחקות בסוף השיחה.</p>}
        {chat.chatMessages.map((m, i) => <p key={m.id ?? i} dir="auto"><b>{m.from?.name || "אורח"}</b> {m.message}</p>)}
      </div>
      <form onSubmit={submit} className="row"><input name="text" aria-label="הודעה" autoComplete="off" maxLength={2000} /><button className="primary" disabled={chat.isSending}>שליחה</button></form>
    </aside>
  );
}

function TranscriptPanel({ entries, active }: { entries: Entry[]; active: boolean }) {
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
