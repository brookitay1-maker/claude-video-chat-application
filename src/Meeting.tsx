import { PreJoin, type LocalUserChoices } from "@livekit/components-react";
import { lazy, Suspense, useEffect, useState } from "react";
import { api, ApiError, copyInvite, hostKey, type Info, type Joined } from "./api.ts";

const Call = lazy(() => import("./Call.tsx"));

export function MeetingPage({ id }: { id: string }) {
  const [info, setInfo] = useState<Info>();
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [joined, setJoined] = useState<{ call: Joined; choices: LocalUserChoices }>();

  useEffect(() => {
    api.info(id).then((m) => {
      document.title = m.title;
      if (m.status === "open") setInfo(m);
      else location.replace(`/m/${id}/summary`);
    }).catch((e) => setError(e instanceof ApiError && e.status === 404 ? "הקישור לא תקין. בקשו מהמארח קישור חדש." : "אין חיבור לשרת. רעננו את הדף."));
  }, [id]);

  async function join(choices: LocalUserChoices) {
    setError("");
    try {
      setJoined({ call: await api.join(id, choices.username), choices });
    } catch (e) {
      if (e instanceof ApiError && e.status === 410) location.replace(`/m/${id}/summary`);
      else setError("לא הצלחנו להצטרף. נסו שוב.");
    }
  }

  if (joined) {
    return <Suspense fallback={<main className="page">מתחבר…</main>}><Call id={id} {...joined} /></Suspense>;
  }
  return (
    <main className="page narrow">
      {info && <>
        <h1>{info.title}</h1>
        <p className="muted">
          {info.claude ? "Claude נמצא בשיחה: מה שתגידו יתומלל ויסוכם." : "המארח יכול לצרף את Claude, שמתמלל ומסכם. תופיע הודעה כשזה קורה."}
        </p>
        {hostKey(id) && (
          <button onClick={() => copyInvite(id).then(setCopied)}>{copied ? "הקישור הועתק" : "העתקת קישור להזמנה"}</button>
        )}
        <PreJoin
          data-lk-theme="default"
          persistUserChoices
          joinLabel="כניסה לשיחה" micLabel="מיקרופון" camLabel="מצלמה" userLabel="השם שלך"
          onSubmit={join}
          onError={() => setError("אין גישה למצלמה או למיקרופון. אפשר לאשר אותם בהגדרות הדפדפן, או להיכנס בלעדיהם.")}
        />
      </>}
      {error && <p role="alert" className="error">{error}</p>}
    </main>
  );
}
