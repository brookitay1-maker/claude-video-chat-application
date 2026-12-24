# Claude Meet: design

**Why:** private video calls, joined by link, where Claude listens, summarizes, and speaks up (in writing) only when someone states something wrong.

**Goals:** many participants, clear audio, low lag, Hebrew first, HTTP API, hosted on Netlify.
**Non-goals:** public sign-up, video/audio recording, Claude talking aloud or answering chat questions.

## Approach
| Option | Trade-off |
|---|---|
| **LiveKit SFU + per-speaker transcription in the browser (chosen)** | No always-on server, exact speaker names, runs fully on Netlify Functions. Each speaker uses a transcription session while talking. |
| A server-side bot that joins and mixes all audio | One transcription stream, but needs an always-on server outside Netlify and has to guess who spoke. |
| Peer-to-peer WebRTC | No media provider, but upload cost grows with each participant and breaks down after about 4-5 people. |

## How it works
- The host creates a meeting with a password (or API key). The 128-bit random link is the credential for joining and for reading the result.
- The host invites Claude; every participant sees a notice. Browsers transcribe their own microphone, only while its owner speaks.
- Lines are saved in Netlify Blobs, one blob per participant (single writer, so no lost updates).
- After new lines, one server-side check at a time asks Claude for clear factual errors. No error means no output.
- Ending the call starts a background function that writes the summary.

## Direct mode
Without `LIVEKIT_URL`, calls are peer-to-peer (up to 6 people), so the site works with no accounts at all. Functions and Blobs only pass connection details between browsers; the later arrival always makes the offer. There is no relay server, so strict networks can block a connection. A meeting keeps the mode it was created in.

Claude also works in direct mode without keys: each browser transcribes its own microphone with the Web Speech API, and the functions call Claude through Netlify's AI Gateway. Corrections and call state reach browsers through the same mailbox as connection details, under the sender name `claude`, which only the server can use. Anyone can open a call, so checks and summaries are capped per day for the whole site.

Claude appears as a member of the call, with its own tile. It speaks to correct a mistake or when called by name, by voice or in the chat: the tile shows the words and each browser reads it aloud if it has a voice for the language. Transcript lines that are only the echo of that voice are dropped.

The browser only looks for Claude's name; the server asks Claude whether it was really addressed. A spoken reply within 20 seconds of an answer counts as a follow-up. Answers are stored as transcript lines of the speaker id "claude" and are never fact-checked.

Every check and answer also gets a memory of the meeting: its title, the first 20 lines, and every line that names Claude. So people can tell Claude at the start what the call is about, and later contradictions are noticed however long the call gets.

Memory between calls has no accounts behind it. The browser that opened earlier calls holds their host keys; when it opens a new one it sends them, the server verifies each, and stores the ids of the latest five in the new meeting (never shown publicly). Notes are built from summaries when Claude is asked or checks. A guest's calls are never included, but everyone in the new call can ask about the host's.

Browser speech recognition is used only on computers. On phones it shares the microphone with the call and stays silent without reporting an error, so there (and wherever recognition is missing or fails) the page cuts the microphone into sentences at pauses and the `hear` action has Gemini write them down through Netlify's AI Gateway. The recordings are not stored. A daily limit on seconds covers the whole site.
