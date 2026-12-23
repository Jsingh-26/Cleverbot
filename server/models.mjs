// Live free-model ranking (Vercel / Netlify serverless function).
//
//   GET /api/models                         → best general free chat models right now
//   GET /api/models?task=code|vision|write|chat
//   GET /api/models?images=1                → alias for task=vision (compat)
//
// Cached at the CDN edge for 15 minutes (s-maxage=900, stale-while-revalidate=1800)
// so page loads and new chats don't wait 1.3s or burn serverless invocations.

import { fetchRankedFreeModels } from './lib/openrouter-models.mjs';

const MODELS_CACHE_CONTROL = 'public, s-maxage=900, stale-while-revalidate=1800';

const jsonResponse = (status, payload, cacheControl = 'no-store') =>
    new Response(JSON.stringify(payload), {
        status,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': cacheControl }
    });

export default async (request) => {
    if (request.method !== 'GET') {
        return jsonResponse(405, { error: 'Method not allowed' });
    }

    const url = new URL(request.url);
    const imagesFlag = url.searchParams.get('images') === '1'
        || url.searchParams.get('images') === 'true';
    const taskParam = url.searchParams.get('task');
    const task = imagesFlag ? 'vision' : (taskParam || 'chat');

    try {
        const { models, task: resolvedTask } = await fetchRankedFreeModels({
            task,
            apiKey: process.env.OPENROUTER_API_KEY
        });

        return jsonResponse(
            200,
            {
                models,
                source: 'openrouter-live',
                task: resolvedTask,
                preferImages: resolvedTask === 'vision',
                fetchedAt: new Date().toISOString()
            },
            MODELS_CACHE_CONTROL,
        );
    } catch (error) {
        return jsonResponse(502, {
            error: error?.message?.startsWith('OpenRouter')
                ? error.message
                : `Could not reach OpenRouter: ${error.message}`
        });
    }
};
