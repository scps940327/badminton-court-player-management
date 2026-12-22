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
        if (path!==draft.root && (!path.startsWith(draft.root+'/') || !['memberDetails','matchHistory'].includes(path.split('/')[2])))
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
  return {run,get value(){return draft;}, async freeze(){locked=true;await tail;return draft;},resume(){locked=false;}};
}
export async function syncDraft(tx, draft, reference, Timestamp, now) {
  const {base,work,root,id} = draft;
  const cloud = pack((await tx.get(reference(root))).data());
  if (cloud && cloud.offlineCommit === id) return;
  const conflict = () => {throw Object.assign(new Error('雲端資料已有變更，已保留本機排點，尚未覆蓋雲端。'),{code:'conflict'});};
  const strip = ({lastUsedAt,...rest})=>rest;
  if (!cloud || !equal(strip(cloud),strip(base[root]))) conflict();
  const paths = [...new Set([...Object.keys(base),...Object.keys(work)])].filter(p=>p!==root&&!equal(base[p],work[p]));
  for (const path of paths) {
    if (!path.startsWith(root+'/') || !['memberDetails','matchHistory'].includes(path.split('/')[2])) conflict();
    if (!equal(pack((await tx.get(reference(path))).data()),base[path])) conflict();
  }
  const changes = Object.fromEntries(Object.entries(work[root]).filter(([k,v])=>!equal(base[root][k],v)));
  if ('historyRevision' in changes) changes.historyRevision = (cloud.historyRevision || 0)+1;
  tx.update(reference(root),{...unpack(changes,Timestamp),lastUsedAt:now,offlineCommit:id});
  for (const path of paths) {
    if (work[path]) tx.set(reference(path),unpack(work[path],Timestamp));
    else tx.delete(reference(path));
  }
}
