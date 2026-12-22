import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePlayerInput } from '../public/player-input.mjs';

test('mixed roster preserves names, reads final strength and defaults to zero', () => {
  assert.deepEqual(parsePlayerInput(' UU 600  \r\n\n小明\nMary Jane　 720\nU2\nUU 600'), [
    {name:'UU',strength:600},{name:'小明',strength:0},{name:'Mary Jane',strength:720},{name:'U2',strength:0}
  ]);
});
test('reject invalid numeric ratings and conflicting duplicates', () => {
  for (const value of ['-1','1.5','9007199254740992']) assert.throws(() => parsePlayerInput('A '+value), /戰力/);
  assert.throws(() => parsePlayerInput('UU 600\nUU 700'), /不同戰力/);
  assert.throws(() => parsePlayerInput('  '), /姓名/);
});
