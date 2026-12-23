// Cleverbot chat proxy (Vercel / Netlify serverless function).
//
// The OpenRouter API key lives ONLY here, on the server side — the browser
// never sees it. This function validates incoming requests, enforces per-IP
// rate limiting, and forwards them to OpenRouter, streaming SSE back.
//
// Model selection:
//   - Explicit `:free` model id (or `openrouter/free`) is used as-is.
//   - Missing model, empty string, or `model: "auto"` → live task-aware
//     routing: detect task from messages, rank free OpenRouter models, pick #1.
//     Chosen id is returned in `X-Model-Id` and a leading SSE comment.

import {
    detectTask,
    fetchRankedFreeModels,
    OPENROUTER_FREE_ROUTER
} from './lib/openrouter-models.mjs';
import { checkRateLimit, rateLimitResponse } from './lib/rate-limit.mjs';
import { buildChatSystemPrompt, fetchWebResults, planWebSearch, withSystemPrompt } from './lib/web-search.mjs';

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
const CHAT_RATE_LIMIT_MAX = () => num(process.env.CHAT_RATE_LIMIT_MAX, 20);
const CHAT_RATE_LIMIT_WINDOW_MS = () => num(process.env.CHAT_RATE_LIMIT_WINDOW_MS, 60_000);

const isAllowedModel = (model) =>
    typeof model === 'string'
    && model.length > 0
    && model.length < 200
    && (
        model === OPENROUTER_FREE_ROUTER
        || (/^[a-z0-9][a-z0-9._/-]*:free$/i.test(model) && model.endsWith(':free'))
    );

const ALLOWED_ROLES = new Set(['system', 'user', 'assistant']);
const MAX_MESSAGES = 40;
const MAX_CONTENT_CHARS = 16000;
const MAX_TOTAL_CHARS = 128000;
const MAX_IMAGE_DATA_URL_CHARS = 7_000_000; // ~5MB binary as base64 data URL
const MAX_PARTS_PER_MESSAGE = 12;
const DEFAULT_TEMPERATURE = 0.7;

// Web search is automatic and free: when the latest question asks to look
// something up online or needs fresh facts (latest, news, price, weather...),
// the server fetches Google News RSS results and adds them to the system prompt.
// OpenRouter's paid "web" plugin is not used, so search never spends credits.
// CHAT_WEB_SEARCH=off disables automatic search.
const autoSearchEnabled = () => process.env.CHAT_WEB_SEARCH !== 'off';

/** True when this conversation's latest user message should trigger a web search. */
export const needsWebSearch = (messages) => planWebSearch(messages).search;

const jsonResponse = (status, payload) =>
    new Response(JSON.stringify(payload), {
        status,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
    });

const upstreamErrorMessage = async (upstream) => {
    try {
        const body = await upstream.json();
        if (body?.error?.message) return String(body.error.message);
    } catch {
        // Upstream error body was not JSON — fall through to the generic message.
    }
    return `Upstream error (HTTP ${upstream.status})`;
};

const isDataImageUrl = (url) =>
    typeof url === 'string'
    && /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(url)
    && url.length <= MAX_IMAGE_DATA_URL_CHARS;

const isHttpImageUrl = (url) =>
    typeof url === 'string'
    && /^https?:\/\//i.test(url)
    && url.length < 4000;

/** Validate string or OpenAI-style multimodal content; returns char count. */
const validateContent = (content) => {
    if (typeof content === 'string') {
        if (content.length > MAX_CONTENT_CHARS) {
            return { ok: false, error: `Message exceeds ${MAX_CONTENT_CHARS} characters` };
        }
        return { ok: true, chars: content.length };
    }

    if (!Array.isArray(content)) {
        return {
            ok: false,
            error: 'Each message content must be a string or an array of text/image_url parts'
        };
    }
    if (content.length === 0 || content.length > MAX_PARTS_PER_MESSAGE) {
        return {
            ok: false,
            error: `Multimodal content must have 1–${MAX_PARTS_PER_MESSAGE} parts`
        };
    }

    let chars = 0;
    for (const part of content) {
        if (!part || typeof part !== 'object') {
            return { ok: false, error: 'Invalid content part' };
        }
        if (part.type === 'text') {
            if (typeof part.text !== 'string') {
                return { ok: false, error: 'text parts require a string text field' };
            }
            if (part.text.length > MAX_CONTENT_CHARS) {
                return { ok: false, error: `Message exceeds ${MAX_CONTENT_CHARS} characters` };
            }
            chars += part.text.length;
            continue;
        }
        if (part.type === 'image_url') {
            const url = part.image_url?.url ?? part.image_url;
            if (!isDataImageUrl(url) && !isHttpImageUrl(url)) {
                return {
                    ok: false,
                    error: 'image_url must be a data:image/(png|jpeg|webp|gif) URL (≤5MB) or https URL'
                };
            }
            chars += typeof url === 'string' ? Math.min(url.length, 256) : 0;
            continue;
        }
        return { ok: false, error: 'Content parts must be type "text" or "image_url"' };
    }
    return { ok: true, chars };
};


const wantsAutoRoute = (model) =>
    model === undefined
    || model === null
    || model === ''
    || (typeof model === 'string' && model.toLowerCase() === 'auto');

/** Resolve which free model to call — explicit id or live auto-route. */
const resolveModel = async (model, messages, apiKey) => {
    if (!wantsAutoRoute(model)) {
        if (!isAllowedModel(model)) {
            return { error: 'Model not allowed', status: 400 };
        }
        return { modelId: model, task: null, auto: false };
    }

    const task = detectTask(messages);
    try {
        const { models } = await fetchRankedFreeModels({ task, apiKey, limit: 1 });
        const modelId = models[0]?.id;
        if (!modelId) {
            return {
                error: 'No free chat models available for auto-routing right now',
                status: 503
            };
        }
        return { modelId, task, auto: true };
    } catch (error) {
        return {
            error: `Could not rank free models for auto-routing: ${error.message}`,
            status: 502
        };
    }
};

/** Wrap upstream SSE with a leading comment announcing the chosen model. */
const streamWithModelMeta = (upstreamBody, modelId) => {
    const encoder = new TextEncoder();
    const prefix = encoder.encode(`: model ${modelId}\n\n`);
    if (!upstreamBody) {
        return new ReadableStream({
            start(controller) {
                controller.enqueue(prefix);
                controller.close();
            }
        });
    }
    const reader = upstreamBody.getReader();
    return new ReadableStream({
        async start(controller) {
            controller.enqueue(prefix);
            try {
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    controller.enqueue(value);
                }
            } finally {
                try { reader.releaseLock(); } catch { /* ignore */ }
                controller.close();
            }
        }
    });
};

export default async (request) => {
    if (request.method !== 'POST') {
        return jsonResponse(405, { error: 'Method not allowed' });
    }

    const limit = checkRateLimit(request, {
        bucket: 'chat',
        max: CHAT_RATE_LIMIT_MAX(),
        windowMs: CHAT_RATE_LIMIT_WINDOW_MS(),
    });
    if (!limit.ok) {
        return rateLimitResponse(
            limit.retryAfter,
            'Too many messages right now. Please wait a moment and try again.',
        );
    }

    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey || !apiKey.startsWith('sk-or-')) {
        console.error('OPENROUTER_API_KEY is missing or malformed in the environment');
        return jsonResponse(500, { error: 'Server is not configured with an OpenRouter API key' });
    }

    let body;
    try {
        body = await request.json();
    } catch {
        return jsonResponse(400, { error: 'Request body must be valid JSON' });
    }

    const { model, messages, temperature = DEFAULT_TEMPERATURE, forceWebSearch = false } = body ?? {};

    if (typeof forceWebSearch !== 'boolean') {
        return jsonResponse(422, { error: 'forceWebSearch must be a boolean' });
    }

    if (!Array.isArray(messages) || messages.length === 0) {
        return jsonResponse(400, { error: 'messages must be a non-empty array' });
    }
    if (messages.length > MAX_MESSAGES) {
        return jsonResponse(400, { error: `Too many messages (max ${MAX_MESSAGES})` });
    }
    if (typeof temperature !== 'number' || temperature < 0 || temperature > 2) {
        return jsonResponse(422, { error: 'temperature must be a number between 0 and 2' });
    }

    let totalChars = 0;
    for (const message of messages) {
        if (
            !message ||
            typeof message !== 'object' ||
            !ALLOWED_ROLES.has(message.role)
        ) {
            return jsonResponse(400, {
                error: 'Each message must be { role: "user"|"assistant"|"system", content: string | parts[] }'
            });
        }
        const checked = validateContent(message.content);
        if (!checked.ok) {
            return jsonResponse(400, { error: checked.error });
        }
        totalChars += checked.chars;
    }
    if (totalChars > MAX_TOTAL_CHARS) {
        return jsonResponse(413, { error: 'Conversation too long' });
    }

    const resolved = await resolveModel(model, messages, apiKey);
    if (resolved.error) {
        return jsonResponse(resolved.status || 400, { error: resolved.error });
    }
    const modelId = resolved.modelId;

    // forceWebSearch is accepted for older clients but search is automatic now.
    const plan = autoSearchEnabled() || forceWebSearch ? planWebSearch(messages) : { search: false, query: '' };
    const useWebSearch = plan.search || Boolean(forceWebSearch);
    let results = null;
    let query = plan.query;
    if (useWebSearch) {
        if (!query) {
            const lastUser = [...messages].reverse().find((m) => m.role === 'user');
            query = (typeof lastUser?.content === 'string'
                ? lastUser.content
                : (lastUser?.content ?? []).filter((p) => p?.type === 'text').map((p) => p.text).join(' ')).slice(0, 200);
        }
        try {
            results = query ? await fetchWebResults(query) : [];
        } catch (error) {
            console.warn('web search failed:', error?.message);
            results = [];
        }
    }
    const systemPrompt = buildChatSystemPrompt({ results, searched: useWebSearch, query });
    const outboundMessages = withSystemPrompt(messages, systemPrompt);

    let upstream;
    try {
        upstream = await fetch(OPENROUTER_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`,
                'HTTP-Referer': request.headers.get('origin') || process.env.SITE_URL || 'https://jaspreet-cleverbot.vercel.app',
                'X-Title': 'Cleverbot'
            },
            body: JSON.stringify({
                model: modelId,
                messages: outboundMessages,
                temperature,
                stream: true,
            })
        });
    } catch (error) {
        return jsonResponse(502, { error: `Could not reach OpenRouter: ${error.message}` });
    }

    if (!upstream.ok) {
        const message = await upstreamErrorMessage(upstream);
        const status = upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502;
        return jsonResponse(status, { error: message });
    }

    const headers = {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Model-Id': modelId
    };
    if (resolved.task) headers['X-Task'] = resolved.task;
    headers['X-Web-Search'] = useWebSearch ? '1' : '0';
    if (useWebSearch) headers['X-Web-Results'] = String(results?.length ?? 0);

    return new Response(streamWithModelMeta(upstream.body, modelId), {
        status: 200,
        headers
    });
};
