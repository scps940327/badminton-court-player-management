import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sessionLabel, fromDateInput, toDateInput, weeklyDates, boardDetails, privateDetails, archiveRoster, legacySessions } from '../public/sessions.mjs';
import { checkinReport } from '../public/checkin-export.mjs';

const time = text => { const value = Date.parse(text); return { toMillis: () => value }; };
const attendanceOf = (data, id) => data.playerDetails?.[id]?.attendance ?? 'ready';

test('session dates use Taipei time on any device', () => {
  const at = fromDateInput('2030-01-05T00:30');
  assert.equal(new Date(at).toISOString(), '2030-01-04T16:30:00.000Z');
  assert.equal(toDateInput(at), '2030-01-05T00:30');
  assert.equal(sessionLabel(at), '2030/1/5（六）00:30');
  assert.deepEqual(weeklyDates(at, 3).map(toDateInput), ['2030-01-05T00:30', '2030-01-12T00:30', '2030-01-19T00:30']);
  assert.throws(() => fromDateInput(''), /有效的日期/);
});

test('a new session clears attendance but keeps strength; reopening restores it', () => {
  const data = { players: { a: '甲', b: '乙' }, playerDetails: { a: { strength: 600, attendance: 'ready', scheduleJoinedAt: 1 } } };
  assert.deepEqual(boardDetails(data), { a: { strength: 600, attendance: 'absent' }, b: { attendance: 'absent' } });
  const checkedInAt = time('2026-12-22T11:00:00Z');
  const roster = archiveRoster({ ...data, playerDetails: { ...data.playerDetails, b: { attendance: 'absent' } } },
    new Map([['a', { paymentMethod: '現金', paymentAmount: 0, checkedInAt }], ['gone', { paymentAmount: 5 }]]), attendanceOf);
  assert.deepEqual(roster, { a: { name: '甲', attendance: 'ready', paymentMethod: '現金', paymentAmount: 0, checkedInAt }, b: { name: '乙', attendance: 'absent' } });
  assert.deepEqual(boardDetails(data, roster).a, { strength: 600, attendance: 'ready', scheduleJoinedAt: checkedInAt });
});

test('old matches are grouped by Taipei date and the latest payment stays on its own date', () => {
  const match = (id, at, session) => ({ id, value: { startedAt: time(at), players: [{ id: 'a', name: '甲' }, null], ...(session ? { session } : {}) } });
  const days = legacySessions({ players: { a: '甲', b: '乙' } },
    new Map([['a', { paymentAmount: 200, checkedInAt: time('2026-12-10T10:00:00Z') }], ['b', { paymentMethod: '現金' }]]),
    [match('m1', '2026-12-10T12:00:00Z'), match('m2', '2026-12-10T17:00:00Z'), match('m3', '2026-12-10T12:30:00Z', 'known')]);
  assert.deepEqual(days.map(day => [day.id, day.records]), [['legacy-2026-12-10', ['m1']], ['legacy-2026-12-11', ['m2']]]);
  assert.equal(days[0].roster.a.paymentAmount, 200);
  assert.equal(days[0].roster.b.attendance, 'absent');
  assert.equal(days[1].roster.a.paymentAmount, undefined);
  assert.equal(days[0].startsAt, Date.parse('2026-12-10T10:00:00Z'));
});

test('reports of past sessions carry the session date', () => {
  const report = checkinReport('球團', new Date('2026-12-22T12:00:00Z'), new Date('2026-12-15T11:00:00Z'));
  assert.equal(report.title, '球團－報到紀錄　2026/12/15');
  assert.equal(report.filename, '球團－報到紀錄_20261215_200000');
  assert.equal(report.exportedAt, '匯出時間 2026/12/22 20:00:00');
});

test('every local module is available offline', () => {
  const read = path => readFileSync(new URL('../public/' + path, import.meta.url), 'utf8');
  const worker = read('sw.js');
  for (const [, path] of read('app.mjs').matchAll(/from '\.(\/[^']+)'/g)) assert.ok(worker.includes("'" + path + "'"), path);
});

test('notes are archived with the roster but never copied to the details members can read', () => {
  const roster = archiveRoster({ players: { a: '甲', b: '乙' } }, new Map(), attendanceOf, new Map([['a', { note: '晚到' }]]));
  assert.deepEqual(roster, { a: { name: '甲', attendance: 'ready', note: '晚到' }, b: { name: '乙', attendance: 'ready' } });
  assert.deepEqual(privateDetails(roster.a), {});
});
