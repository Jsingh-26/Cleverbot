// Netlify entry kept only while installed Android apps still open
// cleverbot.netlify.app. The real handler is server/chat.mjs (Vercel uses api/chat.js).
export { default } from '../../server/chat.mjs';
export const config = { path: '/api/chat' };
