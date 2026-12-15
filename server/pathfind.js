// Bidirectional search over the available transfer sample. The first meeting
// is an interaction path, not a claim about identity or the global shortest path.
import { getNeighbors } from './graph.js';
import { SKIP } from './transfers.js';
import { infrastructure } from '../src/market.js';

const MAX_WALLETS = 300;
const TIME_LIMIT = 90_000;

function side(root) {
  return { root, parents: new Map([[root, null]]), queue: [{ address: root, layer: 1 }] };
}

function toRoot({ parents }, address) {
  const chain = [];
  for (let id = address; id; id = parents.get(id)) chain.push(id);
  return chain;
}

export async function findPath({
  from, to, auto = false, maxDepth = 2, maxNodes = MAX_WALLETS, rpcUrl, onProgress, signal,
}, read = getNeighbors) {
  const f = String(from || '').trim();
  const t = String(to || '').trim();
  const left = side(f), right = side(t);
  const budget = Math.min(MAX_WALLETS, maxNodes);
  let explored = 0, depth = 0, partial = false, depthLimited = false;
  let path = [];
  const progress = () => ({
    explored, walletsExplored: explored, nodes: left.parents.size + right.parents.size, depth, partial,
  });
  const result = reason => ({
    ...progress(), found: !!path.length, hops: Math.max(0, path.length - 1), path,
    ...(reason && { reason }),
  });
  if (!f || !t) return { ...result('missing address'), nodes: 0 };
  if (f === t) return { ...result(), found: true, nodes: 1, path: [f], explored: 1, walletsExplored: 1 };

  const finish = new AbortController();
  const deadline = AbortSignal.timeout(TIME_LIMIT);
  const stop = AbortSignal.any([finish.signal, deadline, ...(signal ? [signal] : [])]);
  const onPartial = () => { partial = true; };

  async function scan(current, opposite) {
    const { address, layer } = current.queue.shift();
    // A receipt can have several legs. Deduplicate within this account only,
    // so reading a second account still reveals its own legs of the same swap.
    const neighbors = await read(address, new Set(), {
      rpcUrl, shallow: layer > 1, signal: stop, onPartial, path: true,
    });
    if (stop.aborted) return;
    explored++;
    const candidates = neighbors.filter(n => n.address && !current.parents.has(n.address) &&
      (n.address === opposite.root || (!SKIP.has(n.address) && n.kind === 'wallet' && !infrastructure(n.address))));
    candidates.sort((a, b) => b.count - a.count);

    // Check every observed counterparty, even when further reads are capped.
    // Prefer a direct link to the requested endpoint over a busier intermediary.
    const hit = candidates.find(n => n.address === opposite.root) ||
      candidates.find(n => opposite.parents.has(n.address));
    if (hit) {
      path = [...toRoot(current, address).reverse(), ...toRoot(opposite, hit.address)];
      if (current === right) path.reverse();
      finish.abort();
    } else {
      for (const { address: id } of candidates) {
        current.parents.set(id, address);
        if (!auto && layer >= maxDepth) depthLimited = true;
        else if (current.queue.length < budget) current.queue.push({ address: id, layer: layer + 1 });
        else partial = true;
      }
    }
    onProgress?.(progress());
  }

  try {
    // One wallet per side at a time. An exhausted side still contributes all
    // its discoveries to matches while the other side continues searching.
    while (!stop.aborted && explored < budget) {
      const batch = [left, right].filter(s => s.queue.length).slice(0, budget - explored);
      if (!batch.length) break;
      depth = Math.max(depth, ...batch.map(s => s.queue[0].layer));
      onProgress?.(progress());
      await Promise.all(batch.map(s => scan(s, s === left ? right : left)));
    }
  } catch (error) {
    if (!stop.aborted) throw error;
  } finally {
    finish.abort();
  }

  if (path.length) return result();
  if (signal?.aborted) return result('stopped');
  if (deadline.aborted) return result('timeout');
  if (explored >= budget) return result('budget');
  return result(depthLimited ? 'depth' : 'exhausted');
}
