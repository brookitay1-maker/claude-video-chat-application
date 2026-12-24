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
