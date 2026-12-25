import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const src=readFileSync(new URL('../public/app.mjs',import.meta.url),'utf8');
const section=(a,b)=>src.slice(src.indexOf(a),src.indexOf(b,src.indexOf(a)));
test('single tap prompts, double tap uses placeholder once, different positions do not combine',()=>{
  let timer;
  const calls=[];
  const ctx=vm.createContext({subscriptions:new Set(),picks:[{id:'A',match:'game'}],seatKey:s=>s.id,
    setTimeout:(fn,ms)=>{assert.equal(ms,350);timer=fn;return 1},clearTimeout:()=>{timer=null},board:{hidden:false},boardBusy:false,
    assign:async(...args)=>calls.push(args),toastError:assert.fail});
  vm.runInContext(section('  let pendingTap;', '  function chooseQueuePlacement'),ctx);
  ctx.tapQueueSlot('q',0);
  timer();
  ctx.tapQueueSlot('q',1);
  ctx.tapQueueSlot('q',1);
  assert.equal(timer,null);
  ctx.tapQueueSlot('q',2);
  ctx.tapQueueSlot('q',3);
  timer();
  assert.deepEqual(calls,[['q',0,true],['q',1,true,true],['q',3,true]]);
});
test('batch attendance keeps strengths and refuses stale queued players',async()=>{
  const data={players:{a:'A',b:'B'},playerDetails:{a:{strength:600}},queueDrafts:{q:[]}};
  const writes=[];
  const ctx=vm.createContext({boardBusy:false,queueInitializing:null,queueWrite:null,store:{},room:{},
    roomCourts:()=>({}),playing:()=>false,allQueueIds:()=>['q'],attendanceOf:()=> 'ready',renderBoard(){},
    runTransaction:async(_,fn)=>fn({get:async()=>({data:()=>data}),update:(_,v)=>writes.push(v)})});
  vm.runInContext(section('  async function moveAttendance(', '  async function updatePair('),ctx);
  for(const to of ['resting','absent']){
    await ctx.moveAttendance(['a','b'],'ready',to);
    const {playerDetails:p}=writes.at(-1);
    assert.equal(p.a.strength,600);
    assert.equal(p.a.attendance,to);
    assert.equal(p.b.attendance,to);
  }
  data.queueDrafts.q=['b'];
  await assert.rejects(ctx.moveAttendance(['a','b'],'ready','absent'),/狀態已變更/);
  assert.equal(writes.length,2);
});
test('second touch down stops the prompt even if release is late, browser clicks do not duplicate',()=>{
  let timer;
  const calls=[];
  const ctx=vm.createContext({subscriptions:new Set(),picks:[{id:'A',match:'game'}],seatKey:s=>s.id,
    setTimeout:(fn,ms)=>{assert.equal(ms,350);timer=fn;return 1},clearTimeout:()=>{timer=null},
    board:{hidden:false},boardBusy:false,assign:async(...args)=>calls.push(args),toastError:assert.fail});
  vm.runInContext(section('  let pendingTap;', '  function chooseQueuePlacement'),ctx);
  const slot={style:{}};
  ctx.bindQueueSlot(slot,'q',2);
  const touch={isPrimary:true,button:0,pointerId:1,pointerType:'touch'};
  slot.onpointerdown(touch);
  slot.onpointerup(touch);
  slot.onclick({...touch,detail:1});
  assert.equal(calls.length,0);
  assert.ok(timer);
  const second={...touch,pointerId:2};
  slot.onpointerdown(second);
  assert.equal(timer,null);
  slot.onpointerup(second);
  slot.onclick({...second,detail:2});
  assert.deepEqual(calls,[['q',2,true,true]]);
  slot.onpointerdown(touch);
  slot.onpointercancel(touch);
  slot.onpointerup(touch);
  assert.equal(timer,null);
});
test('mouse left click waits, double click only places once, right click ignored',()=>{
  let timer;
  const calls=[];
  const ctx=vm.createContext({subscriptions:new Set(),picks:[{id:'A',match:'game'}],seatKey:s=>s.id,
    setTimeout:(fn,ms)=>{assert.equal(ms,350);timer=fn;return 1},clearTimeout:()=>{timer=null},
    board:{hidden:false},boardBusy:false,assign:async(...args)=>calls.push(args),toastError:assert.fail});
  vm.runInContext(section('  let pendingTap;', '  function chooseQueuePlacement'),ctx);
  const slot={style:{}};
  ctx.bindQueueSlot(slot,'q',0);
  const mouse={isPrimary:true,button:0,pointerId:1,pointerType:'mouse'};
  const click=detail=>{
    slot.onpointerdown(mouse);
    slot.onpointerup(mouse);
    slot.onclick({...mouse,detail});
  };
  slot.onpointerdown({...mouse,button:2});
  slot.onpointerup({...mouse,button:2});
  assert.ok(!timer);
  click(1);
  assert.equal(calls.length,0);
  timer();
  assert.deepEqual(calls,[['q',0,true]]);
  click(1);
  click(2);
  assert.equal(timer,null);
  assert.deepEqual(calls,[['q',0,true],['q',0,true,true]]);
});

test('batch delete clears only the live session and refuses queued players',async()=>{
  const data={session:{id:'s1'},players:{a:'A',b:'B',c:'C'},stats:{a:{waited:1},c:{waited:2}},
    playerDetails:{a:{strength:9,attendance:'ready',scheduleJoinedAt:1},c:{strength:5}},partners:{b:'c',c:'b'},queueDrafts:{q:[]}};
  let update, removed=[], asked=[], answer=true;
  const ctx=vm.createContext({boardBusy:false,queueInitializing:null,queueWrite:null,store:{},room:'room',localBoard:null,current:data,
    checkinDetails:new Map([['a',{paymentAmount:200}]]),picks:[{id:'a'},{id:'b'},{id:'c'}],
    confirm:text=>{asked.push(text);return answer;},toast(){},roomCourts:()=>({}),playing:()=>false,allQueueIds:()=>['q'],renderBoard(){},
    doc:(_,...path)=>path.join('/'),
    runTransaction:async(_,fn)=>fn({
      get:async ref=>ref==='room'?{data:()=>data}:{ref,exists:()=>ref==='slots/a',data:()=>({uid:'phone'})},
      update:(_,value)=>{update=value;},delete:ref=>removed.push(ref)})});
  vm.runInContext(section('function removedFromSession(','function downloadCheckin(')+section('  async function deletePlayers(', '  async function updatePair('),ctx);
  answer=false;
  await ctx.deletePlayers(['a','b']);
  assert.equal(update,undefined);
  answer=true;
  await ctx.deletePlayers(['a','b']);
  assert.match(asked.at(-1),/2 位球員[^]*已登記繳費：A$/);
  assert.deepEqual(JSON.parse(JSON.stringify(update)),{stats:{c:{waited:2}},partners:{},
    playerDetails:{a:{strength:9,attendance:'removed'},b:{attendance:'removed'},c:{strength:5}}});
  assert.deepEqual(removed,['memberDetails/a','hostNotes/a','memberDetails/b','hostNotes/b','slots/a','claims/phone']);
  assert.deepEqual(ctx.picks.map(seat=>seat.id),['c']);
  const after={...data,...update,checkinOrder:['b','c']};
  assert.deepEqual([...ctx.orderedCheckin(after)],['c']);
  assert.deepEqual({...ctx.sessionPlayers(after)},{c:'C'});
  // The local board has no bindings to write. syncDraft releases them later.
  ctx.localBoard={}; removed.length=0;
  await ctx.deletePlayers(['a']);
  assert.deepEqual(removed,['memberDetails/a','hostNotes/a']);
  ctx.localBoard=null; update=undefined; data.queueDrafts.q=['b'];
  await assert.rejects(ctx.deletePlayers(['a','b']),/狀態已變更/);
  data.session=null;
  await assert.rejects(ctx.deletePlayers(['a']),/沒有進行中的場次/);
  assert.equal(update,undefined);
});

test('removing the last player cancels the match without a record; a remaining player keeps the timer',async()=>{
  const match={matchId:'m',startedAt:123,teams:['a','b',null,null],recipients:['u',null,null,null],notified:true};
  let data={open:true,session:{id:'s'},players:{a:'A',b:'B'},stats:{},courts:{x:{label:'1',order:0,match}}};
  const updates=[], deleted=[], sets=[];
  const ctx=vm.createContext({store:{},localBoard:null,crypto,serverTimestamp:()=>'now',doc:(_,...path)=>path.join('/'),
    partnerOf:()=>null,attendanceOf:()=>'ready',writeAlerts(){},boundRecipients:async(_,__,ids)=>ids.map(id=>id==='a'?'u':null),
    runTransaction:async(_,fn)=>fn({get:async()=>({data:()=>data}),update:(_,v)=>updates.push(v),delete:ref=>deleted.push(ref),set:(...args)=>sets.push(args)})});
  vm.runInContext(section('function roomCourts(','function orderedCourts(')+section('function saveCourts(','// Notes are for hosts only')
    +section('async function changeActiveSeats(','async function finish('),ctx);
  const clear=(index,id)=>({seat:{court:'x',index,match:'m',id},player:null});
  await ctx.changeActiveSeats({},[clear(0,'a')]);
  assert.equal(updates.at(-1).courts.x.match.startedAt,123);
  await ctx.changeActiveSeats({},[clear(0,'a'),clear(1,'b')]);
  assert.equal(updates.at(-1).courts.x.match,null);
  assert.deepEqual([...updates.at(-1).activePlayers],[]);
  assert.deepEqual(deleted,['alerts/u','alerts/u']);
  assert.deepEqual(sets,[]);
});
