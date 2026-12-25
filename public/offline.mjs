let database;
function openBackups() {
  if (!database) database = new Promise((resolve, reject) => {
    const request = indexedDB.open('yongzhi-room-backups', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('copies');
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('無法開啟備份'));
    request.onsuccess = () => resolve(request.result);
  });
  return database;
}

async function transact(mode, work, options) {
  const db = await openBackups();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('copies', mode, options);
    const result = work(tx.objectStore('copies'));
    tx.oncomplete = () => resolve(result?.result);
    tx.onabort = () => reject(tx.error);
  });
}

export function backupScope(uid, member, room) {
  return [uid, member ? 'member' : 'host', room || 'entry'];
}
export function readBackup(key) {
  return transact('readonly', store => store.get(key));
}
export function saveBackup(key, part, value, at = Date.now()) {
  return transact('readwrite', store => {
    const read = store.get(key);
    read.onsuccess = () => {
      const record = read.result || {key};
      record[part] = {at, value};
      store.put(record, key);
    };
  });
}
export function removeBackup(key) {
  return transact('readwrite', store => {
    const read=store.get(key);
    read.onsuccess=()=>{if (!read.result?.pending) store.delete(key);};
  });
}
export function clearAccount(uid) {
  return transact('readwrite', store => {
    const cursor=store.openCursor(IDBKeyRange.bound([uid],[uid,[]]));
    cursor.onsuccess=()=>{const c=cursor.result;if(c){if(!c.value.pending)c.delete();c.continue();}};
  });
}
export function listBackups(uid) {
  return transact('readonly', store => store.getAll(IDBKeyRange.bound([uid,'host'],[uid,'host',[]])));
}

export function connectionState({online, verified, failed, pending, recovering}) {
  if (!online) return 'offline';
  if (failed) return 'failed';
  if (!verified) return recovering ? 'reconnecting' : 'connecting';
  return pending ? 'syncing' : 'synced';
}

const labels = { offline:'離線', reconnecting:'重新連線中', connecting:'連線中', failed:'同步失敗', syncing:'同步中', synced:'已同步' };
export const localTime = value => value ? new Date(value).toLocaleString('zh-TW', {
  timeZone:'Asia/Taipei', hourCycle:'h23', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit',
}) : '尚無紀錄';

export const isNetworkError = error => ['unavailable','deadline-exceeded'].includes(error?.code);
// The job itself cannot be cancelled. It may still settle after the deadline.
export function withDeadline(job, ms) {
  let timer;
  return Promise.race([job, new Promise((_,reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('網路沒有回應。'),{code:'deadline-exceeded'})),ms);
  })]).finally(() => clearTimeout(timer));
}

export function createMonitor({toast, offline, restored, probe, resolveConflict, watching = () => false}) {
  const state = {online:navigator.onLine, verified:false, failed:false, pending:0, recovering:false};
  let count=0, conflict=false, syncing=false, editing=false;
  let syncedAt, backupAt, backupFailed = false, shellReady = false, probing = false, paused = false;
  let grace, retry, observed = false;
  const badge = document.createElement('button');
  badge.type = 'button';
  badge.className = 'sync-badge';
  badge.setAttribute('aria-live','polite');
  badge.title = '查看連線與備份狀態';
  document.querySelector('header').append(badge);
  const dialog = document.createElement('dialog');
  dialog.className = 'sync-dialog';
  dialog.innerHTML = '<div class="dialog-heading"><h2>連線與備份</h2><button type="button" aria-label="關閉視窗">×</button></div><dl></dl><button type="button">重新檢查</button>';
  document.body.append(dialog);
  dialog.querySelector('button').onclick = () => dialog.close();
  dialog.onclick = event => { if (event.target === dialog) dialog.close(); };
  dialog.lastElementChild.onclick = () => check(true);
  badge.onclick = () => { if(conflict) return resolveConflict(); render(); dialog.showModal(); };
  function render() {
    const kind = connectionState(state);
    badge.dataset.state = conflict || backupFailed ? 'failed' : syncing ? 'syncing' : kind;
    badge.textContent = (conflict ? '同步衝突 · '+count+' 筆' : editing ? (syncing ? '同步中' : '本機排點')+' · '+count+' 筆待同步' : labels[kind]) + (backupFailed ? ' · 備份失敗' : '');
    const dl = dialog.querySelector('dl');
    dl.replaceChildren();
    for (const [label, value] of [
      ['本機待同步', count+' 筆'], ['裝置網路',state.online ? '已連線' : '離線'], ['雲端同步', labels[kind]],
      ['最後確認', localTime(syncedAt)], ['處理中寫入',state.pending + ' 筆'],
      ['本機備份',backupFailed ? '儲存失敗' : localTime(backupAt)],
      ['離線網頁',shellReady ? '已快取' : '尚未就緒'],
    ]) {
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = label;
      dd.textContent = value;
      dl.append(dt,dd);
    }
  }
  function pause() {
    if (paused) return;
    paused = true;
    state.recovering = true;
    state.verified=false;
    render();
    offline();
    retry = setInterval(() => { if (!document.hidden) check(); }, 30000);
  }
  function confirm() {
    if (!navigator.onLine) return;
    clearTimeout(grace);
    grace=undefined;
    state.online=true;
    if (paused) {
      if (!state.pending) restored();
      return;
    }
    state.verified = observed = true;
    if (!state.pending && !state.failed) syncedAt = Date.now();
    render();
  }
  function disconnected() {
    state.online = navigator.onLine;
    state.verified = false;
    state.recovering = observed || paused;
    render();
    if (!state.online) pause();
    else if (!grace || observed) {
      clearTimeout(grace);
      grace = setTimeout(pause, observed ? 4500 : 10000);
    }
  }
  async function check(manual = false, idle = false) {
    if (probing || !navigator.onLine) return;
    probing = true;
    dialog.lastElementChild.disabled = true;
    const answer = () => withDeadline(probe(), idle ? 6000 : 7000);
    try {
      // One slow answer is not an outage, so an idle check asks twice.
      await (idle ? answer().catch(error => {
        if (error?.code === 'permission-denied') throw error;
        return answer();
      }) : answer());
      if (manual && !paused && !state.failed) toast('已確認雲端連線。');
      if (manual) state.failed = false;
      confirm();
    } catch (error) {
      if (error?.code === 'permission-denied') fail(error);
      else if (!idle || !document.hidden) { disconnected(); pause(); }
    } finally {
      probing = false;
      dialog.lastElementChild.disabled = false;
    }
  }
  function fail(error) {
    if (isNetworkError(error)) { disconnected(); return; }
    clearTimeout(grace); grace=undefined;
    state.failed = true;
    render();
  }
  async function write(work) {
    if (paused || !navigator.onLine) throw new Error('此操作需要網路，請連線後再試。');
    state.pending++;
    render();
    try {
      const result = await work();
      state.failed = false;
      if (state.pending === 1) syncedAt = Date.now();
      return result;
    } catch (error) {
      if (error?.code && !paused) fail(error);
      throw error;
    } finally {
      state.pending--;
      render();
      if (paused && !state.pending && navigator.onLine) check();
    }
  }
  window.addEventListener('offline',disconnected);
  window.addEventListener('online',() => { state.online = true; render(); check(); });
  document.addEventListener('visibilitychange',() => { if (!document.hidden && paused) check(); });
  setInterval(() => { if (!paused && !document.hidden && watching()) check(false,true); }, 30000);
  window.addEventListener('beforeunload', event => {
    if (state.pending && !paused) { event.preventDefault(); event.returnValue = ''; }
  });
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js', {updateViaCache:'none'}).then(() => navigator.serviceWorker.ready)
      .then(() => { shellReady = true; render(); }).catch(() => toast('離線網頁快取失敗，請保持連線。','error'));
  }
  render();
  return {
    write, fail, confirm, disconnected, check, pause,
    draft(n,blocked,busy=false){editing=true;count=n;conflict=blocked;syncing=busy;render();},
    get paused() { return paused; },
    get observed() { return observed; },
    backup(at) { backupAt = at; backupFailed = false; render(); },
    backupError() { if (!backupFailed) toast('無法儲存本機備份，請確認瀏覽器空間。','error'); backupFailed = true; render(); },
  };
}

// Compare the last draft token inside the same IDB transaction as the write.
// archive: true keeps the current draft, a record keeps that record instead.
export async function replacePending(key, expected, value, archive=false) {
  let stale = false;
  await transact('readwrite', store=>{
    const read = store.get(key);
    read.onsuccess = ()=>{
      const row = read.result || {key};
      if (row.pending?.value.id !== expected) { stale=true; return; }
      if (archive) row.archives = [...(row.archives||[]),archive === true ? row.pending : archive];
      if (value) row.pending = {at:Date.now(),value};
      else {
        if (!archive && row.pending) {
          const {work,root,id,base}=row.pending.value;
          const raw={...work[root],offlineCommit:id};
          if (raw.historyRevision!==base[root].historyRevision) raw.historyRevision=(base[root].historyRevision||0)+1;
          const at=Date.now();
          row.room={at,value:{...row.room?.value,raw,name:raw.name||row.room?.value.name}};
          for(const [part,collection] of [['payments','memberDetails'],['notes','hostNotes'],['games','matchHistory']]){
            row[part]={at,value:Object.fromEntries(Object.entries(work).filter(([path])=>path.startsWith(root+'/'+collection+'/')))};
          }
        }
        delete row.pending;
      }
      store.put(row,key);
    };
  }, {durability:'strict'});
  if (stale) throw new Error('另一個分頁已修改排點，請重新整理。');
}
