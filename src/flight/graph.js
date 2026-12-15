import { identity } from './labels.js';
import { canon, idOf } from '../util.js';

function node(id, data = {}) {
  const account = identity(id, data);
  return {
    id,
    ...account,
    label: data.label || null,
    kind: account.source === 'Program address' ? 'program' : data.kind || 'wallet',
    degree: 0,
  };
}

function fromPath(graph, path) {
  // ForceGraph2D replaces string endpoints with node references in place.
  // Copy only the domain fields, never its simulation state or coordinates.
  const nodes = new Map();
  for (const n of graph.nodes || []) {
    const id = idOf(n);
    if (id && !nodes.has(id)) nodes.set(id, node(id, n));
  }
  const route = (path || []).map(idOf);
  const routeKeys = route.slice(1).map((id, i) => canon(route[i], id));
  const pathEdges = new Set(routeKeys);
  const seen = new Set();
  const links = [];
  for (const edge of graph.links || []) {
    const source = idOf(edge.source);
    const target = idOf(edge.target);
    const key = canon(source, target);
    if (!nodes.has(source) || !nodes.has(target) || source === target || seen.has(key)) continue;
    seen.add(key);
    nodes.get(source).degree++;
    nodes.get(target).degree++;
    // buildPathGraph supplies a placeholder 1 for a search hop. Only the
    // extra links returned by expansion have measured transfer counts.
    const count = pathEdges.has(key) || !Number.isFinite(edge.count) ? null : edge.count;
    links.push({ source, target, count, dir: 'link' });
  }

  const valid = route.every((id) => nodes.has(id)) && routeKeys.every((key) => seen.has(key));
  const requested = idOf(graph.root) || route[0];
  const root = nodes.has(requested) ? requested : nodes.keys().next().value || '';
  const spine = valid ? route : [];
  positionPath(nodes, links, spine.length ? spine : [root]);
  const ordered = [...nodes.values()].filter((n) => n.id !== root);
  if (root) ordered.unshift(nodes.get(root));
  return {
    root,
    nodes: ordered,
    links,
    events: [],
    path: spine,
  };
}

// Seed the actual search path first, then place expansions relative to their
// nearest path node. ForceGraph endpoints can be in either order.
function positionPath(nodes, links, spine) {
  const adjacent = new Map([...nodes.keys()].map((id) => [id, []]));
  for (const { source, target } of links) {
    adjacent.get(source).push(target);
    adjacent.get(target).push(source);
  }
  const queue = [];
  const place = (id, layer, parent) => {
    const n = nodes.get(id);
    if (!n || n.layer != null) return;
    Object.assign(n, { layer, parent, side: 'link' });
    queue.push(n);
  };
  spine.forEach((id, i) => place(id, i, spine[i - 1] ?? null));
  for (const n of queue) {
    for (const id of adjacent.get(n.id)) place(id, n.layer + 1, n.id);
  }
  // Unconnected nodes have no parent. Never invent a hop to reach them.
  for (const id of nodes.keys()) place(id, 0, null);
}

export function makeGraph({ center = '', flow, graph, path } = {}) {
  if (graph) return fromPath(graph, path);
  const root = center || '';
  const nodes = new Map();
  const links = [];
  const events = [];
  if (root)
    nodes.set(
      root,
      node(root, {
        name: flow?.centerName,
        nameSource: flow?.centerSource,
        aliases: flow?.centerAliases,
        creator: flow?.centerCreator,
      }),
    );

  for (const dir of ['in', 'out']) {
    const seen = new Set();
    for (const n of flow?.[dir + 'flows'] || []) {
      const id = n.address;
      const count = n[dir + 'Count'];
      if (!root || !id || id === root || seen.has(id) || !(count > 0)) continue;
      seen.add(id);
      if (!nodes.has(id)) {
        nodes.set(id, node(id, n));
        nodes.get(id).degree = 1;
        nodes.get(root).degree++;
      }
      const source = dir === 'in' ? id : root;
      const target = dir === 'in' ? root : id;
      links.push({ source, target, count, dir });

      // Both lists include the same txs for a two-way counterparty. Select
      // by direction, since a single signature can cover several transfers.
      for (const tx of n.txs || []) {
        if (tx.dir !== dir || !Number.isFinite(tx.blockTime) || tx.blockTime <= 0) continue;
        const { blockTime, sig, amount, kind, mint, slot, programs } = tx;
        events.push({
          source,
          target,
          blockTime,
          sig,
          amount,
          kind,
          mint,
          solRecipients: tx.solRecipients,
          slot: Number.isSafeInteger(slot) ? slot : null,
          programs: Array.isArray(programs) ? programs : [],
        });
      }
    }
  }
  events.sort((a, b) => a.blockTime - b.blockTime);
  return { root, nodes: [...nodes.values()], links, events, path: [] };
}

// The event stream is sampled. Show individual SOL transfers, never a total
// inferred from the graph's link count or an SPL token's raw amount.
export function developerTransfers(model, id) {
  const devs = new Set(model.nodes.filter((n) => n.creator?.label).map((n) => n.id));
  if (!devs.has(id)) return [];
  return model.events
    .filter(
      (e) =>
        (e.source === id || e.target === id) &&
        devs.has(e.source) &&
        devs.has(e.target) &&
        e.kind === 'sol' &&
        e.mint === null &&
        Number.isSafeInteger(e.amount) &&
        e.amount > 0 &&
        typeof e.sig === 'string' &&
        /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(e.sig),
    )
    .slice(-3)
    .reverse();
}

export function tourRoute({ root, links, path }) {
  if (path.length > 1) return [...path];
  const stops = new Map();
  for (const link of links) {
    if (link.target !== root && link.source !== root) continue;
    const id = link.source === root ? link.target : link.source;
    const stop = stops.get(id) || { id, incoming: false, weight: 0 };
    stop.weight += link.count ?? 0;
    if (link.dir === 'in') stop.incoming = true;
    stops.set(id, stop);
  }
  const ranked = [...stops.values()].sort((a, b) => b.weight - a.weight);
  const first = ranked.find((n) => n.incoming);
  const route = first ? [first.id, root] : [root];
  const remaining = ranked.filter((n) => n !== first).slice(0, first ? 4 : 5);
  for (const n of remaining) {
    if (route.at(-1) !== root) route.push(root);
    route.push(n.id);
  }
  return route.length > 1 ? route : [];
}

// A link in a scan is evidence for that scan only. An open child can stay
// visible through a second parent, but a detached cycle cannot keep itself open.
export function reachableBranches(seedIds, branches, removeId, neighbors) {
  const visible = new Set(seedIds);
  const remaining = new Set(branches.filter(row => row.address !== removeId));
  const kept = [];
  // A surviving parent may have been opened after its child. Place it first
  // so combine() has a layer for every scan center as it rebuilds the graph.
  let before;
  do {
    before = remaining.size;
    for (const row of remaining) {
      if (!visible.has(row.address)) continue;
      kept.push(row);
      remaining.delete(row);
      for (const id of neighbors(row)) visible.add(id);
    }
  } while (remaining.size && remaining.size < before);
  return kept;
}

export function collapseFlow(flow, branches, removeId) {
  // Include named accounts too. flowIds() is only for unresolved name lookups.
  const neighbors = row => [...row.inflows, ...row.outflows].map(n => n.address);
  return reachableBranches([flow.address, ...neighbors(flow)], branches, removeId, neighbors);
}

// Each expansion is a fresh one-hop scan. First sight fixes the node's
// position, even if another scan later finds it through a different branch.
export function combine(models) {
  const root = models[0]?.root || '';
  const nodes = new Map();
  const links = new Map();
  const pairs = new Set();
  const events = [];
  const occurrences = new Map();

  for (const model of models) {
    const center = model.root;
    const layer = nodes.get(center)?.layer ?? 0;
    const sides = new Map();
    for (const { source, target, dir } of model.links) {
      const other = source === center ? target : source;
      if (!sides.has(other)) sides.set(other, dir);
    }
    for (const n of model.nodes) {
      if (nodes.has(n.id)) {
        const first = nodes.get(n.id);
        if (n.aliases?.length) first.aliases = n.aliases;
        if (n.name && (!first.name || (!first.brand && (n.brand || n.creator)))) {
          if (n.creator) first.creator = n.creator;
          first.name = n.name;
          first.source = n.source;
          first.brand = n.brand;
        }
        if (n.label && !first.label) {
          first.label = n.label;
          first.kind = n.kind;
        }
        continue;
      }
      const side = sides.get(n.id) || 'root';
      const offset = side === 'root' ? 0 : side === 'in' ? -1 : 1;
      const parent = side === 'root' ? null : center;
      nodes.set(n.id, { ...n, degree: 0, parent, side, layer: layer + offset });
    }

    for (const edge of model.links) {
      const { source, target, count } = edge;
      const key = source + '>' + target;
      const existing = links.get(key);
      if (existing) {
        existing.count = Math.max(existing.count, count);
        continue;
      }
      links.set(key, { ...edge });
      const pair = canon(source, target);
      if (!pairs.has(pair)) {
        pairs.add(pair);
        nodes.get(source).degree++;
        nodes.get(target).degree++;
      }
    }

    // A signature can contain repeated identical instructions. Take the
    // largest multiplicity seen in any one sample rather than just a set.
    const sample = new Map();
    for (const event of model.events) {
      const { source, target, sig, blockTime, amount, kind, mint } = event;
      const key = JSON.stringify([sig || blockTime, source, target, kind, mint, amount]);
      const number = (sample.get(key) || 0) + 1;
      sample.set(key, number);
      if (number <= (occurrences.get(key) || 0)) continue;
      occurrences.set(key, number);
      events.push(event);
    }
  }
  events.sort((a, b) => a.blockTime - b.blockTime);
  return { root, nodes: [...nodes.values()], links: [...links.values()], events, path: [] };
}

// IDs encode the role of a raw account in this receipt. A router may send
// and receive, and one owner may have several separate token accounts.
export function traceGraph(receipt, searches = {}, names = {}) {
  const root = receipt.signature;
  const nodes = [{ id: root, name: 'Transaction', degree: 0, layer: 0, parent: null, side: 'root' }];
  const links = [];
  const sources = new Map();
  const direct = new Map();
  const path = [];
  function add(id, row, role, layer, parent) {
    const address = row.owner || row.account;
    const n = node(address, names[address] || {});
    const data = names[address];
    if (!n.brand && data?.creator?.launches?.[0]?.creator === address) n.name = data.creator.label;
    else if (!n.name && !n.brand) n.name = data?.aliases?.[0]?.name || null;
    const item = {
      ...n,
      id,
      address,
      row,
      role,
      layer,
      parent,
      degree: 1,
      side: layer < 0 ? 'in' : 'out',
      possible: layer === 2,
    };
    nodes.push(item);
    const sender = layer < 0;
    links.push({
      source: sender ? id : parent,
      target: sender ? parent : id,
      count: 1,
      dir: item.side,
      possible: item.possible,
    });
    return item;
  }
  for (const t of receipt.transfers) {
    if (!sources.has(t.source)) {
      const item = add(
        'from:' + t.source,
        { account: t.source, owner: t.sourceOwner },
        'sender',
        -1,
        root,
      );
      sources.set(t.source, item);
    }
  }
  receipt.recipients.forEach((row, index) => {
    const item = add('to:' + index, row, 'recipient', 1, root);
    direct.set(item.id, item);
    const first = sources.get(row.senders[0]);
    if (!path.length && first) path.push(first.id, root, item.id);
  });
  nodes[0].degree = direct.size + sources.size;
  // Keep insertion order for all expanded branches, even when later network
  // responses arrive out of order. Each lead points to one exact receipt.
  for (const [parent, search] of Object.entries(searches)) {
    if (!direct.has(parent)) continue;
    for (const row of search.leads || []) {
      add(parent + ':' + row.signature + ':' + row.account, row, 'lead', 2, parent);
      direct.get(parent).degree++;
    }
  }
  return { trace: true, root, nodes, links, events: [], path };
}

export function unitString(raw, decimals) {
  if (raw == null || !/^-?\d+$/.test(String(raw))) return '—';
  const sign = String(raw).startsWith('-') ? '-' : '';
  const d = Number.isInteger(decimals) && decimals >= 0 && decimals <= 255 ? decimals : 0;
  const s = String(raw)
    .replace(/^-/, '')
    .padStart(d + 1, '0');
  const part = d ? s.slice(-d).replace(/0+$/, '') : '';
  return (
    sign + (d ? s.slice(0, -d) : s).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (part ? '.' + part : '')
  );
}

// Branch controls for the 3D view. Scans are the opened scans ({ address,
// inflows, outflows } in explore, crawl results in path view); seeds are the
// accounts that stay visible without any opened scan.
const scanNeighbors = (scan) =>
  scan.inflows || scan.outflows
    ? [...(scan.inflows || []), ...(scan.outflows || [])].map((n) => n.address)
    : (scan.nodes || []).map((n) => n.id?.id ?? n.id);

// Accounts that would disappear if the scan at id were collapsed.
export function hiddenByCollapse(seeds, scans, id) {
  const before = new Set(seeds);
  for (const scan of scans) {
    before.add(scan.address);
    for (const n of scanNeighbors(scan)) before.add(n);
  }
  const kept = reachableBranches(seeds, scans, id, scanNeighbors);
  const after = new Set(seeds);
  for (const scan of kept) {
    after.add(scan.address);
    for (const n of scanNeighbors(scan)) after.add(n);
  }
  let count = 0;
  for (const n of before) if (!after.has(n)) count++;
  return count;
}

// Opened scans at or beyond a layer distance, deepest first so nested
// branches fold before their parents are re-evaluated.
export function scansAtOrBeyond(scans, layerOf, layer) {
  const depth = (id) => Math.abs(layerOf(id) ?? 0);
  return scans
    .filter((scan) => depth(scan.address) >= layer)
    .map((scan) => scan.address)
    .sort((a, b) => depth(b) - depth(a));
}
