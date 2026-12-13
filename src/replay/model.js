// Frames are seconds with trades. Scrubbing skips idle periods rather than
// inventing prices for missing history. The server returns oldest first.
export function timeline(trades) {
  const frames = [];
  let peak = 0;
  for (const t of trades) {
    let frame = frames.at(-1);
    if (frame?.time !== t.time) {
      frame = { time: t.time, trades: [], usd: 0, buys: 0, sells: 0 };
      frames.push(frame);
    }
    frame.trades.push(t);
    frame.usd += t.usd;
    frame.price = t.price;
    if (t.side === 'buy') frame.buys++;
    else frame.sells++;
    if (frame.usd > frames[peak].usd) peak = frames.length - 1;
  }
  return { frames, peak };
}

export function atTime(frames, time, fallback = 0) {
  const i = frames.findIndex((f) => f.time === time);
  return i < 0 ? fallback : i;
}

export function groupAt(frames, group) {
  if (!group) return null;
  const origin = frames.find((f) => f.time === group.time);
  if (!origin) return null;
  return new Set(origin.trades.filter((t) => t.side === group.side).map((t) => t.address));
}

export function snapshot(frames, index, group, selected) {
  const frame = frames[index];
  const byAddress = new Map();
  let start = index;
  while (start > 0 && frames[start - 1].time > frame.time - 60) start--;
  // The last swap determines the arm. Size measures turnover, not ownership.
  for (let i = start; i <= index; i++) {
    for (const { address, side, usd } of frames[i].trades) {
      if (group && !group.has(address)) continue;
      const value = (byAddress.get(address)?.usd || 0) + usd;
      byAddress.set(address, { address, side, usd: value, active: i === index });
    }
  }
  const nodes = [...byAddress.values()].sort(
    (a, b) =>
      Number(b.address === selected) - Number(a.address === selected) ||
      Number(b.active) - Number(a.active) ||
      b.usd - a.usd,
  );
  const trades = frame.trades
    .filter((t) => !group || group.has(t.address))
    .sort((a, b) => b.usd - a.usd);
  return { nodes: nodes.slice(0, 600), count: nodes.length, trades };
}

export function previousBuy(frames, index, group) {
  for (let i = index - 1; i >= 0; i--) {
    if (frames[i].trades.some((t) => t.side === 'buy' && group.has(t.address))) return i;
  }
  return -1;
}
