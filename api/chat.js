// Vercel entry for POST /api/chat. The handler lives in server/chat.mjs (tested there).
import handler from '../server/chat.mjs';

export default { fetch: handler };
