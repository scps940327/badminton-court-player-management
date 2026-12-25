import { bool, str, timestamp, text, documentId, updateDocument, deleteDocument } from './firestore-rest.mjs';

export const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const seedMarker = 'maintenance/roomRetention';

// Old rooms without a trustworthy last access time get a fresh 30-day grace period.
async function seedLegacyRooms(db, now) {
  const marker = await db.get(seedMarker);
  if (bool(marker, 'complete')) return true;
  const page = await db.list('rooms', 100, text(marker, 'pageToken') || '');
  const writes = (page.documents || []).filter(room => !room.fields?.lastUsedAt?.timestampValue).map(room =>
    updateDocument(room.name, { lastUsedAt: timestamp(now) }, ['lastUsedAt'], { updateTime: room.updateTime }));
  writes.push(updateDocument(db.name(seedMarker), {
    complete: { booleanValue: !page.nextPageToken }, pageToken: str(page.nextPageToken || ''),
  }));
  await db.commit(writes);
  return !page.nextPageToken;
}

export function isExpired(room, now) {
  const used = Date.parse(room.fields?.lastUsedAt?.timestampValue || '');
  return Number.isFinite(used) && used <= now - RETENTION_MS;
}

// Mark first, so Firestore rules reject concurrent client updates while cleanup runs.
// Delete at most a page per subcollection per hour to stay within the free Worker budget.
export async function cleanExpiredRoom(db, now = Date.now()) {
  if (!await seedLegacyRooms(db, now)) return { seeded: true };
  const [room] = await db.query('rooms', 'lastUsedAt', 'LESS_THAN_OR_EQUAL', timestamp(now - RETENTION_MS), 1);
  if (!room || !isExpired(room, now)) return { deleted: false };
  const id = documentId(room.name);
  if (!bool(room, 'purging')) {
    try {
      await db.commit([updateDocument(room.name, { purging: { booleanValue: true }, open: { booleanValue: false } },
        ['purging', 'open'], { updateTime: room.updateTime })]);
    } catch (error) {
      if (error.status === 409 || error.status === 400 || error.status === 412) return { changed: true };
      throw error;
    }
  }
  let remains = false;
  for (const collection of ['hosts', 'claims', 'slots', 'alerts', 'memberDetails', 'hostNotes', 'matchHistory', 'sessions']) {
    const page = await db.list(`rooms/${id}/${collection}`, 100);
    const docs = page.documents || [];
    const writes = docs.map(entry => deleteDocument(entry.name));
    if (collection === 'hosts') {
      for (const host of docs) writes.push(deleteDocument(db.name(`accounts/${documentId(host.name)}/hostRooms/${id}`)));
    }
    await db.commit(writes);
    remains ||= Boolean(page.nextPageToken);
  }
  for (const collection of ['hostCodes', 'joinCodes']) {
    const docs = await db.query(collection, 'room', 'EQUAL', str(id));
    await db.commit(docs.map(entry => deleteDocument(entry.name)));
    remains ||= docs.length === 100;
  }
  if (remains) return { pending: true };
  const latest = await db.get(`rooms/${id}`);
  if (!latest || !bool(latest, 'purging') || !isExpired(latest, now)) return { changed: true };
  const owner = text(latest, 'owner');
  const writes = [deleteDocument(latest.name, { updateTime: latest.updateTime })];
  if (owner) writes.push(deleteDocument(db.name(`accounts/${owner}/hostRooms/${id}`)));
  await db.commit(writes);
  return { deleted: true };
}
