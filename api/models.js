// Vercel entry for GET /api/models. The handler lives in server/models.mjs (tested there).
import handler from '../server/models.mjs';

export default { fetch: handler };
