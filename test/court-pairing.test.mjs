import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseDoubles, priorityForPlayer, summarizeMatches } from '../public/auto-pairing.mjs';

const now = 3600000;
const empty = [null, null, null, null];
const candidate = (id, strength = 500, priority = 0, partner = null) => ({ id, strength, priority, partner, joinedAt: 0 });
const pair = (a, b) => [a, b].sort().join(':');
const teams = lineup => [pair(...lineup.slice(0, 2)), pair(...lineup.slice(2))].sort();

test('prefers similar team totals and internal strength differences', () => {
  const lineup = chooseDoubles([candidate('a', 700), candidate('b', 300), candidate('c', 650), candidate('d', 350)], empty, new Map());
  assert.deepEqual(teams(lineup), ['a:b', 'c:d']);
});

test('prioritizes waiting and lower games per hour before strength', () => {
  assert.ok(priorityForPlayer({ waited: 3, played: 2, joinedAt: 0 }, now) > priorityForPlayer({ waited: 0, played: 2, joinedAt: 0 }, now));
  const candidates = [candidate('a', 800, 5), candidate('b', 800, 4), candidate('c', 100, 3), candidate('d', 100, 2), candidate('e', 800, -1)];
  assert.deepEqual(new Set(chooseDoubles(candidates, empty, new Map())), new Set(['a', 'b', 'c', 'd']));
});

test('respects fixed partnerships and manually filled positions', () => {
  const candidates = [candidate('a', 700, 4, 'b'), candidate('b', 300, 1, 'a'), candidate('c'), candidate('d'), candidate('e')];
  const lineup = chooseDoubles(candidates, ['a', null, null, null], new Map());
  assert.equal(lineup[0], 'a');
  assert.equal(lineup[1], 'b');
  assert.equal(chooseDoubles(candidates.filter(c => c.id !== 'b'), ['a', null, null, null], new Map()), null);
});

test('avoids repeated teammates independently from opponent history', () => {
  const candidates = ['a', 'b', 'c', 'd'].map(id => candidate(id));
  const history = new Map([['a:b', 3], ['c:d', 3]]);
  const lineup = chooseDoubles(candidates, empty, history, { balance: false, avoidRepeat: true });
  assert.ok(!teams(lineup).includes('a:b'));
  assert.deepEqual(teams(chooseDoubles(candidates, empty, history, { balance: false, avoidRepeat: false })), ['a:b', 'c:d']);
});

test('counts games after check-in and teammates only within sides', () => {
  const ids = ['a', 'b', 'c', 'd'];
  const record = { startedAt: { toMillis: () => 500 }, players: ids.map(id => ({ id })) };
  const summary = summarizeMatches([record], new Map([['a', 600]]), now);
  assert.equal(summary.played.get('a'), undefined);
  assert.equal(summary.played.get('b'), 1);
  assert.equal(summary.partners.get('a:b'), 1);
  assert.equal(summary.partners.get('a:c'), undefined);
});
