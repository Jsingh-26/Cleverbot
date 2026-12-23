// POST /api/call/search {query, ticket}: the work behind Nora's search_news tool.
// Needs the ticket a started call received, so it isn't an open proxy.
// Sources:
//   - Google News RSS (no key): fresh headlines with outlet and publish time. Always on.
//   - Gemini with Google Search grounding: a short brief. Off unless CALL_SEARCH_GEMINI=1,
//     because on the free key it often answers 429 and shares Nora's quota.
// If every source fails the persona gets an error it can say out loud.
import { cut, withoutPhoneNumbers } from "./clean.mjs";
import { json, ticketValid } from "./guard.mjs";
import { checkRateLimit, rateLimitResponse } from "../lib/rate-limit.mjs";

const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.8-flash";
const GEMINI_TIMEOUT_MS = Number(process.env.GEMINI_TIMEOUT_MS || 3500);
const RSS_TIMEOUT_MS = 5000;

async function geminiBrief(query, now) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY not set");
  const prompt =
    `Current time: ${now.toUTCString()}.\n` +
    `Search the web and write a brief that a news presenter will say out loud, answering: "${query}".\n` +
    `At most 90 words, plain sentences, most recent facts first. Say which outlet reported each fact and when (for example "Reuters, two hours ago"). ` +
    `No links, no phone numbers, no email addresses, no markdown. If you find nothing recent, say that plainly.`;
  const r = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], tools: [{ google_search: {} }] }),
      signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
    },
  );
  if (!r.ok) throw new Error(`Gemini ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const data = await r.json();
  const cand = data.candidates?.[0];
  const text = (cand?.content?.parts ?? []).map((p) => p.text ?? "").join("").trim();
  if (!text) throw new Error("Gemini returned no text");
  const sources = (cand?.groundingMetadata?.groundingChunks ?? [])
    .map((c) => c.web)
    .filter(Boolean)
    .slice(0, 8)
    .map((w) => ({ title: cut(w.title ?? "", 120), url: w.uri ?? "" }));
  return { summary: cut(text, 900), sources };
}

function decode(s) {
  return String(s ?? "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'")
    .trim();
}

async function googleNews(query) {
  const url =
    "https://news.google.com/rss/search?" +
    new URLSearchParams({ q: `${query} when:7d`, hl: "en-US", gl: "US", ceid: "US:en" });
  const r = await fetch(url, {
    headers: { "User-Agent": "cleverbot-nora/1.0" },
    signal: AbortSignal.timeout(RSS_TIMEOUT_MS),
  });
  if (!r.ok) throw new Error(`Google News ${r.status}`);
  const xml = await r.text();
  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 8).map(([, item]) => {
    const pick = (tag) => decode(item.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`))?.[1]);
    const outlet = pick("source");
    let title = pick("title");
    if (outlet && title.endsWith(` - ${outlet}`)) title = title.slice(0, -(outlet.length + 3));
    const published = pick("pubDate");
    return {
      title: cut(title, 200),
      site: withoutPhoneNumbers(outlet).slice(0, 100),
      published: published ? new Date(published).toISOString() : null,
      url: pick("link"),
    };
  });
  if (!items.length) throw new Error("Google News returned no items");
  return items;
}

export default async function handler(request) {
  if (request.method !== "POST") return json(405, { error: "POST only" });
  const limit = checkRateLimit(request, { bucket: "call-search", max: 20, windowMs: 60_000 });
  if (!limit.ok) return rateLimitResponse(limit.retryAfter, "Too many search requests. Please wait a moment.");
  let body = {};
  try { body = await request.json(); } catch {}
  if (!ticketValid(body?.ticket)) return json(401, { error: { message: "No active call." } });

  const query = String(body?.query ?? "").trim().slice(0, 300);
  if (!query) return json(400, { error: { message: "search_news needs a query" } });

  const now = new Date();
  const started = Date.now();
  const useGemini = process.env.CALL_SEARCH_GEMINI === "1";
  const [brief, news] = await Promise.allSettled([
    useGemini ? geminiBrief(query, now) : Promise.reject(new Error("off")),
    googleNews(query),
  ]);
  if (useGemini && brief.status === "rejected") console.warn("gemini:", brief.reason?.message);
  if (news.status === "rejected") console.warn("rss:", news.reason?.message);

  if (brief.status === "rejected" && news.status === "rejected") {
    return json(200, {
      error: { message: "The news search didn't come through. Try again in a moment." },
      took_ms: Date.now() - started,
    });
  }

  const results = news.status === "fulfilled" ? news.value : [];
  return json(200, {
    as_of: now.toISOString(),
    via: [brief.status === "fulfilled" && "google_search", results.length && "google_news"].filter(Boolean).join("+"),
    summary: brief.status === "fulfilled" ? brief.value.summary : "",
    // What the persona reads: no links.
    results: results.map(({ title, site: s, published }) => ({ title, site: s, published })),
    took_ms: Date.now() - started,
  });
}
