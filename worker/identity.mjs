import { bool, str, text, timestamp, documentId, updateDocument, sha256 } from './firestore-rest.mjs';

export const lineUid = async (channelId, subject) => 'line:' + await sha256(channelId + ':' + subject);

export async function exchangeLineCode(env, input) {
  const token = await fetch('https://api.line.me/oauth2/v2.1/token', { method: 'POST', body: new URLSearchParams({
    grant_type: 'authorization_code', code: input.code, redirect_uri: env.LINE_CALLBACK_URL,
    client_id: env.LINE_CHANNEL_ID, client_secret: env.LINE_CHANNEL_SECRET, code_verifier: input.verifier,
  }) });
  if (!token.ok) throw new Error('LINE 登入授權已失效，請重新登入。');
  const { id_token: idToken } = await token.json();
  if (!idToken) throw new Error('LINE 未回傳帳號驗證資料。');
  const verified = await fetch('https://api.line.me/oauth2/v2.1/verify', { method: 'POST', body: new URLSearchParams({
    id_token: idToken, client_id: env.LINE_CHANNEL_ID, nonce: input.nonce,
  }) });
  if (!verified.ok) throw new Error('LINE 帳號驗證失敗，請重新登入。');
  const profile = await verified.json();
  if (profile.iss !== 'https://access.line.me' || profile.aud !== env.LINE_CHANNEL_ID || !profile.sub || profile.nonce !== input.nonce) {
    throw new Error('LINE 回傳的帳號資料無效。');
  }
  return { uid: await lineUid(env.LINE_CHANNEL_ID, profile.sub), name: String(profile.name || '').slice(0, 40),
    picture: typeof profile.picture === 'string' && profile.picture.startsWith('https://') && profile.picture.length <= 512 ? profile.picture : '' };
}

// Verify the user's old Firebase session before transferring privileges. The decoded
// claims are only used after the Firebase endpoint has authenticated the token.
export async function anonymousUser(env, idToken) {
  if (!idToken) return null;
  const response = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?' + new URLSearchParams({ key: env.FIREBASE_API_KEY }), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }),
  });
  if (!response.ok) throw new Error('原本的帳號驗證已失效，請重新整理後再登入。');
  const user = (await response.json()).users?.[0];
  const payload = idToken.split('.')[1].replaceAll('-', '+').replaceAll('_', '/');
  const padded = payload.padEnd(Math.ceil(payload.length / 4) * 4, '=');
  const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(padded), char => char.charCodeAt(0))));
  if (!user?.localId || claims.sub !== user.localId || claims.aud !== env.FIREBASE_PROJECT_ID) {
    throw new Error('原本的帳號驗證失敗。');
  }
  return claims.firebase?.sign_in_provider === 'anonymous' ? user.localId : null;
}

export async function copyHostRooms(db, source, target, currentRoom) {
  if (!source || source === target) return;
  const refs = new Map();
  let pageToken = '';
  do {
    const page = await db.list(`accounts/${source}/hostRooms`, 100, pageToken);
    for (const entry of page.documents || []) refs.set(documentId(entry.name), entry);
    pageToken = page.nextPageToken || '';
  } while (pageToken);
  if (currentRoom && !refs.has(currentRoom)) refs.set(currentRoom, null);
  const ids = [...refs.keys()];
  for (let start = 0; start < ids.length; start += 25) {
    const group = ids.slice(start, start + 25);
    const documents = await db.batchGet(group.flatMap(id => [`rooms/${id}`, `rooms/${id}/hosts/${source}`]));
    const writes = [];
    for (const id of group) {
      const room = documents.get(db.name(`rooms/${id}`));
      const grant = documents.get(db.name(`rooms/${id}/hosts/${source}`));
      if (!room || bool(room, 'purging') || (text(room, 'owner') !== source && !grant)) continue;
      const code = text(refs.get(id), 'hostCode') || text(grant, 'code');
      const fields = { roomId: str(id), name: str(text(room, 'name') || '房間 ' + (text(room, 'joinCode') || id.slice(-6))), joinCode: str(text(room, 'joinCode') || ''),
        lastUsedAt: room.fields?.lastUsedAt || refs.get(id)?.fields?.lastUsedAt || timestamp(Date.now()), ...(code ? { hostCode: str(code) } : {}) };
      writes.push(updateDocument(room.name, { lastUsedAt: room.fields?.lastUsedAt || timestamp(Date.now()) }, ['lastUsedAt'], { updateTime: room.updateTime }));
      if (text(room, 'owner') !== target) {
        const grantFields = { uid: str(target), ...(code ? { code: str(code) } : {}) };
        writes.push(updateDocument(db.name(`rooms/${id}/hosts/${target}`), grantFields, Object.keys(grantFields)));
      }
      writes.push(updateDocument(db.name(`accounts/${target}/hostRooms/${id}`), fields, Object.keys(fields)));
    }
    await db.commit(writes);
  }
}
