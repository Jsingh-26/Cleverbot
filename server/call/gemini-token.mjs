// POST /api/call/token: mints a one-use Gemini Live token for Nora.
// The browser never sees GEMINI_API_KEY; the session setup (model, voice,
// Nora's prompt, tools) is locked inside the token here on the server.
// Body: { handle? } resumes a call after Gemini's ~10-minute connection
// limit (uncapped callers only). Guests get a token that expires when their
// demo time is up, and no resumption.
import { SYSTEM_PROMPT, INSTRUCTIONS, SEARCH_NEWS } from './persona.mjs';
import { admitCall, issueTicket, json } from './guard.mjs';
import { checkRateLimit, rateLimitResponse } from '../lib/rate-limit.mjs';

const API = 'https://generativelanguage.googleapis.com/v1beta/auth_tokens';
const MODEL = () => process.env.GEMINI_LIVE_MODEL || 'gemini-4-live';
const VOICE = () => process.env.NORA_VOICE || 'Aoede';
const LANGUAGE = () => process.env.NORA_LANGUAGE || 'en-IN';

const LIVE_NOTES = `This is a live voice conversation: the page shows your face and the person hears your voice.
search_news runs in the background; if you use it, a short "one sec" is enough, and don't go silent for long.
Call end_call only after you've said goodbye.`;

const TOOLS = [{
  functionDeclarations: [
    {
      name: SEARCH_NEWS.name,
      description: SEARCH_NEWS.description,
      parameters: {
        type: 'OBJECT',
        properties: { query: { type: 'STRING', description: SEARCH_NEWS.parameters.properties.query.description } },
        required: ['query'],
      },
      behavior: 'NON_BLOCKING',
    },
    { name: 'end_call', description: 'Ends the conversation. Use only after saying goodbye.' },
  ],
}];

const setup = (handle, resumable) => ({
  model: `models/${MODEL()}`,
  generationConfig: {
    responseModalities: ['AUDIO'],
    speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: VOICE() } }, languageCode: LANGUAGE() },
  },
  systemInstruction: { parts: [{ text: `${SYSTEM_PROMPT}\n\n${INSTRUCTIONS}\n\n${LIVE_NOTES}` }] },
  tools: TOOLS,
  inputAudioTranscription: {},
  outputAudioTranscription: {},
  ...(resumable ? { sessionResumption: handle ? { handle } : {} } : {}),
  contextWindowCompression: { slidingWindow: {} },
});

export default async function handler(request) {
  if (request.method !== 'POST') return json(405, { error: 'POST only' });
  const limit = checkRateLimit(request, { bucket: 'call-token', max: 6, windowMs: 60_000 });
  if (!limit.ok) return rateLimitResponse(limit.retryAfter, 'Too many call attempts. Please wait a moment and try again.');
  const key = process.env.GEMINI_API_KEY;
  if (!key) return json(503, { error: 'Calls are not set up.' });

  let body = {};
  try { body = await request.json(); } catch {}
  const raw = String(body?.handle ?? '');
  const handle = /^[A-Za-z0-9_\-./+=:]{8,600}$/.test(raw) ? raw : null;

  const admit = await admitCall(request, { resuming: Boolean(handle) });
  if (!admit.ok) return json(admit.status, { error: admit.error });

  const now = Date.now();
  const lifeMs = admit.uncapped ? 30 * 60e3 : admit.seconds * 1000;
  const r = await fetch(API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      uses: 1,
      expireTime: new Date(now + lifeMs).toISOString(),
      newSessionExpireTime: new Date(now + 60e3).toISOString(),
      bidiGenerateContentSetup: setup(handle, admit.uncapped),
    }),
    signal: AbortSignal.timeout(8000),
  }).catch((e) => ({ ok: false, status: 0, text: async () => String(e) }));

  if (!r.ok) {
    console.error(`Gemini token ${r.status}: ${(await r.text()).slice(0, 500)}`);
    return json(r.status === 429 ? 429 : 502, { error: 'Nora is busy right now. Try again in a minute.' });
  }
  const { name } = await r.json();
  return json(200, {
    token: name,
    model: MODEL(),
    resumed: Boolean(handle),
    limitSeconds: admit.uncapped ? null : admit.seconds,
    ticket: issueTicket(),
  });
}
