// GET /api/call/config: whether calls are available, which engine runs,
// guest demo time limit, and whether the caller holds the owner ACCESS_CODE.
import { GUEST_CALL_SECONDS, json } from './guard.mjs';
import { checkRateLimit, hasOwnerBypass, rateLimitResponse } from '../lib/rate-limit.mjs';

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
  const uncapped = hasOwnerBypass(request);
  return json(200, { engine, engines, guestSeconds: GUEST_CALL_SECONDS(), uncapped });
}
