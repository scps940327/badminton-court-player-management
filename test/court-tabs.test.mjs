import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const source = readFileSync(new URL('../public/app.mjs',import.meta.url),'utf8');
const script = source.slice(source.indexOf('function rememberTab('),source.indexOf('const storageKey'));
for (const [room,tabs] of [['host=abc',['checkin','board']],['join=XYZ',['about','current']]]) {
  test('tab survives reload without changing '+room,()=>{
    const location = {href:'https://example.org/?'+room+'&other=1#anchor'};
    const history = {replaceState(_,__,url){ location.href = url.href; }};
    const select = vm.runInNewContext(script+'\nrememberTab',{URL,location,window:{history}});
    for (const tab of tabs) {
      select(tab);
      assert.equal(location.href,'https://example.org/?'+room+'&other=1&tab='+tab+'#anchor');
      assert.equal(new URL(location.href).searchParams.get('tab'),tab);
    }
  });
}
test('room entry clears only tab, including repeated parameters',()=>{
  const location = {href:'https://example.org/?entry=1&tab=checkin&tab=board#list'};
  const history = {replaceState(_,__,url){location.href=url.href}};
  const select = vm.runInNewContext(script+'\nrememberTab',{URL,location,window:{history}});
  select(null);
  assert.equal(location.href,'https://example.org/?entry=1#list');
});
