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
