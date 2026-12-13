// Breadth-first crawl: build the wallet-to-wallet graph around a root address.

import { getNeighbors } from './graph.js';

const EXPAND_TOP = 15; // max counterparties expanded at the next level

export async function crawl({
  address,
  depth = 1,
  maxNodes = 300,
  rpcUrl,
  onProgress,
}) {
  const root = address.trim();
  const nodes = new Map();
  const edges = new Map();
  const seenSigs = new Set();
  const expanded = new Set();

  nodes.set(root, { id: root, depth: 0, kind: 'wallet' });

  let frontier = [root];

  for (let level = 1; level <= depth; level++) {
    const next = [];
    for (const addr of frontier) {
      if (nodes.size >= maxNodes) break;
      if (expanded.has(addr)) continue;

      const neighbors = await getNeighbors(addr, seenSigs, {
        rpcUrl,
        shallow: level > 1,
      });
      const nextUp = [];

      for (const nb of neighbors) {
        const key = [addr, nb.address].sort().join('|');
        const existing = edges.get(key);
        if (existing) {
          existing.count += nb.count;
          existing.sol += nb.sol;
          existing.token += nb.token;
          for (const [m, v] of Object.entries(nb.mints)) {
            existing.mints[m] = (existing.mints[m] || 0) + v;
          }
        } else {
          edges.set(key, {
            source: addr,
            target: nb.address,
            count: nb.count,
            sol: nb.sol,
            token: nb.token,
            mints: { ...nb.mints },
          });
        }
        if (!nodes.has(nb.address)) {
          nodes.set(nb.address, { id: nb.address, depth: level, kind: nb.kind, label: nb.label });
        }
        nextUp.push(nb);
      }

      expanded.add(addr);
      next.push(
        ...nextUp
          .filter((n) => !expanded.has(n.address) && n.address !== root && n.kind === 'wallet')
          .sort((a, b) => b.count - a.count)
          .slice(0, EXPAND_TOP)
          .map((n) => n.address)
      );

      onProgress &&
        onProgress({ nodes: nodes.size, edges: edges.size, walletsExplored: expanded.size });
      if (nodes.size >= maxNodes) break;
    }
    frontier = [...new Set(next)].filter((a) => !expanded.has(a));
    if (!frontier.length) break;
  }

  for (const e of edges.values()) {
    const sn = nodes.get(e.source);
    const tn = nodes.get(e.target);
    if (sn) sn.degree = (sn.degree || 0) + 1;
    if (tn) tn.degree = (tn.degree || 0) + 1;
  }

  return {
    mode: 'explore',
    root,
    nodes: [...nodes.values()].map((n) => ({ ...n, degree: n.degree || 0 })),
    links: [...edges.values()].map((e) => ({
      source: e.source,
      target: e.target,
      count: e.count,
      sol: e.sol,
      token: e.token,
      mints: e.mints,
    })),
  };
}
