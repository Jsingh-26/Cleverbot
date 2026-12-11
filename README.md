# Cleverbot

An AI assistant you can type to or talk to. Chat streams answers from free OpenRouter models; **Talk to Nora** opens a full-screen voice call with a lip-synced 3D face (Gemini Live), who can look up the news while you talk. Keys stay on the server. Vite + React + TypeScript, Vercel functions, Convex for sign-in and chat history.

**Live:** [jaspreet-cleverbot.vercel.app](https://jaspreet-cleverbot.vercel.app) (the Android app still loads cleverbot.netlify.app, kept as thin shims over the same code)

![Cleverbot's empty chat screen: "How can I help?" with suggestion buttons and a message box with attach, web search and dictation controls.](docs/screenshot.png)

## How it works

```
browser ── Convex Auth (password / anonymous) ──▶ Convex (*.convex.cloud / *.convex.site)
browser ──GET  /api/models──────▶ Vercel Function ──▶ OpenRouter /models
browser ──POST /api/chat────────▶ Vercel Function ──Bearer key──▶ OpenRouter
browser ◀────── SSE stream ──────────────────────────────────────
signed-in users also write threads/messages to Convex after each reply

call:  browser ──POST /api/call/token──▶ Vercel Function (caps, one-use Gemini token)
       browser ◀══ voice (WebSocket) ══▶ Gemini Live
       Nora's search_news tool ──POST /api/call/search (signed ticket)──▶ Google News RSS
```

- **Model choice is live.** `/api/models` fetches OpenRouter's current catalog, drops non-chat free models (embeddings, rerankers, classifiers) and ranks the rest for the task (chat, code, writing, vision). There is no hand-kept list.
- **Chat streams through a proxy.** `/api/chat` checks the request, adds the key and streams the reply back as server-sent events.
- **Replies render as Markdown** (marked + highlight.js), sanitized with DOMPurify before they reach the page. HTML files are offered for download only when you explicitly ask for one.
- **Guests can chat; signed-in users keep history.** Sign-in is email + password or anonymous (Convex Auth). Threads and messages are stored in Convex.
- **Talk to Nora.** The phone button next to the message box opens a call: just her face, a mute button and the call button. Gemini Live hears and speaks; [TalkingHead](https://github.com/met4citizen/TalkingHead) draws the face and [HeadAudio](https://github.com/met4citizen/HeadAudio) moves her lips from her voice. She's a companion first; she looks up news only when asked.
- **Android** is the same web app wrapped with Capacitor (`android/`). From the app built in December 2026 on, it loads the Vercel site and can call Nora too (it asks for the microphone the first time); older installs keep loading the Netlify site, chat only.

## Decisions

- **The API key never reaches the browser.** It lives only in the server function. The function accepts only `:free` models and caps message count, message size, total size and image size, so the endpoint can't be used to run paid models or send huge payloads.
- **Web search only when it's needed.** OpenRouter's web plugin costs credits even with a free model, so it is attached only when the latest message asks for a search or needs current facts (news, weather, "today", …), or when you turn it on yourself.
- **No long-lived cloud keys for Android releases.** The release workflow signs in to Google Cloud with Workload Identity Federation, and the signing keystore and `google-services.json` come from GitHub secrets; neither file is committed.

- **Calls are a capped demo for guests.** Anyone can call, but calls spend the owner's free Gemini allowance, so a guest call lasts 3 minutes (the token itself expires then), can't be resumed, and the server allows 20 guest calls a day in total and 3 per visitor (counted in Vercel Blob, one small file per call so concurrent calls can't race). Anonymous sign-in exists, so being signed in doesn't lift the cap: only the owner's code (`/#code=…` once in the browser) or an email listed in `NORA_UNCAPPED_EMAILS` does.
- **Ready for Nuance.** [Nuance Labs](https://www.nuancelabs.ai/) has a far more lifelike video face but doesn't serve India yet. Its engine is already wired in (`src/call/nuanceEngine.ts`, `/api/call/nuance-token`): set `NUANCE_API_KEY` and `ENGINE=nuance` and calls switch over, with the same caps. Untested end to end until a key exists.

## Tests and running locally

```bash
npm install
npm test                     # 63 tests (node:test + tsx), no network or keys needed
```

To run the app you need your own Convex project and OpenRouter key (see Configuration):

```bash
cp .env.example .env.local   # add VITE_CONVEX_URL after convex dev
echo 'OPENROUTER_API_KEY=sk-or-...' > .env

npx convex dev               # terminal 1: auth + database
vercel dev                   # terminal 2: Vite + /api/* (or npm start for Vite only)
```

Production build (a dummy Convex URL is enough to compile):

```bash
VITE_CONVEX_URL=https://placeholder.convex.cloud npm run build
```

## Guest vs signed-in

| | Guest | Signed in (password or anonymous) |
|---|---|---|
| Chat via `/api/chat` (streaming) | Yes | Yes |
| Web search (OpenRouter `web` plugin) | Yes (server-side) | Yes (server-side) |
| Left sidebar history | Prompt to sign in; not saved | Threads + messages in Convex |
| New chat | Clears local session | Clears selection; creates thread on first send |

## Configuration

### 1. Convex project

1. Create a project at [dashboard.convex.dev](https://dashboard.convex.dev)
2. In this repo: `npx convex dev` (links the project, writes `.env.local` with `VITE_CONVEX_URL`, generates `_generated`)
3. Deploy the backend: `npx convex deploy`

### 2. Convex dashboard env vars

| Variable | Where | Notes |
|---|---|---|
| `SITE_URL` | Convex env | Frontend origin, e.g. `https://cleverbot.netlify.app` |
| `JWT_PRIVATE_KEY` | Convex env | From `npx @convex-dev/auth` |
| `JWKS` | Convex env | Generated with the JWT key |

No Google/GitHub OAuth client is required.

### 3. Vercel / Vite env

| Variable | Where | Notes |
|---|---|---|
| `VITE_CONVEX_URL` | Vercel + local `.env.local` | `https://<deployment>.convex.cloud` |
| `OPENROUTER_API_KEY` | Vercel + local `.env` | Server-side only (`sk-or-...`) |
| `GEMINI_API_KEY` | Vercel | Calls with Nora (Gemini Live); no key, no call button |
| `BLOB_READ_WRITE_TOKEN` | Vercel (set by linking a Blob store) | Counts guest calls |
| `CALL_TICKET_SECRET` | Vercel | Signs the tickets that let a call use search |
| `ACCESS_CODE` | Vercel | Owner's code for uncapped calls |
| `NORA_UNCAPPED_EMAILS` | Vercel, optional | Comma-separated signed-in emails with uncapped calls |
| `CALL_LIMITS` | Vercel, optional | `off` = no call limits for anyone, nothing counted (set in production since Dec 2026). Unset to use the guest caps below |
| `GUEST_CALL_SECONDS`, `GUEST_CALLS_PER_DAY`, `GUEST_CALLS_PER_IP` | Vercel, optional | Defaults 180, 20, 3 (production sets 50 a day) |
| `NUANCE_API_KEY`, `ENGINE=nuance` | Vercel, later | Switches calls to Nuance Live |

Do **not** put `OPENROUTER_API_KEY` in Convex or any `VITE_*` client variable. **Never commit real secrets.**

## Deploy

1. `npx convex deploy`
2. Set the Vercel env above
3. Push to `main`: Vercel builds `npm run build` → `dist/` plus `api/*`. Netlify still builds the same commit for the Android app (chat only).

## Android app and release workflow

The web app ships as an installable Android app through **Capacitor**. Releases are built by a manually triggered GitHub Actions workflow (`.github/workflows/firebase-distribute.yml`) that:

1. runs the unit tests and the TypeScript build,
2. signs in to Google Cloud with **Workload Identity Federation** (no long-lived service-account key stored anywhere),
3. restores the signing keystore and `google-services.json` from GitHub secrets,
4. builds and verifies a signed release APK, and
5. distributes it privately to a Firebase App Distribution tester group.

**Status (2 Oct 2026):** the workflow is written but has not run yet. It needs the `android-production` environment, the Workload Identity and Firebase variables, and the signing secrets set on the repo first (see `docs/ANDROID_RELEASE_RECOVERY.md`).

## Project structure

```
index.html                 Vite HTML shell
src/
  main.tsx                 ConvexAuthProvider + app bootstrap
  App.tsx                  Sidebar + chat layout
  components/              Chat UI, auth button, theme toggle
  lib/api.ts               /api/chat SSE client
  lib/config.ts            Endpoints and offline fallback model (no secrets)
  call/                    Talk to Nora: call screen, Gemini and Nuance engines
  css/styles.css
public/                    Nora's avatar, HeadAudio lip-sync model, mic worklet
convex/
  schema.ts                authTables + threads + messages
  auth.ts                  Convex Auth (password + anonymous)
  http.ts                  Auth HTTP routes
  threads.ts / messages.ts Auth-gated queries & mutations
  users.ts                 Current user (viewer)
server/                    OpenRouter proxy and model ranking (key stays here)
server/call/               Call tokens, guest caps, tickets, news search, Nora's persona
api/                       Vercel entry points for server/
netlify/functions/         Thin shims over server/ for the Android app's Netlify site
test/                      node:test (+ tsx for TS libs)
```

## Security

- API keys are server-side only (`server/chat.mjs`, `server/call/`); the Gemini key never reaches the browser, only one-use tokens with the setup locked in
- Free-model allowlist and payload size limits on the chat proxy
- Model output sanitized with DOMPurify before `innerHTML`
- CSP allows Convex (`*.convex.cloud`, `*.convex.site`) for auth/sync and Gemini Live / Nuance for calls; scripts are self-hosted only
- The call search route needs a signed ticket from a started call, so it is not an open proxy

## License

MIT
