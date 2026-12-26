import { lineConfig } from './line-config.mjs?v=100';

const stateKey = 'badminton.lineLoginState';
const base64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const random = length => base64url(crypto.getRandomValues(new Uint8Array(length)));

export const lineEnabled = Boolean(lineConfig.channelId && lineConfig.workerUrl);
export const lineCallback = !new URLSearchParams(location.search).has('join') && new URLSearchParams(location.search).has('lineLogin');
export const isLineAccount = user => Boolean(user?.uid?.startsWith('line:'));

export function pendingLineSession() {
  if (!lineCallback) return null;
  try {
    const session = JSON.parse(sessionStorage.getItem(stateKey));
    if (!session || session.role !== 'host' || typeof session.returnTo !== 'string' ||
        new URL(session.returnTo, location.origin).origin !== location.origin) return null;
    return session;
  } catch {
    return null;
  }
}

export async function beginLineLogin(roomId = null) {
  if (new URLSearchParams(location.search).has('join')) return;
  if (!lineEnabled) throw new Error('LINE 登入服務尚未啟用。');
  const state = random(32), nonce = random(32), verifier = random(48);
  const challenge = base64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const callback = location.origin + '/?lineLogin=1';
  const returnTo = location.pathname + location.search;
  sessionStorage.setItem(stateKey, JSON.stringify({ state, nonce, verifier, role: 'host', roomId, returnTo, startedAt: Date.now() }));
  const query = new URLSearchParams({ response_type: 'code', client_id: lineConfig.channelId, redirect_uri: callback,
    scope: 'openid profile', state, nonce, code_challenge: challenge, code_challenge_method: 'S256' });
  location.assign('https://access.line.me/oauth2/v2.1/authorize?' + query);
}

export async function exchangeLineLogin(session, user) {
  const query = new URLSearchParams(location.search);
  if (!session || query.get('state') !== session.state || Date.now() - session.startedAt > 15 * 60 * 1000) {
    throw new Error('LINE 登入已失效，請重新開始登入。');
  }
  if (query.has('error')) throw new Error('LINE 登入已取消。');
  const code = query.get('code');
  if (!code || !lineEnabled) throw new Error('LINE 登入資料不完整。');
  // Remove the one-time authorization code from the address bar before sending it to our Worker.
  history.replaceState(null, '', '/?lineLogin=1');
  const response = await fetch(lineConfig.workerUrl.replace(/\/$/, '') + '/line/exchange', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, verifier: session.verifier, nonce: session.nonce,
      role: session.role, roomId: session.roomId, firebaseIdToken: await user.getIdToken() }),
  });
  const result = await response.json();
  if (!response.ok || !result.token) throw new Error(result.error || 'LINE 登入暫時無法完成。');
  return result.token;
}

export function finishLineSession(path = '/?entry=1') {
  sessionStorage.removeItem(stateKey);
  const target = new URL(path, location.origin);
  location.replace(target.origin === location.origin ? target.pathname + target.search : '/?entry=1');
}
