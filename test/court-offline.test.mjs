import test from 'node:test';
import assert from 'node:assert/strict';
import {createDraft,syncDraft,pack,unpack} from '../public/local-room.mjs';
import {connectionState,backupScope} from '../public/offline.mjs';

class Timestamp {
  constructor(seconds,nanoseconds){Object.assign(this,{seconds,nanoseconds});}
  toMillis(){return this.seconds*1000+this.nanoseconds/1e6;}
}
const root='rooms/demo', ref=path=>({path}),room=ref(root),pay=ref(root+'/memberDetails/a');
const base={[root]:{historyRevision:3,players:{a:'小明'},lastUsedAt:1},[pay.path]:{paymentAmount:0}};
function make(initial={root,base,work:base,count:0},persist=async()=>{}) {
  return createDraft({initial,Timestamp,persist,changed(){}});
}
function cloud(draft,db){
  const tx={
    get:async r=>({data:()=>db[r.path]}),
    set(r,v){db[r.path]=v;},delete(r){delete db[r.path];},
    update(r,v){Object.assign(db[r.path],v);},
  };
  return syncDraft(tx,draft,ref,Timestamp,50);
}
test('offline drafts survive restart with timestamps, multiple games and payments',async()=>{
  let disk;
  const a=make(undefined,async d=>{disk=structuredClone(d);});
  await Promise.all([1,2].map(i=>a.run(async tx=>{
    const data=(await tx.get(room)).data();
    tx.update(room,{historyRevision:data.historyRevision+1,['queueDrafts.q'+i]:['a']});
    tx.set(ref(root+'/matchHistory/m'+i),{startedAt:new Timestamp(i,123456)});
  })));
  const b=make(disk);
  await b.run(tx=>tx.set(pay,{paymentAmount:200},{merge:true}));
  const draft=await b.freeze();
  assert.equal(draft.count,3);
  assert.equal(draft.work[root].historyRevision,5);
  const db=structuredClone(base);
  db[root].lastUsedAt=20;
  await cloud(draft,db);
  assert.equal(db[root].historyRevision,4);
  assert.equal(db[pay.path].paymentAmount,200);
  assert.equal(db[root+'/matchHistory/m2'].startedAt.toMillis(),2000.123456);
  await cloud(draft,db);
  assert.equal(db[root].historyRevision,4);
  assert.deepEqual(unpack(pack(db),Timestamp),db);
});
test('another host changing court or payment blocks the entire commit',async()=>{
  const a=make();
  await a.run(tx=>{tx.update(room,{open:true});tx.set(pay,{paymentAmount:100});});
  for(const path of [root,pay.path]){
    const db=structuredClone(base);
    db[path].other=true;
    const original=structuredClone(db);
    await assert.rejects(cloud(a.value,db),{code:'conflict'});
    assert.deepEqual(db,original);
  }
});
test('failed disk write, blocked binding and stale notifications never alter the saved draft',async()=>{
  const a=make(undefined,async()=>{throw Error('quota');});
  await assert.rejects(a.run(tx=>tx.update(room,{open:true})),/quota/);
  await assert.rejects(a.run(tx=>tx.delete(ref(root+'/slots/a'))),/網路/);
  await a.run(tx=>tx.delete(ref(root+'/alerts/u')));
  assert.deepEqual(a.value.work,base);
  assert.equal(a.value.count,0);
});
test('connection status and role-specific backup keys',()=>{
  assert.notDeepEqual(backupScope('u',true,'a'),backupScope('u',false,'a'));
  assert.equal(connectionState({online:false,verified:true}),'offline');
  assert.equal(connectionState({online:true,verified:true,pending:1}),'syncing');
  assert.equal(connectionState({online:true,verified:true,pending:0}),'synced');
});
test('host notes can be edited offline and sync with the board',async()=>{
  const note=ref(root+'/hostNotes/a');
  const a=make();
  await a.run(tx=>tx.set(note,{note:'自備球'}));
  const db=structuredClone(base);
  await cloud(a.value,db);
  assert.deepEqual(db[note.path],{note:'自備球'});
});
