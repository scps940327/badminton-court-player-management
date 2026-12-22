// Pure helpers for dated sessions (場次). The room document stays the live board;
// rooms/{id}/sessions/{id} holds the schedule and the archived roster of each date.
const taipeiOffset = 8 * 60 * 60 * 1000;
const week = 7 * 24 * 60 * 60 * 1000;

export function taipeiDay(milliseconds) {
  return new Date(milliseconds + taipeiOffset).toISOString().slice(0, 10);
}

export function toDateInput(milliseconds) {
  return new Date(milliseconds + taipeiOffset).toISOString().slice(0, 16);
}

export function fromDateInput(value) {
  const parsed = Date.parse(value + '+08:00');
  if (!Number.isFinite(parsed)) throw new Error('請填寫有效的日期與時間。');
  return parsed;
}

export function sessionLabel(milliseconds) {
  const local = new Date(milliseconds + taipeiOffset);
  const [year, month, day] = local.toISOString().slice(0, 10).split('-').map(Number);
  const thisYear = new Date(Date.now() + taipeiOffset).getUTCFullYear();
  return (year === thisYear ? '' : year + '/') + month + '/' + day +
    '（' + '日一二三四五六'[local.getUTCDay()] + '）' + local.toISOString().slice(11, 16);
}

export function weeklyDates(first, count) {
  return Array.from({ length: count }, (_, index) => first + index * week);
}

// Everyone starts a new session as absent. Reopening restores the archived attendance.
export function boardDetails(data, roster = {}) {
  return Object.fromEntries(Object.keys(data.players).map(id => {
    const { scheduleJoinedAt, ...details } = data.playerDetails?.[id] || {};
    const saved = roster[id];
    const attendance = saved?.attendance || 'absent';
    return [id, { ...details, attendance,
      ...(attendance === 'ready' && saved.checkedInAt ? { scheduleJoinedAt: saved.checkedInAt } : {}) }];
  }));
}

export function privateDetails(entry) {
  const result = {};
  for (const key of ['paymentMethod', 'paymentAmount', 'checkedInAt']) {
    if (entry?.[key] !== undefined && entry[key] !== null && entry[key] !== '') result[key] = entry[key];
  }
  return result;
}

export function archiveRoster(data, details, attendanceOf) {
  return Object.fromEntries(Object.entries(data.players).map(([id, name]) =>
    [id, { name, attendance: attendanceOf(data, id), ...privateDetails(details.get(id)) }]));
}

// Rooms used before sessions existed: one ended session per Taipei date. Only the latest
// payment and check-in of each player was ever stored, so it goes to that check-in date.
export function legacySessions(data, details, records, includeDetails = true) {
  const days = new Map();
  function dayOf(milliseconds) {
    const key = taipeiDay(milliseconds);
    if (!days.has(key)) days.set(key, { id: 'legacy-' + key, startsAt: milliseconds, roster: {}, records: [] });
    const day = days.get(key);
    day.startsAt = Math.min(day.startsAt, milliseconds);
    return day;
  }
  for (const { id, value } of records) {
    if (value.session) continue;
    const day = dayOf(value.startedAt.toMillis());
    day.records.push(id);
    for (const player of value.players.filter(Boolean)) {
      day.roster[player.id] = { name: player.name, attendance: 'ready' };
    }
  }
  if (includeDetails) {
    const times = [...details.values()].map(entry => entry.checkedInAt?.toMillis()).filter(Boolean);
    const latest = times.length ? Math.max(...times) : null;
    for (const [id, entry] of details) {
      const saved = privateDetails(entry);
      const at = saved.checkedInAt?.toMillis() ?? latest ?? data.scheduleOpenedAt?.toMillis();
      if (!Object.keys(saved).length || !at || !Object.hasOwn(data.players, id)) continue;
      const day = dayOf(at);
      day.roster[id] = { name: data.players[id], attendance: saved.checkedInAt ? 'ready' : 'absent', ...day.roster[id], ...saved };
    }
  }
  return [...days.values()];
}
