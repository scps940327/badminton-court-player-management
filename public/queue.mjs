// Keep card IDs, labels and drag order fixed. The automatic queue is independent.
export function advanceQueue(order, drafts, started) {
  const queueDrafts = { ...drafts };
  let vacancy = started;
  const index = order.indexOf(started);
  if (index >= 0) {
    for (const id of order.slice(index + 1)) {
      const lineup = drafts[id];
      if (!lineup?.some(Boolean)) continue;
      queueDrafts[vacancy] = [...lineup];
      vacancy = id;
    }
  }
  queueDrafts[vacancy] = [null, null, null, null];
  return { queueDrafts };
}

// Compute both sides of a placement from the same snapshot before writing anything.
export function planQueuePlacement(drafts, order, teams, source, target, index, player, partner, move) {
  if (!order.includes(target) || !Number.isInteger(index) || index < 0 || index > 3 || drafts[target]?.[index]) {
    throw new Error('預排位置已變更，請重新選擇。');
  }
  if (!teams || teams[source] !== player) throw new Error('場上位置已變更，請重新選擇球員。');
  if (partner && !teams.includes(partner)) throw new Error('搭檔不在同一場地，請先確認場上組合。');
  const members = partner ? [player, partner] : [player];
  const queueDrafts = { ...drafts };
  for (const key of order) {
    if (drafts[key]) queueDrafts[key] = drafts[key].map(id => members.includes(id) ? null : id);
  }
  const lineup = queueDrafts[target] ??= [null, null, null, null];
  if (partner && lineup[index ^ 1]) throw new Error('所選隊伍需要兩個空位，才能一起排入搭檔。');
  lineup[index] = player;
  if (partner) lineup[index ^ 1] = partner;
  return { queueDrafts, remove: move ? members.map(id => teams.indexOf(id)) : [] };
}
