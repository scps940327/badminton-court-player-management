import { createDraft, pack, unpack, syncDraft, rebaseDraft, changedPaths } from './local-room.mjs?v=103';
import { replacePending, createMonitor, withDeadline, isNetworkError, backupScope, saveBackup, readBackup, listBackups, removeBackup, clearAccount, localTime } from './offline.mjs?v=102';
import { parsePlayerInput } from './player-input.mjs';
import { advanceQueue, planQueuePlacement } from './queue.mjs';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import { getAuth, connectAuthEmulator, onAuthStateChanged, signInAnonymously, signInWithCustomToken, signOut } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import { getFirestore, connectFirestoreEmulator, waitForPendingWrites, Timestamp, collection, doc, getDoc, getDocFromServer, getDocsFromServer, limit, onSnapshot, orderBy, query, where, runTransaction as firebaseTransaction, serverTimestamp as cloudTime, setDoc as firebaseSet, deleteDoc as firebaseDelete, deleteField } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';
import { firebaseConfig, useEmulators } from './config.mjs?v=100';
import { checkinReport, csvBytes, excelBlob, downloadReport, printReport } from './checkin-export.mjs?v=101';
import { priorityForPlayer, summarizeMatches, chooseDoubles } from './auto-pairing.mjs';
import { listVenues, searchVenues, rememberVenue } from './venues.mjs?v=101';
import { taipeiDay, toDateInput, fromDateInput, sessionLabel, sessionTimeLabel, sessionTimes, nextSessionTimes, sessionPlan, levelLabel, highestLevel, weeklyDates, boardDetails, privateDetails, archiveRoster, legacySessions } from './sessions.mjs?v=102';
import { lineConfig } from './line-config.mjs?v=100';
import { lineEnabled, lineCallback, isLineAccount, pendingLineSession, beginLineLogin, exchangeLineLogin, finishLineSession } from './line-login.mjs?v=100';

const lineSession = pendingLineSession();
const member = new URL(location.href).searchParams.has('join');
const auth = getAuth(initializeApp(firebaseConfig, member ? 'member' : 'host'));
// Use the same app instance for Auth and Firestore so requests carry the right identity.
const store = getFirestore(auth.app);
if (useEmulators) {
  connectAuthEmulator(auth, 'http://' + location.hostname + ':9099', { disableWarnings: true });
  connectFirestoreEmulator(store, location.hostname, 8080);
}
const title = document.querySelector('#title');
const content = document.querySelector('#content');
document.querySelector('#mode').textContent = member ? '團員頁' : '';

function element(tag, text, ...children) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  node.append(...children);
  return node;
}

// The board ignores taps while an operation waits for the cloud, so say so once it takes a while.
let waiting = 0, waitingTimer, waitingNotice;
function noteWaiting() {
  if (!waiting++) waitingTimer = setTimeout(() => {
    waitingNotice = element('div', '等待網路回應中，請稍候…');
    waitingNotice.className = 'waiting-notice';
    waitingNotice.setAttribute('role', 'status');
    document.body.append(waitingNotice);
    // The top layer keeps the notice above open dialogs.
    if (typeof waitingNotice.showPopover === 'function') {
      waitingNotice.setAttribute('popover', 'manual');
      waitingNotice.showPopover();
    }
  }, 1000);
  return () => {
    if (--waiting) return;
    clearTimeout(waitingTimer);
    waitingNotice?.remove();
    waitingNotice = undefined;
  };
}

let visibleToast;
let toastExpiry;

function toast(message, kind = 'success') {
  const duration = 5000;
  clearTimeout(toastExpiry);
  visibleToast?.remove();
  const progress = element('div');
  progress.className = 'toast-progress';
  progress.setAttribute('aria-hidden', 'true');
  const panel = element('div', '', element('span', String(message)), progress);
  panel.className = 'toast toast-' + kind;
  panel.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  panel.style.setProperty('--toast-duration', duration + 'ms');
  if (typeof panel.showPopover === 'function') {
    panel.setAttribute('popover', 'manual');
    document.body.append(panel);
    panel.showPopover();
  } else {
    (document.querySelector('dialog[open]') || document.body).append(panel);
  }
  visibleToast = panel;
  toastExpiry = setTimeout(() => {
    panel.remove();
    visibleToast = null;
  }, duration);
}

function toastError(error) {
  toast(error?.code === 'permission-denied'
    ? '資料存取遭拒。請確認房間已開放，且 Firebase 已部署專案的權限規則。'
    : isNetworkError(error) ? '網路沒有回應，請確認連線後再試。'
    : error?.message || String(error), 'error');
}

let validationShown = false;
document.addEventListener('invalid', event => {
  event.preventDefault();
  if (validationShown) return;
  validationShown = true;
  event.target.focus();
  toast(event.target.validationMessage, 'error');
  queueMicrotask(() => { validationShown = false; });
}, true);

function dismissibleDialog(...children) {
  const dialog = element('dialog', '', ...children);
  let startedOutside = false;
  function isBackdrop(event) {
    if (event.target !== dialog) return false;
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    return event.clientX < left || event.clientX >= right ||
      event.clientY < top || event.clientY >= bottom;
  }
  dialog.addEventListener('pointerdown', event => {
    startedOutside = isBackdrop(event);
  });
  dialog.addEventListener('pointercancel', () => { startedOutside = false; });
  dialog.addEventListener('click', event => {
    if (startedOutside && isBackdrop(event)) dialog.close();
    startedOutside = false;
  });
  dialog.addEventListener('close', () => { startedOutside = false; });
  return dialog;
}

function button(text, action, secondary = false) {
  const node = element('button', text);
  node.type = 'button';
  if (secondary) node.className = 'secondary';
  node.onclick = () => perform(node, action);
  return node;
}

const pendingControls = new WeakSet();

async function perform(control, action) {
  if (pendingControls.has(control)) return;
  pendingControls.add(control);
  const disableWhilePending = !control.closest('.court-card');
  if (disableWhilePending) control.disabled = true;
  else control.setAttribute('aria-busy', 'true');
  try {
    await action();
  } catch (error) {
    toastError(error);
  } finally {
    pendingControls.delete(control);
    if (disableWhilePending) control.disabled = false;
    else control.removeAttribute('aria-busy');
  }
}

function field(label, input) {
  return element('label', label, input);
}

function form(label, fields, action) {
  const submit = element('button', label);
  const node = element('form', '', ...fields, submit);
  node.onsubmit = event => {
    event.preventDefault();
    perform(submit, action);
  };
  return node;
}

const params = new URL(location.href).searchParams;

function rememberTab(tab) {
  const url = new URL(location.href);
  if (url.searchParams.get('tab') === tab) return;
  if (tab === null) url.searchParams.delete('tab');
  else url.searchParams.set('tab', tab);
  window.history.replaceState(window.history.state, '', url);
}

const storageKey = 'badminton.hostRoom';
const roomId = member ? params.get('join') : params.get('host') ||
  (params.has('entry') ? null : localStorage.getItem(storageKey));
const subscriptions = new Set();

const checkinHeaders = ['球員', '付款方式', '付款金額（NT$）', '報到時間', '已報到', '備註'];

// A player deleted from the live session stays in the room and returns with the next session.
function removedFromSession(data, id) {
  return data.playerDetails?.[id]?.attendance === 'removed';
}

function sessionPlayers(data) {
  return Object.fromEntries(Object.entries(data.players).filter(([id]) => !removedFromSession(data, id)));
}

function orderedCheckin(data) {
  const names = Object.entries(sessionPlayers(data)).sort(([, a], [, b]) => a.localeCompare(b, 'zh-Hant'));
  const ids = new Set(names.map(([id]) => id));
  const ordered = [...new Set(Array.isArray(data.checkinOrder) ? data.checkinOrder : [])].filter(id => ids.delete(id));
  return [...ordered, ...names.map(([id]) => id).filter(id => ids.has(id))];
}

function downloadCheckin(format, name, rows, heldAt) {
  const { title, filename, exportedAt } = checkinReport(name, new Date(), heldAt);
  if (format === 'pdf') printReport(title, rows, filename, exportedAt);
  else if (format === 'xlsx') downloadReport(excelBlob(rows, title, exportedAt), filename + '.xlsx');
  else downloadReport(csvBytes([[title, '', '', '', '', ''], [exportedAt, '', '', '', '', ''], ...rows]), filename + '.csv', 'text/csv;charset=utf-8');
}

let backupUser, backupKey, offlineTimer, recoveryGeneration = 0;
const offlinePage = element('div');
offlinePage.id = 'offline-view';
offlinePage.hidden = true;
document.body.append(offlinePage);

const connection = createMonitor({
  toast, offline: () => { opening=openOffline().catch(toastError); }, restored: reconnect, resolveConflict:showConflict,
  watching: () => !member && hostMounted && !localBoard,
  probe: async () => {
    await auth.authStateReady();
    if (!auth.currentUser) await signInAnonymously(auth);
    await getDocFromServer(hostRoomReference(auth.currentUser.uid, '_connection'));
  },
});

const tracked = operation => (...args) => connection.write(() => operation(...args));
let localBoard, hostMounted = false, opening, syncing = false, conflict = false;
const watchers = new Set();
const serverTimestamp = () => localBoard ? Timestamp.now() : cloudTime();
// Never hold the board on a silent network. The abandoned request stays counted as pending until
// it settles, so reconnect waits for it and syncDraft compares the cloud with the local baseline.
async function bounded(job) {
  if (member || !roomId) return job;
  const settled = noteWaiting();
  try { return await withDeadline(job,8000); }
  catch(error) {
    if (!isNetworkError(error)) throw error;
    connection.pause();
    await opening;
    throw new Error(localBoard ? '網路沒有回應，已切換為本機排點。請先確認剛才的操作是否生效，再重試。'
      : '網路沒有回應，請確認剛才的操作是否生效後再試。');
  } finally { settled(); }
}
async function runTransaction(db,work) {
  if (connection.paused) await opening;
  if (localBoard) return localBoard.run(work);
  const online=()=>{ if (connection.paused) throw new Error('切換至本機排點，請重試剛才的操作。'); };
  return bounded(connection.write(()=>firebaseTransaction(db,async tx=>{
    online();
    const result=await work(tx);
    online();
    return result;
  })));
}
async function setDoc(...args) {
  if (connection.paused) await opening;
  return localBoard ? localBoard.run(tx=>tx.set(...args)) : tracked(firebaseSet)(...args);
}
// A queued update would land late whatever happened since. A transaction is dropped or refused.
function updateDoc(ref,fields) {
  return runTransaction(store,async tx=>{ await tx.get(ref); tx.update(ref,fields); });
}
const deleteDoc = tracked(firebaseDelete);
const docsByPath = snapshot=>Object.fromEntries(snapshot.docs.map(d=>[d.ref.path,pack(d.data())]));
function localSnapshot(path,ids=[]) {
  const rows = localBoard.value.work;
  const metadata = {fromCache:true,local:true,hasPendingWrites:false};
  function record(key) {
    const ref = doc(store,key);
    return {metadata,ref,id:ref.id,data:()=>unpack(rows[key],Timestamp),exists:()=>!!rows[key]};
  }
  if (path.split('/').length%2===0) return record(path);
  let docs = Object.keys(rows).filter(k=>k.startsWith(path+'/')).map(record);
  if (path.endsWith('/matchHistory')) {
    docs = docs.filter(d=>ids.every(id=>d.data().players.some(p=>p?.id===id)))
      .sort((a,b)=>b.data().startedAt.toMillis()-a.data().startedAt.toMillis());
  }
  return {metadata,docs,size:docs.length,empty:!docs.length};
}
function refreshLocal(touched) {
  for (const w of [...watchers]) {
    if (!watchers.has(w)) continue;
    if (!touched || [...touched].some(p=>p===w.path || p.slice(0,p.lastIndexOf('/'))===w.path))
      w.next(localSnapshot(w.path,w.ids));
  }
  connection.draft(localBoard.value.count,conflict);
}
async function openOffline() {
  if (localBoard) return;
  if (!member && roomId && backupUser) {
    const key = backupKey;
    const copy = await readBackup(key).catch(()=>null);
    if (key!==backupKey) return;
    if (copy?.room?.value.raw || copy?.pending) {
      const root = 'rooms/'+roomId;
      const base = {[root]:copy.room?.value.raw,...copy.payments?.value,...copy.notes?.value,...copy.games?.value,...copy.bindings?.value};
      const initial = copy.pending?.value || {root,base,work:base,count:0};
      localBoard = createDraft({initial,Timestamp,
        persist:async(next,id)=>{
          try { await replacePending(key,id,next); connection.backup(Date.now()); }
          catch(error){ connection.backupError(); throw error; }
        },changed:refreshLocal});
      connection.backup(copy.pending?.at || copy.room.at);
      document.body.classList.remove('backup-mode');
      offlinePage.hidden=true;
      if (!hostMounted) hostView(doc(store,root),backupUser,true);
      else refreshLocal();
      connection.draft(initial.count,false);
      if (!copy.games || !copy.payments || !copy.notes) toast('本機排點已啟用，部分報到或今日紀錄尚未備份，請核對資料。','error');
      else toast('已切換為本機排點。團員通知暫停，請用同一台裝置操作。');
      return;
    }
  }
  await showBackup();
}
async function reconnect() {
  await opening;
  if (syncing || conflict || !navigator.onLine) return;
  syncing=true;
  try {
    if (localBoard) {
      if (auth.currentUser?.uid!==backupKey[0]) throw new Error('登入身分已變更。');
      const draft=await localBoard.freeze();
      if (draft.count) {
        connection.draft(draft.count,false,true);
        await firebaseTransaction(store,async tx=>{
          await syncDraft(tx,draft,path=>doc(store,path),Timestamp,cloudTime(),deleteField());
          if (!navigator.onLine) throw new Error('連線中斷');
        },{maxAttempts:2});
        await replacePending(backupKey,draft.id,null);
      }
    }
    sessionStorage.setItem('yongzhi.reconnected','1');
    location.reload();
  } catch(error) {
    localBoard?.resume();
    syncing=false;
    conflict=error.code==='conflict';
    connection.draft(localBoard?.value.count||0,conflict);
    if (conflict) showConflict();
    else toast('同步未完成，修改已留在本機。請稍後重試。','error');
  }
}
// The room is read first, so any later change to it makes syncDraft report a conflict.
async function readCloud(draft) {
  const room=doc(store,draft.root);
  const data=(await getDocFromServer(room)).data();
  const cloud={[draft.root]:pack(data)};
  const session=data?.session?.id;
  for (const snapshot of await Promise.all([getDocsFromServer(collection(room,'memberDetails')),
    getDocsFromServer(collection(room,'hostNotes')),
    ...(session ? [getDocsFromServer(query(collection(room,'matchHistory'),where('session','==',session)))] : [])]))
    Object.assign(cloud,docsByPath(snapshot));
  const others=changedPaths(draft).filter(path=>path.startsWith(draft.root+'/matchHistory/') && !cloud[path]);
  for (const entry of await Promise.all(others.map(path=>getDocFromServer(doc(store,path)))))
    if (entry.exists()) cloud[entry.ref.path]=pack(entry.data());
  return cloud;
}
async function overwriteCloud(box) {
  const draft=await localBoard.freeze();
  try {
    const cloud=await withDeadline(readCloud(draft),15000);
    const next=rebaseDraft(draft,cloud);
    if (!confirm('確定用本機版本覆蓋雲端？其他裝置在這段期間的修改會被取代。雲端目前的版本會先封存在這台裝置。')) return;
    await replacePending(backupKey,draft.id,next,{at:Date.now(),value:{root:draft.root,work:cloud,count:0,cloud:true}});
    localBoard.replace(next);
  } finally { localBoard.resume(); }
  conflict=false;
  connection.draft(localBoard.value.count,false);
  box.close();
  await reconnect();
}
function showConflict() {
  const box = dismissibleDialog();
  box.append(dialogHeading('雲端與本機排點不同',box),
    element('p','兩份資料都已保留。可以繼續在這台裝置排點、用本機版本覆蓋雲端，或下載本機紀錄後改用雲端。下載檔包含球員與收費資料，請妥善保管。'),
    button('繼續本機排點',()=>box.close()),
    button('用本機版本覆蓋雲端',()=>overwriteCloud(box),true),
    button('下載本機紀錄並改用雲端',async()=>{
      if (!confirm('確定切換至雲端？本機修改會封存，不再自動同步。')) return;
      const draft=await localBoard.freeze();
      try {
        const link=element('a');
        link.href=URL.createObjectURL(new Blob([JSON.stringify(draft.work,null,2)],{type:'application/json'}));
        link.download='永支排點-'+Date.now()+'.json';
        link.click();
        setTimeout(()=>URL.revokeObjectURL(link.href),30000);
        await replacePending(backupKey,draft.id,null,true);
        location.reload();
      } catch(error){localBoard.resume();throw error;}
    },true));
  document.body.append(box);
  box.onclose=()=>box.remove();
  box.showModal();
}

function rememberPart(part, value) {
  if (!backupKey) return;
  const key = backupKey;
  const at = Date.now();
  saveBackup(key, part, value, at).then(() => {
    if (key === backupKey && (part === 'room' || part === 'entry')) connection.backup(at);
  }).catch(() => connection.backupError());
}

function observeConnection(snapshot) {
  if (snapshot.metadata.local || localBoard) return false;
  if (snapshot.metadata.fromCache) {
    connection.disconnected();
    return false;
  }
  if (snapshot.metadata.hasPendingWrites) return false;
  connection.confirm();
  if (sessionStorage.getItem('yongzhi.reconnected')) {
    sessionStorage.removeItem('yongzhi.reconnected');
    toast('已重新連線，已取得雲端最新資料。');
  }
  return true;
}

function backupRoom(data, id) {
  const courts = orderedCourts(roomCourts(data)).map(([, court]) => ({
    label: court.label,
    start: court.match?.startedAt?.toMillis() || null,
    names: (court.match?.teams || [null,null,null,null]).map(pid => data.players[pid] || ''),
  }));
  const summary = { name: roomName(id, data), courts, open: data.open };
  if (!member) {
    summary.raw = pack(data);
  }
  rememberPart('room', summary);
}

async function showBackup() {
  const generation = ++recoveryGeneration;
  clearInterval(offlineTimer);
  document.body.classList.add('backup-mode');
  for (const dialog of document.querySelectorAll('dialog[open]:not(.sync-dialog)')) dialog.close();
  offlinePage.hidden = false;
  const retry = button('重新連線', () => connection.check(true), true);
  const bar = element('div','', element('strong',member ? '離線唯讀' : '本機備份'),retry);
  bar.className = 'backup-bar';
  if (!member && roomId) bar.append(button('房間列表',returnToEntry,true));
  const view = element('div');
  offlinePage.replaceChildren(bar,view);
  view.textContent = '讀取本機備份中…';
  try {
    if (!backupUser) {
      view.textContent = '此瀏覽器尚未完成登入，請連網後再試。';
      return;
    }
    if (!roomId && !member) {
      const rooms = (await listBackups(backupUser.uid)).filter(r => r.room).sort((a,b)=>b.room.at-a.room.at);
      view.replaceChildren(element('h2','本機已備份房間'));
      if (!rooms.length) view.append(element('p','尚無可離線查看的房間，請先連網開啟房間。'));
      for (const item of rooms) {
        view.append(element('section','',button(item.room.value.name, () => {
          location.search = hostRoomUrl(item.key[2]);
        }),element('small',item.pending ? item.pending.value.count+' 筆待同步' : '備份於 '+localTime(item.room.at))));
      }
      return;
    }
    const copy = await readBackup(backupKey);
    if (generation !== recoveryGeneration) return;
    if (!copy?.room) {
      view.textContent = '此裝置尚無這間房的備份。請連網開啟房間，完成首次同步。';
      return;
    }
    connection.backup(copy.room.at);
    const data = copy.room.value;
    const banner = element('p', '備份於 ' + localTime(copy.room.at) + '，畫面可能與現場不同。離線時無法編輯或收發通知。');
    view.replaceChildren(element('h2',data.name),banner);
    const grid = element('div');
    grid.className = 'court-grid';
    const clocks = [];
    for (const court of [...data.courts,...(data.queues || [])]) {
      const queued = !Object.hasOwn(court,'start');
      const clock = element('small',queued ? '預排' : court.names.some(Boolean) ? '排點中' : '空場');
      if (court.start) clocks.push([clock,court.start]);
      const card = element('section','',element('h3',court.label),clock);
      card.className = 'court-card ' + (queued ? 'queued-court' : 'live-court');
      for (const start of [0,2]) {
        const side = element('div','',...court.names.slice(start,start+2).map(name=>element('span',name || '—')));
        side.className = 'backup-side';
        card.append(side);
      }
      grid.append(card);
    }
    function tick() {
      for (const [clock,start] of clocks) {
        const seconds = Math.max(0,Math.floor((Date.now()-start)/1000));
        clock.textContent = seconds >= matchTimeLimit ? '已超時' : durationText(seconds) + '（估計）';
      }
    }
    tick();
    if (clocks.length) offlineTimer = setInterval(tick,1000);
    view.append(grid);
  } catch {
    view.textContent = '無法讀取本機備份。請檢查瀏覽器儲存權限並重新連線。';
  }
}


function listen(ref, next, failure = toastError, options = {}, ids) {
  const w = {path:ids ? 'rooms/'+roomId+'/matchHistory' : ref.path, next, ids};
  const host = !member && roomId && w.path?.startsWith('rooms/'+roomId);
  if (host) watchers.add(w);
  let unsubscribe;
  if (localBoard && host) {
    queueMicrotask(()=>{ if(watchers.has(w)) next(localSnapshot(w.path,ids)); });
  } else unsubscribe = onSnapshot(ref, options, snap=>{
    if (!localBoard && !(host && connection.paused)) next(snap);
  }, error => {
    if (localBoard || (host && connection.paused)) return;
    if (error.code === 'unavailable') connection.disconnected();
    else if (error.code === 'permission-denied' && !failure.expectsDenial) connection.fail(error);
    failure(error);
  });
  const stop=()=>{unsubscribe?.();watchers.delete(w);subscriptions.delete(stop);};
  subscriptions.add(stop);
  return stop;
}

function clearSubscriptions() {
  for (const stop of subscriptions) stop();
  subscriptions.clear();
}

function hostRoomUrl(id) {
  return '?host=' + id;
}

const codeKey = 'badminton.hostCode';

const recentRoomsKey = 'badminton.recentRooms';

function hostRoomReference(uid, id) {
  return doc(store, 'accounts', uid, 'hostRooms', id);
}

// Restore older device entries before the Worker copies the anonymous host registry.
// Firestore validates the host code and management rights, never just the room ID.
async function registerDeviceRoom(uid, id) {
  const room = doc(store, 'rooms', id);
  const saved = localStorage.getItem(codeKey + '.' + id);
  let hostCode;
  if (/^[a-f0-9]{32}$/.test(saved || '')) {
    const alias = await getDocFromServer(doc(store, 'hostCodes', saved));
    if (alias.data()?.room === id) {
      hostCode = saved;
      await setDoc(doc(room, 'hosts', uid), { uid, code: saved });
    }
  }
  const data = (await getDocFromServer(room)).data();
  if (!data || data.purging) throw new Error('房間已不存在。');
  await setDoc(hostRoomReference(uid, id), {
    roomId: id, name: roomName(id, data), joinCode: data.joinCode || '',
    lastUsedAt: serverTimestamp(), ...(hostCode ? { hostCode } : {}),
  }, { merge: true });
}

async function requireSyncedRooms(user) {
  if (connection.paused || !navigator.onLine || (await listBackups(user.uid)).some(r=>r.pending))
    throw new Error('請先連線並同步本機排點，再切換帳號。');
}
async function loginWithRooms(user, actualRoom) {
  await requireSyncedRooms(user);
  const rooms = recentRooms();
  if (user.isAnonymous && rooms.length) {
    const refs = await getDocsFromServer(collection(store, 'accounts', user.uid, 'hostRooms'));
    const known = new Set(refs.docs.map(entry => entry.id));
    // One deleted or inaccessible room must not prevent login to the other rooms.
    const missing = rooms.filter(({ id }) => !known.has(id));
    for (let i = 0; i < missing.length; i += 5) {
      await Promise.allSettled(missing.slice(i, i + 5).map(({ id }) => registerDeviceRoom(user.uid, id)));
    }
  }
  await beginLineLogin(actualRoom);
}

let signingOut = false;
const localBackupKey = id => 'badminton.activeBackup.' + id;

async function preserveHostRoom(room, user, drafts) {
  await waitForPendingWrites(store);
  const id = room.id;
  const [snapshot, reference, grant] = await Promise.all([
    getDocFromServer(room), getDocFromServer(hostRoomReference(user.uid, id)),
    getDocFromServer(doc(room, 'hosts', user.uid)),
  ]);
  const data = snapshot.data();
  if (!data || data.purging || (data.owner !== user.uid && !grant.exists())) {
    throw new Error('無法確認房間管理權限，尚未登出。');
  }
  const codes = new Set([localStorage.getItem(codeKey + '.' + id), reference.data()?.hostCode, grant.data()?.code]);
  let validCode;
  for (const code of codes) {
    if (/^[a-f0-9]{32}$/.test(code || '') &&
        (await getDocFromServer(doc(store, 'hostCodes', code))).data()?.room === id) {
      validCode = code;
      break;
    }
  }
  if (!validCode) throw new Error('找不到有效的團主代碼，為保留管理權限，尚未登出。');
  try {
    // This snapshot is for recovery only. Never overwrite a newer live room with it.
    localStorage.setItem(localBackupKey(id), JSON.stringify({ savedAt: Date.now(), data, drafts }));
    localStorage.setItem(codeKey + '.' + id, validCode);
    localStorage.setItem(storageKey, id);
    rememberRecentRoom(id, data.joinCode, data.name, 'device');
  } catch {
    throw new Error('無法儲存本機備份，請確認瀏覽器儲存空間。尚未登出。');
  }
}

function lineAccountControl(user, actualRoom = null, beforeLogout) {
  if (member || !lineEnabled) return null;
  if (!isLineAccount(user)) {
    const login = button('line登入', () => loginWithRooms(user, actualRoom));
    login.className = 'line-account-button';
    return login;
  }
  const name = element('span', user.displayName || 'LINE 使用者');
  name.className = 'line-display-name';
  const avatar = element('span', 'L');
  avatar.className = 'line-avatar';
  avatar.setAttribute('aria-hidden', 'true');
  const label = element('span', 'line');
  label.className = 'line-label';
  user.getIdTokenResult().then(({ claims }) => {
    name.textContent = claims.lineName || user.displayName || 'LINE 使用者';
    name.title = name.textContent;
    avatar.textContent = Array.from(name.textContent.trim())[0] || 'L';
    if (claims.linePicture?.startsWith('https://')) {
      const photo = new Image();
      photo.alt = '';
      photo.referrerPolicy = 'no-referrer';
      photo.onload = () => avatar.replaceChildren(photo);
      photo.src = claims.linePicture;
    }
  }).catch(toastError);
  const control = element('div', '', name, avatar, label, button('登出', async () => {
    await requireSyncedRooms(user);
    if (beforeLogout) await beforeLogout();
    const rooms = recentRooms();
    const retained = rooms.filter(room => room.source !== 'account');
    signingOut = true;
    try {
      await signOut(auth);
    } catch (error) {
      signingOut = false;
      throw error;
    }
    await clearAccount(user.uid).catch(()=>{});
    for (const room of rooms) {
      if (room.source === 'account') localStorage.removeItem(codeKey + '.' + room.id);
    }
    localStorage.setItem(recentRoomsKey, JSON.stringify(retained));
    if (!actualRoom) localStorage.removeItem(storageKey);
    location.replace(actualRoom ? hostRoomUrl(actualRoom) : '?entry=1');
  }, true));
  control.className = 'line-account-status';
  return control;
}


function recentRooms() {
  const stored = localStorage.getItem(recentRoomsKey);
  if (stored !== null) {
    try {
      const rooms = JSON.parse(stored);
      return Array.isArray(rooms) ? rooms.filter(room => /^[A-Za-z0-9]{20}$/.test(room?.id)) : [];
    } catch {
      return [];
    }
  }
  const prefix = codeKey + '.';
  const rooms = Object.keys(localStorage).filter(key => key.startsWith(prefix))
    .map(key => key.slice(prefix.length)).filter(id => /^[A-Za-z0-9]{20}$/.test(id))
    .map(id => ({ id }));
  localStorage.setItem(recentRoomsKey, JSON.stringify(rooms));
  return rooms;
}

function roomName(id, data = {}) {
  return data.name?.trim() || '房間 ' + (data.joinCode || id.slice(-6));
}

function rememberRecentRoom(id, joinCode, name, source) {
  const recent = recentRooms();
  const previous = recent.find(room => room.id === id);
  const rooms = recent.filter(room => room.id !== id);
  localStorage.setItem(recentRoomsKey, JSON.stringify([{
    id, source: source || previous?.source || (previous ? 'legacy' : 'device'), joinCode: joinCode || previous?.joinCode, name: name ?? previous?.name, openedAt: Date.now(),
  }, ...rooms]));
}

function roomNameDialog(heading, submitLabel, save, extraFields = []) {
  const dialog = dismissibleDialog();
  const name = element('input');
  name.required = true;
  name.maxLength = 40;
  dialog.setAttribute('aria-label', heading);
  dialog.append(dialogHeading(heading, dialog), form(submitLabel, [field('房間名稱', name), ...extraFields], async () => {
    const value = name.value.trim();
    if (!value) throw new Error('請輸入房間名稱。');
    await save(value);
    dialog.close();
  }));
  return { dialog, open(value) {
    name.value = value;
    dialog.showModal();
  } };
}

const usedVenuesKey = 'badminton.venues';
let venueList;

function usedVenues() {
  try {
    const saved = JSON.parse(localStorage.getItem(usedVenuesKey));
    return Array.isArray(saved) ? saved.filter(name => typeof name === 'string') : [];
  } catch {
    return [];
  }
}

// The list is only a shortcut. Any venue can be typed, also when the list fails to load.
function loadVenues() {
  venueList ??= fetch('./venues.json?v=1').then(response => {
    if (!response.ok) throw new Error(String(response.status));
    return response.json();
  }).then(listVenues).catch(() => { venueList = undefined; return []; });
  return venueList;
}

let venueFieldCount = 0;

function venueField(value) {
  const id = 'venue-options-' + ++venueFieldCount;
  const input = element('input');
  input.maxLength = 60;
  input.placeholder = '輸入場館名稱或地區，例如：大安 運動中心';
  input.autocomplete = 'off';
  input.value = value || '';
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', id);
  const options = element('div');
  options.id = id;
  options.className = 'venue-options';
  options.setAttribute('role', 'listbox');
  options.setAttribute('aria-label', '場地建議');
  let active = -1;

  function close() {
    active = -1;
    options.hidden = true;
    options.replaceChildren();
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }
  function choose(name) {
    input.value = name;
    close();
  }
  function highlight(index) {
    active = index;
    [...options.children].forEach((option, at) => option.setAttribute('aria-selected', String(at === index)));
    input.setAttribute('aria-activedescendant', options.children[index].id);
    options.children[index].scrollIntoView({ block: 'nearest' });
  }
  async function suggest() {
    const text = input.value;
    const venues = await loadVenues();
    if (text !== input.value || document.activeElement !== input) return;
    const used = listVenues({ areas: { 用過的場地: usedVenues() } });
    const own = text.trim() ? searchVenues(used, text, 3) : used.slice(0, 5);
    const names = new Set(own.map(venue => venue.name));
    const found = [...own, ...searchVenues(venues, text).filter(venue => !names.has(venue.name))].slice(0, 8);
    close();
    if (!found.length || found.length === 1 && found[0].name === text) return;
    options.replaceChildren(...found.map(({ name, area }, index) => {
      const option = element('div', '', element('span', name), element('small', area));
      option.id = id + '-' + index;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      // Keep the focus in the field, so the list is still there when the tap ends.
      option.onpointerdown = event => event.preventDefault();
      option.onmousedown = event => event.preventDefault();
      option.onclick = event => { event.preventDefault(); choose(name); };
      return option;
    }));
    options.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }
  input.oninput = input.onfocus = () => { suggest().catch(toastError); };
  input.onblur = close;
  input.onkeydown = event => {
    if (options.hidden || event.isComposing) return;
    const last = options.children.length - 1;
    if (event.key === 'ArrowDown') highlight(active >= last ? 0 : active + 1);
    else if (event.key === 'ArrowUp') highlight(active <= 0 ? last : active - 1);
    else if (event.key === 'Enter' && active >= 0) options.children[active].click();
    else if (event.key === 'Escape') close();
    else return;
    event.preventDefault();
  };
  close();
  const node = element('div', '', field('場地', input), options,
    element('small', '建議清單來自運動部「全國運動場館資訊網」。找不到時可以直接輸入。'));
  node.className = 'venue-field';
  return { node, input };
}

// Date, time, venue and level of one session. Used when creating a room and in 場次.
function sessionFields(session) {
  const times = session ? { startsAt: session.startsAt.toMillis(), endsAt: session.endsAt?.toMillis() } : nextSessionTimes(Date.now());
  function timeInput(type, value) {
    const input = element('input');
    input.type = type;
    input.value = value;
    return input;
  }
  const [day, startTime] = toDateInput(times.startsAt).split('T');
  const date = timeInput('date', day);
  const start = timeInput('time', startTime);
  const end = timeInput('time', times.endsAt ? toDateInput(times.endsAt).slice(11) : '');
  date.required = start.required = true;
  const venue = venueField(session?.venue);
  function levelSelect(label, value) {
    const select = element('select', '', ...Array.from({ length: highestLevel + 1 }, (_, level) => {
      const option = element('option', String(level));
      option.value = String(level);
      return option;
    }));
    select.value = String(value);
    select.setAttribute('aria-label', label);
    return select;
  }
  const lowest = levelSelect('程度下限', session?.levelMin ?? 0);
  const highest = levelSelect('程度上限', session?.levelMax ?? highestLevel);
  lowest.onchange = () => { if (Number(lowest.value) > Number(highest.value)) highest.value = lowest.value; };
  highest.onchange = () => { if (Number(highest.value) < Number(lowest.value)) lowest.value = highest.value; };
  const when = element('div', '', field('開團日期', date), field('開始時間', start), field('結束時間', end));
  when.className = 'session-when';
  const range = element('div', '', lowest, element('span', '～'), highest);
  range.className = 'level-range';
  const level = element('div', '', element('span', '程度（0～18）'), range);
  level.className = 'level-field';
  return { nodes: [when, venue.node, level], read() {
    const { startsAt, endsAt } = sessionTimes(date.value, start.value, end.value);
    return { startsAt: Timestamp.fromMillis(startsAt), endsAt: endsAt && Timestamp.fromMillis(endsAt),
      venue: venue.input.value.trim() || null, levelMin: Number(lowest.value), levelMax: Number(highest.value) };
  }, saved() {
    localStorage.setItem(usedVenuesKey, JSON.stringify(rememberVenue(usedVenues(), venue.input.value.trim())));
  } };
}

const joinAlphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function randomJoinCode() {
  const random = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(random, value => joinAlphabet[value & 31]).join('');
}

async function ensureJoinCode(room) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const code = randomJoinCode();
    const result = await runTransaction(store, async tx => {
      const data = (await tx.get(room)).data();
      if (data.joinCode) return data.joinCode;
      const alias = doc(store, 'joinCodes', code);
      if ((await tx.get(alias)).exists()) return null;
      tx.update(room, { joinCode: code });
      tx.set(alias, { room: room.id });
      return code;
    });
    if (result) return result;
  }
  throw new Error('暫時無法建立房間代碼，請再試一次。');
}

async function enterByCode(input, user) {
  const text = input.trim();
  const hostCode = text.toLowerCase().replaceAll('-', '');
  if (/^[a-f0-9]{32}$/.test(hostCode)) {
    const snapshot = await getDoc(doc(store, 'hostCodes', hostCode));
    if (!snapshot.exists()) throw new Error('找不到這個團主代碼。');
    const id = snapshot.data().room;
    await setDoc(doc(store, 'rooms', id, 'hosts', user.uid), { code: hostCode, uid: user.uid });
    rememberRoom(id, hostCode);
    return;
  }
  const joinCode = text.toUpperCase().replace(/[ -]/g, '');
  if (/^[2-9A-HJ-NP-Z]{8}$/.test(joinCode)) {
    const alias = await getDoc(doc(store, 'joinCodes', joinCode));
    if (!alias.exists()) throw new Error('找不到這個房間代碼。');
    location.search = new URLSearchParams({ join: joinCode }).toString();
    return;
  }
  if (/^[A-Za-z0-9]{20}$/.test(text)) {
    location.search = new URLSearchParams({ join: text }).toString();
    return;
  }
  throw new Error('請輸入有效的房間代碼或團主代碼。');
}

function roomEntry(user) {
  rememberTab(null);
  title.textContent = '';
  title.hidden = true;
  const code = element('input');
  code.required = true;
  code.autocomplete = 'off';
  code.spellcheck = false;
  code.autocapitalize = 'characters';
  const recent = element('section');
  recent.className = 'recent-rooms';
  const retention = element('p', lineConfig.retentionEnabled ? '房間資料自最後使用起保留 30 天，逾期將自動清除。' : '房間保留期限規劃為最後使用後 30 天。自動清除功能尚未啟用。');
  retention.className = 'room-retention muted';
  const waiting = new Map();
  listBackups(user.uid).then(rows=>{
    for (const row of rows) if (row.pending) waiting.set(row.key[2],row.pending);
    renderRecentRooms();
  }).catch(()=>connection.backupError());
  let cloudRooms = new Map();
  let confirmed = false;
  function renderRecentRooms() {
    const combined = new Map(recentRooms().filter(room => !lineConfig.retentionEnabled || !room.openedAt || Date.now() - room.openedAt < 30 * 24 * 3600000).map(room => [room.id, room]));
    for (const [id, entry] of cloudRooms) {
      combined.set(id, { ...combined.get(id), ...entry, id, openedAt: entry.lastUsedAt?.toMillis() || combined.get(id)?.openedAt });
    }
    for (const [id,pending] of waiting) {
      const data=pending.value.work[pending.value.root];
      combined.set(id,{...combined.get(id),id,name:data.name,joinCode:data.joinCode,openedAt:pending.at});
    }
    const rooms = [...combined.values()].sort((a, b) => (b.openedAt || 0) - (a.openedAt || 0));
    recent.hidden = !rooms.length;
    recent.replaceChildren(element('h2', '我的房間'), ...rooms.map(({ id, joinCode, name, openedAt, hostCode }) => {
      const label = roomName(id, { joinCode, name });
      const open = button(label, async () => {
        if (waiting.has(id)) {location.search=hostRoomUrl(id);return;}
        const savedCode = hostCode || localStorage.getItem(codeKey + '.' + id);
        if (savedCode && !cloudRooms.has(id)) {
          const room = doc(store, 'rooms', id);
          await setDoc(doc(room, 'hosts', user.uid), { code: savedCode, uid: user.uid });
        }
        if (isLineAccount(user) && cloudRooms.has(id) && !recentRooms().some(item => item.id === id)) {
          rememberRecentRoom(id, joinCode, name, 'account');
        }
        if (savedCode) localStorage.setItem(codeKey + '.' + id, savedCode);
        location.search = hostRoomUrl(id);
      }, true);
      const info = element('div', '', open);
      const linked = isLineAccount(user) && confirmed && cloudRooms.has(id);
      const actions = element('div');
      actions.className = 'room-actions';
      const status = isLineAccount(user) && !confirmed ? '確認中…' : linked ? '已關聯' : '未關聯';
      const badge = element('small', status);
      badge.className = linked ? 'room-link-status linked' : 'room-link-status';
      info.append(badge);
      if (waiting.has(id)) info.append(element('strong','本機 '+waiting.get(id).value.count+' 筆待同步，請開啟房間'));
      if (isLineAccount(user) && confirmed && !linked) {
        actions.append(button('關聯到帳戶', async () => {
          try {
            await registerDeviceRoom(user.uid, id);
            toast('已關聯至目前的 LINE 帳號。');
          } catch {
            throw new Error('無法關聯，請確認網路或使用有效的團主代碼進入房間。');
          }
        }, true));
      }
      if (openedAt) info.append(element('small', new Intl.DateTimeFormat('zh-TW', {
        timeZone: 'Asia/Taipei', dateStyle: 'short', timeStyle: 'short',
      }).format(openedAt)));
      const remove = button('從此清單移除', async () => {
        if ((await readBackup(backupScope(user.uid,false,id)))?.pending) throw new Error('請先開啟房間完成同步。');
        if (cloudRooms.has(id)) {
          await deleteDoc(hostRoomReference(user.uid, id));
          cloudRooms.delete(id);
        }
        await removeBackup(backupScope(user.uid,false,id)).catch(()=>{});
        localStorage.removeItem(localBackupKey(id));
        const rest = recentRooms().filter(room => room.id !== id);
        localStorage.setItem(recentRoomsKey, JSON.stringify(rest));
        renderRecentRooms();
      }, true);
      remove.setAttribute('aria-label', '從此清單移除 ' + label);
      actions.append(remove);
      const row = element('div', '', info, actions);
      row.className = 'recent-room';
      return row;
    }));
  }
  renderRecentRooms();
  listen(collection(store, 'accounts', user.uid, 'hostRooms'), snapshot => {
    confirmed = observeConnection(snapshot);
    if (confirmed && !roomId) rememberPart('entry', snapshot.size);
    cloudRooms = new Map(snapshot.docs.map(entry => [entry.id, entry.data()]));
    renderRecentRooms();
  }, toastError, { includeMetadataChanges: true });
  let newRoom, newJoinCode, plan;
  const planBox = element('fieldset');
  planBox.className = 'session-plan';
  const createDialog = roomNameDialog('建立房間', '建立房間', async name => {
    const room = newRoom;
    const joinCode = newJoinCode;
    const hostCode = crypto.randomUUID().replaceAll('-', '');
    const session = plan.read();
    await runTransaction(store, async tx => {
      const alias = doc(store, 'joinCodes', joinCode);
      if ((await tx.get(alias)).exists()) throw new Error('房間代碼已被使用，請重新開啟建立房間視窗。');
      tx.set(room, {
        name,
        joinCode,
        owner: user.uid,
        lastUsedAt: serverTimestamp(),
        open: false,
        court: '1 號場',
        players: { p1: '球員 A', p2: '球員 B', p3: '球員 C', p4: '球員 D' },
        historyCounts: {},
        session: null,
        sessionsReady: true,
        match: null,
      });
      tx.set(alias, { room: room.id });
      tx.set(doc(store, 'hostCodes', hostCode), { room: room.id });
      tx.set(doc(collection(room, 'sessions')), { title: '', ...session, status: 'planned' });
    });
    plan.saved();
    rememberRoom(room.id, hostCode);
  }, [planBox]);
  const account = lineAccountControl(user);
  document.querySelector('header').classList.add('entry-header');
  document.querySelector('#mode').replaceChildren(...(account ? [account] : []));
  const start = element('div', '', element('h1', '去開團'), button('建立房間', () => {
    newRoom = doc(collection(store, 'rooms'));
    newJoinCode = randomJoinCode();
    plan = sessionFields();
    planBox.replaceChildren(element('legend', '場次'), ...plan.nodes);
    createDialog.open(roomName(newRoom.id, { joinCode: newJoinCode }));
  }));
  start.className = 'entry-start';
  const join = form('進入房間', [field('房間代碼/團主代碼', code)], () => enterByCode(code.value, user));
  join.className = 'entry-join';
  const entrance = element('section', '', start, join);
  entrance.className = 'entry-panel';
  content.replaceChildren(
    entrance,
    createDialog.dialog,
    retention, recent,
  );
}

function rememberRoom(id, code) {
  localStorage.setItem(storageKey, id);
  localStorage.setItem(codeKey + '.' + id, code);
  location.search = hostRoomUrl(id);
}

function roomCourts(data) {
  const courts = data.courts || { first: { label: data.court, match: data.match } };
  const entries = Object.entries(courts);
  if (entries.every(([, court]) => Number.isInteger(court.order))) return courts;

  // Seed existing rooms from the order shown before positions were stored.
  const existing = entries.sort(([, a], [, b]) =>
    a.label.localeCompare(b.label, 'zh-Hant', { numeric: true }));
  return Object.fromEntries(existing.map(([id, court], order) => [id, { ...court, order }]));
}

function orderedCourts(courts) {
  return Object.entries(courts).sort(([, a], [, b]) => a.order - b.order);
}

function roomQueueIds(data) {
  return Array.isArray(data.queueOrder) ? data.queueOrder :
    Array.from({ length: data.queueCount ?? 2 }, (_, index) => 'queue-' + index);
}

const autoQueueId = 'queue-auto';

function allQueueIds(data) {
  const ids = roomQueueIds(data);
  return data.autoSchedule === true ? [autoQueueId, ...ids] : ids;
}

function roomQueueLabel(data, id) {
  if (id === autoQueueId) return '自動排點';
  return data.queueLabels?.[id] || '預排 ' + (Number(id.slice(6)) + 1);
}

function queueSettings(data, ids) {
  const queueDrafts = {};
  const queueLabels = {};
  for (const id of ids) {
    queueDrafts[id] = data.queueDrafts?.[id] || [null, null, null, null];
    queueLabels[id] = roomQueueLabel(data, id);
  }
  if (data.autoSchedule === true) queueDrafts[autoQueueId] = data.queueDrafts?.[autoQueueId] || [null, null, null, null];
  return { queueCount: ids.length, queueOrder: ids, queueDrafts, queueLabels };
}

function resizedQueues(data, count) {
  const ids = roomQueueIds(data).slice(0, count);
  const settings = queueSettings(data, ids);
  const names = new Set(Object.values(settings.queueLabels));
  for (let number = 1; ids.length < count; number++) {
    const label = '預排 ' + number;
    if (names.has(label)) continue;
    const id = 'queue-' + crypto.randomUUID();
    ids.push(id);
    settings.queueLabels[id] = label;
    settings.queueDrafts[id] = [null, null, null, null];
    names.add(label);
  }
  settings.queueCount = ids.length;
  return settings;
}


const attendance = {
  ready: '備戰區',
  resting: '休息區',
  absent: '未報到',
};

function attendanceOf(data, id) {
  return data.playerDetails?.[id]?.attendance ?? 'ready';
}

function attendanceSelect(value = 'ready') {
  const select = element('select');
  for (const [key, label] of Object.entries(attendance)) {
    const option = element('option', label);
    option.value = key;
    select.append(option);
  }
  select.value = value;
  return select;
}

function partnerOf(data, id) {
  return data.partners?.[id] || null;
}

function playing(courts, player) {
  return Object.values(courts).find(court => court.match?.teams.includes(player));
}

function saveCourts(tx, room, courts, settings = {}) {
  const activePlayers = Object.values(courts).flatMap(court => court.match?.teams || []).filter(Boolean);
  tx.update(room, { ...settings, courts, activePlayers, match: null });
}

// Notes are for hosts only. Members can read their own memberDetails, so notes live in hostNotes.
function noteInput(name, save) {
  const input = element('input');
  input.type = 'text';
  input.maxLength = 200;
  input.className = 'note-input';
  input.setAttribute('aria-label', name + '備註');
  input.onkeydown = event => {
    // Enter also confirms a Chinese input method candidate.
    if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) input.blur();
  };
  input.onchange = () => perform(input, () => save(input.value.trim()));
  return input;
}

function paymentChoices(value, onChange) {
  let selected = value || '';
  const group = element('div');
  group.className = 'payment-choices';
  const previous = element('small');
  const options = ['LINE Pay', '現金'].map(method => {
    const input = element('input');
    input.type = 'checkbox';
    input.onchange = () => {
      setValue(input.checked ? method : '');
      onChange?.(input, selected);
    };
    group.append(field(method, input));
    return { method, input };
  });
  group.append(previous);

  function setValue(next) {
    selected = next || '';
    for (const { method, input } of options) input.checked = method === selected;
    previous.hidden = !selected || options.some(({ method }) => method === selected);
    previous.textContent = previous.hidden ? '' : selected;
  }
  setValue(value);
  return { group, setValue, options, get value() { return selected; } };
}

function navigationTab(label, icon, action) {
  const tab = button('', action, true);
  const mark = element('span', icon);
  mark.className = 'tab-icon';
  mark.setAttribute('aria-hidden', 'true');
  tab.append(mark, element('span', label));
  return tab;
}

function dialogHeading(title, dialog) {
  const close = iconButton('×', '關閉視窗', () => dialog.close());
  close.classList.add('dialog-close');
  const heading = element('div', '', element('h2', title), close);
  heading.className = 'dialog-heading';
  return heading;
}

function iconButton(glyph, label, action) {
  const control = button(glyph, action, true);
  control.setAttribute('aria-label', label);
  control.title = label;
  return control;
}

function broadcast(label, names) {
  if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) {
    toast('這台裝置不支援網頁語音廣播。', 'error');
    return;
  }
  const message = new SpeechSynthesisUtterance(label + '，請 ' + names.join('、') + ' 上場。');
  message.lang = 'zh-TW';
  message.onerror = () => toast('語音廣播無法播放，請確認裝置音量或語音設定。', 'error');
  window.speechSynthesis.speak(message);
}

async function boundRecipients(tx, room, ids) {
  const slots = await Promise.all(ids.map(id => id ? tx.get(doc(room, 'slots', id)) : null));
  return slots.map(slot => slot?.data()?.uid || null);
}

function writeAlerts(tx, room, court, match, names, cueId) {
  match.recipients.forEach((uid, index) => {
    if (!uid) return;
    const side = Math.floor(index / 2);
    tx.set(doc(room, 'alerts', uid), {
      matchId: match.matchId,
      cueId,
      court,
      partner: names[index ^ 1] || '待定',
      opponents: (side === 0 ? names.slice(2) : names.slice(0, 2)).filter(Boolean),
      seen: false,
    });
  });
}

function requireFullCourt(teams, action) {
  if (teams?.length !== 4 || teams.some(player => !player)) {
    throw new Error('場地還沒滿四位球員，無法' + action + '。');
  }
}

async function notifyCourt(room, id, expected) {
  if(localBoard) throw new Error('離線時無法通知，請直接喊人上場。');
  const cueId = crypto.randomUUID();
  await runTransaction(store, async tx => {
    const data = (await tx.get(room)).data();
    const courts = roomCourts(data);
    const court = courts[id];
    const match = court?.match;
    requireFullCourt(match?.teams, '通知');
    if (match.matchId !== expected) throw new Error('場上安排已變更。');
    if (!data.open) throw new Error('請先開團，團員才能收到通知。');
    const recipients = await boundRecipients(tx, room, match.teams);
    if (!recipients.some(Boolean)) throw new Error('這場球員尚未綁定團員頁。');
    const updated = { ...match, recipients, notified: true };
    saveCourts(tx, room, { ...courts, [id]: { ...court, match: updated } });
    writeAlerts(tx, room, court.label, updated, match.teams.map(id => data.players[id]), cueId);
  });
  toast('已發送上場通知。');
}

async function publish(room, queueId, ids) {
  const matchId = crypto.randomUUID();
  return runTransaction(store, async tx => {
    const current = (await tx.get(room)).data();
    const courts = roomCourts(current);
    const targetId = orderedCourts(courts).find(([, court]) => !court.match)?.[0];
    const court = courts[targetId];
    const stillPlaying = ids.filter(id => id && playing(courts, id));
    if (stillPlaying.length) {
      throw new Error(stillPlaying.map(id => current.players[id]).join('、') + '還在場上，請等球員下場。');
    }
    requireFullCourt(ids, '上場');
    if (!allQueueIds(current).includes(queueId) || current.queueDrafts?.[queueId]?.length !== 4 || !current.queueDrafts[queueId].every((id, index) => id === ids[index])) {
      throw new Error('預排已變更，請確認名單後再上場。');
    }
    if (!current.open) throw new Error('請先開團。');
    if (!court || court.match) throw new Error('目前沒有空場，已保留這組排點。');
    if (new Set(ids).size !== 4 || ids.some(id => !Object.hasOwn(current.players, id))) {
      throw new Error('請選擇四位不同的球員。');
    }
    if (ids.some(id => attendanceOf(current, id) !== 'ready')) {
      throw new Error('有球員在休息區或未報到，已保留這組排點。');
    }
    const notified = !localBoard && current.autoNotify !== false;
    const recipients = notified ? await boundRecipients(tx, room, ids) : ids.map(() => null);
    const names = ids.map(id => current.players[id]);
    const match = { matchId, teams: ids, recipients, notified, startedAt: serverTimestamp() };
    const nextQueue = advanceQueue(roomQueueIds(current), current.queueDrafts, queueId);
    saveCourts(tx, room, { ...courts, [targetId]: { ...court, match } }, nextQueue);
    const stats = { ...current.stats };
    for (const id of ids) stats[id] = { waited: 0 };
    tx.update(room, { stats });
    if (notified) writeAlerts(tx, room, court.label, match, names, matchId);
    return { broadcast: current.autoBroadcast === true, label: court.label, names };
  });
}

const matchTimeLimit = 60 * 60;

const historyDate = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const memberHistoryDate = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function matchFilterKey(ids) {
  return [...ids].sort().join(':');
}

function elapsedSeconds(start, end = Date.now()) {
  return start ? Math.max(0, Math.floor((end - start.toMillis()) / 1000)) : 0;
}

function durationText(seconds) {
  const hours = Math.floor(seconds / 3600);
  const minutes = String(Math.floor(seconds / 60) % 60).padStart(2, '0');
  const remainder = String(seconds % 60).padStart(2, '0');
  return (hours ? hours + ':' : '') + minutes + ':' + remainder;
}

function historyDuration(seconds) {
  const minutes = String(Math.floor(seconds / 60)).padStart(2, '0');
  const remainder = String(seconds % 60).padStart(2, '0');
  return minutes + '分' + remainder + '秒';
}

function historyFilterKeys(teams) {
  const keys = [];
  for (const [index, player] of teams.entries()) {
    if (!player) continue;
    keys.push(matchFilterKey([player]));
    for (const opponent of teams.slice(index + 1).filter(Boolean)) {
      keys.push(matchFilterKey([player, opponent]));
    }
  }
  return keys;
}

function recordedSeconds(match) {
  return Math.min(match.timerLimitSeconds ?? Infinity,
    elapsedSeconds(match.startedAt, match.endedAt.toMillis()));
}

function historyPlayerIds(players) {
  return new Set(players.filter(Boolean).map(player => player.id));
}

function updateHistoryCounts(tx, room, data, previous, next, session) {
  const before = historyPlayerIds(previous);
  const after = historyPlayerIds(next);
  const removed = [...before].filter(id => !after.has(id));
  const added = [...after].filter(id => !before.has(id));
  const changes = { historyRevision: (data.historyRevision ?? 0) + 1 };
  // Game counts on the board belong to the live session only.
  if (data.historyCounts && session && session === data.session?.id) {
    const counts = { ...data.historyCounts };
    for (const id of removed) {
      if (counts[id] > 1) counts[id]--;
      else delete counts[id];
    }
    for (const id of added) counts[id] = (counts[id] ?? 0) + 1;
    changes.historyCounts = counts;
  }
  tx.update(room, changes);
}

async function initializeHistoryCounts(room) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const baseline = localBoard ? localSnapshot(room.path).data() : (await getDocFromServer(room)).data();
    if (baseline.historyCounts || !baseline.session) return;
    const records = await getDocsFromServer(query(collection(room, 'matchHistory'), where('session', '==', baseline.session.id)));
    const counts = {};
    for (const record of records.docs) {
      for (const id of historyPlayerIds(record.data().players)) counts[id] = (counts[id] ?? 0) + 1;
    }
    const applied = await runTransaction(store, async tx => {
      const latest = (await tx.get(room)).data();
      if (latest.historyCounts) return true;
      if (latest.historyRevision !== baseline.historyRevision || latest.session?.id !== baseline.session.id) return false;
      tx.update(room, { historyCounts: counts });
      return true;
    });
    if (applied) return;
  }
  throw new Error('對戰紀錄正在更新，暫時無法同步總場次。請稍後重新整理。');
}

function saveMatchRecord(tx, room, court, match, data) {
  if (!match.startedAt || !match.teams.some(Boolean)) return;
  const players = match.teams.map(id => id ? { id, name: data.players[id] } : null);
  tx.set(doc(room, 'matchHistory', match.matchId), {
    startedAt: match.startedAt,
    endedAt: serverTimestamp(),
    timerLimitSeconds: matchTimeLimit,
    court: court.label,
    players,
    filterKeys: historyFilterKeys(match.teams),
    session: data.session?.id ?? null,
  });
  updateHistoryCounts(tx, room, data, [], players, data.session?.id);
}

async function changeActiveSeats(room, edits, expectedPartner, placement) {
  return runTransaction(store, async tx => {
    const data = (await tx.get(room)).data();
    if (expectedPartner && partnerOf(data, expectedPartner.player) !== expectedPartner.partner) {
      throw new Error('搭檔綁定已更新，請重新選取球員。');
    }
    if (data.sessionsReady && !data.session) throw new Error('請先到「場次」選擇日期並開團。');
    const courts = roomCourts(data);
    let queueUpdate = {};
    if (placement) {
      const { seat, target, index, move } = placement;
      const { player, partner } = expectedPartner;
      const active = courts[seat.court]?.match;
      if (!active || active.matchId !== seat.match || (partner && partnerOf(data, partner) !== player)) {
        throw new Error('場上組合已變更，請重新選取球員。');
      }
      const plan = planQueuePlacement(data.queueDrafts || {}, allQueueIds(data), active.teams,
        seat.index, target, index, player, partner, move);
      queueUpdate = { queueDrafts: plan.queueDrafts };
      if (!move) {
        tx.update(room, queueUpdate);
        return [];
      }
      edits = plan.remove.map(slot => ({
        seat: { ...seat, index: slot, id: active.teams[slot] }, player: null,
      }));
    }
    const changes = new Map();
    for (const { seat, player } of edits) {
      const court = courts[seat.court];
      if (!court || (court.match?.matchId || null) !== (seat.match || null)
          || (court.match?.teams[seat.index] || null) !== (seat.id || null)) {
        throw new Error('場上球員已變更，請重新點選。');
      }
      const lineup = changes.get(seat.court) || [...(court.match?.teams || [null, null, null, null])];
      lineup[seat.index] = player;
      changes.set(seat.court, lineup);
    }
    const occupied = new Set();
    for (const [id, court] of Object.entries(courts)) {
      for (const player of (changes.get(id) || court.match?.teams || []).filter(Boolean)) {
        if (occupied.has(player) || attendanceOf(data, player) !== 'ready') {
          throw new Error('球員在另一場對戰或尚未報到，無法上場。');
        }
        occupied.add(player);
      }
    }
    const prepared = await Promise.all([...changes].map(async ([id, lineup]) => {
      const court = courts[id];
      const filled = lineup.every(Boolean);
      const filledNow = filled && !court.match?.teams.every(Boolean);
      const notified = !localBoard && data.open && (court.match?.notified || (filled && data.autoNotify !== false));
      const recipients = notified ? await boundRecipients(tx, room, lineup) : lineup.map(() => null);
      return { id, court, lineup, filledNow, notified, recipients };
    }));
    const next = { ...courts };
    const stats = { ...data.stats };
    const announcements = [];
    const oldRecipients = new Set(prepared.flatMap(({ court }) => court.match?.recipients || []).filter(Boolean));
    const newRecipients = new Set(prepared.flatMap(({ recipients }) => recipients).filter(Boolean));
    for (const uid of oldRecipients) {
      if (!newRecipients.has(uid)) tx.delete(doc(room, 'alerts', uid));
    }
    for (const { id, court, lineup, filledNow, notified, recipients } of prepared) {
      // Removing the last player cancels the match, so the timer resets and nothing is recorded.
      if (!lineup.some(Boolean)) {
        next[id] = { ...court, match: null };
        continue;
      }
      const match = {
        matchId: court.match?.matchId || crypto.randomUUID(),
        startedAt: court.match?.startedAt ?? (lineup.every(Boolean) ? serverTimestamp() : null),
        teams: lineup,
        recipients,
        notified,
      };
      next[id] = { ...court, match };
      for (const player of lineup.filter(Boolean)) {
        if (!court.match?.teams.includes(player)) stats[player] = { waited: 0 };
      }
      const names = lineup.map(player => player ? data.players[player] : null);
      if (notified) writeAlerts(tx, room, court.label, match, names, crypto.randomUUID());
      if (filledNow && data.autoBroadcast === true) announcements.push({ label: court.label, names });
    }
    tx.update(room, { stats });
    saveCourts(tx, room, next, queueUpdate);
    return announcements;
  });
}

async function finish(room, courtId, expected) {
  await runTransaction(store, async tx => {
    const current = (await tx.get(room)).data();
    const courts = roomCourts(current);
    const court = courts[courtId];
    const match = court?.match;
    if (match?.matchId !== expected.matchId) {
      throw new Error('場上安排已更新，請確認後再操作。');
    }
    const stats = { ...current.stats };
    for (const id of Object.keys(current.players)) {
      if (!match.startedAt || !match.teams.some(Boolean) || attendanceOf(current, id) !== 'ready') continue;
      if (!match.teams.includes(id) && !playing(courts, id)) {
        stats[id] = { waited: (stats[id]?.waited ?? 0) + 1 };
      }
    }
    saveCourts(tx, room, { ...courts, [courtId]: { ...court, match: null } });
    tx.update(room, { stats });
    saveMatchRecord(tx, room, court, match, current);
    for (const uid of match.recipients) {
      if (uid) tx.delete(doc(room, 'alerts', uid));
    }
  });
}

function historySides(players, highlightedIds, showEmpty = false) {
  return [players.slice(0, 2), players.slice(2)].map(team => element('span', '', ...team
    .filter(player => showEmpty || player)
    .map(player => {
      const label = element('span', player?.name || '–');
      label.className = 'history-player';
      if (player && highlightedIds.includes(player.id)) label.classList.add('history-highlight');
      return label;
    })));
}

function matchHistoryInfo(match, formatter = historyDate) {
  const when = element('time', formatter.format(match.startedAt.toDate()));
  when.dateTime = match.startedAt.toDate().toISOString();
  const elapsed = match.endedAt ? historyDuration(recordedSeconds(match)) : '儲存中';
  return element('span', '', element('strong', match.court), when, element('span', elapsed));
}

function matchHistory(room, getPlayers, onRecords) {
  const results = element('div');
  const dialog = dismissibleDialog();
  dialog.setAttribute('aria-label', '對戰紀錄設定');
  const panel = element('section', '', element('h2', '對戰紀錄'), results, dialog);
  panel.className = 'history-panel';
  let stop;
  let pageSize = 30;
  let selectedIds = [];
  let selectedRecord;
  let sessionId = null;
  let loaded;

  function historyInput(type, value) {
    const input = element('input');
    input.type = type;
    input.value = value;
    input.required = true;
    return input;
  }

  function showEdit(record) {
    const match = record.data();
    const name = historyInput('text', match.court);
    name.maxLength = 24;
    const taipeiTime = new Date(match.startedAt.toMillis() + 8 * 60 * 60 * 1000);
    const start = historyInput('datetime-local', taipeiTime.toISOString().slice(0, 19));
    start.step = '1';
    const originalStart = start.value;
    const elapsed = recordedSeconds(match);
    const minutes = historyInput('number', Math.floor(elapsed / 60));
    const seconds = historyInput('number', elapsed % 60);
    minutes.min = seconds.min = '0';
    minutes.step = seconds.step = '1';
    seconds.max = '59';
    const names = getPlayers();
    const options = new Map(Object.entries(names));
    for (const player of match.players.filter(Boolean)) {
      if (!options.has(player.id)) options.set(player.id, player.name);
    }
    const selectors = match.players.map((player, index) => {
      const select = element('select');
      for (const [id, label] of [['', '空位'], ...[...options].sort(([, a], [, b]) => a.localeCompare(b, 'zh-Hant'))]) {
        const option = element('option', label);
        option.value = id;
        select.append(option);
      }
      select.value = player?.id || '';
      return { select, label: (index < 2 ? 'A 隊 ' : 'B 隊 ') + (index % 2 + 1) };
    });
    const fields = element('div', '',
      field('分鐘', minutes), field('秒數', seconds),
      ...selectors.map(({ select, label }) => field(label, select)));
    fields.className = 'history-edit-grid';
    dialog.replaceChildren(dialogHeading('編輯對戰紀錄', dialog),
      form('儲存紀錄', [field('場地', name), field('開始時間（台北）', start), fields], async () => {
        const label = name.value.trim();
        const beganAt = Date.parse(start.value + '+08:00');
        const duration = Number(minutes.value) * 60 + Number(seconds.value);
        const ids = selectors.map(({ select }) => select.value || null);
        const filled = ids.filter(Boolean);
        if (!label || !Number.isFinite(beganAt)) throw new Error('請填寫場地與有效的開始時間。');
        if (!Number.isSafeInteger(duration) || duration < 0 || duration > (match.timerLimitSeconds ?? matchTimeLimit)
            && duration !== elapsed) {
          throw new Error('請輸入 0 到 60 分鐘的對戰時長。');
        }
        if (!filled.length || new Set(filled).size !== filled.length) {
          throw new Error('至少選擇一位球員，同一人只能出現一次。');
        }
        const previous = new Map(match.players.filter(Boolean).map(player => [player.id, player]));
        const players = ids.map(id => id ? previous.get(id) || { id, name: names[id] } : null);
        const edits = {
          court: label,
          startedAt: start.value === originalStart ? match.startedAt : Timestamp.fromMillis(beganAt),
          endedAt: start.value === originalStart && duration === elapsed
            ? match.endedAt : Timestamp.fromMillis(beganAt + duration * 1000),
          players,
          filterKeys: historyFilterKeys(ids),
        };
        await runTransaction(store, async tx => {
          const [latest, roomSnapshot] = await Promise.all([tx.get(record.ref), tx.get(room)]);
          if (!latest.exists()) throw new Error('這筆對戰紀錄已被刪除。');
          tx.update(record.ref, edits);
          updateHistoryCounts(tx, room, roomSnapshot.data(), latest.data().players, players, latest.data().session);
        });
        dialog.close();
      }));
    dialog.showModal();
  }

  function confirmRemoval(record) {
    const match = record.data();
    const cancel = button('取消', () => dialog.close(), true);
    cancel.autofocus = true;
    const remove = button('確認刪除', async () => {
      await runTransaction(store, async tx => {
        const [latest, roomSnapshot] = await Promise.all([tx.get(record.ref), tx.get(room)]);
        if (!latest.exists()) return;
        tx.delete(record.ref);
        updateHistoryCounts(tx, room, roomSnapshot.data(), latest.data().players, [], latest.data().session);
      });
      dialog.close();
      toast('已刪除對戰紀錄。');
    }, true);
    remove.classList.add('danger-button');
    dialog.replaceChildren(element('h2', '確認刪除對戰紀錄'),
      element('p', match.court + ' · ' + historyDate.format(match.startedAt.toDate())),
      element('p', '刪除後無法復原。'), cancel, remove);
    dialog.showModal();
  }

  function render() {
    if (!sessionId) {
      results.replaceChildren(element('p', '開團後的對戰紀錄會顯示在這裡，過去的紀錄請到「場次」查看。'));
      return;
    }
    if (!loaded) {
      results.replaceChildren(element('p', '載入對戰紀錄…'));
      return;
    }
    const ids = selectedIds;
    const matching = loaded.filter(record => {
      const players = record.data().players;
      return ids.every(id => players.some(player => player?.id === id));
    });
    const records = matching.slice(0, pageSize);
    const rows = records.map(record => {
      const match = record.data();
      const sides = historySides(match.players, ids);
      const info = matchHistoryInfo(match);
      const edit = iconButton('✏️', '編輯紀錄', () => showEdit(record));
      const remove = iconButton('🗑️', '刪除紀錄', () => confirmRemoval(record));
      remove.classList.add('history-delete');
      const actions = element('div', '', edit, remove);
      actions.className = 'history-actions';
      const summary = element('button', '', sides[0], info, sides[1]);
      summary.type = 'button';
      summary.className = 'history-summary';
      const row = element('article', '', summary, actions);
      row.className = 'history-row';
      function renderSelection() {
        const selected = selectedRecord === record.id;
        row.classList.toggle('history-selected', selected);
        summary.setAttribute('aria-pressed', String(selected));
        actions.hidden = !selected;
      }
      summary.addEventListener('click', () => {
        const previous = results.querySelector('.history-selected');
        selectedRecord = selectedRecord === record.id ? undefined : record.id;
        if (previous && previous !== row) {
          previous.classList.remove('history-selected');
          previous.querySelector('.history-summary').setAttribute('aria-pressed', 'false');
          previous.querySelector('.history-actions').hidden = true;
        }
        renderSelection();
      });
      renderSelection();
      return row;
    });
    if (!rows.length) rows.push(element('p', '沒有符合的對戰紀錄。'));
    if (matching.length > pageSize) rows.push(button('顯示更多', () => {
      pageSize += 30;
      render();
    }, true));
    results.replaceChildren(...rows);
  }

  // One subscription per session. Player filters run on the loaded records.
  function load() {
    stop?.();
    stop = loaded = undefined;
    render();
    if (!sessionId) return;
    const id = sessionId;
    stop = listen(query(collection(room, 'matchHistory'), where('session', '==', id)), snapshot => {
      loaded = snapshot.docs.filter(record => record.data().session === id)
        .sort((a, b) => b.data().startedAt.toMillis() - a.data().startedAt.toMillis());
      onRecords?.(loaded.map(record => record.data()));
      render();
    }, error => {
      toastError(error);
      results.replaceChildren(button('重試載入紀錄', load, true));
    }, { includeMetadataChanges: true }, []);
  }

  return {
    panel,
    show(id) {
      if (id === sessionId) return;
      sessionId = id;
      selectedRecord = undefined;
      pageSize = 30;
      load();
    },
    select(ids) {
      const next = [...new Set(ids)].sort();
      if (matchFilterKey(next) === matchFilterKey(selectedIds)) return;
      selectedIds = next;
      selectedRecord = undefined;
      pageSize = 30;
      render();
    },
  };
}

function emptyQueues(data) {
  return Object.fromEntries(allQueueIds(data).map(id => [id, [null, null, null, null]]));
}

function requireSessionNetwork() {
  if (localBoard || connection.paused || !navigator.onLine) {
    throw new Error('新增、切換和結束場次需要網路，請連線後再試。');
  }
}

// One-time upgrade of rooms used before sessions existed. Every step can safely run again.
async function prepareSessions(room) {
  const adopted = doc(collection(room, 'sessions'));
  await runTransaction(store, async tx => {
    const data = (await tx.get(room)).data();
    const active = Object.values(roomCourts(data)).some(court => court.match);
    if (data.session || !data.open && !active) return;
    const midnight = fromDateInput(taipeiDay(Date.now()) + 'T00:00');
    const openedAt = Timestamp.fromMillis(Math.max(midnight, data.scheduleOpenedAt?.toMillis() ?? 0));
    tx.set(adopted, { title: '', startsAt: openedAt, openedAt, status: 'live' });
    tx.update(room, { session: { id: adopted.id, title: '', startsAt: openedAt, openedAt }, historyCounts: null });
  });
  const data = (await getDocFromServer(room)).data();
  if (data.sessionsReady) return;
  const [history, members] = await Promise.all([
    getDocsFromServer(collection(room, 'matchHistory')), getDocsFromServer(collection(room, 'memberDetails')),
  ]);
  const since = data.session?.openedAt.toMillis() ?? Infinity;
  const untagged = history.docs.map(record => ({ id: record.id, value: record.data() })).filter(({ value }) => !value.session);
  const tags = untagged.filter(({ value }) => value.startedAt.toMillis() >= since).map(({ id }) => [id, data.session.id]);
  const days = legacySessions(data, new Map(members.docs.map(entry => [entry.id, entry.data()])),
    untagged.filter(({ value }) => value.startedAt.toMillis() < since), !data.session);
  for (const { id, startsAt, roster, records } of days) {
    const time = Timestamp.fromMillis(startsAt);
    await setDoc(doc(room, 'sessions', id),
      { title: '', startsAt: time, openedAt: time, endedAt: time, status: 'ended', legacy: true, roster }, { merge: true });
    for (const record of records) tags.push([record, id]);
  }
  for (let start = 0; start < tags.length; start += 100) {
    const batch = tags.slice(start, start + 100);
    await runTransaction(store, async tx => {
      const latest = (await tx.get(room)).data();
      const records = await Promise.all(batch.map(([id]) => tx.get(doc(room, 'matchHistory', id))));
      records.forEach((record, index) => {
        if (record.exists() && !record.data().session) tx.update(record.ref, { session: batch[index][1] });
      });
      tx.update(room, { historyRevision: (latest.historyRevision ?? 0) + 1 });
    });
  }
  await runTransaction(store, async tx => {
    const latest = (await tx.get(room)).data();
    if (latest.sessionsReady) return;
    tx.update(room, { sessionsReady: true, historyCounts: latest.session ? null : {} });
  });
}

async function startSession(room, id) {
  requireSessionNetwork();
  const target = doc(room, 'sessions', id);
  const [stale, staleNotes] = (await bounded(Promise.all(['memberDetails', 'hostNotes']
    .map(name => getDocsFromServer(collection(room, name)))))).map(snapshot => snapshot.docs.map(entry => entry.id));
  await runTransaction(store, async tx => {
    const [data, session] = (await Promise.all([tx.get(room), tx.get(target)])).map(entry => entry.data());
    if (!data.sessionsReady) throw new Error('正在整理舊紀錄，請稍後再試。');
    if (data.session) throw new Error('請先結束目前的場次。');
    if (!session) throw new Error('這個場次已被刪除。');
    if (Object.values(roomCourts(data)).some(court => court.match)) throw new Error('請先結束場上的對戰。');
    const reopening = session.status === 'ended';
    const roster = session.roster || {};
    const openedAt = session.openedAt || serverTimestamp();
    tx.update(room, {
      session: { id, title: session.title || '', ...sessionPlan(session), openedAt },
      open: true, stats: {}, scheduleOpenedAt: serverTimestamp(),
      playerDetails: boardDetails(data, roster), queueDrafts: emptyQueues(data), activePlayers: [],
      historyCounts: reopening ? null : {},
    });
    for (const player of new Set([...stale, ...Object.keys(roster)])) {
      const saved = Object.hasOwn(data.players, player) ? privateDetails(roster[player]) : {};
      if (Object.keys(saved).length) tx.set(doc(room, 'memberDetails', player), saved);
      else tx.delete(doc(room, 'memberDetails', player));
    }
    for (const player of new Set([...staleNotes, ...Object.keys(roster).filter(id => roster[id].note)])) {
      const note = Object.hasOwn(data.players, player) && roster[player]?.note;
      if (note) tx.set(doc(room, 'hostNotes', player), { note });
      else tx.delete(doc(room, 'hostNotes', player));
    }
    tx.update(target, { status: 'live', openedAt });
  });
}

async function endSession(room, id) {
  requireSessionNetwork();
  await runTransaction(store, async tx => {
    const data = (await tx.get(room)).data();
    if (data.session?.id !== id) throw new Error('場次已變更，請重新確認。');
    if (Object.values(roomCourts(data)).some(court => court.match)) throw new Error('請先結束場上的對戰。');
    const target = doc(room, 'sessions', id);
    const previous = (await tx.get(target)).data();
    const [details, notes] = await Promise.all(['memberDetails', 'hostNotes'].map(async name => {
      const entries = await Promise.all(Object.keys(data.players).map(player => tx.get(doc(room, name, player))));
      return new Map(entries.filter(entry => entry.exists()).map(entry => [entry.id, entry.data()]));
    }));
    // Replaces the archived roster as a whole, so values cleared after reopening stay cleared.
    tx.set(target, {
      ...previous, status: 'ended', endedAt: serverTimestamp(), order: orderedCheckin(data),
      roster: archiveRoster({ ...data, players: sessionPlayers(data) }, details, attendanceOf, notes),
    });
    tx.update(room, {
      session: null, open: false, stats: {}, playerDetails: boardDetails(data),
      queueDrafts: emptyQueues(data), activePlayers: [], historyCounts: {},
    });
    for (const player of details.keys()) tx.delete(doc(room, 'memberDetails', player));
    for (const player of notes.keys()) tx.delete(doc(room, 'hostNotes', player));
  });
}

function sessionManager(room, getRoom, settle) {
  const dialog = dismissibleDialog();
  dialog.className = 'session-dialog';
  dialog.setAttribute('aria-label', '場次');
  const editor = dismissibleDialog();
  editor.setAttribute('aria-label', '編輯場次');
  const details = dismissibleDialog();
  details.className = 'session-dialog';
  details.setAttribute('aria-label', '場次紀錄');
  const list = element('div');
  let stop, items;

  const nameOf = item => sessionLabel(item.startsAt.toMillis()) + (item.title ? ' · ' + item.title : '');

  function scheduleFields(item) {
    const plan = sessionFields(item);
    const name = element('input');
    name.maxLength = 40;
    name.placeholder = '例如：週六晚場';
    name.value = item?.title || '';
    return { plan, name, fields: [...plan.nodes, field('名稱（選填）', name)] };
  }

  const repeat = element('select');
  for (let count = 1; count <= 12; count++) {
    const option = element('option', count === 1 ? '只建立這一場' : '每週一場，共 ' + count + ' 場');
    option.value = String(count);
    repeat.append(option);
  }
  const creator = element('details');
  function resetCreator() {
    const { plan, name, fields } = scheduleFields();
    repeat.value = '1';
    creator.replaceChildren(element('summary', '新增場次'), form('建立場次', [...fields, field('重複', repeat)], async () => {
      requireSessionNetwork();
      const value = plan.read();
      const length = value.endsAt && value.endsAt.toMillis() - value.startsAt.toMillis();
      const dates = weeklyDates(value.startsAt.toMillis(), Number(repeat.value));
      const entries = dates.map(date => [doc(collection(room, 'sessions')), {
        title: name.value.trim(), ...value, startsAt: Timestamp.fromMillis(date),
        endsAt: length && Timestamp.fromMillis(date + length), status: 'planned',
      }]);
      await runTransaction(store, async tx => {
        for (const [ref, value] of entries) tx.set(ref, value);
      });
      plan.saved();
      repeat.value = '1';
      creator.open = false;
      toast('已建立 ' + entries.length + ' 個場次。');
    }));
  }
  dialog.append(dialogHeading('場次', dialog), list, creator);
  dialog.addEventListener('close', () => { stop?.(); stop = items = undefined; });

  function edit(item) {
    const { plan, name, fields } = scheduleFields(item);
    editor.replaceChildren(dialogHeading('編輯場次', editor), form('儲存場次', fields, async () => {
      requireSessionNetwork();
      const value = { ...plan.read(), title: name.value.trim() };
      await runTransaction(store, async tx => {
        const target = doc(room, 'sessions', item.id);
        const [data, saved] = await Promise.all([tx.get(room), tx.get(target)]);
        if (!saved.exists()) throw new Error('這個場次已被刪除。');
        tx.update(target, value);
        const live = data.data().session;
        if (live?.id === item.id) tx.update(room, { session: { ...live, ...value } });
      });
      plan.saved();
      editor.close();
    }));
    editor.showModal();
  }

  async function start(item) {
    requireSessionNetwork();
    const today = taipeiDay(Date.now()) === taipeiDay(item.startsAt.toMillis());
    if (item.status === 'ended') {
      if (!confirm('要重新開啟 ' + nameOf(item) + ' 嗎？會恢復當時的報到、繳費與備註。')) return;
    } else if (!today && !confirm(nameOf(item) + ' 不是今天的場次，確定要現在開團嗎？')) return;
    await settle();
    await startSession(room, item.id);
    dialog.close();
    toast('已開團：' + nameOf(item) + '。');
  }

  async function finishSession(item) {
    requireSessionNetwork();
    if (!confirm('要結束 ' + nameOf(item) + ' 嗎？報到、繳費、備註與對戰紀錄會存檔，排點板會清空。')) return;
    await settle();
    await endSession(room, item.id);
    toast('已結束並存檔。');
  }

  async function remove(item) {
    requireSessionNetwork();
    if (!confirm('要刪除 ' + nameOf(item) + ' 嗎？')) return;
    await runTransaction(store, async tx => {
      const target = doc(room, 'sessions', item.id);
      const saved = (await tx.get(target)).data();
      if (saved && saved.status !== 'planned') throw new Error('這個場次已經開過團，無法刪除。');
      if (saved) tx.delete(target);
    });
    toast('已刪除場次。');
  }

  async function show(item) {
    requireSessionNetwork();
    const saved = (await getDocFromServer(doc(room, 'sessions', item.id))).data();
    const roster = saved.roster || {};
    const attended = id => roster[id].attendance !== 'absent';
    const known = (saved.order || []).filter(id => Object.hasOwn(roster, id));
    const rest = Object.keys(roster).filter(id => !known.includes(id))
      .sort((a, b) => roster[a].name.localeCompare(roster[b].name, 'zh-Hant'));
    const ids = [...known, ...rest].sort((a, b) => attended(b) - attended(a));
    const played = new Map();

    async function saveEntry(id, key, value) {
      requireSessionNetwork();
      const target = doc(room, 'sessions', item.id);
      await runTransaction(store, async tx => {
        const latest = (await tx.get(target)).data();
        if (latest?.status !== 'ended') throw new Error('這個場次已重新開啟，請到「報到」登記。');
        tx.update(target, { ['roster.' + id + '.' + key]: value });
      });
      roster[id][key] = value;
    }

    const body = element('tbody', '', ...ids.map(id => {
      const entry = roster[id];
      const method = paymentChoices(entry.paymentMethod, (control, value) => perform(control, async () => {
        try { await saveEntry(id, 'paymentMethod', value); }
        finally { method.setValue(entry.paymentMethod); }
      }));
      for (const option of method.options) option.input.setAttribute('aria-label', entry.name + '付款方式 ' + option.method);
      const amount = element('input');
      amount.type = 'number';
      amount.min = '0';
      amount.step = '1';
      amount.value = entry.paymentAmount ?? '';
      amount.setAttribute('aria-label', entry.name + '付款金額');
      amount.onchange = () => perform(amount, async () => {
        const value = amount.value === '' ? null : Number(amount.value);
        try {
          if (value !== null && (!Number.isSafeInteger(value) || value < 0)) throw new Error('請輸入非負整數的付款金額。');
          await saveEntry(id, 'paymentAmount', value);
        } finally { amount.value = entry.paymentAmount ?? ''; }
      });
      const note = noteInput(entry.name, async value => {
        try { await saveEntry(id, 'note', value || null); }
        finally { note.value = entry.note ?? ''; }
      });
      note.value = entry.note ?? '';
      const label = element('th', entry.name);
      label.scope = 'row';
      const count = element('td', '0');
      played.set(id, count);
      return element('tr', '', label, element('td', attended(id) ? '已報到' : '未報到'),
        element('td', entry.checkedInAt ? historyDate.format(entry.checkedInAt.toDate()) : '—'), count,
        element('td', '', method.group), element('td', '', amount), element('td', '', note));
    }));
    const headings = ['球員', '報到', '報到時間', '場數', '付款方式', '金額（NT$）', '備註'].map(label => {
      const heading = element('th', label);
      heading.scope = 'col';
      return heading;
    });
    const table = element('div', '', element('table', '', element('thead', '', element('tr', '', ...headings)), body));
    table.className = 'session-table';
    const exports = element('div', '', ...[['Excel', 'xlsx'], ['PDF', 'pdf'], ['CSV', 'csv']].map(([label, format]) =>
      button('匯出 ' + label, () => downloadCheckin(format, roomName(room.id, getRoom()), [checkinHeaders, ...ids.map(id => {
        const entry = roster[id];
        return [entry.name, entry.paymentMethod || '', entry.paymentAmount ?? '',
          entry.checkedInAt ? historyDate.format(entry.checkedInAt.toDate()) : '', attended(id) ? '已報到' : '未報到', entry.note || ''];
      })], item.startsAt.toDate()), true)));
    exports.className = 'checkin-export-options';
    const history = matchHistory(room, () => getRoom().players, records => {
      const counts = new Map();
      for (const record of records) for (const id of historyPlayerIds(record.players)) counts.set(id, (counts.get(id) || 0) + 1);
      for (const [id, cell] of played) cell.textContent = String(counts.get(id) || 0);
    });
    history.show(item.id);
    details.onclose = () => { history.show(null); details.replaceChildren(); };
    details.replaceChildren(dialogHeading(nameOf(item), details),
      ...(saved.legacy ? [element('p', '這是依日期整理的舊紀錄。繳費與報到時間只保留每位球員最後一次的登記。')] : []),
      element('p', '報到 ' + ids.filter(attended).length + ' 人，已登記收費 NT$ ' + new Intl.NumberFormat('zh-TW')
        .format(ids.reduce((sum, id) => sum + (roster[id].paymentAmount || 0), 0))),
      exports, table, history.panel);
    details.showModal();
  }

  function row(item, live, ...actions) {
    const info = element('div', '', element('strong', sessionTimeLabel(item)));
    if (item.title) info.append(element('span', item.title));
    const place = [item.venue, levelLabel(item)].filter(Boolean).join(' · ');
    if (place) info.append(element('span', place));
    if (live) info.append(element('small', getRoom().open ? '進行中' : '已暫停'));
    const controls = element('div', '', ...actions);
    controls.className = 'session-actions';
    const node = element('div', '', info, controls);
    node.className = 'session-row' + (live ? ' session-live' : '');
    return node;
  }

  function refresh() {
    const data = getRoom();
    if (!dialog.open || !data) return;
    if (localBoard || connection.paused) {
      list.replaceChildren(element('p', '離線時可以繼續目前的場次。新增、切換和結束場次需要網路。'));
      return;
    }
    if (!items || !data.sessionsReady) {
      list.replaceChildren(element('p', items ? '正在依日期整理舊紀錄…' : '載入場次…'));
      return;
    }
    const live = items.find(item => item.id === data.session?.id);
    const planned = items.filter(item => item.status === 'planned').sort((a, b) => a.startsAt.toMillis() - b.startsAt.toMillis());
    const ended = items.filter(item => item.status === 'ended');
    const startButton = item => button('開團', () => start(item));
    const nodes = [];
    if (live) nodes.push(row(live, true, button('編輯', () => edit(live), true), button('結束場次', () => finishSession(live))));
    nodes.push(element('h3', '即將到來'));
    nodes.push(...(planned.length ? planned.map(item => row(item, false, button('編輯', () => edit(item), true),
      button('刪除', () => remove(item), true), ...(live ? [] : [startButton(item)]))) : [element('p', '還沒有安排場次，請從下方新增。')]));
    if (ended.length) {
      nodes.push(element('h3', '過去的場次'), ...ended.map(item => row(item, false, button('查看紀錄', () => show(item), true),
        ...(live || item.legacy ? [] : [button('重新開啟', () => start(item), true)]))));
    }
    list.replaceChildren(...nodes);
  }

  return {
    dialogs: [dialog, editor, details],
    refresh,
    open() {
      if (dialog.open) return;
      resetCreator();
      dialog.showModal();
      refresh();
      if (localBoard || connection.paused) return;
      stop = listen(query(collection(room, 'sessions'), orderBy('startsAt', 'desc'), limit(200)), snapshot => {
        items = snapshot.docs.map(entry => ({ ...entry.data({ serverTimestamps: 'estimate' }), id: entry.id }));
        if (!items.length) creator.open = true;
        refresh();
      });
    },
  };
}

function hostView(room, user, delegated) {
  if (hostMounted) return;
  hostMounted=true;
  if (!localBoard) {
    const midnight = Date.parse(new Date(Date.now()+28800000).toISOString().slice(0,10)+'T00:00:00+08:00');
    listen(query(collection(room,'matchHistory'),where('startedAt','>=',Timestamp.fromMillis(Math.min(midnight,Date.now()-12*3600000)))), snapshot=>{
      if(!snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites) rememberPart('games',docsByPath(snapshot));
    },toastError,{includeMetadataChanges:true});
  }
  title.textContent = '';
  let roomRemembered = false;
  let rememberedName;
  let rememberedJoinCode;
  let loadingHistoryCounts = false;
  const link = new URL(location.href);
  link.search = '';
  const share = element('a', '載入團員連結…');
  document.body.classList.add('hosting-board');
  const roster = element('div');
  roster.className = 'player-groups';
  const courtsPanel = element('div');
  courtsPanel.className = 'court-grid';
  const joinCodeText = element('strong', '載入房間代碼…');
  joinCodeText.className = 'share-code';
  let joinCode;
  const copyJoin = button('複製房間代碼', async () => {
    await navigator.clipboard.writeText(joinCode);
    toast('已複製房間代碼。');
  }, true);
  copyJoin.disabled = true;
  const qr = element('img');
  qr.className = 'join-qr';
  qr.alt = '掃描 QR Code 進入團員頁';
  qr.width = qr.height = 192;
  qr.hidden = true;
  const copyLink = button('複製連結', async () => {
    if (!joinCode) throw new Error('團員連結尚未取得。');
    await navigator.clipboard.writeText(link.href);
    toast('已複製團員連結。');
  }, true);
  copyLink.disabled = true;
  const roomPanel = dismissibleDialog(
    element('div', '', element('h3', '房間代碼'), joinCodeText, copyJoin),
    qr, share, element('div', '', copyLink));
  const hostCode = localStorage.getItem(codeKey + '.' + room.id);
  if (hostCode) {
    const hostValue = element('p', hostCode);
    hostValue.className = 'host-code';
    const hostPanel = element('div', '', element('h3', '團主代碼（請自行保管）'), hostValue,
      button('複製團主代碼', async () => {
        await navigator.clipboard.writeText(hostCode);
        toast('已複製團主代碼。');
      }, true));
    hostPanel.className = 'private-host-code';
    roomPanel.append(hostPanel);
  }

  async function populateQr() {
    if (qr.src) return;
    const { default: createQr } = await import('./vendor/qrcode-generator-2.0.4.mjs');
    const code = createQr(0, 'M');
    code.addData(link.href);
    code.make();
    qr.src = code.createDataURL(5);
    qr.hidden = false;
  }

  async function openShare() {
    if (!roomPanel.open) roomPanel.showModal();
    try {
      if (!joinCode) {
        joinCode = await ensureJoinCode(room);
        rememberRecentRoom(room.id, joinCode, current?.name);
      }
      joinCodeText.textContent = joinCode;
      link.search = new URLSearchParams({ join: joinCode }).toString();
      share.href = link.href;
      share.textContent = link.href;
      copyJoin.disabled = copyLink.disabled = false;
      await populateQr().catch(() => toast('無法產生團員 QR Code，可先使用團員連結。', 'error'));
    } catch (error) {
      joinCodeText.textContent = '房間代碼尚未取得';
      throw error;
    }
  }
  roomPanel.setAttribute('aria-label', '固定團員連結');
  roomPanel.prepend(dialogHeading('固定團員連結', roomPanel));
  const courtCount = element('select');
  const queueCount = element('select');
  function switchInput(name, key, save = value => updateDoc(room, { [key]: value })) {
    const toggle = element('input');
    toggle.type = 'checkbox';
    toggle.setAttribute('role', 'switch');
    toggle.onchange = () => perform(toggle, async () => {
      try {
        await save(toggle.checked);
      } catch (error) {
        toggle.checked = key === 'autoNotify' ? current[key] !== false : current[key] === true;
        throw error;
      }
    });
    const label = field(name, toggle);
    label.className = 'setting-switch';
    return { label, toggle };
  }
  const broadcastSwitch = switchInput('廣播', 'autoBroadcast');
  const notifySwitch = switchInput('通知', 'autoNotify');
  // The switch pauses and resumes the live session. Ending it is a separate step in 場次.
  const openSwitch = switchInput('開團', 'open', async enabled => {
    if (enabled && !current?.session) {
      openSwitch.toggle.checked = false;
      sessions.open();
      return;
    }
    const changed = await runTransaction(store, async tx => {
      const data = (await tx.get(room)).data();
      if (enabled === data.open) return false;
      if (enabled && !data.session) throw new Error('場次已結束，請重新選擇場次。');
      if (!enabled && Object.values(roomCourts(data)).some(court => court.match)) {
        throw new Error('請先結束場上的對戰。');
      }
      tx.update(room, { open: enabled });
      return true;
    });
    if (changed) toast(enabled ? '已繼續開團。' : '已暫停開團，報到與排點都會保留。結束請到「場次」。');
  });
  const autoScheduleSwitch = switchInput('自動排點', 'autoSchedule', async enabled => {
    await queueInitializing;
    await queueWrite;
    await runTransaction(store, async tx => {
      const data = (await tx.get(room)).data();
      if (Boolean(data.autoSchedule) === enabled) return;
      tx.update(room, { autoSchedule: enabled, ['queueDrafts.' + autoQueueId]: [null, null, null, null] });
    });
  });
  const info = button('🔗連結', openShare, true);
  info.classList.add('room-info');
  const balanceRule = element('input');
  const repeatRule = element('input');
  const ruleFields = [field('戰力平衡', balanceRule), field('避免重複搭檔', repeatRule)];
  for (const [index, input] of [balanceRule, repeatRule].entries()) {
    input.type = 'checkbox';
    input.setAttribute('role', 'switch');
    ruleFields[index].className = 'setting-switch schedule-rule';
  }
  const rulesGroup = element('fieldset', '', element('legend', '自動選人規則'), ...ruleFields);
  rulesGroup.className = 'schedule-rules';
  const nameDialog = roomNameDialog('房間設定', '儲存', async name => {
    await updateDoc(room, { name, scheduleBalance: balanceRule.checked, scheduleAvoidRepeat: repeatRule.checked });
    toast('已更新房間設定。');
  }, [rulesGroup]);
  const accountRow = lineAccountControl(user, room.id, async () => {
    if (boardBusy || !current) throw new Error('排點正在更新，請稍後再登出。');
    await queueInitializing;
    await queueWrite;
    await preserveHostRoom(room, user, drafts);
  });
  if (accountRow) {
    const row = element('div', '', accountRow);
    row.className = 'settings-account';
    nameDialog.dialog.querySelector('form').before(row);
  }
  const roomSettings = iconButton('⚙️', '房間設定', () => {
    if (!current) throw new Error('房間資料載入中，請稍後再試。');
    balanceRule.checked = current.scheduleBalance !== false;
    repeatRule.checked = current.scheduleAvoidRepeat !== false;
    nameDialog.open(roomName(room.id, current));
  });
  roomSettings.classList.add('room-info');
  const sessionButton = button('📅 場次', () => sessions.open(), true);
  sessionButton.classList.add('room-info');
  const toolbar = element('div', '', sessionButton, openSwitch.label, broadcastSwitch.label, notifySwitch.label, autoScheduleSwitch.label, info, roomSettings);
  toolbar.className = 'header-controls';
  const returnButton = button('返回主頁', returnToEntry, true);
  returnButton.classList.add('header-return');
  const currentRoomName = element('span');
  currentRoomName.className = 'header-room-name';
  document.querySelector('.header-brand').append(currentRoomName, returnButton, document.querySelector('.sync-badge'));
  document.querySelector('header').append(toolbar);
  const settings = element('div', '', field('場地數量', courtCount), field('預排組數', queueCount));
  settings.className = 'board-settings';
  function addPlayersForm(onSaved) {
    const names = element('textarea');
    names.rows = 4;
    names.required = true;
    names.placeholder = '支援一行爲一個球員＋戰力格式，EX: 球員A 600';
    const hint = element('small', '每行一人，姓名和戰力用空格分開，例如 UU 600。只填姓名時，戰力預設為 0。');
    const importAttendance = attendanceSelect();
    const nameField = field('球員姓名', names);
    nameField.append(hint);
    return form('加入名單', [nameField, field('加入分區', importAttendance)], async () => {
      const group = importAttendance.value;
      const additions = parsePlayerInput(names.value).map(({ name, strength }) => [crypto.randomUUID(), name, strength]);
      await runTransaction(store, async tx => {
        const { players, playerDetails } = (await tx.get(room)).data();
        const existing = new Set(Object.values(players));
        // Adding a player deleted from this session brings the same player back.
        const removed = new Map(Object.entries(players).filter(([id]) => playerDetails?.[id]?.attendance === 'removed')
          .map(([id, name]) => [name, id]));
        const fresh = additions.filter(([, name]) => !existing.has(name) || removed.has(name))
          .map(([id, name, strength]) => removed.has(name)
            ? [removed.get(name), name, strength || playerDetails[removed.get(name)].strength || 0] : [id, name, strength]);
        if (!fresh.length) throw new Error('這些球員已在名單內。');
        const details = Object.fromEntries(fresh.map(([id, , strength]) => [id, { strength, attendance: group, ...(group === 'ready' ? { scheduleJoinedAt: serverTimestamp() } : {}) }]));
        tx.update(room, {
          players: { ...players, ...Object.fromEntries(fresh.map(([id, name]) => [id, name])) },
          playerDetails: { ...playerDetails, ...details },
        });
      });
      names.value = '';
      onSaved();
    });
  }
  const importPanel = element('details', '', element('summary', '新增球員'));
  importPanel.append(addPlayersForm(() => { importPanel.open = false; }));
  const addMemberDialog = dismissibleDialog();
  addMemberDialog.setAttribute('aria-label', '新增成員');
  addMemberDialog.append(dialogHeading('新增成員', addMemberDialog));
  function openAddMember() {
    addMemberDialog.querySelector('form')?.remove();
    addMemberDialog.append(addPlayersForm(() => addMemberDialog.close()));
    addMemberDialog.showModal();
  }
  const sidebar = element('section', '', roster, importPanel);
  sidebar.setAttribute('aria-label', '球員名單');
  sidebar.className = 'player-panel';
  const history = matchHistory(room, () => current.players);
  const lowerBoard = element('div', '', sidebar, history.panel);
  lowerBoard.className = 'lower-board';
  const sessionNotice = () => {
    const notice = element('div', '', element('span', '目前沒有進行中的場次。'), button('選擇場次開團', () => sessions.open()));
    notice.className = 'session-notice';
    notice.hidden = true;
    return notice;
  };
  const boardNotice = sessionNotice(), checkinNotice = sessionNotice();
  const board = element('div', '', element('div', '', boardNotice, settings, courtsPanel), lowerBoard);
  board.className = 'board';
  const courtDialog = dismissibleDialog();
  courtDialog.setAttribute('aria-label', '場地設定');
  const playerDialog = dismissibleDialog();
  playerDialog.setAttribute('aria-label', '球員資料');
  const queueChoice = dismissibleDialog();
  queueChoice.setAttribute('aria-label', '安排場上球員');
  const attendancePanel = element('section');
  attendancePanel.className = 'checkin-panel';
  attendancePanel.hidden = true;
  const exportDialog = dismissibleDialog();
  exportDialog.setAttribute('aria-label', '匯出報到紀錄');
  const exportOptions = element('div', '', ...[['Excel (.xlsx)', 'xlsx'], ['PDF', 'pdf'], ['CSV (.csv)', 'csv']].map(([label, format]) => button(label, () => exportCheckin(format), true)));
  exportOptions.className = 'checkin-export-options';
  exportDialog.append(dialogHeading('匯出報到紀錄', exportDialog), exportOptions);
  const checkinToolbar = element('div', '', button('➕ 新增成員', openAddMember), button('📊 匯出', () => {
    if (!checkinLoaded) throw new Error('報到資料載入中，請稍後再試。');
    exportDialog.showModal();
  }, true));
  checkinToolbar.className = 'checkin-toolbar';
  attendancePanel.append(checkinNotice, checkinToolbar);
  const boardTab = navigationTab('排點', '🏸', () => showHostTab(false));
  const checkinTab = navigationTab('報到', '✓', () => showHostTab(true));
  boardTab.setAttribute('aria-pressed', 'true');
  checkinTab.setAttribute('aria-pressed', 'false');
  const hostTabs = element('nav', '', boardTab, checkinTab);
  hostTabs.className = 'member-tabs';
  hostTabs.setAttribute('aria-label', '主控台');
  document.querySelector('header').after(hostTabs);
  content.replaceChildren(roomPanel, nameDialog.dialog, board, attendancePanel, playerDialog, courtDialog, queueChoice, addMemberDialog, exportDialog);

  let current;
  const sessions = sessionManager(room, () => current, async () => {
    if (boardBusy) throw new Error('正在處理排點，請稍後再試。');
    await queueInitializing;
    await queueWrite;
  });
  content.append(...sessions.dialogs);
  let preparingSessions = false;
  let lastRoomActivity = 0;
  function recordRoomActivity(force = false) {
    if (!current || connection.paused || !navigator.onLine || document.hidden && !force) return;
    const now = Date.now();
    if (!force && now - lastRoomActivity < 5 * 60 * 1000) return;
    lastRoomActivity = now;
    const reference = {
      roomId: room.id,
      name: roomName(room.id, current),
      joinCode: current.joinCode || '',
      lastUsedAt: serverTimestamp(),
      ...(hostCode ? { hostCode } : {}),
    };
    runTransaction(store, async tx => {
      tx.update(room, { lastUsedAt: serverTimestamp() });
      tx.set(hostRoomReference(user.uid, room.id), reference, { merge: true });
    }).catch(error => {
      lastRoomActivity = 0;
      if (!connection.paused) toastError(error);
    });
  }
  const roomInteraction = () => recordRoomActivity();
  document.addEventListener('pointerdown', roomInteraction);
  document.addEventListener('keydown', roomInteraction);
  document.addEventListener('visibilitychange', roomInteraction);
  subscriptions.add(() => {
    document.removeEventListener('pointerdown', roomInteraction);
    document.removeEventListener('keydown', roomInteraction);
    document.removeEventListener('visibilitychange', roomInteraction);
  });
  let slots = {};
  let picks = [];
  let boardBusy = false;
  const activeCards = new Map();
  const draftKey = 'badminton.lineups.' + room.id;
  let drafts;
  try {
    drafts = JSON.parse(localStorage.getItem(draftKey)) || {};
  } catch {
    drafts = {};
  }
  const pendingQueue = new Map();
  let queueWrite;
  let queueInitializing;

  function syncQueue() {
    if (!current.queueDrafts) {
      if (queueInitializing) return;
      const legacy = Object.fromEntries(Object.entries(drafts)
        .filter(([id]) => allQueueIds(current).includes(id)));
      queueInitializing = runTransaction(store, async tx => {
        const data = (await tx.get(room)).data();
        if (!data.queueDrafts) tx.update(room, { queueDrafts: legacy });
      }).catch(toastError).finally(() => { queueInitializing = undefined; });
      return;
    }
    const queueIds = allQueueIds(current);
    const courts = roomCourts(current);
    for (const id of Object.keys(drafts)) {
      if (id.startsWith('queue-') ? !pendingQueue.has(id) || !queueIds.includes(id) : !Object.hasOwn(courts, id)) delete drafts[id];
      else if (drafts[id].some(player => player && removedFromSession(current, player))) {
        drafts[id] = drafts[id].map(player => player && !removedFromSession(current, player) ? player : null);
      }
    }
    for (const id of queueIds) {
      if (!pendingQueue.has(id) && current.queueDrafts[id]) drafts[id] = current.queueDrafts[id];
    }
  }

  async function flushQueue() {
    await Promise.resolve();
    await queueInitializing;
    try {
      while (pendingQueue.size) {
        const edits = [...pendingQueue];
        try {
          await runTransaction(store, async tx => {
            const data = (await tx.get(room)).data();
            const ids = allQueueIds(data);
            if (edits.some(([id]) => !ids.includes(id))) throw new Error('預排場地已移除，請重新安排。');
            const lineups = { ...data.queueDrafts, ...Object.fromEntries(edits) };
            const assigned = ids.flatMap(id => lineups[id] || []).filter(Boolean);
            if (new Set(assigned).size !== assigned.length) throw new Error('球員已在另一組預排，請重新安排。');
            if (assigned.some(id => removedFromSession(data, id))) throw new Error('球員已從本場刪除，請重新安排。');
            tx.update(room, Object.fromEntries(edits.map(([id, lineup]) => ['queueDrafts.' + id, lineup])));
          });
        } catch (error) {
          toastError(error);
          for (const [id, lineup] of edits) {
            if (pendingQueue.get(id) === lineup) {
              if (allQueueIds(current).includes(id)) drafts[id] = current.queueDrafts?.[id] || [];
              else delete drafts[id];
            }
          }
          renderBoard();
        }
        for (const [id, lineup] of edits) if (pendingQueue.get(id) === lineup) pendingQueue.delete(id);
      }
    } finally {
      queueWrite = undefined;
    }
  }

  function setDraft(id, lineup) {
    drafts[id] = lineup;
    localStorage.setItem(draftKey, JSON.stringify(drafts));
    if (id.startsWith('queue-')) {
      pendingQueue.set(id, lineup);
      queueWrite ||= flushQueue();
    }
  }
  let autoSelectionTimer;
  let lastAutoSelectionKey;
  const retryAutoSelection = () => { lastAutoSelectionKey = undefined; scheduleAutoSelection(); };
  window.addEventListener('online', retryAutoSelection);
  subscriptions.add(() => {
    clearTimeout(autoSelectionTimer);
    window.removeEventListener('online', retryAutoSelection);
  });

  function selectionCandidates(data, id, reselect = false) {
    const lineup = data.queueDrafts?.[id] || [null, null, null, null];
    const fixed = reselect && lineup.every(Boolean) ? [null, null, null, null] : lineup;
    const fixedIds = new Set(fixed.filter(Boolean));
    const courts = roomCourts(data);
    const reserved = new Set(Object.entries(courts).flatMap(([key, court]) =>
      [...(court.match?.teams || []), ...(drafts[key] || [])]).filter(Boolean));
    const otherQueues = new Set(allQueueIds(data).filter(key => key !== id)
      .flatMap(key => data.queueDrafts?.[key] || []).filter(Boolean));
    const ids = Object.keys(data.players).filter(player => attendanceOf(data, player) === 'ready'
      && !otherQueues.has(player) && (!reserved.has(player) || fixedIds.has(player)));
    return { lineup, fixed, ids };
  }

  async function selectRecommendedLineup(id, automatic = false) {
    if (boardBusy) {
      if (automatic) return;
      throw new Error('正在處理排點，請稍後再試。');
    }
    boardBusy = true;
    try {
      await queueInitializing;
      await queueWrite;
      for (let attempt = 0; attempt < 3; attempt++) {
        const now = Date.now();
        const today = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
        const dayStart = Date.parse(today + 'T00:00:00+08:00');
        const baseline = localBoard ? localSnapshot(room.path).data() : (await bounded(getDocFromServer(room))).data();
        if (!allQueueIds(baseline).includes(id)) return;
        const session = baseline.session;
        const since = session?.openedAt?.toMillis() ?? dayStart;
        const preliminary = selectionCandidates(baseline, id, !automatic);
        if (automatic && preliminary.lineup.every(Boolean)) return;
        if (preliminary.ids.length < 4) {
          if (automatic) return;
          throw new Error('備戰區可選球員不足四位。');
        }
        const [historySnapshot, memberSnapshot] = localBoard ?
          [localSnapshot(room.path+'/matchHistory'),localSnapshot(room.path+'/memberDetails')] : await bounded(Promise.all([
          getDocsFromServer(query(collection(room, 'matchHistory'), where('session', '==', session?.id ?? ''))),
          getDocsFromServer(collection(room, 'memberDetails')),
        ]));
        const records = historySnapshot.docs.map(record => record.data()).filter(r => session && r.session === session.id);
        const memberDetails = new Map(memberSnapshot.docs.map(record => [record.id, record.data()]));
        const firstGame = records.reduce((first, record) => Math.min(first, record.startedAt.toMillis()), now);
        const result = await runTransaction(store, async tx => {
          const data = (await tx.get(room)).data();
          if (!allQueueIds(data).includes(id)) return { missing: true };
          if (data.historyRevision !== baseline.historyRevision || data.session?.id !== session?.id) return { retry: true };
          const { lineup, fixed, ids } = selectionCandidates(data, id, !automatic);
          if (automatic && lineup.every(Boolean)) return { missing: true };
          if (ids.length < 4 || fixed.some(player => player && !ids.includes(player))) return { unavailable: true };
          const joined = new Map(ids.map(player => {
            const checked = memberDetails.get(player)?.checkedInAt?.toMillis();
            const added = data.playerDetails?.[player]?.scheduleJoinedAt?.toMillis();
            const fallback = Math.min(data.scheduleOpenedAt?.toMillis() ?? now, firstGame);
            const joinedAt = Math.max(checked ?? 0, added ?? 0) || fallback;
            return [player, Math.max(since, Math.min(now, joinedAt))];
          }));
          const summary = summarizeMatches(records, joined, now);
          const candidates = ids.map(player => {
            const joinedAt = joined.get(player);
            const waited = data.stats?.[player]?.waited ?? 0;
            return {
              id: player, joinedAt, strength: data.playerDetails?.[player]?.strength ?? 0,
              partner: partnerOf(data, player),
              priority: priorityForPlayer({ waited, played: summary.played.get(player) || 0, joinedAt }, now),
            };
          });
          const recommended = chooseDoubles(candidates, fixed, summary.partners, {
            balance: data.scheduleBalance !== false,
            avoidRepeat: data.scheduleAvoidRepeat !== false,
          });
          if (!recommended) return { unavailable: true };
          tx.update(room, { ['queueDrafts.' + id]: recommended });
          return { recommended };
        });
        if (result.retry) continue;
        if (result.unavailable) {
          if (automatic) return;
          throw new Error('目前沒有符合條件的四位球員，請確認搭檔綁定及已安排的席位。');
        }
        if (result.recommended) {
          picks = [];
          if (!automatic) toast('已完成選人。');
        }
        return;
      }
      throw new Error('對戰紀錄正在更新，請稍後再試。');
    } finally {
      boardBusy = false;
      scheduleAutoSelection();
    }
  }

  function scheduleAutoSelection() {
    if ((!localBoard && connection.paused) || autoSelectionTimer || !current?.autoSchedule) return;
    autoSelectionTimer = setTimeout(async () => {
      autoSelectionTimer = undefined;
      if ((!localBoard && connection.paused) || !current?.autoSchedule) { lastAutoSelectionKey = undefined; return; }
      if (boardBusy || queueWrite || queueInitializing) {
        scheduleAutoSelection();
        return;
      }
      const { lineup, ids } = selectionCandidates(current, autoQueueId);
      if (lineup.every(Boolean) || ids.length < 4) { lastAutoSelectionKey = undefined; return; }
      const key = JSON.stringify([lineup, ids.map(id => [id, current.playerDetails?.[id], current.stats?.[id], partnerOf(current, id)]),
        current.historyRevision, current.scheduleBalance, current.scheduleAvoidRepeat]);
      if (key === lastAutoSelectionKey) return;
      lastAutoSelectionKey = key;
      try {
        await selectRecommendedLineup(autoQueueId, true);
      } catch (error) {
        toastError(error);
      }
    }, 160);
  }

  function numberOfCourts(data) {
    return Object.keys(roomCourts(data)).length;
  }
  function queueSize(data) {
    return roomQueueIds(data).length;
  }

  function checkQueueReduction(count, data) {
    for (const id of roomQueueIds(data).slice(count)) {
      if (hasDraft(id) || data.queueDrafts?.[id]?.some(Boolean)) {
        throw new Error('請先清空要移除的預排組。');
      }
    }
  }
  function queueLabel(id) {
    return roomQueueLabel(current, id);
  }
  function hasDraft(id) {
    return drafts[id]?.some(Boolean);
  }
  function setCountOptions(select, minimum, value, maximum = Math.max(20, value)) {
    if (select.options.length !== maximum - minimum + 1) {
      select.replaceChildren(...Array.from({ length: maximum - minimum + 1 }, (_, index) => {
        const number = String(index + minimum);
        const option = element('option', number);
        option.value = number;
        return option;
      }));
    }
    select.value = String(value);
  }

  function syncCounts() {
    const total = numberOfCourts(current);
    setCountOptions(courtCount, 1, total, 10);
    if (total > 10) {
      const existing = element('option', total + '（目前場地數量）');
      existing.value = String(total);
      existing.disabled = true;
      courtCount.append(existing);
      courtCount.value = existing.value;
    }
    setCountOptions(queueCount, 0, queueSize(current), Math.max(total + 2, queueSize(current)));
  }

  courtCount.onchange = () => perform(courtCount, async () => {
    const count = Number(courtCount.value);
    try {
      if (!Number.isInteger(count) || count < 1 || count > 10) throw new Error('場地數量必須介於 1 到 10 面。');
      await queueInitializing;
      await queueWrite;
      await runTransaction(store, async tx => {
        const data = (await tx.get(room)).data();
        const courts = roomCourts(data);
        const entries = orderedCourts(courts);
        const removed = entries.slice(count);
        if (removed.some(([id, court]) => court.match || hasDraft(id))) {
          throw new Error('請先結束或清空要移除的場地。');
        }
        const next = Object.fromEntries(entries.slice(0, count));
        const names = new Set(entries.map(([, court]) => court.label));
        for (let number = 1; Object.keys(next).length < count; number++) {
          const label = number + ' 號場';
          if (names.has(label)) continue;
          next[crypto.randomUUID()] = { label, match: null, order: Object.keys(next).length };
        }
        const added = Math.max(0, count - entries.length);
        const queueTarget = Math.max(queueSize(data), Math.min(12, queueSize(data) + added));
        const settings = added && queueTarget !== queueSize(data) ? resizedQueues(data, queueTarget) : {};
        saveCourts(tx, room, next, settings);
      });
    } finally {
      syncCounts();
    }
  });
  queueCount.onchange = () => perform(queueCount, async () => {
    const count = Number(queueCount.value);
    try {
      await queueInitializing;
      await queueWrite;
      await runTransaction(store, async tx => {
        const data = (await tx.get(room)).data();
        if (!Number.isInteger(count) || count < 0 || count > Math.max(numberOfCourts(data) + 2, queueSize(data))) {
          throw new Error('預排組數不能超過實際場地數量加 2。');
        }
        checkQueueReduction(count, data);
        tx.update(room, resizedQueues(data, count));
      });
    } finally {
      syncCounts();
    }
  });
  async function editPlayer(id) {
    const details = current.playerDetails?.[id];
    const name = element('input');
    name.required = true;
    name.maxLength = 40;
    name.value = current.players[id];
    const strength = element('input');
    strength.type = 'number';
    strength.min = '0';
    strength.step = '1';
    strength.value = details?.strength ?? '';
    const privateRef = doc(room, 'memberDetails', id);
    const privateDetails = (localBoard ? localSnapshot(privateRef.path) : await bounded(getDoc(privateRef))).data();
    const session = current.session?.id;
    const paymentMethod = paymentChoices(privateDetails?.paymentMethod);
    paymentMethod.group.setAttribute('role', 'group');
    paymentMethod.group.setAttribute('aria-label', '繳費方式');
    const paymentAmount = element('input');
    paymentAmount.type = 'number';
    paymentAmount.min = '0';
    paymentAmount.step = '1';
    paymentAmount.value = privateDetails?.paymentAmount ?? '';
    playerDialog.replaceChildren(dialogHeading('編輯球員', playerDialog),
      form('儲存球員', [field('姓名', name), field('戰力', strength),
        ...(session ? [element('div', '', element('strong', '繳費方式'), paymentMethod.group),
          field('繳費金額（新台幣）', paymentAmount)] : [])], async () => {
        const label = name.value.trim();
        const rating = strength.value === '' ? null : Number(strength.value);
        const amount = paymentAmount.value === '' ? null : Number(paymentAmount.value);
        if (amount !== null && (!Number.isSafeInteger(amount) || amount < 0)) {
          throw new Error('請輸入有效的繳費金額。');
        }
        if (!label) throw new Error('請輸入姓名。');
        if (rating !== null && (!Number.isSafeInteger(rating) || rating < 0)) {
          throw new Error('請輸入非負整數的戰力。');
        }
        await runTransaction(store, async tx => {
          const data = (await tx.get(room)).data();
          const match = playing(roomCourts(data), id)?.match;
          if (Object.entries(data.players).some(([key, value]) => key !== id && value === label)) {
            throw new Error('已有同名球員，請輸入可區分的姓名。');
          }
          const names = { ...data.players, [id]: label };
          const alerts = match && label !== data.players[id]
            ? await Promise.all(match.recipients.map(uid => uid ? tx.get(doc(room, 'alerts', uid)) : null))
            : [];
          for (const [index, alert] of alerts.entries()) {
            if (alert?.data()?.matchId !== match.matchId) continue;
            const opponents = index < 2 ? match.teams.slice(2) : match.teams.slice(0, 2);
            tx.update(alert.ref, {
              partner: names[match.teams[index ^ 1]] || '待定',
              opponents: opponents.filter(Boolean).map(player => names[player]),
            });
          }
          tx.update(room, {
            players: names,
            playerDetails: { ...data.playerDetails, [id]: { ...data.playerDetails?.[id], strength: rating } },
          });
          const method = paymentMethod.value.trim();
          if (session && (method !== (privateDetails?.paymentMethod ?? '') || amount !== (privateDetails?.paymentAmount ?? null))) {
            if (data.session?.id !== session) throw new Error('場次已變更，請重新開啟球員資料。');
            tx.set(privateRef, { paymentMethod: method, paymentAmount: amount }, { merge: true });
          }
        });
        playerDialog.close();
      }));
    const boundUid = slots[id];
    if (boundUid) playerDialog.append(button('解除團員綁定', async () => {
      await runTransaction(store, async tx => {
        const data = (await tx.get(room)).data();
        if (playing(roomCourts(data), id)) throw new Error('請先結束這位球員的對戰。');
        const slot = doc(room, 'slots', id);
        const uid = (await tx.get(slot)).data()?.uid;
        if (!uid || uid !== boundUid) throw new Error('綁定已變更，請重新開啟球員資料。');
        tx.delete(slot);
        tx.delete(doc(room, 'claims', uid));
      });
      playerDialog.close();
      toast('已解除綁定，球員可以重新選擇姓名。');
    }, true));
    playerDialog.showModal();
  }

  function playerState(id) {
    const onCourt = playing(roomCourts(current), id);
    const group = attendanceOf(current, id);
    if (group !== 'ready') return { label: attendance[group], unavailable: true };
    const nextGroup = allQueueIds(current).find(queue => drafts[queue]?.includes(id));
    const nextLabel = nextGroup === undefined ? '' : queueLabel(nextGroup);
    if (onCourt) return {
      label: onCourt.label + ' · 場上' + (nextLabel ? ' · ' + nextLabel : ''),
      unavailable: true,
      onCourt: true,
      nextLabel,
    };
    const queued = Object.entries(roomCourts(current)).find(([courtId]) => drafts[courtId]?.includes(id));
    if (queued) return { label: queued[1].label + ' · 已排', unavailable: false };
    if (nextLabel) return { label: nextLabel, unavailable: false };
    return { label: slots[id] ? '已綁定' : '未綁定', unavailable: false };
  }

  const connector = element('div');
  connector.className = 'swap-connector';
  connector.hidden = true;
  connector.setAttribute('aria-hidden', 'true');
  const swap = iconButton('⇄', '交換球員', swapPlayers);
  swap.classList.add('swap-button');
  swap.hidden = true;
  board.append(connector, swap);

  function seatKey(seat) {
    return seat.court ? seat.court + ':' + seat.index : 'roster:' + seat.id;
  }

  function seatSelected(seat) {
    return picks.some(item => seatKey(item) === seatKey(seat));
  }

  function markSeat(card, seat) {
    card.dataset.seat = seatKey(seat);
    card.setAttribute('aria-pressed', String(seatSelected(seat)));
  }

  function choosePlayer(seat) {
    cancelQueueTap();
    if (boardBusy) return;
    const key = seatKey(seat);
    if (seatSelected(seat)) {
      picks = picks.filter(item => seatKey(item) !== key);
    } else {
      const otherPicks = picks.filter(item => item.id !== seat.id);
      picks = [...otherPicks, seat];
    }
    renderBoard();
  }

  function drawConnector() {
    const cards = [...board.querySelectorAll('[data-seat]')];
    const [a, b] = picks.map(seat => cards.find(card => card.dataset.seat === seatKey(seat)));
    const canSwap = picks.length === 2 && a && b && picks.some(seat => seat.court);
    connector.hidden = swap.hidden = !canSwap;
    if (!canSwap) return;
    const root = board.getBoundingClientRect();
    const center = card => {
      const rect = card.getBoundingClientRect();
      return [rect.left + rect.width / 2 - root.left, rect.top + rect.height / 2 - root.top];
    };
    const [x1, y1] = center(a);
    const [x2, y2] = center(b);
    connector.style.left = x1 + 'px';
    connector.style.top = y1 + 'px';
    connector.style.width = Math.hypot(x2 - x1, y2 - y1) + 'px';
    connector.style.transform = 'rotate(' + Math.atan2(y2 - y1, x2 - x1) + 'rad)';
    swap.style.left = (x1 + x2) / 2 + 'px';
    swap.style.top = (y1 + y2) / 2 + 'px';
  }

  const observer = new ResizeObserver(drawConnector);
  observer.observe(board);
  subscriptions.add(() => observer.disconnect());

  function removeDraftPlayer(player) {
    for (const [id, lineup] of Object.entries(drafts)) {
      if (lineup.includes(player)) setDraft(id, lineup.map(id => id === player ? null : id));
    }
  }

  async function swapPlayers() {
    if (picks.length !== 2 || boardBusy) return;
    const [first, second] = picks;
    if (!first.court && !second.court) throw new Error('請至少選一張場上或預排的球員卡。');
    const edits = [{ seat: first, player: second.id }, { seat: second, player: first.id }];
    if (edits.some(({ player }) => attendanceOf(current, player) !== 'ready')) {
      throw new Error('只有已報到的球員可以交換位置。');
    }
    const active = edits.filter(({ seat }) => seat.match);
    const local = edits.filter(({ seat }) => seat.court && !seat.match);
    if (local.some(({ seat, player }) => !seat.court.startsWith('queue-') && playing(roomCourts(current), player)
        && !active.some(edit => edit.seat.id === player))) {
      throw new Error('場上球員只能移到預排席位。');
    }
    boardBusy = true;
    try {
      if (active.length) {
        const announcements = await changeActiveSeats(room, active);
        for (const item of announcements) broadcast(item.label, item.names);
      }
      for (const { seat, player } of edits) {
        if (!seat.match) removeDraftPlayer(player);
      }
      for (const { seat, player } of local) {
        const next = [...(drafts[seat.court] || [null, null, null, null])];
        next[seat.index] = player;
        setDraft(seat.court, next);
      }
      picks = [];
      renderBoard();
    } finally {
      boardBusy = false;
    }
  }

  async function clearSeat(seat) {
    if (boardBusy) return;
    const partner = partnerOf(current, seat.id);
    const boardMatch = seat.match ? roomCourts(current)[seat.court]?.match : null;
    const lineup = [...(boardMatch?.teams || drafts[seat.court] || [])];
    if (lineup[seat.index] !== seat.id) return;
    const partnerIndex = partner ? lineup.indexOf(partner) : -1;
    const removed = partnerIndex < 0 ? [seat.id] : [seat.id, partner];
    boardBusy = true;
    try {
      if (seat.match) {
        const edits = [{ seat, player: null }];
        if (partnerIndex >= 0) {
          edits.push({ seat: { ...seat, id: partner, index: partnerIndex }, player: null });
        }
        await changeActiveSeats(room, edits, { player: seat.id, partner });
        for (const id of removed) removeDraftPlayer(id);
      } else {
        setDraft(seat.court, lineup.map(player => removed.includes(player) ? null : player));
      }
      picks = picks.filter(item => !removed.includes(item.id));
      renderBoard();
    } finally {
      boardBusy = false;
    }
  }

  function longPress(card, seat) {
    let timer;
    let origin;
    let held = false;
    function cancel() {
      clearTimeout(timer);
      origin = null;
    }
    card.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0) return;
      held = false;
      origin = [event.clientX, event.clientY];
      timer = setTimeout(() => {
        if (!card.isConnected) return;
        held = true;
        perform(card, () => clearSeat(seat));
      }, 2000);
    });
    card.addEventListener('pointermove', event => {
      if (origin && Math.hypot(event.clientX - origin[0], event.clientY - origin[1]) > 12) cancel();
    });
    for (const name of ['pointerup', 'pointercancel', 'pointerleave']) card.addEventListener(name, cancel);
    card.addEventListener('click', event => {
      if (!held) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      held = false;
    }, true);
    card.addEventListener('contextmenu', event => event.preventDefault());
  }

  function playerFace(id, context, indicator) {
    const nameText = element('span', current.players[id]);
    nameText.className = 'player-name-text';
    if (partnerOf(current, id)) nameText.classList.add('paired-name');
    const name = element('strong', '', nameText);
    name.className = 'player-name';
    if (indicator) {
      const mark = element('span', indicator);
      mark.setAttribute('aria-hidden', 'true');
      name.append(mark);
    }
    const face = [name];
    const labels = [current.players[id], context];
    if (attendanceOf(current, id) === 'ready') {
      const waited = current.stats?.[id]?.waited ?? 0;
      const played = current.historyCounts ? current.historyCounts[id] ?? 0 : null;
      const strength = current.playerDetails?.[id]?.strength ?? 0;
      face.push(element('span', '⚔️' + strength), element('small', '⏳' + waited + '  🏸' + (played ?? '…')));
      labels.push('戰力 ' + strength, '連續等待 ' + waited + ' 場',
        played === null ? '已打場次載入中' : '已打 ' + played + ' 場');
    }
    return { face, label: labels.filter(Boolean).join('，') };
  }

  function applyPlayerFace(card, id, context, indicator) {
    const { face, label } = playerFace(id, context, indicator);
    card.classList.add('compact-player');
    card.setAttribute('aria-label', label);
    card.title = label;
    card.replaceChildren(...face);
  }

  function playerEdit(id) {
    const label = '編輯 ' + current.players[id];
    const edit = button('✏️', () => editPlayer(id), true);
    edit.className = 'player-edit mini-action';
    edit.setAttribute('aria-label', label);
    edit.title = label;
    return edit;
  }

  function removeSeatButton(seat) {
    const label = '移出 ' + current.players[seat.id];
    const remove = iconButton('×', label, () => clearSeat(seat));
    remove.className = 'mini-action player-remove';
    return remove;
  }

  function playerTile(card, ...actions) {
    const tools = element('div', '', ...actions);
    tools.className = 'player-tools';
    const tile = element('div', '', card, tools);
    tile.className = 'player-tile';
    return tile;
  }

  async function moveAttendance(ids, from, to) {
    if (boardBusy) return;
    boardBusy = true;
    try {
      await queueInitializing;
      await queueWrite;
      await runTransaction(store, async tx => {
        const data = (await tx.get(room)).data();
        const courts = roomCourts(data);
        const queued = new Set(allQueueIds(data).flatMap(key => data.queueDrafts?.[key] || []));
        const playerDetails = { ...data.playerDetails };
        const checkingIn = from === 'absent' && to === 'ready';
        if (checkingIn && !data.session) throw new Error('請先到「場次」選擇日期並開團，再為球員報到。');
        const changes = { playerDetails };
        for (const id of ids) {
          if (!Object.hasOwn(data.players, id) || attendanceOf(data, id) !== from || playing(courts, id) || queued.has(id)) {
            throw new Error('球員狀態已變更，請重新選取。');
          }
          playerDetails[id] = { ...playerDetails[id], attendance: to };
          if (checkingIn) {
            playerDetails[id].scheduleJoinedAt = serverTimestamp();
            changes['stats.' + id] = { waited: 0 };
            tx.set(doc(room, 'memberDetails', id), { checkedInAt: serverTimestamp() }, { merge: true });
          }
        }
        tx.update(room, changes);
      });
      picks = [];
      renderBoard();
    } finally {
      boardBusy = false;
    }
  }

  // Clears the live session only. The player and every match record stay, and a bound member is released.
  async function deletePlayers(ids) {
    if (boardBusy) return;
    const session = current.session?.id;
    if (!session) throw new Error('目前沒有進行中的場次，請開團後再刪除本場的球員。');
    const names = ids.map(id => current.players[id]);
    const paid = ids.filter(id => checkinDetails.get(id)?.paymentAmount || checkinDetails.get(id)?.paymentMethod)
      .map(id => current.players[id]);
    if (!confirm('要從本場刪除 ' + ids.length + ' 位球員嗎？\n' + names.join('、')
        + '\n\n本場的報到、繳費與備註會一起刪除，無法復原。已綁定的團員會解除綁定。對戰紀錄會保留，下一場開團時球員會回到未報到。'
        + (paid.length ? '\n\n⚠️ 已登記繳費：' + paid.join('、') : ''))) return;
    boardBusy = true;
    try {
      await queueInitializing;
      await queueWrite;
      await runTransaction(store, async tx => {
        const data = (await tx.get(room)).data();
        if (data.session?.id !== session) throw new Error('場次已變更，請重新選取。');
        const courts = roomCourts(data);
        const queued = new Set(allQueueIds(data).flatMap(key => data.queueDrafts?.[key] || []));
        if (ids.some(id => !Object.hasOwn(data.players, id) || removedFromSession(data, id) || playing(courts, id) || queued.has(id))) {
          throw new Error('球員狀態已變更，請重新選取。');
        }
        // Offline, syncDraft releases the bindings when the local board reaches the cloud.
        const bindings = localBoard ? [] : await Promise.all(ids.map(id => tx.get(doc(room, 'slots', id))));
        const playerDetails = { ...data.playerDetails };
        const stats = { ...data.stats };
        for (const id of ids) {
          const { scheduleJoinedAt, ...details } = playerDetails[id] || {};
          playerDetails[id] = { ...details, attendance: 'removed' };
          delete stats[id];
          tx.delete(doc(room, 'memberDetails', id));
          tx.delete(doc(room, 'hostNotes', id));
        }
        for (const binding of bindings) {
          if (!binding.exists()) continue;
          tx.delete(binding.ref);
          tx.delete(doc(room, 'claims', binding.data().uid));
        }
        tx.update(room, { playerDetails, stats,
          partners: Object.fromEntries(Object.entries(data.partners || {})
            .filter(([id, partner]) => !ids.includes(id) && !ids.includes(partner))) });
      });
      picks = picks.filter(seat => !ids.includes(seat.id));
      renderBoard();
      toast('已從本場刪除 ' + ids.length + ' 位球員。');
    } finally {
      boardBusy = false;
    }
  }

  async function updatePair(ids, unbind) {
    if (boardBusy) return;
    boardBusy = true;
    try {
      await runTransaction(store, async tx => {
        const data = (await tx.get(room)).data();
        const [first, second] = ids;
        const courts = roomCourts(data);
        if (ids.some(id => !Object.hasOwn(data.players, id) || attendanceOf(data, id) !== 'ready' || playing(courts, id))) {
          throw new Error('請選擇兩位仍在備戰區的球員。');
        }
        const partners = { ...data.partners };
        if (unbind) {
          if (partnerOf(data, first) !== second || partnerOf(data, second) !== first) {
            throw new Error('這兩位球員的搭檔綁定已變更。');
          }
          delete partners[first];
          delete partners[second];
        } else {
          if (ids.some(id => partnerOf(data, id))) throw new Error('請選擇兩位尚未綁定搭檔的球員。');
          partners[first] = second;
          partners[second] = first;
        }
        tx.update(room, { partners });
      });
      picks = [];
      renderBoard();
    } finally {
      boardBusy = false;
    }
  }

  function renderRoster() {
    if (!current) return;
    const courts = roomCourts(current);
    const assigned = new Set(Object.entries(courts).flatMap(([id, court]) =>
      [...(court.match?.teams || []), ...(drafts[id] || [])]));
    for (const queue of allQueueIds(current)) {
      for (const id of drafts[queue] || []) assigned.add(id);
    }
    const sorted = Object.entries(current.players).filter(([id]) => !assigned.has(id))
      .sort(([, a], [, b]) => a.localeCompare(b, 'zh-Hant'));
    const picked = picks.map(seat => seat.id);
    const pickedGroup = picked.length && picks.every(seat => !seat.court && !assigned.has(seat.id)
      && attendanceOf(current, seat.id) === attendanceOf(current, picked[0]))
      ? attendanceOf(current, picked[0]) : null;
    const readyPair = pickedGroup === 'ready' && picked.length === 2 ? picked : [];
    roster.replaceChildren(...Object.entries(attendance).map(([group, label]) => {
      const players = sorted.filter(([id]) => attendanceOf(current, id) === group);
      const grid = element('div');
      grid.className = 'player-grid';
      const tiles = new Map();
      const tileIds = new Set(players.map(([id]) => id));
      for (const [id, name] of players) {
        const state = playerState(id);
        const seat = { id };
        const card = button(name, () => choosePlayer(seat), true);
        card.className = 'player-card';
        markSeat(card, seat);
        applyPlayerFace(card, id, state.label);

        tiles.set(id, playerTile(card, playerEdit(id)));
      }
      for (const [id, tile] of tiles) {
        if (!tiles.has(id)) continue;
        tiles.delete(id);
        const partner = group === 'ready' ? partnerOf(current, id) : null;
        if (partner && tiles.has(partner)) {
          const pair = element('div', '', tile, tiles.get(partner));
          pair.className = 'partner-pair';
          tiles.delete(partner);
          grid.append(pair);
        } else {
          grid.append(tile);
        }
      }
      const heading = element('div', '', element('h3', label + ' · ' + players.length));
      heading.className = 'player-group-heading';
      if (group === 'ready') {
        const bind = button('綁定', () => updatePair(readyPair, false), true);
        const unbind = button('解除綁定', () => updatePair(readyPair, true), true);
        bind.disabled = readyPair.length !== 2 || readyPair.some(id => partnerOf(current, id));
        unbind.disabled = readyPair.length !== 2 || partnerOf(current, readyPair[0]) !== readyPair[1]
          || partnerOf(current, readyPair[1]) !== readyPair[0];
        const actions = element('div', '', bind, unbind);
        actions.className = 'partner-actions';
        heading.append(actions);
      } else if (pickedGroup === 'ready') {
        const down = iconButton('↓', '移到' + label, () => moveAttendance(picked, 'ready', group));
        down.classList.add('attendance-down');
        heading.append(down);
      } else if (pickedGroup && pickedGroup !== 'ready' && group === pickedGroup) {
        heading.append(iconButton('↑', '移到備戰區', () => moveAttendance(picked, group, 'ready')));
      }
      const chosen = picks.filter(seat => !seat.court && tileIds.has(seat.id)).map(seat => seat.id);
      if (chosen.length) {
        const remove = button('刪除 ' + chosen.length, () => deletePlayers(chosen), true);
        remove.className = 'delete-players';
        remove.setAttribute('aria-label', '刪除' + label + '已選的 ' + chosen.length + ' 位球員');
        heading.append(remove);
      }
      const block = element('div', '', heading, grid);
      block.className = 'player-group';
      block.dataset.group = group;
      return block;
    }));
  }

  let pendingTap;
  function cancelQueueTap() {
    clearTimeout(pendingTap?.timer);
    pendingTap = null;
  }
  subscriptions.add(cancelQueueTap);

  function queueSelection() {
    return JSON.stringify(picks.map(seat => [seatKey(seat), seat.id, seat.match]));
  }

  function tapQueueSlot(id, index) {
    const selection = queueSelection();
    const repeat = pendingTap && pendingTap.id === id && pendingTap.index === index
      && pendingTap.selection === selection;
    cancelQueueTap();
    if (!picks[0]?.match || repeat) return assign(id, index, true, Boolean(repeat));
    const timer = setTimeout(() => {
      pendingTap = null;
      if (boardBusy || board.hidden || selection !== queueSelection()) return;
      assign(id, index, true).catch(toastError);
    }, 350);
    pendingTap = { id, index, selection, timer };
  }

  function bindQueueSlot(target, id, index) {
    target.style.touchAction = 'manipulation';
    let press;
    target.onpointerdown = event => {
      if (!event.isPrimary || event.button !== 0 || !picks[0]?.match) return;
      press = { pointer: event.pointerId, selection: queueSelection() };
      // Stop the single-tap prompt as soon as the second finger press begins.
      if (pendingTap?.id === id && pendingTap.index === index && pendingTap.selection === press.selection) {
        clearTimeout(pendingTap.timer);
      } else cancelQueueTap();
    };
    target.onpointercancel = target.onpointerleave = event => {
      if (press?.pointer !== event.pointerId) return;
      press = null;
      cancelQueueTap();
    };
    target.onpointerup = event => {
      if (press?.pointer !== event.pointerId) return;
      const { selection } = press;
      press = null;
      if (selection !== queueSelection() || boardBusy) return cancelQueueTap();
      tapQueueSlot(id, index)?.catch(toastError);
    };
    target.onclick = event => {
      // Pointer taps were handled on release. Keep native keyboard activation.
      if (event.detail || event.pointerType) return;
      cancelQueueTap();
      perform(target, () => assign(id, index, true));
    };
  }

  function chooseQueuePlacement(seat, id, index, partner, directPlaceholder) {
    const live = seat.match ? seat : Object.entries(roomCourts(current)).map(([court, value]) => ({
      court, match: value.match?.matchId, id: seat.id, index: value.match?.teams.indexOf(seat.id) ?? -1,
    })).find(item => item.index >= 0);
    if (!live) throw new Error('場上位置已變更，請重新選擇球員。');
    planQueuePlacement(drafts, allQueueIds(current), roomCourts(current)[live.court]?.match?.teams,
      live.index, id, index, seat.id, partner, false);
    const actions = element('div',
      '', button('移動過去', () => complete(true)),
      button('放個替身', () => complete(false), true),
      button('取消', () => queueChoice.close(), true));

    async function complete(move) {
      if (boardBusy) return;
      boardBusy = true;
      for (const control of actions.children) control.disabled = true;
      try {
        await queueInitializing;
        await queueWrite;
        await changeActiveSeats(room, [], { player: seat.id, partner },
          { seat: live, target: id, index, move });
        picks = [];
        renderBoard();
      } finally {
        if (queueChoice.open) queueChoice.close();
        for (const control of actions.children) control.disabled = false;
        boardBusy = false;
      }
    }

    if (!seat.match || directPlaceholder) return complete(false);
    const names = [seat.id, partner].filter(Boolean).map(key => current.players[key]).join('、');
    queueChoice.replaceChildren(element('h2', '安排 ' + names),
      element('p', '移動過去會清空原本的場上席位。放個替身會保留場上席位，預排須等球員離場。'),
      actions);
    queueChoice.showModal();
  }

  async function assign(courtId, index, queued, directPlaceholder = false) {
    if (boardBusy) return;
    const seat = picks[0];
    const player = seat?.id;
    const partner = player ? partnerOf(current, player) : null;
    if (!player || (picks.length !== 1 && (picks.length !== 2 || picks[1].id !== partner))) {
      throw new Error('請先選一位球員或一組搭檔，再點空位。');
    }
    const state = playerState(player);
    if (state.unavailable && !(state.onCourt && queued)) {
      throw new Error('這位球員目前無法排入這個位置。');
    }
    if (queued && state.onCourt) {
      return chooseQueuePlacement(seat, courtId, index, partner, directPlaceholder);
    }

    if (queued && !allQueueIds(current).includes(courtId)) throw new Error('預排場地已移除。');
    const court = queued ? null : roomCourts(current)[courtId];
    if (!queued && !court) throw new Error('場地已移除。');
    const lineup = [...(court?.match?.teams || drafts[courtId] || [null, null, null, null])];
    const assigned = [player];
    if (partner) {
      if (playerState(partner).unavailable) throw new Error('搭檔目前無法上場，請確認兩位球員都可排點。');
      if (lineup[index] || lineup[index ^ 1]) throw new Error('所選隊伍需要兩個空位，才能一起排入搭檔。');
      lineup[index ^ 1] = partner;
      assigned.push(partner);
    }
    const previous = lineup.indexOf(player);
    if (previous >= 0) lineup[previous] = null;
    lineup[index] = player;

    boardBusy = true;
    try {
      if (queued) {
        for (const id of assigned) removeDraftPlayer(id);
        setDraft(courtId, lineup);
      } else {
        const slots = court.match ? (partner ? [index, index ^ 1] : [index]) : [0, 1, 2, 3];
        const edits = slots.filter(slot => lineup[slot]).map(slot => ({
          seat: { court: courtId, index: slot, match: court.match?.matchId },
          player: lineup[slot],
        }));
        const announcements = await changeActiveSeats(room, edits, { player, partner });
        for (const id of assigned) removeDraftPlayer(id);
        setDraft(courtId, [null, null, null, null]);
        for (const item of announcements) broadcast(item.label, item.names);
      }
      picks = [];
      renderBoard();
    } finally {
      boardBusy = false;
    }
  }

  async function startLineup(id, lineup) {
    if (boardBusy) return;
    boardBusy = true;
    try {
      await queueInitializing;
      await queueWrite;
      const result = await publish(room, id, lineup);
      renderBoard();
      if (result.broadcast) broadcast(result.label, result.names);
    } finally {
      boardBusy = false;
    }
  }

  function courtDivider() {
    const divider = element('div');
    divider.className = 'court-divider';
    divider.setAttribute('aria-hidden', 'true');
    return divider;
  }

  function editCourt(id) {
    const actual = roomCourts(current)[id];
    const name = element('input');
    name.required = true;
    name.maxLength = 24;
    name.value = actual.label;
    const fields = [field('場地編號', name)];
    courtDialog.replaceChildren(dialogHeading('場地設定', courtDialog),
      form('儲存', fields, async () => {
        const label = name.value.trim();
        if (!label) throw new Error('請輸入名稱。');
        await runTransaction(store, async tx => {
          const data = (await tx.get(room)).data();
          const courts = roomCourts(data);
          const latest = courts[id];
          if (!latest) throw new Error('場地已移除。');
          if (Object.entries(courts).some(([key, value]) => key !== id && value.label === label)) {
            throw new Error('場地編號已存在。');
          }
          const alerts = latest.match && latest.label !== label
            ? await Promise.all(latest.match.recipients.filter(Boolean).map(uid => tx.get(doc(room, 'alerts', uid))))
            : [];
          saveCourts(tx, room, { ...courts, [id]: { ...latest, label } });
          for (const alert of alerts) {
            if (alert.data()?.matchId === latest.match.matchId) tx.update(alert.ref, { court: label });
          }
        });
        courtDialog.close();
      }));
    courtDialog.showModal();
  }

  async function removeCourtCard(id, queued) {
    if (boardBusy) return;
    boardBusy = true;
    try {
      await queueInitializing;
      await queueWrite;
      await runTransaction(store, async tx => {
        const data = (await tx.get(room)).data();
        if (queued) {
          const ids = roomQueueIds(data);
          if (!ids.includes(id)) throw new Error('預排場地已移除。');
          if (hasDraft(id) || data.queueDrafts?.[id]?.some(Boolean)) throw new Error('請先清空這組預排。');
          tx.update(room, queueSettings(data, ids.filter(queue => queue !== id)));
          return;
        }
        const courts = roomCourts(data);
        if (!courts[id]) throw new Error('場地已移除。');
        if (Object.keys(courts).length <= 1) throw new Error('至少需要保留一面場地。');
        if (courts[id].match || hasDraft(id)) throw new Error('請先結束或清空這面場地。');
        const remaining = orderedCourts(courts).filter(([key]) => key !== id);
        const next = Object.fromEntries(remaining.map(([key, court], order) => [key, { ...court, order }]));
        saveCourts(tx, room, next);
      });
      delete drafts[id];
      localStorage.setItem(draftKey, JSON.stringify(drafts));
    } finally {
      boardBusy = false;
    }
  }

  async function reorderCourt(source, target) {
    if (source === target || boardBusy) return;
    boardBusy = true;
    try {
      await queueInitializing;
      await queueWrite;
      await runTransaction(store, async tx => {
        const data = (await tx.get(room)).data();
        const courts = roomCourts(data);
        const ids = orderedCourts(courts).map(([id]) => id);
        const from = ids.indexOf(source);
        const to = ids.indexOf(target);
        if (from < 0 || to < 0) throw new Error('場地已更新，請重新排序。');
        ids.splice(from, 1);
        ids.splice(to, 0, source);
        saveCourts(tx, room, Object.fromEntries(ids.map((id, order) => [id, { ...courts[id], order }])));
      });
    } finally {
      boardBusy = false;
    }
  }

  function courtDragHandle(id, card, label) {
    const handle = element('button', '⠿');
    handle.type = 'button';
    handle.className = 'court-drag-handle';
    handle.title = '拖曳調整場地順序';
    handle.setAttribute('aria-label', '調整 ' + label + ' 的順序');
    let pointer, target, scrollFrame, pointerX, pointerY;
    function clearTarget() {
      target?.classList.remove('court-drop-target');
      target = null;
    }
    function updateTarget() {
      const hit = document.elementFromPoint(pointerX, pointerY)?.closest('.court-card[data-court]');
      if (hit === target) return;
      clearTarget();
      if (!hit || hit === card || hit.dataset.queued !== 'false' || !courtsPanel.contains(hit)) return;
      target = hit;
      target.classList.add('court-drop-target');
    }
    function scrollWhileDragging() {
      if (pointer === undefined) return;
      const margin = 60;
      const velocity = pointerY < margin ? -10 : pointerY > window.innerHeight - margin ? 10 : 0;
      if (velocity) {
        window.scrollBy(0, velocity);
        updateTarget();
      }
      scrollFrame = requestAnimationFrame(scrollWhileDragging);
    }
    handle.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0 || boardBusy) return;
      pointer = event.pointerId;
      pointerX = event.clientX;
      pointerY = event.clientY;
      handle.setPointerCapture(pointer);
      card.classList.add('court-dragging');
      scrollFrame = requestAnimationFrame(scrollWhileDragging);
      event.preventDefault();
    });
    handle.addEventListener('pointermove', event => {
      if (pointer !== event.pointerId) return;
      pointerX = event.clientX;
      pointerY = event.clientY;
      updateTarget();
    });
    function end(event, save) {
      if (pointer !== event.pointerId) return;
      const selected = target?.dataset.court;
      pointer = undefined;
      cancelAnimationFrame(scrollFrame);
      card.classList.remove('court-dragging');
      clearTarget();
      if (save && selected) perform(handle, () => reorderCourt(id, selected));
    }
    handle.addEventListener('pointerup', event => end(event, true));
    handle.addEventListener('pointercancel', event => end(event, false));
    handle.addEventListener('lostpointercapture', event => end(event, false));
    handle.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const next = ['ArrowRight', 'ArrowDown'].includes(event.key) ? card.nextElementSibling : card.previousElementSibling;
      if (next?.dataset.queued === 'false') perform(handle, () => reorderCourt(id, next.dataset.court));
    });
    return handle;
  }

  function courtActions(...actions) {
    const row = element('div', '', ...actions);
    row.className = 'court-actions';
    return row;
  }

  function activeKey(court) {
    return JSON.stringify([court.label, court.match.matchId, court.match.teams,
      court.match.recipients, court.match.notified, court.match.teams.map(id => current.players[id])]);
  }

  function emptySeat(courtId, index, queued) {
    const target = button('', () => assign(courtId, index, queued), true);
    target.className = 'lineup-slot empty-slot';
    target.setAttribute('aria-label', (index < 2 ? 'A 隊 ' : 'B 隊 ') + (index % 2 + 1) + ' 空位');
    return target;
  }

  function renderCourt(id, court, queued = false) {
    const heading = element('h3', court.label);
    const card = element('section');
    card.dataset.court = id;
    card.dataset.queued = String(queued);
    const automatic = id === autoQueueId;
    const remove = iconButton('×', '移除 ' + court.label, () => removeCourtCard(id, queued));
    remove.className = 'court-remove';
    const header = element('div');
    if (!queued) header.append(courtDragHandle(id, card, court.label));
    header.append(heading);
    if (!automatic) header.append(remove);
    header.className = 'court-card-heading';
    card.append(header);
    const gear = queued ? null : iconButton('⚙️', '場地設定', () => editCourt(id));
    card.className = 'court-card ' + (queued ? 'queued-court' : 'live-court');
    if (automatic) { card.classList.add('auto-queue-court'); card.dataset.queued = 'automatic'; }
    if (court.match) {
      const match = court.match;
      const cached = activeCards.get(id);
      const cardKey = activeKey(court);
      if (cached?.key === cardKey) {
        cached.refresh();
        return cached.card;
      }
      const stops = [];
      const refreshers = [];
      const clock = element('time');
      clock.className = 'match-clock';
      let clockInterval;
      function stopTicking() {
        clearInterval(clockInterval);
        clockInterval = undefined;
      }
      function refreshClock() {
        const latest = roomCourts(current)[id]?.match;
        if (!latest || latest.matchId !== match.matchId) return;
        const elapsed = elapsedSeconds(latest.startedAt);
        const overtime = elapsed >= matchTimeLimit;
        clock.hidden = !latest.startedAt;
        clock.textContent = overtime ? '已超時' : durationText(elapsed);
        clock.classList.toggle('is-overtime', overtime);
        clock.setAttribute('aria-label', overtime ? '對戰已超時' : '對戰計時 ' + clock.textContent);
        if (!latest.startedAt || overtime) stopTicking();
        else if (clockInterval === undefined) clockInterval = setInterval(refreshClock, 1000);
      }
      refreshers.push(refreshClock);
      const stopClock = () => {
        stopTicking();
        subscriptions.delete(stopClock);
      };
      subscriptions.add(stopClock);
      stops.push(stopClock);
      card.append(clock);
      const players = element('div');
      players.className = 'lineup team-lines';
      match.teams.forEach((player, index) => {
        if (index === 2) players.append(courtDivider());
        if (!player) {
          const empty = emptySeat(id, index, false);
          function refreshEmpty() {
            empty.dataset.ready = String(picks.length === 1 && !playerState(picks[0].id).unavailable);
          }
          refreshers.push(refreshEmpty);
          players.append(empty);
          return;
        }
        const uid = match.recipients[index];
        let seen = false;
        const seat = { id: player, court: id, index, match: match.matchId };
        const tile = button('', () => choosePlayer(seat), true);
        longPress(tile, seat);
        tile.className = 'player-card lineup-slot';
        const position = index < 2 ? 'A 隊' : 'B 隊';
        function refresh() {
          const label = match.notified === false ? '尚未通知' : uid ? (seen ? '已收到' : '等待確認') : '未綁定';
          const queuedLabel = playerState(player).nextLabel;
          tile.classList.toggle('queued-placeholder', Boolean(queuedLabel));
          markSeat(tile, seat);
          applyPlayerFace(tile, player, [position, label, queuedLabel].filter(Boolean).join(' · '),
            uid ? (seen ? '✓' : '•') : '');
        }
        refreshers.push(refresh);
        players.append(playerTile(tile, playerEdit(player), removeSeatButton(seat)));
        if (uid) stops.push(listen(doc(room, 'alerts', uid), alert => {
          seen = Boolean(alert.data()?.seen);
          refresh();
        }));
      });
      const refresh = () => refreshers.forEach(update => update());
      activeCards.set(id, { key: cardKey, card, stops, refresh });
      refresh();
      card.append(players, courtActions(
        iconButton('🛎️', '通知', () => notifyCourt(room, id, match.matchId)),
        iconButton('📢', '廣播', () => {
          requireFullCourt(match.teams, '廣播');
          broadcast(court.label, match.teams.map(id => current.players[id]));
        }),
        gear,
        button('結束', () => finish(room, id, match), true),
      ));
      return card;
    }
    const lineup = drafts[id] || [null, null, null, null];
    const grid = element('div');
    grid.className = 'lineup team-lines';
    for (const [index, position] of ['A 隊 1', 'A 隊 2', 'B 隊 1', 'B 隊 2'].entries()) {
      if (index === 2) grid.append(courtDivider());
      const player = lineup[index];
      const seat = { id: player, court: id, index };
      const target = button(position, () => player ? choosePlayer(seat) : assign(id, index, queued), true);
      target.className = 'lineup-slot';
      const selected = picks.length === 1 ? playerState(picks[0].id) : null;
      target.dataset.ready = String(!player &&
        Boolean(selected && (!selected.unavailable || queued && selected.onCourt)));
      if (player) {
        const state = playerState(player);
        const placeholder = queued && state.onCourt;
        if (placeholder) target.classList.add('queued-placeholder');
        applyPlayerFace(target, player, position + ' · ' + state.label + (placeholder ? ' · 替身，尚不能上場' : ''),
          placeholder ? '◌' : '');
        markSeat(target, seat);
        longPress(target, seat);
        grid.append(playerTile(target, playerEdit(player), removeSeatButton(seat)));
      } else {
        if (queued && picks[0]?.match) bindQueueSlot(target, id, index);
        target.classList.add('empty-slot');
        target.textContent = '';
        target.setAttribute('aria-label', position + ' 空位');
        grid.append(target);
      }
    }
    card.append(grid);
    if (queued) {
      const start = button('上場', () => startLineup(id, lineup), true);
      const choose = button('選人', () => selectRecommendedLineup(id), true);
      card.append(courtActions(choose, start));
    } else {
      const ring = iconButton('🛎️', '通知', () => requireFullCourt(null, '通知'));
      const speaker = iconButton('📢', '廣播', () => requireFullCourt(null, '廣播'));
      const idleEnd = button('結束', () => { throw new Error('此場地尚無球員，沒有可結束的場次。'); }, true);
      card.append(courtActions(ring, speaker, gear, idleEnd));
    }
    return card;
  }

  const checkinDetails = new Map();
  const checkinNotes = new Map();
  const checkinRows = new Map();
  let stopCheckin;
  let checkinLoaded = false;
  let notesLoaded = false;
  function exportCheckin(format) {
    if (!current || !checkinLoaded || !notesLoaded) throw new Error('報到資料載入中，請稍後再試。');
    const rows = [checkinHeaders, ...orderedCheckin(current).map(id => {
      const details = checkinDetails.get(id);
      return [current.players[id], details?.paymentMethod || '', details?.paymentAmount ?? '',
        details?.checkedInAt ? historyDate.format(details.checkedInAt.toDate()) : '',
        attendanceOf(current, id) === 'absent' ? '未報到' : '已報到', checkinNotes.get(id) || ''];
    })];
    downloadCheckin(format, roomName(room.id, current), rows, current.session?.startsAt.toDate());
    exportDialog.close();
  }

  async function savePayment(id, fields) {
    const session = current.session?.id;
    await runTransaction(store, async tx => {
      const data = (await tx.get(room)).data();
      if (!session || data.session?.id !== session) throw new Error('場次已變更，請重新登記繳費。');
      tx.set(doc(room, 'memberDetails', id), fields, { merge: true });
    });
  }

  async function saveNote(id, note) {
    const session = current.session?.id;
    await runTransaction(store, async tx => {
      const data = (await tx.get(room)).data();
      if (!session || data.session?.id !== session) throw new Error('場次已變更，請重新填寫備註。');
      if (!Object.hasOwn(data.players, id) || removedFromSession(data, id)) throw new Error('球員名單已更新，請重新確認。');
      const target = doc(room, 'hostNotes', id);
      if (note) tx.set(target, { note });
      else tx.delete(target);
    });
  }

  async function reorderCheckin(source, target, after) {
    if (source === target) return;
    await runTransaction(store, async tx => {
      const data = (await tx.get(room)).data();
      const order = orderedCheckin(data);
      if (!order.includes(source) || !order.includes(target)) throw new Error('球員名單已更新，請重新排列。');
      order.splice(order.indexOf(source), 1);
      order.splice(order.indexOf(target) + (after ? 1 : 0), 0, source);
      tx.update(room, { checkinOrder: order });
    });
  }

  function dragCheckin(handle, row, id) {
    let pointer, target, after, scrollFrame, pointerX, pointerY;
    function clearTarget() {
      target?.classList.remove('checkin-drop-before', 'checkin-drop-after');
      target = null;
    }
    handle.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0) return;
      pointer = event.pointerId;
      handle.setPointerCapture(pointer);
      row.classList.add('checkin-dragging');
      pointerX = event.clientX;
      pointerY = event.clientY;
      scrollFrame = requestAnimationFrame(scrollWhileDragging);
      event.preventDefault();
    });
    function updateTarget() {
      clearTarget();
      const hit = document.elementFromPoint(pointerX, pointerY)?.closest('tr[data-player]');
      if (!hit || hit === row || !attendancePanel.contains(hit)) return;
      target = hit;
      const bounds = hit.getBoundingClientRect();
      after = pointerY > bounds.top + bounds.height / 2;
      target.classList.add(after ? 'checkin-drop-after' : 'checkin-drop-before');
    }
    function scrollWhileDragging() {
      if (pointer === undefined) return;
      const margin = 60;
      const velocity = pointerY < margin ? -10 : pointerY > window.innerHeight - margin ? 10 : 0;
      if (velocity) {
        window.scrollBy(0, velocity);
        updateTarget();
      }
      scrollFrame = requestAnimationFrame(scrollWhileDragging);
    }
    handle.addEventListener('pointermove', event => {
      if (pointer !== event.pointerId) return;
      pointerX = event.clientX;
      pointerY = event.clientY;
      updateTarget();
    });
    function end(event, save) {
      if (pointer !== event.pointerId) return;
      const targetId = target?.dataset.player;
      pointer = undefined;
      cancelAnimationFrame(scrollFrame);
      row.classList.remove('checkin-dragging');
      clearTarget();
      if (save && targetId) perform(handle, () => reorderCheckin(id, targetId, after));
    }
    handle.addEventListener('pointerup', event => end(event, true));
    handle.addEventListener('pointercancel', event => end(event, false));
    handle.addEventListener('lostpointercapture', event => end(event, false));
    handle.addEventListener('keydown', event => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      event.preventDefault();
      const down = event.key === 'ArrowDown';
      const targetId = (down ? row.nextElementSibling : row.previousElementSibling)?.dataset.player;
      if (targetId) perform(handle, () => reorderCheckin(id, targetId, down));
    });
  }

  function showHostTab(showCheckin) {
    cancelQueueTap();
    rememberTab(showCheckin ? 'checkin' : 'board');
    board.hidden = showCheckin;
    attendancePanel.hidden = !showCheckin;
    boardTab.setAttribute('aria-pressed', String(!showCheckin));
    checkinTab.setAttribute('aria-pressed', String(showCheckin));
    if (!stopCheckin) {
      stopCheckin = listen(collection(room, 'memberDetails'), snapshot => {
        checkinDetails.clear();
        for (const entry of snapshot.docs) checkinDetails.set(entry.id, entry.data());
        checkinLoaded = true;
        if (!snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites) {
          rememberPart('payments',docsByPath(snapshot));
        }
        renderCheckin();
      },toastError,{includeMetadataChanges:true});
      listen(collection(room, 'hostNotes'), snapshot => {
        checkinNotes.clear();
        for (const entry of snapshot.docs) checkinNotes.set(entry.id, entry.data().note);
        notesLoaded = true;
        if (!snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites) {
          rememberPart('notes',docsByPath(snapshot));
        }
        renderCheckin();
      },toastError,{includeMetadataChanges:true});
      renderCheckin();
    }
    if (showCheckin) renderCheckin();
    else drawConnector();
  }

  showHostTab(params.get('tab') === 'checkin');

  function renderCheckin() {
    if (!current || attendancePanel.hidden) return;
    const ordered = orderedCheckin(current).map(id => [id, current.players[id]]);
    if (!attendancePanel.querySelector('table')) {
      const headings = ['排序', ...checkinHeaders].map(label => {
        const heading = element('th', label);
        heading.scope = 'col';
        return heading;
      });
      attendancePanel.append(element('table', '', element('thead', '', element('tr', '', ...headings)), element('tbody')));
    }
    attendancePanel.querySelector('table').hidden = !current.session;
    const body = attendancePanel.querySelector('tbody');
    for (const [index, [id, name]] of ordered.entries()) {
      if (!checkinRows.has(id)) {
        const label = element('th');
        label.scope = 'row';
        const amount = element('input');
        amount.type = 'number';
        amount.min = '0';
        amount.step = '1';
        amount.onkeydown = event => {
          if (event.key === 'Enter') amount.blur();
        };
        const checked = element('input');
        checked.type = 'checkbox';
        const method = paymentChoices('', (control, value) => perform(control, async () => {
          try {
            await savePayment(id, { paymentMethod: value });
          } finally {
            renderCheckin();
          }
        }));
        amount.onchange = () => perform(amount, async () => {
          const value = amount.value === '' ? null : Number(amount.value);
          try {
            if (value !== null && (!Number.isSafeInteger(value) || value < 0)) {
              throw new Error('請輸入非負整數的付款金額。');
            }
            await savePayment(id, { paymentAmount: value });
          } finally {
            renderCheckin();
          }
        });
        checked.onchange = () => perform(checked, async () => {
          try {
            const from = attendanceOf(current, id);
            if (checked.checked !== (from !== 'absent')) {
              await moveAttendance([id], from, checked.checked ? 'ready' : 'absent');
            }
          } finally {
            renderCheckin();
          }
        });
        const note = noteInput(name, async value => {
          try {
            await saveNote(id, value);
          } finally {
            renderCheckin();
          }
        });
        const checkedInTime = element('td');
        checkedInTime.className = 'checkin-time';
        const handle = element('button', '☰');
        handle.type = 'button';
        handle.className = 'checkin-drag-handle';
        handle.title = '拖曳排序，亦可使用上下方向鍵';
        const row = element('tr', '', element('td', '', handle), label, element('td', '', method.group), element('td', '', amount), checkedInTime, element('td', '', checked), element('td', '', note));
        row.dataset.player = id;
        dragCheckin(handle, row, id);
        checkinRows.set(id, { row, label, method, amount, checkedInTime, checked, note, handle });
      }
      const { row, label, method, amount, checkedInTime, checked, note, handle } = checkinRows.get(id);
      label.textContent = name;
      handle.setAttribute('aria-label', '調整 ' + name + ' 的排序');
      for (const option of method.options) {
        option.input.setAttribute('aria-label', name + '付款方式 ' + option.method);
      }
      amount.setAttribute('aria-label', name + '付款金額');
      checked.setAttribute('aria-label', name + '已報到');
      note.setAttribute('aria-label', name + '備註');
      const details = checkinDetails.get(id);
      method.setValue(details?.paymentMethod);
      if (document.activeElement !== amount) amount.value = details?.paymentAmount ?? '';
      if (document.activeElement !== note) note.value = checkinNotes.get(id) ?? '';
      checked.checked = attendanceOf(current, id) !== 'absent';
      checkedInTime.textContent = details?.checkedInAt ? historyDate.format(details.checkedInAt.toDate()) : '—';
      if (body.children[index] !== row) body.insertBefore(row, body.children[index] || null);
    }
    for (const [id, entry] of checkinRows) {
      if (!Object.hasOwn(current.players, id) || removedFromSession(current, id)) {
        entry.row.remove();
        checkinRows.delete(id);
      }
    }
  }

  function renderBoard() {
    const courts = roomCourts(current);
    for (const [id, cached] of activeCards) {
      const court = courts[id];
      if (court?.match && activeKey(court) === cached.key) continue;
      for (const stop of cached.stops) stop();
      activeCards.delete(id);
    }
    picks = picks.filter(seat => {
      if (seat.match) {
        const match = courts[seat.court]?.match;
        return match?.matchId === seat.match && match.teams[seat.index] === seat.id;
      }
      if (seat.court) return (Object.hasOwn(courts, seat.court) || allQueueIds(current).includes(seat.court)) && drafts[seat.court]?.[seat.index] === seat.id;
      return Object.hasOwn(current.players, seat.id) && !removedFromSession(current, seat.id);
    });
    history.select(picks.map(seat => seat.id));
    renderRoster();
    courtsPanel.replaceChildren(
      ...orderedCourts(courts).map(([id, court]) => renderCourt(id, court)),
      ...allQueueIds(current).map(id => renderCourt(id, { label: queueLabel(id), match: null }, true)),
    );
    drawConnector();
    scheduleAutoSelection();
  }
  listen(collection(room, 'slots'), snapshot => {
    if (!snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites) rememberPart('bindings',docsByPath(snapshot));
    slots = Object.fromEntries(snapshot.docs.map(entry => [entry.id, entry.data().uid]));
    renderRoster();
    drawConnector();
  });
  listen(room, snapshot => {
    const previous = current;
    current = snapshot.data();
    if (!current || (current.owner !== user.uid && !delegated)) {
      toast('找不到房間，或這個帳號無權管理。', 'error');
      content.replaceChildren();
      return;
    }
    if (observeConnection(snapshot)) backupRoom(current, room.id);
    const displayName = roomName(room.id, current);
    currentRoomName.textContent = displayName;
    currentRoomName.title = displayName;
    if (!roomRemembered || rememberedName !== current.name || rememberedJoinCode !== current.joinCode) {
      localStorage.setItem(storageKey, room.id);
      rememberRecentRoom(room.id, current.joinCode, current.name);
      roomRemembered = true;
      rememberedName = current.name;
      rememberedJoinCode = current.joinCode;
      recordRoomActivity(true);
    }
    if (previous && !snapshot.metadata.local) {
      const { lastUsedAt: previousUsed, ...previousData } = previous;
      const { lastUsedAt: currentUsed, ...currentData } = current;
      if (JSON.stringify(previousData) === JSON.stringify(currentData)) return;
    }
    if (previous && previous.session?.id !== current.session?.id) {
      picks = [];
      pendingQueue.clear();
      drafts = {};
      localStorage.removeItem(draftKey);
    }
    // Older versions can still open a room without a session, so adopt that board too.
    if (!localBoard && !preparingSessions && (!current.sessionsReady || current.open && !current.session)) {
      preparingSessions = true;
      prepareSessions(room).catch(toastError).finally(() => { preparingSessions = false; });
    }
    sessionButton.textContent = current.session ? '📅 ' + sessionLabel(current.session.startsAt.toMillis()) : '📅 場次';
    boardNotice.hidden = checkinNotice.hidden = Boolean(current.session) || !current.sessionsReady;
    history.show(current.session?.id ?? null);
    sessions.refresh();
    if (!localBoard && current.session && !current.historyCounts && !loadingHistoryCounts) {
      loadingHistoryCounts = true;
      initializeHistoryCounts(room).catch(toastError).finally(() => { loadingHistoryCounts = false; });
    }
    syncQueue();
    syncCounts();
    renderCheckin();
    broadcastSwitch.toggle.checked = current.autoBroadcast === true;
    notifySwitch.toggle.checked = current.autoNotify !== false;
    autoScheduleSwitch.toggle.checked = current.autoSchedule === true;
    if (!current.autoSchedule) lastAutoSelectionKey = undefined;
    openSwitch.toggle.checked = current.open === true;
    renderBoard();
  }, error => {
    if (error.code === 'permission-denied') {
      removeBackup(backupKey).catch(()=>{});
      toast('無法讀取這個房間。請確認帳號與 Firestore 規則。', 'error');
    }
    else toastError(error);
    content.replaceChildren();
  }, {includeMetadataChanges:true});
}

function memberView(room, user) {
  title.textContent = '團員頁';
  const claim = doc(room, 'claims', user.uid);
  const alert = doc(room, 'alerts', user.uid);
  const stops = [];
  let roomData, player, slots, notice, binding;
  let promptBinding = false;
  let stopAlert;
  let renderedNotice;
  const page = element('div');
  const greeting = document.querySelector('#mode');
  const currentRoomName = element('span');
  currentRoomName.className = 'header-room-name';
  currentRoomName.hidden = true;
  document.querySelector('.header-brand').append(currentRoomName);
  const bindingDialog = dismissibleDialog();
  bindingDialog.id = 'member-binding';
  bindingDialog.setAttribute('aria-label', '球員綁定');
  const bindingButton = button('進行綁定', () => {
    if (!bindingDialog.open) bindingDialog.showModal();
  }, true);
  bindingButton.classList.add('header-binding');
  bindingButton.setAttribute('aria-haspopup', 'dialog');
  bindingButton.setAttribute('aria-controls', bindingDialog.id);
  bindingButton.hidden = true;
  const memberActions = element('div', '', greeting, bindingButton);
  memberActions.className = 'member-header-actions';
  document.querySelector('header').append(memberActions);
  const noticeDialog = dismissibleDialog();
  noticeDialog.setAttribute('aria-label', '上場通知');

  const Audio = window.AudioContext || window.webkitAudioContext;
  const canVibrate = typeof navigator.vibrate === 'function';
  let audio, armed = false, shownCue;
  const soundToggle = element('input');
  soundToggle.type = 'checkbox';
  soundToggle.setAttribute('role', 'switch');
  const cue = field('聲音震動', soundToggle);
  cue.className = 'setting-switch member-sound';
  cue.hidden = true;
  memberActions.append(cue);

  function playCue() {
    if (audio?.state === 'running') {
      const now = audio.currentTime;
      for (const [index, frequency] of [660, 880].entries()) {
        const start = now + index * 0.19;
        const tone = audio.createOscillator();
        const volume = audio.createGain();
        tone.frequency.value = frequency;
        volume.gain.setValueAtTime(0, start);
        volume.gain.linearRampToValueAtTime(0.18, start + 0.02);
        volume.gain.exponentialRampToValueAtTime(0.001, start + 0.15);
        tone.connect(volume).connect(audio.destination);
        tone.start(start);
        tone.stop(start + 0.16);
      }
    }
    if (canVibrate) navigator.vibrate([180, 100, 180]);
  }

  soundToggle.onchange = () => perform(soundToggle, async () => {
    if (!soundToggle.checked) {
      armed = false;
      if (canVibrate) navigator.vibrate(0);
      return;
    }
    try {
      if (Audio) {
        audio ||= new Audio();
        await audio.resume();
      }
      armed = true;
      playCue();
    } catch (error) {
      armed = false;
      soundToggle.checked = false;
      throw error;
    }
  });

  let selectedTab = 'current';
  let historyPeriod = 'all';
  let details, memberMatches = [], memberHistoryError = false, memberHistoryLoading = false, personalKey;
  let stopDetails, stopHistory;

  function matchCard(label, teams, state, names = roomData.players) {
    const card = element('article', '', element('h3', label));
    card.className = 'member-court';
    if (state) card.append(element('small', state));
    const lineup = element('div');
    lineup.className = 'lineup';
    for (const [index, id] of teams.entries()) {
      if (index === 2) {
        const divider = element('div');
        divider.className = 'court-divider';
        divider.setAttribute('aria-hidden', 'true');
        lineup.append(divider);
      }
      const name = id ? names[id] : null;
      const tile = element('span', '', element('span', name || '–'));
      tile.className = 'member-court-seat';
      if (name) tile.title = name;
      if (id && id === player) tile.classList.add('member-own-seat');
      lineup.append(tile);
    }
    card.append(lineup);
    return card;
  }

  function matchSection(title, cards, empty, horizontal = false) {
    const section = element('section', '', element('h2', title));
    section.className = 'member-live-board';
    const grid = element('div', '', ...cards);
    grid.className = horizontal ? 'member-history-list' : 'court-grid';
    section.append(cards.length ? grid : element('p', empty));
    return section;
  }

  function memberHistoryRow(players, info, upcoming = false) {
    const sides = historySides(players, [player], upcoming);
    const summary = element('div', '', sides[0], info, sides[1]);
    summary.className = 'history-summary';
    const row = element('article', '', summary);
    row.className = 'history-row member-history-row';
    if (upcoming) row.classList.add('member-upcoming');
    return row;
  }

  function liveBoard() {
    const courts = orderedCourts(roomCourts(roomData));
    const active = courts.map(([, { label, match }]) =>
      matchCard(label, match?.teams || [null, null, null, null],
        !match?.teams.some(Boolean) ? '空場' : !match.startedAt ? '排點中' : '進行中'));
    if (!player) return [matchSection('目前上場', active, '目前沒有場地。')];
    const queue = allQueueIds(roomData).map(key => {
      const teams = roomData.queueDrafts?.[key];
      if (!teams?.includes(player)) return null;
      const players = teams.map(id => id ? { id, name: roomData.players[id] } : null);
      return memberHistoryRow(players, element('span', '', element('strong', 'V.S.')), true);
    }).filter(Boolean);
    return [matchSection('目前上場', active, '目前沒有場地。'),
      matchSection('即將上場', queue, '目前沒有你的預排場次。', true)];
  }

  function aboutMe() {
    const status = element('dl');
    status.className = 'member-status';
    const clock = details?.checkedInAt;
    const amount = details?.paymentAmount;
    for (const [label, value] of [
      ['繳費方式', details?.paymentMethod || '未登記'],
      ['金額', amount == null ? '未登記' : 'NT$ ' + new Intl.NumberFormat('zh-TW').format(amount)],
      ['報到時間', clock ? new Intl.DateTimeFormat('zh-TW', {
        timeZone: 'Asia/Taipei', dateStyle: 'short', timeStyle: 'short',
      }).format(clock.toDate()) : '未登記'],
    ]) {
      status.append(element('div', '', element('dt', label), element('dd', value)));
    }
    const dayKey = milliseconds => new Date(milliseconds + 8 * 3600 * 1000).toISOString().slice(0, 10);
    const today = dayKey(Date.now());
    const matches = memberMatches.filter(match => historyPeriod === 'all' || dayKey(match.startedAt.toMillis()) === today).map(match => {
      return memberHistoryRow(match.players, matchHistoryInfo(match, memberHistoryDate));
    });
    const history = matchSection('歷史場次', matches, memberHistoryLoading ? '載入歷史場次中…' :
      memberHistoryError ? '暫時無法載入歷史場次。' : historyPeriod === 'today' ? '今天還沒有你的對戰紀錄。' : '目前還沒有你的對戰紀錄。', true);
    const period = element('select');
    period.className = 'member-history-period';
    period.setAttribute('aria-label', '歷史場次日期篩選');
    for (const [value, label] of [['all', '全部日期'], ['today', '今天']]) {
      const option = element('option', label);
      option.value = value;
      period.append(option);
    }
    period.value = historyPeriod;
    period.onchange = () => { historyPeriod = period.value; render(); };
    history.querySelector('h2').after(period);
    if (memberHistoryError) history.append(button('重試載入', () => {
      personalKey = undefined;
      syncPersonalData();
      render();
    }, true));
    return [element('section', '', element('h2', '狀態'), status), history];
  }

  function syncPersonalData(confirmed = true) {
    const key = player || null;
    if (confirmed && key === personalKey) return;
    stopDetails?.();
    stopHistory?.();
    stopDetails = stopHistory = undefined;
    personalKey = confirmed ? key : undefined;
    details = undefined;
    memberMatches = [];
    memberHistoryError = false;
    memberHistoryLoading = Boolean(player);
    if (!player || !confirmed) return;
    // When the host releases the binding, access ends just before the claim update arrives.
    function unlessReleased(fail) {
      const handler = error => {
        if (error.code !== 'permission-denied') return fail(error);
        setTimeout(() => { if (personalKey === key) fail(error); }, 3000);
      };
      handler.expectsDenial = true;
      return handler;
    }
    stopDetails = listen(doc(room, 'memberDetails', key), snapshot => {
      if (personalKey !== key) return;
      details = snapshot.data();
      render();
    }, unlessReleased(toastError));
    stopHistory = listen(query(collection(room, 'matchHistory'),
      where('filterKeys', 'array-contains', matchFilterKey([key])),
      orderBy('startedAt', 'desc')), snapshot => {
      if (personalKey !== key) return;
      memberMatches = snapshot.docs.map(record => record.data());
      memberHistoryLoading = snapshot.metadata.fromCache && snapshot.empty;
      memberHistoryError = false;
      render();
    }, unlessReleased(error => {
      if (personalKey !== key) return;
      memberHistoryLoading = false;
      memberHistoryError = true;
      toastError(error);
      render();
    }), { includeMetadataChanges: true });
  }

  function syncNotice() {
    if (connection.paused) return;
    const match = player && roomData ? playing(roomCourts(roomData), player)?.match : null;
    const currentRecipient = match?.recipients?.[match.teams.indexOf(player)];
    if (!notice || notice.seen || match?.matchId !== notice.matchId || currentRecipient !== user.uid) {
      if (noticeDialog.open) noticeDialog.close();
      renderedNotice = undefined;
      return;
    }

    const cueId = notice.cueId || notice.matchId;
    if (document.hidden || (!noticeDialog.open && cueId === shownCue)) return;
    const signature = JSON.stringify(notice);
    if (signature !== renderedNotice) {
      const expected = notice;
      noticeDialog.replaceChildren(dialogHeading('請到 ' + expected.court, noticeDialog),
        element('p', '搭檔 · ' + expected.partner),
        element('p', '對手 · ' + (expected.opponents.join('、') || '待定')),
        button('收到', () => runTransaction(store, async tx => {
          const current = (await tx.get(alert)).data();
          if (!current || current.matchId !== expected.matchId || current.cueId !== expected.cueId) {
            throw new Error('上場安排已更新。');
          }
          tx.update(alert, { seen: true });
        })));
      renderedNotice = signature;
    }
    if (!noticeDialog.open) noticeDialog.showModal();
    if (cueId !== shownCue) {
      shownCue = cueId;
      if (armed) playCue();
    }
  }

  async function chooseBinding(id) {
    await runTransaction(store, async tx => {
      const [existing, target, latestRoom] = await Promise.all([
        tx.get(claim),
        tx.get(doc(room, 'slots', id)),
        tx.get(room),
      ]);
      const previous = existing.data()?.player;
      if (previous === id) return;
      if (target.exists()) throw new Error('這位球員已被綁定，請選擇其他姓名。');
      if (removedFromSession(latestRoom.data(), id)) throw new Error('這位球員已從本場移除，請選擇其他姓名。');
      if (previous) {
        if (playing(roomCourts(latestRoom.data()), previous)) {
          throw new Error('這位球員還在場上，請等下場後再修改綁定。');
        }
        tx.delete(doc(room, 'slots', previous));
      }
      tx.set(claim, { player: id });
      tx.set(doc(room, 'slots', id), { uid: user.uid });
    });
    promptBinding = false;
    if (bindingDialog.open) bindingDialog.close();
    render();
  }

  function render() {
    if (!roomData) return;
    if (!page.isConnected) content.replaceChildren(page, bindingDialog, noticeDialog);
    document.body.classList.add('member-live');
    const displayName = roomName(room.id, roomData);
    currentRoomName.textContent = displayName;
    currentRoomName.title = displayName;
    currentRoomName.hidden = false;
    greeting.textContent = player ? '嗨，' + roomData.players[player] : '訪客模式';
    greeting.title = greeting.textContent;
    bindingButton.hidden = !binding;
    cue.hidden = !binding || (!Audio && !canVibrate);
    bindingButton.textContent = player ? '編輯綁定' : '進行綁定';
    const heading = dialogHeading(player ? '編輯綁定' : '進行綁定', bindingDialog);
    const list = element('div');
    list.className = 'player-grid member-binding';
    if (slots && binding) {
      for (const [id, name] of Object.entries(sessionPlayers(roomData)).sort(([, a], [, b]) => a.localeCompare(b, 'zh-Hant'))) {
        const occupied = slots.has(id);
        const choice = button('', () => chooseBinding(id), occupied);
        const nameLabel = element('span', name);
        nameLabel.className = 'binding-player-name';
        choice.append(nameLabel);
        if (occupied) choice.append(element('span', '🔗'));
        choice.title = name;
        choice.setAttribute('aria-label', name + (occupied ? (id === player ? '，目前綁定' : '，已綁定') : ''));
        choice.disabled = occupied;
        list.append(choice);
      }
    }
    bindingDialog.replaceChildren(heading, list);
    if (!player) selectedTab = 'current';
    const tabs = element('nav');
    tabs.className = 'member-tabs';
    tabs.setAttribute('aria-label', '球員頁內容');
    for (const [id, label] of (player ? [['current', '當前場次'], ['about', '關於我']] : [['current', '當前場次']])) {
      const tab = navigationTab(label, id === 'about' ? '👤' : '▦', () => { rememberTab(id); selectedTab = id; render(); });
      tab.setAttribute('aria-pressed', String(selectedTab === id));
      tabs.append(tab);
    }
    const header = document.querySelector('header');
    if (header.nextElementSibling?.classList.contains('member-tabs')) header.nextElementSibling.replaceWith(tabs);
    else header.after(tabs);
    const held = roomData.session && element('p', '📅 ' + [sessionTimeLabel(roomData.session),
      roomData.session.title, roomData.session.venue, levelLabel(roomData.session)].filter(Boolean).join(' · '));
    if (held) held.className = 'member-session';
    page.replaceChildren(...(held ? [held] : []), ...(selectedTab === 'about' ? aboutMe() : liveBoard()));
    if (!connection.paused && promptBinding && slots && binding) {
      promptBinding = false;
      if (!bindingDialog.open) bindingDialog.showModal();
    }
    syncNotice();
  }

  const onVisibility = () => {
    if (roomData && !document.hidden) syncNotice();
  };
  document.addEventListener('visibilitychange', onVisibility);
  subscriptions.add(() => {
    document.removeEventListener('visibilitychange', onVisibility);
  });

  function unavailable(error) {
    if (!error || error.code === 'permission-denied') removeBackup(backupKey).catch(()=>{});
    roomData = player = slots = notice = binding = null;
    syncPersonalData();
    stopAlert?.();
    stopAlert = null;
    for (const stop of stops.splice(0)) stop();
    if (noticeDialog.open) noticeDialog.close();
    if (bindingDialog.open) bindingDialog.close();
    bindingButton.hidden = true;
    cue.hidden = true;
    greeting.textContent = '訪客模式';
    currentRoomName.hidden = true;
    document.body.classList.remove('member-live');
    document.querySelector('header + .member-tabs')?.remove();
    title.textContent = '目前無法加入';
    content.replaceChildren(element('p', '房間可能尚未開放，請核對團主分享的連結。'),
      button('重新整理', () => location.reload(), true));
    if (error?.code && error.code !== 'permission-denied') toastError(error);
  }

  listen(room, snapshot => {
    roomData = snapshot.data();
    if (!roomData?.open) return unavailable();
    if (observeConnection(snapshot)) backupRoom(roomData, room.id);
    if (stops.length) return render();
    stops.push(listen(claim, snapshot => {
      const nextPlayer = snapshot.data()?.player;
      if (!binding || nextPlayer !== player) promptBinding = !nextPlayer;
      binding = true;
      player = nextPlayer;
      if (new URL(location.href).searchParams.get('tab') === 'about') {
        if (player) selectedTab = 'about';
        else if (!snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites) rememberTab('current');
      }
      syncPersonalData(!snapshot.metadata.hasPendingWrites);
      if (!player) {
        stopAlert?.();
        stopAlert = null;
        notice = null;
      } else if (!stopAlert) {
        stopAlert = listen(alert, snapshot => {
          notice = snapshot.data();
          render();
        }, unavailable);
      }
      render();
    }, unavailable, { includeMetadataChanges: true }));
    stops.push(listen(collection(room, 'slots'), snapshot => {
      slots = new Set(snapshot.docs.map(entry => entry.id));
      render();
    }, unavailable));
    render();
  }, unavailable, {includeMetadataChanges:true});
}

function returnToEntry() {
  localStorage.removeItem(storageKey);
  location.search = '?entry=1';
}

// Auth can wait 30 seconds for a silent network before it reports the saved user. Open the saved
// board without it. A reload that follows a sync just saw the network, so it gets more time.
const hostUserKey = 'badminton.hostUser';
let authReported = false;
if (!member && roomId && !lineCallback) setTimeout(async () => {
  const uid = authReported ? backupUser?.uid : localStorage.getItem(hostUserKey);
  if (!uid || connection.observed) return;
  const key = backupScope(uid,false,roomId);
  const copy = await readBackup(key).catch(()=>null);
  if (!copy?.room?.value.raw && !copy?.pending || connection.observed || connection.paused) return;
  if (backupUser ? backupUser.uid !== uid : authReported) return;
  backupUser ||= { uid, getIdTokenResult: async () => ({ claims: {} }) };
  backupKey = key;
  connection.pause();
}, sessionStorage.getItem('yongzhi.reconnected') ? 15000 : 5000);

let completingLineLogin = false;
onAuthStateChanged(auth, async user => {
  if (signingOut) return;
  authReported = true;
  if (user && !member) localStorage.setItem(hostUserKey, user.uid);
  if (backupUser && user?.uid!==backupUser.uid) { location.reload(); return; }
  if (backupUser && connection.paused) {
    backupUser = user;
    connection.check();
    return;
  }
  clearSubscriptions();
  if (lineCallback) {
    if (completingLineLogin) return;
    if (!user) {
      try { await signInAnonymously(auth); } catch (error) { toastError(error); }
      return;
    }
    completingLineLogin = true;
    title.textContent = 'LINE 登入中…';
    try {
      const token = await exchangeLineLogin(lineSession, user);
      await signInWithCustomToken(auth, token);
      finishLineSession(lineSession.returnTo);
    } catch (error) {
      title.textContent = 'LINE 登入未完成';
      toastError(error);
      content.replaceChildren(button('返回房間', () => finishLineSession(lineSession?.returnTo)));
    }
    return;
  }
  backupUser = user;
  backupKey = user && backupScope(user.uid,member,roomId);
  if (user && !member && roomId && (await readBackup(backupKey).catch(()=>null))?.pending) {
    connection.pause();
    if (navigator.onLine) connection.check();
    return;
  }
  if (!navigator.onLine || connection.paused) {
    if (connection.paused) opening=openOffline().catch(toastError);
    else connection.disconnected();
    return;
  }
  connection.disconnected();
  if (member && !/^(?:[A-Za-z0-9]{20}|[2-9A-HJ-NP-Z]{8})$/.test(roomId || '')) {
    title.textContent = '團員連結無效';
    return;
  }
  if (!user) {
    try {
      await signInAnonymously(auth);
    } catch (error) {
      title.textContent = '無法連線';
      toastError(error);
      content.replaceChildren(button('重新整理', () => location.reload(), true));
    }
    return;
  }
  if (member) {
    try {
      let id = roomId;
      if (roomId.length === 8) {
        const alias = await getDoc(doc(store, 'joinCodes', roomId));
        if (!alias.exists()) throw new Error('找不到這個房間代碼。');
        id = alias.data().room;
      }
      memberView(doc(store, 'rooms', id), user);
    } catch (error) {
      title.textContent = '團員連結無效';
      toastError(error);
    }
  } else if (/^[A-Za-z0-9]{20}$/.test(roomId || '')) {
    const room = doc(store, 'rooms', roomId);
    try {
      if (user.isAnonymous && localStorage.getItem(localBackupKey(roomId))) {
        const code = localStorage.getItem(codeKey + '.' + roomId);
        if (code && !(await getDocFromServer(doc(room, 'hosts', user.uid))).exists()) {
          await setDoc(doc(room, 'hosts', user.uid), { uid: user.uid, code });
        }
      }
      const [grant, snapshot] = await Promise.all([getDoc(doc(room, 'hosts', user.uid)), getDoc(room)]);
      if (!snapshot.exists() || (snapshot.data().owner !== user.uid && !grant.exists())) {
        throw new Error('此裝置尚未取得團主權限，請輸入團主代碼。');
      }
      hostView(room, user, grant.exists());
    } catch (error) {
      if (error.code === 'unavailable' || !navigator.onLine) {
        connection.disconnected();
        return;
      }
      if (error.code === 'permission-denied' || !error.code) await removeBackup(backupKey).catch(()=>{});
      roomEntry(user);
      toastError(error);
    }
  } else roomEntry(user);
});
