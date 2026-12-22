// Priority is the number of consecutive waits minus completed games per eligible hour.
export function priorityForPlayer({ waited = 0, played = 0, joinedAt }, now) {
  const hours = Math.max(0.25, (now - joinedAt) / 3600000);
  return waited - played / hours;
}

function pairKey(first, second) {
  return [first, second].sort().join(':');
}

export function summarizeMatches(records, joinedAt, now) {
  const played = new Map();
  const partners = new Map();
  for (const record of records) {
    const started = record.startedAt?.toMillis();
    if (started == null || started > now) continue;
    for (const id of new Set(record.players.filter(Boolean).map(player => player.id))) {
      if (started >= (joinedAt.get(id) ?? -Infinity)) played.set(id, (played.get(id) || 0) + 1);
    }
    for (const offset of [0, 2]) {
      const first = record.players[offset]?.id;
      const second = record.players[offset + 1]?.id;
      if (first && second) {
        const key = pairKey(first, second);
        partners.set(key, (partners.get(key) || 0) + 1);
      }
    }
  }
  return { played, partners };
}

function teamForSlots(pair, first, second) {
  const [a, b] = pair.ids;
  if ((!first || first === a) && (!second || second === b)) return [a, b];
  if ((!first || first === b) && (!second || second === a)) return [b, a];
  return null;
}

// Four-player eligibility/priority first, then minimize differences between the teams
// and repeated partnerships. Fixed seats from a partial manually prepared court are kept.
export function chooseDoubles(candidates, fixed, repeatedPartners, { balance = true, avoidRepeat = true } = {}) {
  if (candidates.length < 4 || new Set(fixed.filter(Boolean)).size !== fixed.filter(Boolean).length) return null;
  const ranked = [...candidates].sort((a, b) => b.priority - a.priority || a.joinedAt - b.joinedAt || a.id.localeCompare(b.id));
  const fixedIds = new Set(fixed.filter(Boolean));
  const pairs = [];
  for (let a = 0; a < ranked.length; a++) {
    const first = ranked[a];
    for (let b = a + 1; b < ranked.length; b++) {
      const second = ranked[b];
      if (first.partner && first.partner !== second.id || second.partner && second.partner !== first.id) continue;
      const pair = {
        ids: [first.id, second.id],
        rank: (fixedIds.has(first.id) ? 0 : a) + (fixedIds.has(second.id) ? 0 : b),
        total: first.strength + second.strength,
        gap: Math.abs(first.strength - second.strength),
        repeated: repeatedPartners.get(pairKey(first.id, second.id)) || 0,
      };
      pair.teamA = teamForSlots(pair, fixed[0], fixed[1]);
      pair.teamB = teamForSlots(pair, fixed[2], fixed[3]);
      if (pair.teamA || pair.teamB) pairs.push(pair);
    }
  }
  let best = null;
  let bestPriority = Infinity;
  let bestCost = Infinity;
  const secondTeams = pairs.filter(pair => pair.teamB);
  for (const first of pairs) {
    if (!first.teamA) continue;
    for (const second of secondTeams) {
      if (first.ids.some(id => second.ids.includes(id))) continue;
      const priority = first.rank + second.rank;
      if (priority > bestPriority) continue;
      const scale = Math.max(1, first.total, second.total);
      const balanceCost = balance ? (0.45 * Math.abs(first.total - second.total) + 0.25 * Math.abs(first.gap - second.gap)) / scale : 0;
      const repeatCost = avoidRepeat ? 0.30 * (first.repeated / (1 + first.repeated) + second.repeated / (1 + second.repeated)) / 2 : 0;
      const cost = balanceCost + repeatCost;
      if (priority < bestPriority || cost < bestCost) {
        bestPriority = priority;
        bestCost = cost;
        best = [...first.teamA, ...second.teamB];
      }
    }
  }
  return best;
}
