import { infrastructure } from '../market.js';

// Frames are seconds with trades. Scrubbing skips idle periods rather than
// inventing prices for missing history. The server returns oldest first.
export function timeline(trades) {
  const frames = [];
  const firstBuys = new Map();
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
    if (t.side === 'buy') {
      frame.buys++;
      if (!firstBuys.has(t.address)) firstBuys.set(t.address, t.time);
    } else frame.sells++;
    if (frame.usd > frames[peak].usd) peak = frames.length - 1;
  }
  return { frames, peak, positions: indexPositions(frames), firstBuys };
}

// Accumulate the decimal amounts supplied by the API in integer units. This
// keeps 0.1 + 0.2 - 0.3 at zero without discarding legitimate tiny holdings.
function applySwap(wallet, amount, side) {
  const [mantissa, exponent] = amount.toExponential().split('e');
  const digits = mantissa.replace('.', '');
  const decimals = digits.length - 1 - Number(exponent);
  if (decimals > wallet.decimals) {
    wallet.units *= 10n ** BigInt(decimals - wallet.decimals);
    wallet.decimals = decimals;
  }
  const units = BigInt(digits) * 10n ** BigInt(wallet.decimals - decimals);
  wallet.units += side === 'buy' ? units : -units;
  wallet.side = side;
}

function indexPositions(frames) {
  const wallets = new Map();
  const positions = new Map();
  let maxPosition = 0;
  frames.forEach((frame, index) => {
    const changed = new Set();
    for (const { address, amount = 0, side } of frame.trades) {
      let wallet = wallets.get(address);
      if (!wallet) {
        wallet = { address, units: 0n, decimals: 0, history: [] };
        wallets.set(address, wallet);
        positions.set(address, wallet.history);
      }
      applySwap(wallet, amount, side);
      changed.add(wallet);
    }
    // Intrasecond ordering across pools is unknown. Net first, then discard
    // uncovered sales so they cannot consume a later purchase.
    for (const wallet of changed) {
      if (wallet.units < 0n) wallet.units = 0n;
      const amount = Number(`${wallet.units}e-${wallet.decimals}`);
      wallet.history.push({ index, address: wallet.address, amount, side: wallet.side });
      maxPosition = Math.max(maxPosition, amount);
    }
    frame.maxPosition = maxPosition;
  });
  return positions;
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

function frameTrades(frame, group) {
  return frame.trades
    .filter((t) => !group || group.has(t.address))
    .sort((a, b) => b.usd - a.usd);
}

export function snapshot(frames, index, group, selected) {
  const frame = frames[index];
  const byAddress = new Map();
  let start = index;
  while (start > 0 && frames[start - 1].time > frame.time - 60) start--;
  // Colour follows the last swap. Size measures turnover.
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
  ).slice(0, 600);
  if (selected && (!group || group.has(selected)) && !byAddress.has(selected)) {
    nodes.push({ address: selected, usd: 0, side: null, active: false, pinned: true });
  }
  return { nodes, count: byAddress.size, trades: frameTrades(frame, group) };
}

function positionAt(history, index) {
  if (!history || history[0].index > index) return null;
  let low = 0, high = history.length;
  while (low + 1 < high) {
    const mid = (low + high) >>> 1;
    if (history[mid].index <= index) low = mid;
    else high = mid;
  }
  return history[low];
}

const outranks = (a, b) => a.amount > b.amount || (a.amount === b.amount && a.address < b.address);
const HOLDINGS_LIMIT = 100;

export function holdingsSnapshot(frames, positions, index, group, selected) {
  const frame = frames[index];
  const pin = selected && (!group || group.has(selected))
    ? positionAt(positions.get(selected), index) || { address: selected, amount: 0, side: null }
    : null;
  let pinRank = pin?.amount ? 1 : null;
  let count = 0;
  const top = [];
  for (const address of group || positions.keys()) {
    const current = positionAt(positions.get(address), index);
    if (!current?.amount) continue;
    count++;
    if (pinRank && outranks(current, pin)) pinRank++;
    // Keep only the leaders in order, even when thousands of wallets hold.
    if (top.length === HOLDINGS_LIMIT && !outranks(current, top.at(-1))) continue;
    let low = 0, high = top.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (outranks(current, top[mid])) high = mid;
      else low = mid + 1;
    }
    top.splice(low, 0, current);
    if (top.length > HOLDINGS_LIMIT) top.pop();
  }
  const node = ({ address, amount, side, index: last }, rank) =>
    ({ address, amount, rank, side, active: last === index });
  const nodes = top.map((position, i) => node(position, i + 1));
  if (pin && (pinRank === null || pinRank > HOLDINGS_LIMIT)) {
    nodes.push({ ...node(pin, pinRank), pinned: true });
  }
  return { mode: 'holdings', nodes, count, maxPosition: frame.maxPosition, trades: frameTrades(frame, group) };
}

export function fundingTargets(view, firstBuys) {
  if (view.mode !== 'holdings') return [];
  return view.nodes
    .filter(({ address, rank, amount, pinned }) =>
      !pinned && rank > 0 && rank <= HOLDINGS_LIMIT && amount > 0 && firstBuys.has(address))
    .map(({ address }) => ({ address, before: firstBuys.get(address) }));
}

// Scrubbing changes the holders. Loading older history can also move a
// wallet's first buy, invalidating its scan even if it is still in view.
export function fundingSnapshot(targets, report) {
  const holders = new Map(report?.holders.map((holder) => [holder.address, holder]));
  const verified = new Map();
  let limited = 0, missing = 0, failed = 0;
  for (const { address, before } of targets) {
    const holder = holders.get(address);
    if (!holder || holder.before !== before) {
      missing++;
      continue;
    }
    if (holder.limited) limited++;
    if (holder.checked) verified.set(address, before);
    else failed++;
  }

  const senders = new Map();
  for (const payment of report?.payments || []) {
    const { from, to, blockTime, slot } = payment;
    const before = verified.get(to);
    if (!from || from === to || before == null || !Number.isSafeInteger(blockTime) || blockTime >= before)
      continue;
    if (!senders.has(from)) senders.set(from, { recipients: new Map(), batch: false });
    const sender = senders.get(from);
    if (payment.batchSize > 1) sender.batch = true;
    const last = sender.recipients.get(to);
    if (!last || blockTime > last.blockTime || (blockTime === last.blockTime && slot > last.slot))
      sender.recipients.set(to, payment);
  }

  const groups = [];
  for (const [address, { recipients, batch }] of senders) {
    if (recipients.size < 2) continue;
    const service = infrastructure(address)?.name || null;
    groups.push({ address, service, batch, payments: [...recipients.values()] });
  }
  groups.sort((a, b) =>
    Number(a.service !== null) - Number(b.service !== null) ||
    b.payments.length - a.payments.length ||
    a.address.localeCompare(b.address));
  return { groups, total: targets.length, checked: verified.size, limited, missing, failed };
}

export function previousBuy(frames, index, group) {
  for (let i = index - 1; i >= 0; i--) {
    if (frames[i].trades.some((t) => t.side === 'buy' && group.has(t.address))) return i;
  }
  return -1;
}
