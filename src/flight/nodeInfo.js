// Per-node facts for the 3D selected-node panel and hover card, derived from
// the flow samples the graph is already built from. Nothing here is fetched.
// Every figure is "in this sample": the crawler reads a bounded window of each
// wallet's recent history, so counts and times describe what was scanned.

const SOL_MINT = 'So11111111111111111111111111111111111111112';

export const flowsOf = (row) => [...(row?.inflows || []), ...(row?.outflows || [])];

// All loaded scans: the origin flow plus every opened branch.
export function scansOf(flow, branches = []) {
  return [flow, ...(branches || [])].filter((row) => row?.address);
}

function addMint(map, mint, raw) {
  if (!mint) return;
  map.set(mint, (map.get(mint) || 0) + (Number(raw) || 0));
}

function tokenLabel(mint, market) {
  return market?.tokens?.[mint]?.symbol || mint.slice(0, 4) + '…' + mint.slice(-4);
}

// USD value of recorded raw flows at current CoinGecko prices, or null when
// nothing involved has a price.
export function usdOf(sol, mints, market) {
  const tokens = market?.tokens;
  if (!tokens) return null;
  let total = 0;
  let any = false;
  const solPrice = tokens[SOL_MINT]?.priceUsd;
  if (solPrice != null && sol) {
    total += (Number(sol) / 1e9) * solPrice;
    any = true;
  }
  for (const [mint, raw] of Object.entries(mints || {})) {
    const t = tokens[mint];
    if (mint === SOL_MINT || t?.priceUsd == null) continue;
    total += (Number(raw) / Math.pow(10, t.decimals ?? 6)) * t.priceUsd;
    any = true;
  }
  return any ? total : null;
}

export function nodeFacts(id, { flow, branches, graph, market } = {}) {
  const facts = {
    id,
    scanned: false,
    inCount: 0,
    outCount: 0,
    txCount: 0,
    counterparties: 0,
    solIn: 0,
    solOut: 0,
    firstSeen: null,
    lastSeen: null,
    mints: {},
    sampledTxs: 0,
  };
  const peers = new Set();
  const mints = new Map();
  const seenTx = new Set();
  const note = (tx, dir) => {
    if (!tx) return;
    const key = (tx.sig || '') + '|' + dir;
    if (seenTx.has(key)) return;
    seenTx.add(key);
    facts.sampledTxs++;
    if (Number.isFinite(tx.blockTime) && tx.blockTime > 0) {
      facts.firstSeen = facts.firstSeen == null ? tx.blockTime : Math.min(facts.firstSeen, tx.blockTime);
      facts.lastSeen = facts.lastSeen == null ? tx.blockTime : Math.max(facts.lastSeen, tx.blockTime);
    }
  };

  if (graph) {
    // Path view: crawl scans carry their own nodes and links.
    for (const link of graph.links || []) {
      const s = link.source?.id ?? link.source;
      const t = link.target?.id ?? link.target;
      if (s !== id && t !== id) continue;
      peers.add(s === id ? t : s);
      facts.txCount += Number(link.count) || 0;
      if (t === id) facts.inCount += Number(link.count) || 0;
      else facts.outCount += Number(link.count) || 0;
      if (link.sol) (t === id ? (facts.solIn += link.sol) : (facts.solOut += link.sol));
      for (const [mint, raw] of Object.entries(link.mints || {})) addMint(mints, mint, raw);
    }
  } else {
    const scans = scansOf(flow, branches);
    // The node's own scan is the fullest record of it. Peer rows from other
    // scans only add counts when the node itself was never scanned.
    const own = scans.some((scan) => scan.address === id);
    for (const scan of scans) {
      if (scan.address === id) {
        facts.scanned = true;
        for (const n of flowsOf(scan)) {
          peers.add(n.address);
          facts.inCount += n.inCount || 0;
          facts.outCount += n.outCount || 0;
          facts.solIn += n.inSol || 0;
          facts.solOut += n.outSol || 0;
          for (const [mint, raw] of Object.entries(n.inMints || {})) addMint(mints, mint, raw);
          for (const [mint, raw] of Object.entries(n.outMints || {})) addMint(mints, mint, raw);
          for (const tx of n.txs || []) note(tx, tx.dir === 'in' ? 'out' : 'in');
        }
        continue;
      }
      for (const dir of ['in', 'out']) {
        const n = (scan[dir + 'flows'] || []).find((row) => row.address === id);
        if (!n) continue;
        peers.add(scan.address);
        // dir is relative to the scan center: its inflow is this node's outflow.
        const mine = dir === 'in' ? 'out' : 'in';
        if (!own) {
          if (mine === 'out') {
            facts.outCount += n.inCount || 0;
            facts.solOut += n.inSol || 0;
          } else {
            facts.inCount += n.outCount || 0;
            facts.solIn += n.outSol || 0;
          }
          for (const [mint, raw] of Object.entries((mine === 'out' ? n.inMints : n.outMints) || {}))
            addMint(mints, mint, raw);
        }
        for (const tx of n.txs || []) if (tx.dir === dir) note(tx, mine);
      }
    }
  }
  peers.delete(id);
  facts.counterparties = peers.size;
  if (!graph) facts.txCount = facts.inCount + facts.outCount;
  if (facts.scanned) facts.txCount = Math.max(facts.txCount, facts.sampledTxs);
  facts.mints = Object.fromEntries(mints);
  facts.tokens = [...mints.keys()].map((mint) => ({ mint, label: tokenLabel(mint, market) }));
  facts.usd = usdOf(facts.solIn + facts.solOut, facts.mints, market);
  const pnl = market?.wallets?.[id];
  facts.pnl = pnl && (pnl.totalPnlUsd != null || pnl.realizedPnlUsd != null || pnl.unrealizedPnlUsd != null) ? pnl : null;
  return facts;
}

export function balanceSol(account) {
  const sol = account?.sol;
  const value = typeof sol === 'object' && sol ? sol.value : sol;
  return Number.isFinite(Number(value)) && value != null ? Number(value) / 1e9 : null;
}

export function when(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';
  return new Date(seconds * 1000).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'UTC',
  }).replace(',', '') + ' UTC';
}
