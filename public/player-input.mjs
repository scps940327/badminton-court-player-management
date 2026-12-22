export function parsePlayerInput(text) {
  const players = new Map();
  for (const [index, raw] of text.split(/\r\n?|\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    const suffix = line.match(/\s+([+-]?(?:\d+\.?\d*|\.\d+))$/);
    const name = suffix ? line.slice(0, suffix.index) : line;
    const strength = suffix ? Number(suffix[1]) : 0;
    if (name.length > 40) throw new Error(`第 ${index + 1} 行的姓名超過 40 字。`);
    if (suffix && (!/^\d+$/.test(suffix[1]) || !Number.isSafeInteger(strength))) {
      throw new Error(`第 ${index + 1} 行的戰力請填 0 或正整數。`);
    }
    if (players.has(name) && players.get(name) !== strength) {
      throw new Error(`第 ${index + 1} 行的「${name}」有不同戰力，請確認後再加入。`);
    }
    players.set(name, strength);
  }
  if (!players.size) throw new Error('請輸入球員姓名。');
  return [...players].map(([name, strength]) => ({ name, strength }));
}
