// Who may start a call, and how long it may run.
//
// Calls use the owner's free Gemini (or Nuance) allowance, so:
//   - Uncapped: the owner's ACCESS_CODE in `x-access-code`, or a signed-in
//     Cleverbot user whose email is in NORA_UNCAPPED_EMAILS. Anonymous and
//     ordinary password accounts are guests: anyone can create those.
//   - Guests: GUEST_CALL_SECONDS per call (default 180), no resuming,
//     GUEST_CALLS_PER_DAY across all guests (default 20) and
//     GUEST_CALLS_PER_IP (default 3) per day. Counted in Vercel Blob, one small
//     blob per call under calls/<UTC date>/, so concurrent calls never race
//     on a shared counter. If the store can't be read, guests are refused.
//   - Every started call gets a signed ticket; /api/call/search needs one, so
//     the search route isn't an open proxy.
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { list, put } from '@vercel/blob';

const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
export const GUEST_CALL_SECONDS = () => num(process.env.GUEST_CALL_SECONDS, 180);
const PER_DAY = () => num(process.env.GUEST_CALLS_PER_DAY, 20);
const PER_IP = () => num(process.env.GUEST_CALLS_PER_IP, 3);
const TICKET_TTL_MS = 35 * 60e3;

export function sameText(a, b) {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

const ownerCode = (request) => {
  const code = process.env.ACCESS_CODE;
  return Boolean(code) && sameText(request.headers.get('x-access-code'), code);
};

/** Email of the signed-in Cleverbot user, via the app's own users:viewer query. */
async function signedInEmail(request) {
  const auth = request.headers.get('authorization') ?? '';
  const convex = process.env.VITE_CONVEX_URL;
  if (!/^Bearer [\w.-]{20,4000}$/.test(auth) || !convex) return null;
  try {
    const r = await fetch(`${convex}/api/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: auth },
      body: JSON.stringify({ path: 'users:viewer', args: {}, format: 'json' }),
      signal: AbortSignal.timeout(4000),
    });
    const data = await r.json();
    const user = data?.status === 'success' ? data.value : null;
    return user && !user.isAnonymous && user.email ? String(user.email).toLowerCase() : null;
  } catch {
    return null;
  }
}

async function isUncapped(request) {
  if (ownerCode(request)) return true;
  const allow = (process.env.NORA_UNCAPPED_EMAILS ?? '')
    .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!allow.length) return false;
  const email = await signedInEmail(request);
  return Boolean(email && allow.includes(email));
}

const clientIp = (request) =>
  (request.headers.get('x-forwarded-for') ?? '').split(',')[0].trim()
  || request.headers.get('x-real-ip') || 'unknown';

const ipTag = (ip) =>
  createHash('sha256').update(`${process.env.CALL_TICKET_SECRET ?? ''}|${ip}`).digest('hex').slice(0, 16);

/** Counts today's guest calls and records this one. Returns null if allowed, else a reason. */
async function takeGuestSlot(request) {
  const day = new Date().toISOString().slice(0, 10);
  const prefix = `calls/${day}/`;
  const tag = ipTag(clientIp(request));
  let blobs = [];
  let cursor;
  do {
    const page = await list({ prefix, cursor, limit: 1000 });
    blobs = blobs.concat(page.blobs);
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  if (blobs.length >= PER_DAY()) return 'daily';
  if (blobs.filter((b) => b.pathname.startsWith(`${prefix}${tag}-`)).length >= PER_IP()) return 'ip';
  await put(`${prefix}${tag}-${randomUUID()}.txt`, '1', { access: 'private', addRandomSuffix: false });
  return null;
}

/**
 * Decides whether this request may start (or, uncapped only, resume) a call.
 * Returns { ok: true, uncapped, seconds } or { ok: false, status, error }.
 */
export async function admitCall(request, { resuming = false } = {}) {
  // CALL_LIMITS=off (owner's choice, Dec 2026): everyone calls like the owner,
  // signed in or not; nothing is counted. Unset it to bring the guest caps back.
  if ((process.env.CALL_LIMITS ?? '').trim().toLowerCase() === 'off') return { ok: true, uncapped: true, seconds: null };
  if (await isUncapped(request)) return { ok: true, uncapped: true, seconds: null };
  if (resuming) return { ok: false, status: 403, error: 'Demo calls can’t be resumed.' };
  try {
    const refused = await takeGuestSlot(request);
    if (refused === 'daily') return { ok: false, status: 429, error: 'Today’s demo calls are used up. Try again tomorrow.' };
    if (refused === 'ip') return { ok: false, status: 429, error: 'You’ve had today’s demo calls. Try again tomorrow.' };
  } catch (error) {
    console.error('call quota store:', error?.message ?? error);
    return { ok: false, status: 503, error: 'Calls are unavailable right now.' };
  }
  return { ok: true, uncapped: false, seconds: GUEST_CALL_SECONDS() };
}

// --- call tickets -------------------------------------------------------------
const sign = (payload) =>
  createHmac('sha256', process.env.CALL_TICKET_SECRET ?? '').update(payload).digest('base64url');

export function issueTicket() {
  const payload = String(Date.now() + TICKET_TTL_MS);
  return `${payload}.${sign(payload)}`;
}

export function ticketValid(ticket) {
  if (!process.env.CALL_TICKET_SECRET) return false;
  const [payload, mac] = String(ticket ?? '').split('.');
  if (!/^\d{13}$/.test(payload ?? '') || !mac) return false;
  return sameText(mac, sign(payload)) && Number(payload) > Date.now();
}

export const json = (status, payload, extraHeaders = {}) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extraHeaders },
  });
