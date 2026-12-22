import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanExpiredRoom, isExpired, RETENTION_MS } from '../worker/retention.mjs';
import { copyHostRooms, lineUid } from '../worker/identity.mjs';
import { str, timestamp } from '../worker/firestore-rest.mjs';

class MemoryFirestore {
  documents = new Map();
  serial = 0;
  name(path) { return 'projects/demo/databases/(default)/documents/' + path; }
  put(path, fields) {
    const name = this.name(path);
    this.documents.set(name, { name, fields: structuredClone(fields), updateTime: String(++this.serial) });
  }
  async get(path) { return structuredClone(this.documents.get(this.name(path)) || null); }
  async list(path, pageSize = 100, pageToken = '') {
    const prefix = this.name(path) + '/';
    const all = [...this.documents.values()].filter(doc => doc.name.startsWith(prefix) && !doc.name.slice(prefix.length).includes('/'));
    const start = Number(pageToken || 0);
    return { documents: structuredClone(all.slice(start, start + pageSize)), ...(all.length > start + pageSize ? { nextPageToken: String(start + pageSize) } : {}) };
  }
  async query(collection, field, op, value, limit = 100) {
    const { documents } = await this.list(collection, 1000);
    return documents.filter(doc => {
      const item = doc.fields[field];
      return op === 'EQUAL' ? item?.stringValue === value.stringValue : Boolean(item?.timestampValue) && Date.parse(item.timestampValue) <= Date.parse(value.timestampValue);
    }).slice(0, limit);
  }
  async batchGet(paths) {
    const result = new Map();
    for (const path of paths) {
      const doc = await this.get(path);
      if (doc) result.set(doc.name, doc);
    }
    return result;
  }
  async commit(writes) {
    for (const write of writes) {
      const name = write.update?.name || write.delete;
      const old = this.documents.get(name);
      if (write.currentDocument?.updateTime && old?.updateTime !== write.currentDocument.updateTime || write.currentDocument?.exists === false && old) {
        const error = new Error('precondition failed'); error.status = 409; throw error;
      }
    }
    for (const write of writes) {
      if (write.delete) this.documents.delete(write.delete);
      else {
        const old = this.documents.get(write.update.name);
        const fields = write.updateMask ? { ...old?.fields, ...write.update.fields } : write.update.fields;
        this.put(write.update.name.slice(this.name('').length), fields);
      }
    }
  }
}

const now = Date.parse('2026-12-20T10:00:00Z');
const room = 'room';

test('30-day cutoff and legacy rooms receive a grace period', async () => {
  const db = new MemoryFirestore();
  db.put('rooms/legacy', { owner: str('owner') });
  assert.equal(isExpired(await db.get('rooms/legacy'), now), false);
  await cleanExpiredRoom(db, now);
  assert.equal((await db.get('rooms/legacy')).fields.lastUsedAt.timestampValue, new Date(now).toISOString());
  assert.equal(isExpired(await db.get('rooms/legacy'), now + RETENTION_MS), true);
});

test('retention removes expired room and all known nested data, codes and host references', async () => {
  const db = new MemoryFirestore();
  db.put('rooms/expired', { owner: str('owner'), lastUsedAt: timestamp(now - RETENTION_MS) });
  db.put('rooms/fresh', { owner: str('owner'), lastUsedAt: timestamp(now) });
  for (const collection of ['claims', 'slots', 'alerts', 'memberDetails', 'matchHistory', 'sessions']) db.put(`rooms/expired/${collection}/entry`, { value: str('hello') });
  db.put('rooms/expired/hosts/other', { uid: str('other') });
  db.put('accounts/owner/hostRooms/expired', { roomId: str('expired') });
  db.put('accounts/other/hostRooms/expired', { roomId: str('expired') });
  db.put('hostCodes/host', { room: str('expired') });
  db.put('joinCodes/join', { room: str('expired') });
  assert.deepEqual(await cleanExpiredRoom(db, now), { deleted: true });
  assert.ok(await db.get('rooms/fresh'));
  assert.deepEqual([...db.documents.keys()].filter(name => /expired|hostCodes\/host|joinCodes\/join/.test(name)), []);
});

test('LINE UID stays identical for the same channel and LINE subject', async () => {
  assert.equal(await lineUid('channel', 'person'), await lineUid('channel', 'person'));
  assert.notEqual(await lineUid('channel', 'person'), await lineUid('channel', 'another'));
});

test('only authorized old room references transfer to the new host account', async () => {
  const db = new MemoryFirestore();
  db.put('rooms/room', { owner: str('old'), name: str('球團'), lastUsedAt: timestamp(now) });
  db.put('rooms/other', { owner: str('different') });
  db.put('accounts/old/hostRooms/room', { hostCode: str('a'.repeat(32)) });
  db.put('accounts/old/hostRooms/other', { roomId: str('other') });
  await copyHostRooms(db, 'old', 'line:account', null);
  assert.equal((await db.get('rooms/room/hosts/line:account')).fields.uid.stringValue, 'line:account');
  assert.equal((await db.get('accounts/line:account/hostRooms/room')).fields.name.stringValue, '球團');
  assert.equal(await db.get('accounts/line:account/hostRooms/other'), null);
});

test('LINE exchange rejects member sessions before contacting providers', async () => {
  const { default: worker } = await import('../worker/worker.mjs');
  const origin = 'https://example.com';
  const request = new Request(origin + '/line/exchange', {
    method: 'POST', headers: { Origin: origin },
    body: JSON.stringify({ role: 'member', code: 'test', verifier: 'a'.repeat(48), nonce: 'b'.repeat(32) }),
  });
  const response = await worker.fetch(request, { SITE_ORIGIN: origin });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, '登入參數不正確。');
});
