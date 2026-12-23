// POST /api/call/nuance-token: mints a Nuance Live session token for Nora.
// Ready for when Nuance serves India: set NUANCE_API_KEY (and ENGINE=nuance).
// Untested end to end until then. Same guest caps as Gemini calls.
// The prompt and tools are fixed text (no dates, nothing per visitor) so the
// safety review Nuance runs on a new prompt/tool combination happens once.
import { SYSTEM_PROMPT, INSTRUCTIONS, SEARCH_NEWS } from "./persona.mjs";
import { admitCall, issueTicket, json } from "./guard.mjs";
import { checkRateLimit, rateLimitResponse } from "../lib/rate-limit.mjs";

const NUANCE_API = process.env.NUANCE_API_URL ?? "https://api.nuancelabs.ai";
const FALLBACK_PERSONA = "sonia";

function tokenBody(personaId, endUserId) {
  return {
    personality: { persona_id: personaId, system_prompt: SYSTEM_PROMPT },
    interface_setup: {
      delegation: {
        type: "responses",
        responses: { model: "default", instructions: INSTRUCTIONS, tools: [SEARCH_NEWS] },
      },
      runtime_tools: { end_call: true, call_time: true },
      video: { input: { camera: false } },
    },
    end_user_id: endUserId,
  };
}

async function mint(personaId, endUserId) {
  return fetch(`${NUANCE_API}/session-tokens`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.NUANCE_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(tokenBody(personaId, endUserId)),
  });
}

export default async function handler(request) {
  if (request.method !== "POST") return json(405, { error: "POST only" });
  const limit = checkRateLimit(request, { bucket: "call-token", max: 6, windowMs: 60_000 });
  if (!limit.ok) return rateLimitResponse(limit.retryAfter, "Too many call attempts. Please wait a moment and try again.");
  if (!process.env.NUANCE_API_KEY) return json(503, { error: "Nuance is not set up." });

  let body = {};
  try { body = await request.json(); } catch {}
  const admit = await admitCall(request);
  if (!admit.ok) return json(admit.status, { error: admit.error });

  const raw = String(body?.visitor ?? "");
  const endUserId = /^[A-Za-z0-9_.:-]{8,64}$/.test(raw) ? `v_${raw}` : "v_anonymous";

  let persona = process.env.PERSONA_ID || "nora";
  let response = await mint(persona, endUserId);
  let text = await response.text();

  // "nora" may not be an API id yet (the docs list sam, sonia, mira).
  if (response.status === 400 && /unknown_persona|reserved_persona/.test(text) && persona !== FALLBACK_PERSONA) {
    console.warn(`persona "${persona}" refused, falling back to ${FALLBACK_PERSONA}: ${text}`);
    persona = FALLBACK_PERSONA;
    response = await mint(persona, endUserId);
    text = await response.text();
  }

  if (!response.ok) {
    console.error(`Nuance ${response.status}: ${text}`);
    let detail = {};
    try { detail = JSON.parse(text); } catch {}
    return json(response.status === 429 ? 429 : 502, {
      error: "Nora is busy right now. Try again in a minute.",
      code: detail?.error?.code ?? detail?.code ?? null,
    });
  }

  const { token, warnings } = JSON.parse(text);
  if (warnings?.length) console.warn("token warnings:", JSON.stringify(warnings));
  return json(200, { token, persona, limitSeconds: admit.uncapped ? null : admit.seconds, ticket: issueTicket() });
}
