import { identity } from '../flight/labels.js';
import { fmtUsd } from '../util.js';

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: 3 });
export const tokens = (amount) =>
  amount > 0 && amount < 0.001 ? amount.toExponential(2) : compact.format(amount);

export function positionLabel(node) {
  if (!node.rank) return node.side ? 'No open position' : 'No swaps yet';
  return '#' + node.rank + ' · ' + tokens(node.amount) + ' tokens';
}

const INNER = 46;
const OUTER = 158;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

// Compute once for the whole loaded tape. Radius measures first-buy order,
// never rank by balance or the subset visible after filtering. Golden-angle
// spacing separates neighbours without suggesting a link between them.
export function replayLayout(firstBuys) {
  const arrivals = new Map();
  const entries = Array.from(firstBuys).sort(([a, ta], [b, tb]) =>
    ta - tb || (a < b ? -1 : a > b ? 1 : 0));
  for (let start = 0; start < entries.length;) {
    const time = entries[start][1];
    let end = start + 1;
    while (end < entries.length && entries[end][1] === time) end++;
    // Ties share a ring. Extremely crowded seconds use a band of rings,
    // with a deterministic address ordering within the same timestamp.
    const count = end - start;
    const bands = Math.ceil(count / 48);
    for (let i = start; i < end; i++) {
      const band = (i - start) % bands;
      const fraction = (start + count * band / bands) / Math.max(1, entries.length - 1);
      const radius = INNER + (OUTER - INNER) * Math.sqrt(fraction);
      const angle = i * GOLDEN_ANGLE;
      arrivals.set(entries[i][0], {
        time, x: Math.cos(angle) * radius, y: Math.sin(angle) * radius,
      });
    }
    start = end;
  }
  return arrivals;
}

// Sellers with no buy yet in the loaded history, pins and outside funders
// sit beyond the last ring. Never reveal a future buy while scrubbing back.
function position(address, arrivals, time, aspect, z) {
  const p = arrivals?.get(address);
  if (p && p.time <= time) return [p.x * aspect, p.y, z];
  let seed = 2166136261;
  for (const ch of address) seed = Math.imul(seed ^ ch.charCodeAt(0), 16777619);
  const angle = (seed >>> 0) / 4294967296 * Math.PI * 2;
  return [Math.cos(angle) * (OUTER + 18) * aspect, Math.sin(angle) * (OUTER + 18), z];
}

// Use fixed bands across modes and filter changes. Doubling the number of
// seconds with trades adds the same depth, up to 64 active seconds.
function walletDepth({ activeSeconds, soldFraction }) {
  if (soldFraction == null) return 0;
  const activity = Math.min(1, Math.log2(Math.max(1, activeSeconds)) / 6);
  if (soldFraction === 0) return 40 * activity;
  if (soldFraction === 1) return -88 - 28 * activity;
  return -16 - 44 * soldFraction - 20 * activity;
}

function tradeColor(side, active, tiny = false) {
  if (side === 'sell') return active ? '#ff8534' : '#ec6b25';
  return active ? '#3bff84' : tiny ? '#199856' : '#26d874';
}

// The synthetic market hub is not an account. Only swaps animate a token leg.
export function tradeGraph(view, mint, symbol, stretch = 1, funders = null, arrivals) {
  const aspect = 1.16 * stretch;
  const tradeRings = [INNER, 86, 124, OUTER].map(r => [r * aspect, r]);
  const root = 'market:' + mint;
  const holdings = view.mode === 'holdings';
  const buyers = view.mode === 'buyers';
  const showingFunds = (holdings || buyers) && funders !== null;
  const recipients = new Set(funders?.flatMap((group) => group.payments.map((p) => p.to)));
  const nodes = [{
    id: root, address: mint, name: symbol, kind: 'wallet', layer: 0,
    degree: view.nodes.length, tradeCurrent: true,
  }];
  const links = [];
  const density = Math.min(1, Math.sqrt(90 / Math.max(view.nodes.length, 1)));
  for (const node of view.nodes) {
    const { address, usd, amount, active, side, rank } = node;
    const buy = side === 'buy';
    const mixed = side === 'both';
    const dir = mixed ? 'link' : buy ? 'in' : 'out';
    const point = position(address, arrivals, view.time, aspect, walletDepth(node));
    if (buyers) {
      // One point per address. Keep the same log scale as the filter changes,
      // and reserve automatic labels for the largest five buyers.
      nodes.push({
        id: address, ...identity(address), kind: 'wallet', side: dir,
        layer: Math.sign(point[0]), degree: 0, tradePosition: point,
        tradeRank: nodes.length,
        tradeCurrent: showingFunds ? recipients.has(address) : nodes.length <= 5,
        subdued: showingFunds && !recipients.has(address),
        tradeSize: 11 + 8 * Math.min(6.5, Math.log10(1 + usd * 100)),
        tradeColor: tradeColor(side, active, usd < 0.01),
        tradeActive: active, tradeSplit: mixed,
        metricLabel: (usd < 0.01 ? '<$0.01' : fmtUsd(usd)) + ' spent',
      });
      continue;
    }
    const idlePin = holdings ? !rank : !side;
    // A running peak keeps scale stable when the largest wallet sells.
    const size = holdings
      ? 22 + 65 * Math.cbrt(amount / (view.maxPosition || 1))
      : (23 + 11 * Math.min(5, Math.log10(1 + usd))) * density;
    nodes.push({
      id: address,
      ...identity(address),
      kind: 'wallet',
      side: idlePin ? 'link' : dir,
      layer: Math.sign(point[0]),
      parent: showingFunds ? undefined : root,
      degree: idlePin ? 0 : 1,
      tradeRank: rank,
      tradeCurrent: showingFunds ? recipients.has(address) : active || (holdings && rank > 0 && rank <= 8),
      subdued: showingFunds && !recipients.has(address),
      tradePosition: point,
      tradeSize: idlePin ? 20 : size,
      tradeColor: idlePin ? '#a5b4c4' : tradeColor(side, active),
      tradeActive: active && !idlePin, tradeSplit: mixed && !idlePin,
      metricLabel: holdings ? positionLabel(node) : idlePin ? 'No swaps in 60s'
        : (usd < 0.01 ? '<$0.01' : fmtUsd(usd)) + ' / 60s',
    });
    if (!idlePin && !showingFunds && !mixed) {
      links.push({
        source: buy ? root : address,
        target: buy ? address : root,
        dir, tradeColor: tradeColor(side, active),
        passive: holdings && !active,
      });
    }
  }
  // In funding mode, only verified payer → recipient transfers get lines.
  // Keep one node per address, including a source which is itself a holder.
  if (showingFunds) {
    for (const { address, payments } of funders) {
      let source = nodes.find((n) => n.id === address);
      if (!source) {
        // The method returns one verified payment per distinct recipient.
        const reach = Math.min(1, Math.log2(payments.length / 2) / Math.log2(50));
        const point = position(address, arrivals, view.time, aspect, 72 + 44 * reach);
        source = {
          id: address, ...identity(address), kind: 'wallet', side: 'link',
          layer: Math.sign(point[0]), tradePosition: point, tradeSize: 70, tradeColor: '#ce9bff',
        };
        nodes.push(source);
      }
      source.fundingSource = true;
      source.subdued = false;
      source.tradeCurrent = true;
      source.degree = payments.length;
      source.metricLabel = 'Paid ' + payments.length + (buyers ? ' buyers' : ' holders');
      for (const { to } of payments)
        links.push({ source: address, target: to, dir: 'link', funding: true });
    }
  }
  // Never imply a route from one trader to another.
  return { root, nodes, links, path: [root], events: [], tradeReplay: true, buyers, showingFunds, tradeTime: view.time, tradeRings };
}
