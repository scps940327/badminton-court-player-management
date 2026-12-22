const encoder = new TextEncoder();
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const FIREBASE_TOKEN_AUDIENCE = 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit';

export function base64url(value) {
  const bytes = typeof value === 'string' ? encoder.encode(value) : new Uint8Array(value);
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export async function sha256(value) {
  return base64url(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
}

export async function googleSigner(secret, project) {
  const account = JSON.parse(secret);
  if (account.project_id !== project || !account.client_email || !account.private_key) throw new Error('Google 服務帳戶設定不正確。');
  const keyBytes = Uint8Array.from(atob(account.private_key.replace(/-----[^-]+-----|\s/g, '')), char => char.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', keyBytes, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  async function sign(payload) {
    const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', ...(account.private_key_id ? { kid: account.private_key_id } : {}) }));
    const unsigned = header + '.' + base64url(JSON.stringify(payload));
    return unsigned + '.' + base64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, encoder.encode(unsigned)));
  }
  const now = () => Math.floor(Date.now() / 1000);
  return {
    async accessToken() {
      const iat = now();
      const assertion = await sign({ iss: account.client_email, scope: 'https://www.googleapis.com/auth/datastore', aud: GOOGLE_TOKEN_ENDPOINT, iat, exp: iat + 3600 });
      const response = await fetch(GOOGLE_TOKEN_ENDPOINT, { method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }) });
      if (!response.ok) throw new Error('無法取得資料庫服務憑證。');
      return (await response.json()).access_token;
    },
    async customToken(uid, name, picture) {
      const iat = now();
      return sign({ iss: account.client_email, sub: account.client_email, aud: FIREBASE_TOKEN_AUDIENCE, iat, exp: iat + 600, uid,
        claims: { lineAccount: true, lineName: name || '', linePicture: picture || '' } });
    },
  };
}

export const str = value => ({ stringValue: String(value) });
export const timestamp = value => ({ timestampValue: new Date(value).toISOString() });
export const text = (document, key) => document?.fields?.[key]?.stringValue;
export const bool = (document, key) => document?.fields?.[key]?.booleanValue === true;
export const documentId = name => name.split('/').at(-1);

export class Firestore {
  constructor(project, token) {
    this.project = project;
    this.token = token;
    this.parent = `projects/${project}/databases/(default)/documents`;
    this.base = `https://firestore.googleapis.com/v1/${this.parent}`;
  }
  name(path) { return `${this.parent}/${path}`; }
  async request(suffix, { method = 'GET', body } = {}, missing = false) {
    const response = await fetch(this.base + suffix, {
      method,
      headers: { Authorization: `Bearer ${this.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (response.status === 404 && missing) return null;
    if (!response.ok) {
      const error = new Error('資料儲存服務暫時無法完成操作。');
      error.status = response.status;
      throw error;
    }
    return response.json();
  }
  get(path) { return this.request('/' + path, {}, true); }
  list(path, pageSize = 100, pageToken = '') {
    return this.request('/' + path + '?' + new URLSearchParams({ pageSize: String(pageSize), ...(pageToken ? { pageToken } : {}) }));
  }
  async query(collection, field, op, value, limit = 100) {
    const documents = await this.request(':runQuery', { method: 'POST', body: {
      structuredQuery: { from: [{ collectionId: collection }], where: { fieldFilter: { field: { fieldPath: field }, op, value } }, limit },
    } });
    return (Array.isArray(documents) ? documents : [documents]).flatMap(result => result.document ? [result.document] : []);
  }
  async batchGet(paths) {
    if (!paths.length) return new Map();
    const results = await this.request(':batchGet', { method: 'POST', body: { documents: paths.map(path => this.name(path)) } });
    return new Map((Array.isArray(results) ? results : [results]).flatMap(result => result.found ? [[result.found.name, result.found]] : []));
  }
  commit(writes) {
    if (!writes.length) return Promise.resolve();
    return this.request(':commit', { method: 'POST', body: { writes } });
  }
}

export function updateDocument(name, fields, mask, precondition) {
  return { update: { name, fields }, ...(mask ? { updateMask: { fieldPaths: mask } } : {}), ...(precondition ? { currentDocument: precondition } : {}) };
}

export const deleteDocument = (name, precondition) => ({ delete: name, ...(precondition ? { currentDocument: precondition } : {}) });
