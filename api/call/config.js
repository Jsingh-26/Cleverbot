// Vercel entry for GET /api/call/config (which voice engine runs). Handler: server/call/config.mjs.
import handler from '../../server/call/config.mjs';

export default { fetch: handler };
