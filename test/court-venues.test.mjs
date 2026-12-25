import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { listVenues, searchVenues, rememberVenue } from '../public/venues.mjs';
import { fromDateInput, toDateInput, sessionTimes, nextSessionTimes, sessionTimeLabel, sessionPlan, levelLabel } from '../public/sessions.mjs';

const venues = listVenues(JSON.parse(readFileSync(new URL('../public/venues.json', import.meta.url), 'utf8')));
const names = text => searchVenues(venues, text).map(venue => venue.name);
const at = milliseconds => ({ toMillis: () => milliseconds });

test('venue suggestions match part of a name or a district', () => {
  assert.ok(names('板橋國民').includes('板橋國民運動中心'));
  assert.deepEqual(names('台南市立羽球'), names('臺南市立羽球'));
  assert.equal(names('臺南市立羽球')[0], '臺南市立羽球館');
  assert.ok(searchVenues(venues, '大安 國小').every(venue => (venue.area + venue.name).includes('大安')));
  assert.deepEqual(names('   '), []);
  assert.deepEqual(names('沒有這個球館'), []);
  assert.equal(searchVenues(venues, '國小').length, 8);
});

test('venues that are not rented out come last', () => {
  const list = listVenues({ areas: { 甲區: ['一國小', '二國小'] }, closed: { 甲區: ['一國小'] } });
  assert.deepEqual(searchVenues(list, '國小').map(venue => venue.name), ['二國小', '一國小']);
});

test('typed venues are remembered once, latest first', () => {
  assert.deepEqual(rememberVenue(['甲', '乙'], '乙'), ['乙', '甲']);
  assert.deepEqual(rememberVenue(['甲'], ''), ['甲']);
  assert.equal(rememberVenue(['1', '2', '3'], '4', 3).length, 3);
});

test('a session can end after midnight, and defaults to today', () => {
  const late = sessionTimes('2030-01-05', '22:00', '01:00');
  assert.equal(toDateInput(late.endsAt), '2030-01-06T01:00');
  assert.equal(sessionTimes('2030-01-05', '22:00', '').endsAt, null);
  assert.throws(() => sessionTimes('2030-01-05', '22:00', '22:00'), /結束時間/);
  const times = nextSessionTimes(fromDateInput('2030-01-05T17:20'));
  assert.deepEqual([times.startsAt, times.endsAt].map(toDateInput), ['2030-01-05T18:00', '2030-01-05T20:00']);
  assert.equal(toDateInput(nextSessionTimes(fromDateInput('2030-01-05T23:20')).startsAt), '2030-01-05T23:00');
});

test('session details stay readable for sessions saved before they had them', () => {
  const startsAt = at(fromDateInput('2030-01-05T19:00'));
  assert.equal(sessionTimeLabel({ startsAt }), '2030/1/5（六）19:00');
  assert.equal(sessionTimeLabel({ startsAt, endsAt: at(fromDateInput('2030-01-05T21:30')) }), '2030/1/5（六）19:00～21:30');
  assert.equal(levelLabel({}), '');
  assert.equal(levelLabel({ levelMin: 0, levelMax: 18 }), '程度不限');
  assert.equal(levelLabel({ levelMin: 4, levelMax: 8 }), '程度 4～8');
  assert.equal(levelLabel({ levelMin: 0, levelMax: 0 }), '程度 0');
  assert.deepEqual(sessionPlan({ startsAt }), { startsAt, endsAt: null, venue: null, levelMin: null, levelMax: null });
});
