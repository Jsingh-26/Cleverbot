// Lightweight in-memory sliding-window per-IP rate limiter (100% free, zero deps).
// Protects OpenRouter & Gemini free-tier quotas from bursts on warm serverless
// instances while allowing the owner's ACCESS_CODE to bypass throttling.
import { timingSafeEqual } from 'node:crypto';

const MAX_KEYS = 2000;
const buckets = new Map();

function sameSecret(a, b) {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

export function hasOwnerBypass(request) {
  const code = process.env.ACCESS_CODE;
  if (!code) return false;
  return sameSecret(request.headers.get('x-access-code'), code);
}

export function getClientIp(request) {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0].trim();
    if (first) return first;
  }
  return request.headers.get('x-real-ip')?.trim() || 'unknown';
}

function pruneOldestIfNeeded() {
  if (buckets.size < MAX_KEYS) return;
  const oldestKey = buckets.keys().next().value;
  if (oldestKey !== undefined) buckets.delete(oldestKey);
}

/**
 * Checks and records a hit in the sliding window for (bucket, clientIp).
 * Returns { ok: true } or { ok: false, retryAfter } (in whole seconds, >= 1).
 */
export function checkRateLimit(request, { bucket, max, windowMs, now = Date.now() }) {
  if (hasOwnerBypass(request)) return { ok: true };
  if (!Number.isFinite(max) || max <= 0 || !Number.isFinite(windowMs) || windowMs <= 0) {
    return { ok: true };
  }

  const key = `${bucket}:${getClientIp(request)}`;
  const cutoff = now - windowMs;
  const existing = buckets.get(key) ?? [];
  const active = existing.filter((ts) => ts > cutoff);

  if (active.length >= max) {
    const oldest = active[0];
    const retryAfter = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    buckets.set(key, active);
    return { ok: false, retryAfter };
  }

  active.push(now);
  if (!buckets.has(key)) pruneOldestIfNeeded();
  buckets.set(key, active);
  return { ok: true };
}

export function rateLimitResponse(retryAfter, message = 'Too many requests. Please wait a moment and try again.') {
  return new Response(JSON.stringify({ error: message }), {
    status: 429,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Retry-After': String(Math.max(1, Math.ceil(retryAfter))),
    },
  });
}

/** Clears all rate-limit buckets (for unit tests). */
export function resetRateLimits() {
  buckets.clear();
}
