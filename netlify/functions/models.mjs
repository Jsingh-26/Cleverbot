// Netlify entry kept only while installed Android apps still open
// cleverbot.netlify.app. The real handler is server/models.mjs (Vercel uses api/models.js).
export { default } from '../../server/models.mjs';
export const config = { path: '/api/models' };
