// A draft is a complete local working set plus its unchanged server baseline.
// Timestamps must survive structured cloning without losing nanosecond precision.
export function pack(value) {
  if (value?.toMillis instanceof Function) return {__instant:[value.seconds,value.nanoseconds]};
  if (Array.isArray(value)) return value.map(pack);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,pack(v)]));
  return value;
}
export function unpack(value, Timestamp) {
  if (Array.isArray(value)) return value.map(v=>unpack(v, Timestamp));
  if (value && typeof value === 'object') {
    if (Array.isArray(value.__instant) && Object.keys(value).length === 1) return new Timestamp(...value.__instant);
    return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,unpack(v,Timestamp)]));
  }
  return value;
}
function equal(a,b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a)!==Array.isArray(b)) return false;
  return Object.keys(a).length===Object.keys(b).length && Object.keys(a).every(k=>Object.hasOwn(b,k)&&equal(a[k],b[k]));
}
// Collections a host can edit offline. Hosts alone read hostNotes.
const editable = ['memberDetails','hostNotes','matchHistory'];
export function createDraft({initial, Timestamp, persist, changed}) {
  let draft = initial, tail = Promise.resolve(), locked = false;
  function run(work) {
    if (locked) return Promise.reject(new Error('同步中，請稍後再試。'));
    const job = tail.then(async () => {
      const docs = unpack(draft.work,Timestamp);
      const touched = new Set();
      function write(ref, value) {
        const path = ref.path;
        if (path.startsWith(draft.root+'/alerts/')) return;
        if (path!==draft.root && (!path.startsWith(draft.root+'/') || !editable.includes(path.split('/')[2])))
          throw new Error('這項操作需要網路。');
        touched.add(path);
        if (value === undefined) delete docs[path];
        else docs[path] = value;
      }
      const result = await work({
        get: async ref=>({ref,id:ref.id,exists:()=>!!docs[ref.path],data:()=>docs[ref.path]}),
        set(ref,data,options) { write(ref,options?.merge ? {...docs[ref.path],...data} : data); },
        delete(ref) { write(ref,undefined); },
        update(ref,fields) {
          if (!docs[ref.path]) throw new Error('本機缺少這筆資料，請連線後再試。');
          for (const [key,v] of Object.entries(fields)) {
            const keys = key.split('.');
            let target = docs[ref.path];
            for (const k of keys.slice(0,-1)) target = target[k] ??= {};
            target[keys.at(-1)] = v;
          }
          write(ref,docs[ref.path]);
        },
      });
      if (touched.size) {
        const next = {...draft,work:pack(docs),count:draft.count+1,id:crypto.randomUUID()};
        await persist(next,draft.id);
        draft = next;
        changed(touched);
      }
      return result;
    });
    tail = job.catch(()=>{});
    return job;
  }
  return {run,get value(){return draft;}, async freeze(){locked=true;await tail;return draft;},replace(next){draft=next;},resume(){locked=false;}};
}
export function changedPaths({base,work,root}) {
  return [...new Set([...Object.keys(base),...Object.keys(work)])].filter(p=>p!==root&&!equal(base[p],work[p]));
}
// Put a conflicting draft on top of the cloud version it replaces, so syncDraft can commit it.
// The local version wins. Payments, notes and matches that only the cloud has are kept, except for
// players missing from the local roster and matches still running on the local board.
export function rebaseDraft(draft, cloud) {
  const {root} = draft, local = draft.work[root], remote = cloud[root];
  if (!remote || (local.session?.id||null)!==(remote.session?.id||null))
    throw new Error('雲端的場次已結束或切換，無法用本機版本覆蓋。請下載本機紀錄並改用雲端。');
  const session = remote.session?.id;
  const base = {...cloud}, work = {};
  const running = new Set(Object.values(local.courts||{}).map(court=>court.match?.matchId));
  for (const path of new Set([...Object.keys(cloud),...Object.keys(draft.work)])) {
    if (path===root) continue;
    const [,,collection,id] = path.split('/');
    const mine = draft.work[path];
    if (['memberDetails','hostNotes'].includes(collection) && !Object.hasOwn(local.players,id)) continue;
    if (mine) {
      work[path] = mine;
      // Bindings and unedited matches of other sessions were not read again.
      if (!cloud[path] && equal(mine,draft.base[path]) && (collection==='slots' || collection==='matchHistory' && mine.session!==session)) base[path] = mine;
    } else if (!draft.base[path] && !(collection==='matchHistory' && running.has(id))) work[path] = cloud[path];
  }
  const room = {...local};
  for (const key of ['owner','joinCode','session','sessionsReady','lastUsedAt','offlineCommit','historyRevision']) {
    if (Object.hasOwn(remote,key)) room[key] = remote[key];
    else delete room[key];
  }
  const next = {...draft,base,work,id:crypto.randomUUID()};
  if (changedPaths(next).some(p=>p.startsWith(root+'/matchHistory/'))) room.historyRevision = (remote.historyRevision||0)+1;
  if (session) {
    room.historyCounts = {};
    for (const [path,match] of Object.entries(work)) {
      if (!path.startsWith(root+'/matchHistory/') || match.session!==session) continue;
      for (const id of new Set(match.players.filter(Boolean).map(p=>p.id))) room.historyCounts[id] = (room.historyCounts[id]||0)+1;
    }
  }
  work[root] = room;
  return next;
}
export async function syncDraft(tx, draft, reference, Timestamp, now, removed) {
  const {base,work,root,id} = draft;
  const cloud = pack((await tx.get(reference(root))).data());
  if (cloud && cloud.offlineCommit === id) return;
  const conflict = () => {throw Object.assign(new Error('雲端資料已有變更，已保留本機排點，尚未覆蓋雲端。'),{code:'conflict'});};
  const strip = ({lastUsedAt,...rest})=>rest;
  if (!cloud || !equal(strip(cloud),strip(base[root]))) conflict();
  const paths = changedPaths(draft);
  for (const path of paths) {
    if (!path.startsWith(root+'/') || !editable.includes(path.split('/')[2])) conflict();
    if (!equal(pack((await tx.get(reference(path))).data()),base[path])) conflict();
  }
  // Members bound to a player deleted offline are released, as an online delete does.
  const deleted = data=>Object.keys(data.playerDetails||{}).filter(player=>data.playerDetails[player].attendance==='removed');
  const before = new Set(deleted(base[root])), bindings = [];
  for (const player of deleted(work[root])) {
    if (before.has(player)) continue;
    const uid = (await tx.get(reference(root+'/slots/'+player))).data()?.uid;
    if (uid) bindings.push(root+'/slots/'+player,root+'/claims/'+uid);
  }
  const changes = Object.fromEntries(Object.entries(work[root]).filter(([k,v])=>!equal(base[root][k],v)));
  if ('historyRevision' in changes) changes.historyRevision = (cloud.historyRevision || 0)+1;
  const dropped = Object.fromEntries(Object.keys(base[root]).filter(k=>!Object.hasOwn(work[root],k)).map(k=>[k,removed]));
  tx.update(reference(root),{...unpack(changes,Timestamp),...dropped,lastUsedAt:now,offlineCommit:id});
  for (const path of paths) {
    if (work[path]) tx.set(reference(path),unpack(work[path],Timestamp));
    else tx.delete(reference(path));
  }
  for (const path of bindings) tx.delete(reference(path));
}
