import { Firestore, googleSigner } from './firestore-rest.mjs';
import { exchangeLineCode, anonymousUser, copyHostRooms } from './identity.mjs';
import { cleanExpiredRoom } from './retention.mjs';

function cors(env) {
  return { 'Access-Control-Allow-Origin': env.SITE_ORIGIN, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', Vary: 'Origin', 'Cache-Control': 'no-store' };
}

function json(env, value, status = 200) {
  return Response.json(value, { status, headers: cors(env) });
}

function validInput(value) {
  return value && typeof value.code === 'string' && value.code.length > 0 && value.code.length < 2048
    && typeof value.verifier === 'string' && /^[A-Za-z0-9._~-]{43,128}$/.test(value.verifier)
    && typeof value.nonce === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(value.nonce)
    && (!value.firebaseIdToken || typeof value.firebaseIdToken === 'string' && value.firebaseIdToken.length < 16000)
    && value.role === 'host'
    && (!value.roomId || typeof value.roomId === 'string' && /^[A-Za-z0-9]{20}$/.test(value.roomId));
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === '/health' && request.method === 'GET') return json(env, { ok: true, retention: env.RETENTION_ENABLED === 'true' });
    if (request.headers.get('Origin') !== env.SITE_ORIGIN) return json(env, { error: '不允許的網站來源。' }, 403);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(env) });
    if (path !== '/line/exchange' || request.method !== 'POST') return json(env, { error: '找不到服務。' }, 404);
    try {
      if (Number(request.headers.get('Content-Length') || 0) > 20000) return json(env, { error: '請重新開始 LINE 登入。' }, 400);
      const input = await request.json();
      if (!validInput(input)) return json(env, { error: '登入參數不正確。' }, 400);
      const [profile, source] = await Promise.all([exchangeLineCode(env, input), anonymousUser(env, input.firebaseIdToken)]);
      const signer = await googleSigner(env.FIREBASE_SERVICE_ACCOUNT, env.FIREBASE_PROJECT_ID);
      if (source && source !== profile.uid) {
        const db = new Firestore(env.FIREBASE_PROJECT_ID, await signer.accessToken());
        await copyHostRooms(db, source, profile.uid, input.roomId);
      }
      return json(env, { token: await signer.customToken(profile.uid, profile.name, profile.picture) });
    } catch (error) {
      // Avoid logging request bodies or provider tokens.
      console.error('LINE exchange failed', error.status || error.name);
      const message = error instanceof SyntaxError ? '登入資料不正確。' : error.message;
      return json(env, { error: message || '登入暫時無法完成。' }, 400);
    }
  },
  async scheduled(event, env, ctx) {
    if (env.RETENTION_ENABLED !== 'true') return;
    ctx.waitUntil((async () => {
      const signer = await googleSigner(env.FIREBASE_SERVICE_ACCOUNT, env.FIREBASE_PROJECT_ID);
      const db = new Firestore(env.FIREBASE_PROJECT_ID, await signer.accessToken());
      const result = await cleanExpiredRoom(db, event.scheduledTime);
      console.log('Room retention:', result);
    })());
  },
};
