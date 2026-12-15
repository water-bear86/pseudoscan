import { identity } from '../flight/labels.js';
import { fmtUsd } from '../util.js';

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: 3 });
export const tokens = (amount) =>
  amount > 0 && amount < 0.001 ? amount.toExponential(2) : compact.format(amount);

export function positionLabel(node) {
  if (!node.rank) return node.side ? 'No open position' : 'No swaps yet';
  return '#' + node.rank + ' · ' + tokens(node.amount) + ' tokens';
}

// Address alone assigns the arm and depth. A swap changes size and colour,
// never the coordinates, even after leaving and re-entering the top 100.
function position(address, stretch) {
  let seed = 2166136261;
  for (const ch of address) seed = Math.imul(seed ^ ch.charCodeAt(0), 16777619);
  const random = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const sign = random() < 0.5 ? -1 : 1;
  const radius = 0.25 + 0.75 * Math.sqrt(random());
  const angle = random() * Math.PI * 2;
  const length = 62 + random() * 126;
  return [
    sign * length * stretch,
    Math.sin(angle) * radius * 134 + sign * Math.sin(length / 35) * 13,
    Math.cos(angle) * radius * 105,
  ];
}

// The synthetic market hub is not an account. Only swaps animate a token leg.
export function tradeGraph(view, mint, symbol, stretch = 1, funders = null) {
  const root = 'market:' + mint;
  const holdings = view.mode === 'holdings';
  const showingFunds = holdings && funders !== null;
  const recipients = new Set(funders?.flatMap((group) => group.payments.map((p) => p.to)));
  const nodes = [{
    id: root, address: mint, name: symbol, kind: 'wallet', layer: 0,
    degree: view.nodes.length, tradeCurrent: true,
  }];
  const links = [];
  const buyers = view.mode === 'buyers';
  const density = Math.min(1, Math.sqrt(90 / Math.max(view.nodes.length, 1)));
  for (const node of view.nodes) {
    const { address, usd, amount, active, side, rank } = node;
    const buy = side === 'buy';
    const dir = buy ? 'in' : 'out';
    const point = position(address, stretch);
    if (buyers) {
      // One point per address. Keep the same log scale as the filter changes,
      // and reserve automatic labels for the largest five buyers.
      nodes.push({
        id: address, ...identity(address), kind: 'wallet', side: 'in',
        layer: Math.sign(point[0]), degree: 0, tradePosition: point,
        tradeCurrent: nodes.length <= 5,
        tradeSize: 11 + 8 * Math.min(6.5, Math.log10(1 + usd * 100)),
        tradeColor: active ? '#59ffda' : usd < 0.01 ? '#269085' : '#2baf99',
        metricLabel: (usd < 0.01 ? '<$0.01' : fmtUsd(usd)) + ' bought',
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
      tradeColor: idlePin ? '#a5b4c4' : active ? (buy ? '#59ffda' : '#ffb567') : (buy ? '#2baf99' : '#c17e48'),
      metricLabel: holdings ? positionLabel(node) : idlePin ? 'No swaps in 60s'
        : (usd < 0.01 ? '<$0.01' : fmtUsd(usd)) + ' / 60s',
    });
    if (!idlePin && !showingFunds) {
      links.push({
        source: buy ? root : address,
        target: buy ? address : root,
        dir,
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
        const point = position(address, stretch);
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
      source.metricLabel = 'Paid ' + payments.length + ' holders';
      for (const { to } of payments)
        links.push({ source: address, target: to, dir: 'link', funding: true });
    }
  }
  // Never imply a route from one trader to another.
  return { root, nodes, links, path: [root], events: [], tradeReplay: true, buyers };
}
