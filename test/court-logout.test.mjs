import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../public/app.mjs', import.meta.url), 'utf8');
const id = 'A'.repeat(20);
const code = 'a'.repeat(32);
function setup({invalid, full} = {}) {
  const values = new Map([['recent',JSON.stringify([{id,source:'account'},{id:'B'.repeat(20)}])]]);
  const data = {owner:'owner', open:true, courts:{first:{match:{teams:['A','B','C','D']}}},queueDrafts:{next:['E']}};
  const context = vm.createContext({
    localStorage:{getItem:k=>values.get(k)??null,setItem(k,v){if(full)throw Error();values.set(k,v)}},
    codeKey:'code',recentRoomsKey:'recent',storageKey:'active',store:{},
    waitForPendingWrites:async()=>{},doc:(_,key)=>key,hostRoomReference:()=> 'ref',
    getDocFromServer:async key=>({exists:()=>key==='hosts',data:()=>key==='ref'?{hostCode:code}:key==='hostCodes'?{room:invalid?'other':id}:data}),
  });
  vm.runInContext(src.slice(src.indexOf('const localBackupKey'),src.indexOf('function lineAccountControl'))+
    src.slice(src.indexOf('function recentRooms()'),src.indexOf('function roomNameDialog')),context);
  return {values,save:()=>context.preserveHostRoom({id},{uid:'line:user'},{next:['E']})};
}
test('delegated LINE host keeps active room, local access and other entries',async()=>{
  const {values,save}=setup();
  await save();
  assert.equal(values.get('code.'+id),code);
  assert.equal(values.get('active'),id);
  const recent=JSON.parse(values.get('recent'));
  assert.equal(recent.length,2);
  assert.equal(recent[0].source,'device');
  const backup=JSON.parse(values.get('badminton.activeBackup.'+id));
  assert.deepEqual(backup.data.courts.first.match.teams,['A','B','C','D']);
  assert.deepEqual(backup.drafts.next,['E']);
});
test('wrong code or full storage prevents logout preparation',async()=>{
  await assert.rejects(setup({invalid:true}).save(),/團主代碼/);
  await assert.rejects(setup({full:true}).save(),/本機備份/);
});
