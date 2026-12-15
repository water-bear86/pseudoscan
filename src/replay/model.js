import { infrastructure } from '../market.js';

// Discrete USD stops make one cent reachable with a single key or a tap.
export const MINIMUM_BUYS = [
  0, 0.01, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 25, 50, 100, 250, 500,
  1000, 2500, 5000, 10000, 25000, 50000, 100000,
];

export function replayOptions(params, trades) {
  const side = params?.get('side');
  const time = Number(params?.get('group'));
  const selected = params?.get('wallet');
  const view = params?.get('view');
  const minimum = Number(params?.get('min'));
  return {
    at: Number(params?.get('at')) || undefined,
    mode: ['buyers', 'activity'].includes(view) ? view : 'holdings',
    minimum: view === 'buyers' && MINIMUM_BUYS.includes(minimum) ? minimum : 0,
    group: ['buy', 'sell'].includes(side) && Number.isSafeInteger(time) && time > 0 ? { side, time } : null,
    selected: selected && trades.some(t => t.address === selected) ? selected : null,
  };
}

export function replayPath(mint, { at, mode, group, selected, minimum }) {
  const params = new URLSearchParams({ replay: mint });
  if (at) params.set('at', at);
  if (mode) params.set('view', mode);
  if (mode === 'buyers' && minimum) params.set('min', minimum);
  if (group) {
    params.set('side', group.side);
    params.set('group', group.time);
  }
  if (selected) params.set('wallet', selected);
  return '/?' + params;
}

// Frames are seconds with trades. Scrubbing skips idle periods rather than
// inventing prices for missing history. The server returns oldest first.
export function timeline(trades) {
  const frames = [];
  const firstBuys = new Map();
  let peak = 0;
  for (const t of trades) {
    let frame = frames.at(-1);
    if (frame?.time !== t.time) {
      frame = { time: t.time, trades: [], sides: new Map(), usd: 0, buys: 0, sells: 0 };
      frames.push(frame);
    }
    frame.trades.push(t);
    // Across pools there is no reliable ordering within a second.
    const side = frame.sides.get(t.address);
    frame.sides.set(t.address, side && side !== t.side ? 'both' : t.side);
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
        wallet = { address, units: 0n, decimals: 0, peak: 0, history: [] };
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
      // Track a peak for this open position only. Without an observed
      // positive balance a sale cannot establish a full exit.
      if (amount > 0) {
        wallet.peak = wallet.history.at(-1)?.amount ? Math.max(wallet.peak, amount) : amount;
      }
      const soldFraction = !wallet.peak ? null : !amount ? 1
        : Math.min(1 - Number.EPSILON, (wallet.peak - amount) / wallet.peak);
      wallet.history.push({
        index, address: wallet.address, amount, side: frame.sides.get(wallet.address),
        activeSeconds: wallet.history.length + 1, soldFraction,
      });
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
  // Colour follows the latest active second. Size measures turnover.
  for (let i = start; i <= index; i++) {
    for (const { address, usd } of frames[i].trades) {
      if (group && !group.has(address)) continue;
      const value = (byAddress.get(address)?.usd || 0) + usd;
      byAddress.set(address, { address, side: frames[i].sides.get(address), usd: value, active: i === index });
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
  return { mode: 'activity', time: frame.time, nodes, count: byAddress.size, trades: frameTrades(frame, group) };
}

// Buyers measure purchase activity through this second, even after a sale.
// Test each swap before summing so tiny buys cannot combine to pass the floor.
export function buyersSnapshot(frames, index, group, minimum = 0) {
  const wallets = new Map();
  const trades = [];
  let usd = 0, buys = 0, excludedUsd = 0;
  for (let i = 0; i <= index; i++) {
    for (const trade of frames[i].trades) {
      if (group && !group.has(trade.address)) continue;
      let wallet = wallets.get(trade.address);
      if (!wallet) {
        if (trade.side !== 'buy') continue;
        wallet = { usd: 0, buys: 0, below: 0 };
        wallets.set(trade.address, wallet);
      }
      // The floor filters spend and membership. Every swap still updates the signal.
      wallet.side = frames[i].sides.get(trade.address);
      wallet.active = i === index;
      if (trade.side !== 'buy') continue;
      if (trade.usd < minimum) {
        wallet.below += trade.usd;
        continue;
      }
      wallet.usd += trade.usd;
      wallet.buys++;
      usd += trade.usd;
      buys++;
      if (wallet.active) trades.push(trade);
    }
  }
  const nodes = [];
  for (const [address, wallet] of wallets) {
    // Excluded spend belongs only to wallets which disappear from the graph.
    if (!wallet.buys) excludedUsd += wallet.below;
    else nodes.push({ address, side: wallet.side, usd: wallet.usd, buys: wallet.buys, active: wallet.active });
  }
  nodes.sort((a, b) => b.usd - a.usd);
  trades.sort((a, b) => b.usd - a.usd);
  return { mode: 'buyers', time: frames[index].time, minimum, nodes, count: nodes.length, total: wallets.size, usd, buys, excludedUsd, trades };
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

// Depth always reflects the full loaded swap history through the cursor,
// even for filtered Buyers, expired Activity pins and isolated groups.
export function withDepth(view, positions, index) {
  const nodes = view.nodes.map((node) => {
    const current = positionAt(positions.get(node.address), index);
    return {
      ...node,
      activeSeconds: current?.activeSeconds ?? 0,
      soldFraction: current?.soldFraction ?? null,
    };
  });
  return { ...view, nodes };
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
  return { mode: 'holdings', time: frame.time, nodes, count, maxPosition: frame.maxPosition, trades: frameTrades(frame, group) };
}

export function fundingTargets(view, firstBuys) {
  const buyers = view.mode === 'buyers';
  if (view.mode !== 'holdings' && !buyers) return [];
  // Buyers are already ordered by qualifying spend, including closed positions.
  // The cutoff always precedes the first loaded buy, regardless of the floor.
  return view.nodes.slice(0, HOLDINGS_LIMIT)
    .filter(({ address, rank, amount, pinned }) =>
      !pinned && firstBuys.has(address) && (buyers || (rank > 0 && rank <= HOLDINGS_LIMIT && amount > 0)))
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
