import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {createDraft,syncDraft,rebaseDraft} from '../public/local-room.mjs';
import {createMonitor,withDeadline,isNetworkError} from '../public/offline.mjs';
const src=readFileSync(new URL('../public/app.mjs',import.meta.url),'utf8');
const section=(a,b)=>src.slice(src.indexOf(a),src.indexOf(b,src.indexOf(a)));
const flush=async()=>{for(let i=0;i<30;i++) await Promise.resolve();};
const refused=()=>Object.assign(new Error('Connection failed.'),{code:'unavailable'});

// Enough DOM for the badge and its dialog.
function page() {
  const node=()=>({dataset:{},append(){},replaceChildren(){},setAttribute(){},showModal(){},close(){},
    querySelector:()=>node(),lastElementChild:{}});
  const events={};
  const listen=(type,fn)=>{events[type]=fn;};
  const document={hidden:false,createElement:node,querySelector:node,body:node(),addEventListener:listen};
  Object.defineProperty(globalThis,'navigator',{value:{onLine:true},configurable:true});
  Object.assign(globalThis,{document,window:{addEventListener:listen}});
  return {document,events};
}
function monitor(probe,watching=()=>true) {
  const dom=page(), calls=[];
  const connection=createMonitor({toast(){},offline:()=>calls.push('local'),restored:()=>calls.push('restored'),probe,watching});
  return {...dom,connection,calls};
}

test('idle stall switches within 45 seconds, one slow answer does not',async t=>{
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  let answers=[];
  const {connection,calls}=monitor(()=>answers.shift()?.() ?? new Promise(()=>{}));
  connection.confirm();
  answers=[()=>new Promise(()=>{}),async()=>{}];
  t.mock.timers.tick(30000); await flush();
  t.mock.timers.tick(6000); await flush();
  assert.equal(connection.paused,false);
  assert.equal(answers.length,0);
  t.mock.timers.tick(24000); await flush();
  t.mock.timers.tick(6000); await flush();
  assert.equal(connection.paused,false);
  t.mock.timers.tick(6000); await flush();
  assert.equal(connection.paused,true);
  assert.deepEqual(calls,['local']);
});
test('hidden pages, member pages and the entry page never poll',async t=>{
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  let probes=0, watched=false;
  const {connection,document}=monitor(async()=>{probes++;},()=>watched);
  connection.confirm();
  t.mock.timers.tick(90000); await flush();
  assert.equal(probes,0);
  watched=true; document.hidden=true;
  t.mock.timers.tick(90000); await flush();
  assert.equal(probes,0);
  document.hidden=false;
  t.mock.timers.tick(30000); await flush();
  assert.equal(probes,1);
});

function app(connection) {
  const ctx=vm.createContext({connection,withDeadline,isNetworkError,member:false,roomId:'demo',Error,
    opening:undefined,localBoard:undefined,firebaseTransaction:null,notices:[],
    setTimeout:(...args)=>setTimeout(...args),clearTimeout:timer=>clearTimeout(timer),
    element:(_,text)=>({text,setAttribute(){},remove(){ctx.notices.splice(ctx.notices.indexOf(this),1);}}),
    document:{body:{append:node=>ctx.notices.push(node)}}});
  vm.runInContext(section('let waiting = 0','let visibleToast'),ctx);
  vm.runInContext(section('async function bounded(','async function setDoc('),ctx);
  return ctx;
}
test('a silent write frees the board after 8 seconds and sync waits for the late result',async t=>{
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  const {connection,calls}=monitor(async()=>{});
  connection.confirm();
  const ctx=app(connection);
  const local={run:async()=>'local'};
  // As in openOffline: the local board is ready only after the backup was read.
  const pause=connection.pause;
  connection.pause=()=>{pause();ctx.opening=Promise.resolve().then(()=>{ctx.localBoard=local;});};
  let commit;
  ctx.firebaseTransaction=(_,work)=>work({}).then(()=>new Promise((resolve,reject)=>{commit={resolve,reject};}));
  const outcome=assert.rejects(ctx.runTransaction({},async()=>'cloud'),/^Error: 網路沒有回應，已切換為本機排點。/);
  await flush();
  t.mock.timers.tick(999); await flush();
  assert.equal(ctx.notices.length,0);
  t.mock.timers.tick(1); await flush();
  assert.match(ctx.notices[0].text,/等待網路回應/);
  t.mock.timers.tick(6999); await flush();
  assert.equal(connection.paused,false);
  t.mock.timers.tick(1); await flush();
  await outcome;
  assert.equal(ctx.notices.length,0);
  assert.equal(connection.paused,true);
  assert.equal(await ctx.runTransaction({},async()=>'cloud'),'local');
  // The network is back, but the abandoned commit is still open.
  await connection.check(); await flush();
  assert.deepEqual(calls,['local']);
  commit.reject(refused()); await flush();
  assert.deepEqual(calls,['local','restored']);
});
test('a retry of an abandoned transaction never runs again, refused writes show no English',async t=>{
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  const {connection}=monitor(async()=>{});
  connection.confirm();
  const ctx=app(connection);
  let attempt, runs=0;
  ctx.firebaseTransaction=(_,work)=>{attempt=()=>work({});return new Promise(()=>{});};
  const slow=assert.rejects(ctx.runTransaction({},async()=>{runs++;}),/網路沒有回應/);
  await flush(); t.mock.timers.tick(8000); await flush(); await slow;
  await assert.rejects(attempt(),/切換至本機排點/);
  assert.equal(runs,0);
  const other=monitor(async()=>{}).connection;
  const quick=app(other);
  quick.firebaseTransaction=async()=>{throw refused();};
  await assert.rejects(quick.runTransaction({},async()=>{}),error=>/網路沒有回應/.test(error.message)&&!/Connection failed/.test(error.message));
  assert.equal(other.paused,true);
});

class Timestamp {
  constructor(seconds,nanoseconds){Object.assign(this,{seconds,nanoseconds});}
  toMillis(){return this.seconds*1000+this.nanoseconds/1e6;}
}
const root='rooms/demo', ref=path=>({path}), at=p=>root+'/'+p;
const game=(...ids)=>({session:'s1',players:ids.map(id=>({id,name:id}))});
const base={
  [root]:{owner:'me',session:{id:'s1',title:'舊'},historyRevision:3,historyCounts:{a:1},players:{a:'A',b:'B'},
    courts:{one:{match:{matchId:'live',teams:['a','b',null,null]}}},open:true},
  [at('memberDetails/a')]:{paymentAmount:0},[at('matchHistory/old')]:game('a'),[at('slots/a')]:{uid:'u'},
};
const make=async work=>{
  const draft=createDraft({initial:{root,base,work:base,count:0},Timestamp,persist:async()=>{},changed(){}});
  await draft.run(work);
  return draft.value;
};
function cloud(draft,db){
  const removed=Symbol('delete');
  const tx={get:async r=>({data:()=>db[r.path]}),set(r,v){db[r.path]=v;},delete(r){delete db[r.path];},
    update(r,v){for(const [k,x] of Object.entries(v)) if(x===removed) delete db[r.path][k]; else db[r.path][k]=x;}};
  return syncDraft(tx,draft,ref,Timestamp,50,removed);
}
const captured=db=>Object.fromEntries(Object.entries(structuredClone(db)).filter(([p])=>!p.includes('/slots/')));
// The other device renamed the session, added a player, took payments, and ended the live match.
function changed() {
  const db=structuredClone(base);
  Object.assign(db[root],{session:{id:'s1',title:'新'},joinCode:'ABCDEFGH',checkinOrder:['c'],historyRevision:5,
    historyCounts:{a:2,b:2,c:1},players:{a:'A',b:'B',c:'C'},courts:{one:{match:null}}});
  db[at('memberDetails/a')]={paymentAmount:999};
  db[at('memberDetails/b')]={paymentAmount:50};
  db[at('memberDetails/c')]={paymentAmount:60};
  db[at('matchHistory/live')]=game('a','b');
  db[at('matchHistory/theirs')]=game('b','c');
  return db;
}
test('a late commit is never overwritten or duplicated, it becomes a conflict',async()=>{
  const draft=await make(tx=>tx.update(ref(root),{'courts.two':{match:{matchId:'mine'}}}));
  const db=structuredClone(base);
  db[root].courts.two={match:{matchId:'late'}};
  const before=structuredClone(db);
  await assert.rejects(cloud(draft,db),{code:'conflict'});
  assert.deepEqual(db,before);
});
test('overwrite keeps the local version, the live session and records only the cloud has',async()=>{
  const draft=await make(tx=>{
    tx.update(ref(root),{open:false,historyRevision:4,historyCounts:{a:1,b:1}});
    tx.set(ref(at('matchHistory/mine')),game('a','b'));
  });
  const db=changed();
  const next=rebaseDraft(draft,captured(db));
  assert.notEqual(next.id,draft.id);
  await cloud(next,db);
  const room=db[root];
  assert.equal(room.open,false);
  assert.deepEqual(room.players,{a:'A',b:'B'});
  assert.equal(room.courts.one.match.matchId,'live');
  assert.equal('checkinOrder' in room,false);
  assert.equal(room.session.title,'新');
  assert.equal(room.joinCode,'ABCDEFGH');
  assert.equal(room.historyRevision,6);
  assert.equal(room.offlineCommit,next.id);
  // old: a, mine: a+b, theirs: b+c. The live match is running again, so its record is gone.
  assert.deepEqual({...room.historyCounts},{a:2,b:2,c:1});
  assert.ok(db[at('matchHistory/theirs')] && db[at('matchHistory/mine')]);
  assert.equal(db[at('matchHistory/live')],undefined);
  assert.equal(db[at('memberDetails/a')].paymentAmount,0);
  assert.equal(db[at('memberDetails/b')].paymentAmount,50);
  assert.equal(db[at('memberDetails/c')],undefined);
  assert.deepEqual(db[at('slots/a')],{uid:'u'});
  // A lost acknowledgement must not commit twice.
  const done=structuredClone(db);
  await cloud(next,db);
  assert.deepEqual(db,done);
});
test('overwrite stops when the cloud moved again or changed session',async()=>{
  const draft=await make(tx=>tx.update(ref(root),{open:false}));
  const db=changed();
  const next=rebaseDraft(draft,captured(db));
  for (const path of [root,at('memberDetails/a')]) {
    const newer=structuredClone(db);
    newer[path].again=true;
    const before=structuredClone(newer);
    await assert.rejects(cloud(next,newer),{code:'conflict'});
    assert.deepEqual(newer,before);
  }
  for (const session of [null,{id:'s2'}]) {
    const other=captured(db);
    other[root].session=session;
    assert.throws(()=>rebaseDraft(draft,other),/場次已結束或切換/);
  }
});
test('the replaced cloud version is stored before the overwrite starts',async()=>{
  const steps=[];
  const draft={root,id:'one',count:1};
  const ctx=vm.createContext({withDeadline,Date,confirm:()=>steps.push('confirm'),backupKey:'key',conflict:true,
    localBoard:{value:draft,freeze:async()=>draft,replace:()=>steps.push('replace'),resume(){}},
    connection:{draft(){}},readCloud:async()=>({[root]:{open:true}}),rebaseDraft:()=>({id:'two'}),
    replacePending:async(key,expected,next,archive)=>{
      assert.deepEqual([key,expected,next.id],['key','one','two']);
      assert.equal(archive.value.work[root].open,true);
      await flush(); steps.push('stored');
    },reconnect:async()=>steps.push('sync')});
  vm.runInContext(section('async function overwriteCloud(','function showConflict('),ctx);
  await ctx.overwriteCloud({close(){}});
  assert.deepEqual(steps,['confirm','stored','replace','sync']);
  steps.length=0;
  ctx.replacePending=async()=>{throw new Error('quota');};
  await assert.rejects(ctx.overwriteCloud({close(){}}),/quota/);
  assert.deepEqual(steps,['confirm']);
});
test('syncing an offline delete releases the binding the cloud has for that player',async()=>{
  const draft=await make(tx=>tx.update(ref(root),{playerDetails:{a:{attendance:'removed'},b:{attendance:'ready'}}}));
  const db=structuredClone(base);
  db[at('slots/a')]={uid:'later'};
  db[at('claims/later')]={player:'a'};
  db[at('slots/b')]={uid:'other'};
  await cloud(draft,db);
  assert.equal(db[at('slots/a')],undefined);
  assert.equal(db[at('claims/later')],undefined);
  assert.deepEqual(db[at('slots/b')],{uid:'other'});
  assert.ok(db[at('matchHistory/old')]);
});
