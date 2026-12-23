// GET /api/call/config: whether calls are available and which engine runs.
// No secrets: it only says whether each key is set. ENGINE=nuance prefers
// Nuance Live once NUANCE_API_KEY exists; otherwise Gemini Live.
import { GUEST_CALL_SECONDS, json } from './guard.mjs';
import { checkRateLimit, rateLimitResponse } from '../lib/rate-limit.mjs';

export default function handler(request) {
  if (request.method !== 'GET') return json(405, { error: 'GET only' });
  const limit = checkRateLimit(request, { bucket: 'call-config', max: 60, windowMs: 60_000 });
  if (!limit.ok) return rateLimitResponse(limit.retryAfter);

  const engines = {
    gemini: Boolean(process.env.GEMINI_API_KEY),
    nuance: Boolean(process.env.NUANCE_API_KEY),
  };
  const preferred = process.env.ENGINE === 'nuance' ? 'nuance' : 'gemini';
  const fallback = preferred === 'nuance' ? 'gemini' : 'nuance';
  const engine = engines[preferred] ? preferred : engines[fallback] ? fallback : null;
  return json(200, { engine, engines, guestSeconds: GUEST_CALL_SECONDS() });
}
