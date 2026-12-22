import test from 'node:test';
import assert from 'node:assert/strict';
import { advanceQueue } from '../public/queue.mjs';

const empty = [null, null, null, null];
const drafts = { one: [...'ABCD'], two: [...'EFGH'], three: [...'IJKL'], auto: [...'MNOP'] };
test('EFGH move to card one when ABCD start, without moving labels', () => {
  const result = advanceQueue(['one','two'], drafts, 'one');
  assert.deepEqual(result, { queueDrafts: { ...drafts, one: [...'EFGH'], two: empty } });
  assert.deepEqual(drafts.one, [...'ABCD']);
});
test('middle start shifts only later lineups in displayed order', () => {
  const order = ['three','one','two'];
  assert.deepEqual(advanceQueue(order,drafts,'one'), {queueDrafts:{...drafts, one:drafts.two, two:empty}});
  assert.deepEqual(order,['three','one','two']);
});
test('skip empty cards and preserve team positions in partial lineups', () => {
  const partial = ['I',null,null,'L'];
  const data = {...drafts,two:empty,three:partial};
  assert.deepEqual(advanceQueue(['one','two','three'],data,'one'), {queueDrafts:{...data,one:partial,three:empty}});
});
test('last and automatic starts only clear the chosen lineup', () => {
  for (const id of ['three','auto']) {
    assert.deepEqual(advanceQueue(['one','two','three'],drafts,id), {queueDrafts:{...drafts,[id]:empty}});
  }
});

import { planQueuePlacement } from '../public/queue.mjs';
for (const move of [true, false]) {
  test((move ? 'move' : 'placeholder') + ' places both partners in the selected side and clears previous placeholders', () => {
    const data = { old: ['A','B','X','Y'], next: ['C','D',null,null] };
    const teams = [...'ABEF'];
    const result = planQueuePlacement(data, ['old','next'], teams, 1, 'next', 3, 'B','A',move);
    assert.deepEqual(result.queueDrafts, {old:[null,null,'X','Y'],next:[...'CDAB']});
    assert.deepEqual(result.remove, move ? [1,0] : []);
    assert.deepEqual(teams,[...'ABEF']);
    assert.deepEqual(data.old,[...'ABXY']);
  });
  test('reject split vacancies without affecting either partner, move=' + move, () => {
    const data = {next:[null,'C',null,'D']};
    assert.throws(() => planQueuePlacement(data,['next'],[...'ABEF'],0,'next',0,'A','B',move),/兩個空位/);
    assert.deepEqual(data.next,[null,'C',null,'D']);
  });
}
test('reject stale partner and preserve single-player placement', () => {
  assert.throws(() => planQueuePlacement({},['q'],[...'ACDE'],0,'q',0,'A','B',true),/搭檔/);
  assert.deepEqual(planQueuePlacement({q:[null,'C',null,null]},['q'],[...'ACDE'],0,'q',0,'A',null,true),
    {queueDrafts:{q:['A','C',null,null]},remove:[0]});
});
