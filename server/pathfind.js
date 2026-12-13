// Bidirectional BFS between two wallets. Returns the shortest interaction path
// if one exists within the depth/budget limits, else found:false.

import { getNeighbors } from './graph.js';
import { SKIP } from './transfers.js';

const K = 10; // top counterparties expanded per wallet, per side
const MAX_WALLETS = 300; // hard budget on wallets explored

export async function findPath({ from, to, maxDepth = 2, rpcUrl, onProgress }) {
  const f = String(from || '').trim();
  const t = String(to || '').trim();
  if (!f || !t) return { found: false, hops: 0, path: [], explored: 0, reason: 'missing address' };
  if (f === t) return { found: true, hops: 0, path: [f], explored: 1 };

  const seenSigs = new Set();
  const parentF = new Map([[f, null]]);
  const parentB = new Map([[t, null]]);
  let fFrontier = [f];
  let bFrontier = [t];
  let explored = 2;
  let meet = null; // { node, side, parent }

  const expand = async (frontier, side, myParent, otherParent) => {
    const next = [];
    for (const addr of frontier) {
      if (explored >= MAX_WALLETS) break;
      if (meet) break;
      const neighbors = await getNeighbors(addr, seenSigs, { rpcUrl });
      const top = neighbors
        .filter((n) => !SKIP.has(n.address))
        .sort((a, b) => b.count - a.count)
        .slice(0, K);
      for (const nb of top) {
        const a = nb.address;
        if (otherParent.has(a)) {
          meet = { node: a, side, parent: addr };
          break;
        }
        if (!myParent.has(a)) {
          myParent.set(a, addr);
          next.push(a);
          explored++;
        }
      }
      onProgress && onProgress({ explored });
    }
    return next;
  };

  for (let d = 1; d <= maxDepth; d++) {
    fFrontier = await expand(fFrontier, 'f', parentF, parentB);
    if (meet) break;
    bFrontier = await expand(bFrontier, 'b', parentB, parentF);
    if (meet) break;
    if (!fFrontier.length && !bFrontier.length) break;
  }

  if (!meet) {
    return {
      found: false,
      hops: 0,
      path: [],
      explored,
      reason: explored >= MAX_WALLETS ? 'budget' : 'none',
    };
  }

  // Reconstruct path f -> ... -> meet -> ... -> t
  const fwd = [];
  if (meet.side === 'f') {
    let c = meet.parent;
    while (c) {
      fwd.unshift(c);
      c = parentF.get(c);
    }
    fwd.push(meet.node);
    const bwd = [];
    let d = parentB.get(meet.node);
    while (d) {
      bwd.push(d);
      d = parentB.get(d);
    }
    const path = [...fwd, ...bwd];
    return { found: true, hops: path.length - 1, path, explored };
  } else {
    const fwd = [];
    let c = meet.node;
    while (c) {
      fwd.unshift(c);
      c = parentF.get(c);
    }
    const bwd = [];
    let d = meet.parent;
    while (d) {
      bwd.push(d);
      d = parentB.get(d);
    }
    const path = [...fwd, ...bwd];
    return { found: true, hops: path.length - 1, path, explored };
  }
}
