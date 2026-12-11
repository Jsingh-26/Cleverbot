// Vercel entry for POST /api/call/search (Nora's search_news tool). Handler: server/call/search.mjs.
import handler from '../../server/call/search.mjs';

export default { fetch: handler };
