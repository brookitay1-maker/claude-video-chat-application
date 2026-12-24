import { PreJoin, type LocalUserChoices } from "@livekit/components-react";
import { lazy, Suspense, useEffect, useState } from "react";
import { api, ApiError, copyInvite, hostKey, type Info, type Joined, type Seat } from "./api.ts";

const Call = lazy(() => import("./Call.tsx"));
const DirectCall = lazy(() => import("./Direct.tsx"));

export function MeetingPage({ id }: { id: string }) {
  const [info, setInfo] = useState<Info>();
  const [ai, setAi] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [joined, setJoined] = useState<{ call: Joined; choices: LocalUserChoices }>();
  const [seat, setSeat] = useState<{ seat: Seat; choices: LocalUserChoices }>();

  useEffect(() => {
    api.mode().then((r) => setAi(r.ai)).catch(() => {});
    api.info(id).then((m) => {
      document.title = m.title;
      if (m.status === "open") setInfo(m);
      else location.replace(`/m/${id}/summary`);
    }).catch((e) => setError(e instanceof ApiError && e.status === 404 ? "הקישור לא תקין. בקשו מהמארח קישור חדש." : "אין חיבור לשרת. רעננו את הדף."));
  }, [id]);

  async function join(choices: LocalUserChoices) {
    choices = { ...choices, username: choices.username.trim() };
    if (!choices.username) {
      setError("כתבו את השם שלכם כדי להיכנס.");
      document.getElementById("username")?.focus();
      return;
    }
    setError("");
    try {
      if (info?.mode === "direct") setSeat({ seat: await api.enter(id, choices.username), choices });
      else setJoined({ call: await api.join(id, choices.username), choices });
    } catch (e) {
      if (e instanceof ApiError && e.status === 410) location.replace(`/m/${id}/summary`);
      else if (e instanceof ApiError && e.status === 409) setError("השיחה מלאה. אפשר לנסות שוב כשמישהו יוצא.");
      else setError("לא הצלחנו להצטרף. נסו שוב.");
    }
  }

  if (seat && info) {
    return <Suspense fallback={<main className="page">מתחבר…</main>}><DirectCall id={id} title={info.title} claude={info.claude} ai={ai} {...seat} /></Suspense>;
  }
  if (joined) {
    return <Suspense fallback={<main className="page">מתחבר…</main>}><Call id={id} {...joined} /></Suspense>;
  }
  return (
    <main className="page narrow">
      {info && <>
        <h1>{info.title}</h1>
        <p className="muted">
          {info.mode === "direct" && "שלחו את הקישור למי שתרצו לצרף. עד 6 אנשים בשיחה. "}
          {info.claude ? "Claude נמצא בשיחה: מה שתגידו יתומלל ויסוכם." : ai && "המארח יכול לצרף את Claude, שמתמלל ומסכם. תופיע הודעה כשזה קורה."}
        </p>
        {(hostKey(id) || info.mode === "direct") && (
          <button onClick={() => copyInvite(id).then(setCopied)}>{copied ? "הקישור הועתק" : "העתקת קישור להזמנה"}</button>
        )}
        {error && <p role="alert" className="error">{error}</p>}
        <PreJoin
          data-lk-theme="default"
          persistUserChoices
          joinLabel="כניסה לשיחה" micLabel="מיקרופון" camLabel="מצלמה" userLabel="השם שלך"
          onValidate={() => true} // join() explains what is missing, instead of a locked button
          onSubmit={join}
          onError={() => setError("אין גישה למצלמה או למיקרופון. אפשר לאשר אותם בהגדרות הדפדפן, או להיכנס בלעדיהם.")}
        />
      </>}
      {!info && error && <p role="alert" className="error">{error}</p>}
    </main>
  );
}
