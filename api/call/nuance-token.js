// Vercel entry for POST /api/call/nuance-token (Nuance Live, off until NUANCE_API_KEY is set). Handler: server/call/nuance-token.mjs.
import handler from '../../server/call/nuance-token.mjs';

export default { fetch: handler };
