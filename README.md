# Claude Meet

שיחות וידאו פרטיות דרך קישור. Claude יכול להצטרף: הוא מתמלל, מסכם בסוף, ומתקן בכתב רק כשנאמרה טעות עובדתית ברורה.

## שני מצבים

- **בלי מפתחות (ברירת המחדל):** לוחצים "פתיחת שיחה", מעתיקים קישור ושולחים. הדפדפנים מתחברים ישירות זה לזה. עד 6 אנשים, ועדיף עד 4. ברשתות חסומות (למשל בחלק ממקומות העבודה) החיבור עלול להיכשל. כל מי שמגיע לאתר יכול לפתוח שיחה. מי שפתח את השיחה יכול לצרף את Claude בלי מפתח: Claude פועל דרך Netlify ומשתמש בקרדיטים של החשבון שם, והתמלול נעשה במחשב בעזרת הדפדפן (שעשוי לשלוח את הקול לשירות הזיהוי של היצרן), ובטלפון בעזרת Gemini של Google דרך Netlify, כי בטלפון הדפדפן לא יכול לתמלל בזמן שיחה. כדי לשמור על הקרדיטים יש מגבלה יומית לכל האתר: 40 בדיקות, 10 סיכומים, 60 תשובות ו-60 דקות תמלול בטלפונים. שיחה שקלוד כבר משתתף בה לא נקטעת באמצע: היא יכולה להגיע עד פי 3 מהמגבלה. משנים אותה עם `DAILY_CHECKS`, `DAILY_SUMMARIES`, `DAILY_ANSWERS` ו-`DAILY_SPEECH_MINUTES`.
- **שאלה לקלוד:** אומרים "קלוד" ושואלים, או כותבים את זה בצ'אט. התשובה מופיעה במלבן שלו אצל כולם, ונשמעת בקול גברי בעברית, בכל מכשיר ובלי מפתחות. הוא מדבר רק כשאומרים "קלוד". "לא", "ביי", "עצור" או "שקט" (או הכפתור "שקט, קלוד") משתיקים אותו עד שקוראים לו שוב. תיקוני טעויות מופיעים רק בכתב.
- **הקול של קלוד** מיוצר בפונקציה של האתר עצמו (`netlify/lib/voice.ts`). בזמן הבנייה `scripts/voice.mjs` מוריד את המודלים (להרצה מקומית מריצים אותו פעם אחת), ובאתר הם נשמרים ב-Netlify Blobs: [renikud](https://huggingface.co/renikud/renikud) (CC BY 4.0) והקול "michael" של [Phonikud](https://huggingface.co/Phonikud/phonikud-tts-checkpoints), **לשימוש לא מסחרי בלבד**.
- **לספר לקלוד על השיחה:** בתחילת השיחה אומרים, למשל, "קלוד, השיחה היא על המשחק שלנו, ההשקה במרץ והתקציב 50 אלף שקל". הוא זוכר את זה עד הסוף ומתקן מי שאומר אחרת.
- **זיכרון בין שיחות:** קלוד מכיר את 5 השיחות האחרונות שנפתחו מאותו דפדפן (סיכום, או סוף התמלול אם השיחה לא הסתיימה). אפשר לכבות בסימון בדף הפתיחה. כל מי שבשיחה יכול לשאול אותו עליהן. ב-API שולחים `previous: [{id, key}]`, כש-`key` הוא ה-`hostKey` של השיחה ההיא.
- **עם LiveKit:** שיחות גדולות, סיסמת מארח ו-Claude. האתר עובר למצב הזה לבד ברגע שמוגדר `LIVEKIT_URL` ומפרסמים מחדש.

## פרסום ב-Vercel

`vercel.json` ו-`scripts/vercel.mjs` בונים שם את השיחות הישירות: וידאו, קול, צ'אט ושיתוף מסך. Claude מצטרף רק אחרי שמוסיפים מפתח (שלב 4). בלי מפתח השיחות עובדות, והכפתורים שלו מוסתרים.

1. ב-[vercel.com/new](https://vercel.com/new) בוחרים את המאגר ולוחצים Deploy, בלי לשנות הגדרות.
2. בפרויקט, תחת Storage, מוסיפים Upstash for Redis בתוכנית החינמית (אזור Frankfurt) ומחברים לפרויקט.
3. תחת Deployments לוחצים Redeploy.
4. כדי ש-Claude ישתתף: תחת Settings, Environment Variables מוסיפים `ANTHROPIC_API_KEY` מ-[Claude Console](https://platform.claude.com) (בתשלום לפי שימוש), ואז שוב Redeploy. כדי שישמע גם מי שנכנס מטלפון מוסיפים גם `GEMINI_API_KEY` מ-[Google AI Studio](https://aistudio.google.com/apikey). מפתחות שמים רק שם, אף פעם לא במאגר.

התוכנית החינמית של Upstash כוללת 500 אלף פקודות בחודש. שיחה משתמשת בכ-3,300 לשעה לכל משתתף. הנתונים נמחקים חצי שנה אחרי השינוי האחרון.

## חיבור LiveKit ו-Claude

1. פתחו חשבונות ב-[LiveKit Cloud](https://cloud.livekit.io) (וידאו), [ElevenLabs](https://elevenlabs.io) (תמלול), [Claude Console](https://platform.claude.com) (סיכום ותיקונים) ו-[Netlify](https://app.netlify.com) (האתר).
2. ב-Netlify, תחת Environment variables, הגדירו:

| משתנה | מה זה |
|---|---|
| `HOST_PASSWORD` | סיסמה ארוכה לפתיחת שיחות |
| `API_KEY` | מפתח ארוך ואקראי ל-API (`openssl rand -hex 32`) |
| `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | מהגדרות הפרויקט ב-LiveKit |
| `ELEVENLABS_API_KEY` | מ-ElevenLabs |
| `ANTHROPIC_API_KEY` | מ-Claude Console |
| `STT_MODEL`, `CHECK_INTERVAL_SECONDS` | לא חובה. ברירת מחדל: `scribe_v2_realtime`, `20` |

3. פרסמו: `npx netlify-cli deploy --build --prod`. אחרי שינוי משתנים צריך לפרסם שוב.
4. ב-LiveKit, תחת Webhooks, הוסיפו `https://<האתר>/api/livekit-webhook`. כך הסיכום נכתב גם אם כולם יצאו בלי ללחוץ "סיום לכולם" (כ-10 דקות אחרי שהאחרון יצא).

## API

יצירת שיחה, צירוף Claude וסיום דורשים `Authorization: Bearer <API_KEY>`.

| בקשה | פעולה |
|---|---|
| `POST /api/meetings` `{"title","language":"he\|en\|auto","claude":true}` | יוצר שיחה. מחזיר `id`, `link`, `hostKey` |
| `POST /api/meetings/:id/claude` `{"active":true}` | מצרף או מוציא את Claude |
| `POST /api/meetings/:id/end` | מסיים לכולם ומתחיל סיכום |
| `GET /api/meetings/:id` | פרטים ומצב: `open`, `summarizing`, `done`, `failed` |
| `GET /api/meetings/:id/result` | סיכום, תיקונים ותמלול |

```bash
curl -X POST https://<האתר>/api/meetings -H "Authorization: Bearer $API_KEY" \
  -H 'content-type: application/json' -d '{"title":"פגישת צוות","claude":true}'
```

## חשוב לדעת

- **הקישור הוא המפתח.** מי שמחזיק בו יכול להיכנס לשיחה וגם לקרוא את הסיכום והתמלול אחריה.
- כשיש Claude בשיחה, הדיבור נשלח לתמלול (ElevenLabs בשיחות LiveKit; Google בשיחות ישירות) והטקסט ל-Anthropic. התמלול והסיכום נשמרים ב-Netlify Blobs עד שמוחקים אותם משם. הווידאו והאודיו לא מוקלטים.
- Claude יכול לטעות או לפספס טעות, והתמלול יכול לשמוע מילים לא נכון.
- רק מי שמדבר מחזיק חיבור תמלול פתוח. מספר החיבורים במקביל תלוי בתוכנית ב-ElevenLabs.

## פיתוח

`npm run dev` (עם `.env` לפי `.env.example`), `npm test`, ובדיקה מלאה: `LIVEKIT_BIN=<livekit-server> node tests/e2e.mjs`. שיחה ישירה: `node tests/direct-e2e.mjs`. דיבור מטלפון: `node tests/voice-e2e.mjs`. הגרסה של Vercel (דורש redis-server): `node scripts/vercel.mjs && node tests/vercel-e2e.mjs`.
התכנון: [docs/design.md](docs/design.md).
