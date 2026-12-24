import { type FormEvent, useEffect, useState } from "react";
import { api, ApiError } from "./api.ts";

export function Home() {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"direct" | "livekit">();
  useEffect(() => { api.mode().then((r) => setMode(r.mode)).catch(() => setError("אין חיבור לשרת. רעננו את הדף.")); }, []);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError("");
    try {
      const m = await api.create({ title: String(f.get("title")), ...(mode === "livekit" && { password: String(f.get("password")), language: String(f.get("language")) }) });
      location.assign(`/m/${m.id}`);
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      setError(status === 401 ? "הסיסמה שגויה." : status === 503 ? "האתר באוויר, אבל עוד לא חובר לשירות הווידאו." : status === 429 ? "יותר מדי ניסיונות. חכו דקה ונסו שוב." : "לא הצלחנו לפתוח שיחה. נסו שוב.");
      setBusy(false);
    }
  }

  return (
    <main className="page narrow">
      <h1>שיחה חדשה</h1>
      <p className="muted">פותחים שיחה, שולחים את הקישור, ומי שקיבל אותו נכנס ישר מהדפדפן.</p>
      <form onSubmit={submit} className="stack">
        <label>שם השיחה<input name="title" maxLength={120} placeholder="לדוגמה: פגישת צוות" /></label>
        {mode === "livekit" && <><label>השפה שמדברים בה
          <select name="language" defaultValue="he">
            <option value="he">עברית</option>
            <option value="en">אנגלית</option>
            <option value="auto">כמה שפות</option>
          </select>
        </label>
        <label>סיסמת מארח<input name="password" type="password" required autoComplete="current-password" /></label></>}
        {error && <p role="alert" className="error">{error}</p>}
        <button className="primary" disabled={busy || !mode}>{busy ? "פותח…" : "פתיחת שיחה"}</button>
      </form>
    </main>
  );
}
