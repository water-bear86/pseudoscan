import { identity } from '../flight/labels.js';
import { fmtUsd } from '../util.js';

// The same wallet retains its depth and lane while volume and rank change.
// A change in its most recent side moves it to the opposite arm.
function position(address, buy, stretch) {
  let seed = 2166136261;
  for (const ch of address) seed = Math.imul(seed ^ ch.charCodeAt(0), 16777619);
  const random = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const sign = buy ? -1 : 1;
  const radius = 0.25 + 0.75 * Math.sqrt(random());
  const angle = random() * Math.PI * 2;
  const length = 65 + random() * 125;
  return [
    sign * length * stretch,
    Math.sin(angle) * radius * 118 + sign * Math.sin(length / 35) * 13,
    Math.cos(angle) * radius * 105,
  ];
}

// Use Flight's graph model with a synthetic market hub, never a made-up
// on-chain account. Edges show the direction of the token leg of a swap.
export function tradeGraph(view, mint, symbol, stretch = 1) {
  const root = 'market:' + mint;
  const nodes = [{
    id: root, address: mint, name: symbol, kind: 'wallet', layer: 0,
    degree: view.nodes.length, tradeCurrent: true,
  }];
  const links = [];
  const density = Math.min(1, Math.sqrt(90 / Math.max(view.nodes.length, 1)));
  for (const { address, usd, active, side } of view.nodes) {
    const buy = side === 'buy';
    const dir = buy ? 'in' : 'out';
    const tokenSide = buy ? [root, address] : [address, root];
    nodes.push({
      id: address,
      ...identity(address),
      kind: 'wallet',
      side: dir,
      layer: buy ? -1 : 1,
      parent: root,
      degree: 1,
      tradeCurrent: active,
      tradePosition: position(address, buy, stretch),
      tradeSize: (23 + 11 * Math.min(5, Math.log10(1 + usd))) * density,
      tradeColor: active ? (buy ? '#59ffda' : '#ffb567') : (buy ? '#248276' : '#aa6840'),
      metricLabel: (usd < 0.01 ? '<$0.01' : fmtUsd(usd)) + ' / 60s',
    });
    links.push({ source: tokenSide[0], target: tokenSide[1], dir });
  }
  // A single-point path prevents the flythrough engine from picking a trade
  // on each arm and implying a route from one trader to another.
  return { root, nodes, links, path: [root], events: [], tradeReplay: true };
}
