// Pseudonymous dev connector: heuristic "likely same operator" links between
// wallets in the loaded 3D graph. This is a weighted rules score, not a trained
// model. Every edge carries a confidence from 0 to 1 and plain-language reasons.
// Links are inferences from sampled history, never proof of common ownership.

import { identity } from '../src/flight/labels.js';
import { isAddress } from './names.js';
import { rpc, DEFAULT_RPC_URL } from './rpc.js';
import { candidateMints } from './linkMarket.js';

export const MAX_WALLETS = 80;
export const HISTORY_LOOKUPS = 30;
const MAX_EDGES = 60;
const FUNDER_FANOUT = 8; // a funder paying more visible wallets than this looks like a service
const MIN_FUNDING_LAMPORTS = 10_000_000; // 0.01 SOL: smaller transfers are fees, rent dust or tips
const DUST_RECIPIENTS = 5; // a payment to this many accounts at once is a payout, not funding
// Confidence tiers. Links need two independent signal families; the score then
// decides the tier. Low links are returned but hidden by default in the UI.
export const TIERS = { high: 0.75, medium: 0.5, floor: 0.3 };
export function tierOf(score) {
  if (score >= TIERS.high) return 'high';
  if (score >= TIERS.medium) return 'medium';
  return 'low';
}
export const FAMILY = {
  sameBatch: 'funding',
  sharedFunder: 'funding',
  directFunding: 'funding',
  fundedClose: 'timing',
  createdClose: 'timing',
  sameSlot: 'timing',
  launchSnipe: 'market',
  coBuy: 'market',
  topHolders: 'market',
  correlatedTrades: 'market',
  soldSamePump: 'market',
  similarPnl: 'market',
  creatorOverlap: 'identity',
  aliasOverlap: 'identity',
};
// Corroborating-only signals: they add weight inside a family but never count
// as a family by themselves.
const SUPPORT = new Set(['matchingAmount', 'sameSecond', 'sharedPrograms', 'linkedTransfer', 'holderOverlap']);
const PROGRAM_SHARE = 0.5; // ignore programs used by more than half the wallets (popular routers)

export const WEIGHTS = {
  sameBatch: 0.6,
  sharedFunder: 0.45,
  directFunding: 0.2,
  fundedClose: 0.25,
  createdClose: 0.15,
  sameSlot: 0.45,
  sameSecond: 0.12,
  matchingAmount: 0.15,
  sharedPrograms: 0.1,
  creatorOverlap: 0.35,
  aliasOverlap: 0.3,
  holderOverlap: 0.1,
  linkedTransfer: 0.05,
  // CoinGecko market behaviour
  launchSnipe: 0.3,
  coBuy: 0.35,
  topHolders: 0.15,
  correlatedTrades: 0.25,
  soldSamePump: 0.25,
  similarPnl: 0.1,
};

// Fan-out down-weight: a funder that paid 2 visible wallets is telling, one
// that paid 7 is closer to a distributor.
export function fanoutFactor(n) {
  if (n <= 2) return 1;
  return Math.max(0.25, 1 - (n - 2) * 0.15);
}

const short = (a) => (a ? a.slice(0, 4) + '…' + a.slice(-4) : '');
const pairKey = (a, b) => (a < b ? a + '|' + b : b + '|' + a);
const isWalletRow = (row) => !row?.kind || row.kind === 'wallet';

export function isService(address, node) {
  if (!address) return true;
  if (node && (node.brand || (node.kind && node.kind !== 'wallet'))) return true;
  const known = identity(address);
  return !!(known?.name || known?.brand);
}

const fmtSol = (lamports) => (lamports / 1e9).toLocaleString('en-US', { maximumFractionDigits: 4 }) + ' SOL';
function gap(seconds) {
  const s = Math.abs(seconds);
  if (s < 90) return Math.round(s) + 's';
  if (s < 5400) return Math.round(s / 60) + ' min';
  if (s < 172800) return (s / 3600).toFixed(1) + ' h';
  return Math.round(s / 86400) + ' days';
}

// Collect per-wallet evidence from the loaded scans.
export function collectEvidence({ nodes = [], scans = [] }) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const wallets = new Set(
    nodes.filter((n) => isWalletRow(n) && !n.brand && isAddress(n.id)).map((n) => n.id),
  );
  const funders = new Map(); // wallet -> Map(funder -> { amount, time, slot, sig })
  const batches = new Map(); // sig -> Set(recipients)
  const activity = new Map(); // wallet -> [{ time, slot, sig, amount, kind, programs }]
  const seen = new Set();
  const addFunding = (wallet, funder, tx) => {
    if (!wallets.has(wallet) || !funder || funder === wallet) return;
    if (!(tx.amount >= MIN_FUNDING_LAMPORTS)) return;
    if (!funders.has(wallet)) funders.set(wallet, new Map());
    const m = funders.get(wallet);
    const prev = m.get(funder);
    if (!prev || (tx.blockTime && prev.time && tx.blockTime < prev.time))
      m.set(funder, { amount: tx.amount, time: tx.blockTime || null, slot: tx.slot ?? null, sig: tx.sig });
  };
  const addActivity = (wallet, tx) => {
    if (!wallets.has(wallet)) return;
    const key = wallet + '|' + tx.sig;
    if (seen.has(key)) return;
    seen.add(key);
    if (!activity.has(wallet)) activity.set(wallet, []);
    activity.get(wallet).push({
      time: tx.blockTime || null,
      slot: Number.isSafeInteger(tx.slot) ? tx.slot : null,
      sig: tx.sig,
      amount: tx.amount,
      kind: tx.kind,
      programs: Array.isArray(tx.programs) ? tx.programs : [],
    });
  };
  for (const scan of scans) {
    const center = scan?.address;
    for (const dir of ['in', 'out']) {
      for (const row of scan?.[dir + 'flows'] || []) {
        const peer = row.address;
        for (const tx of row.txs || []) {
          if (tx.dir !== dir) continue;
          addActivity(center, tx);
          addActivity(peer, tx);
          if (tx.kind !== 'sol') continue;
          // dir is relative to the scan center.
          const [from, to] = dir === 'out' ? [center, peer] : [peer, center];
          addFunding(to, from, tx);
          if (dir === 'out' && tx.solRecipients > 1 && tx.sig) {
            if (!batches.has(tx.sig)) batches.set(tx.sig, { from, to: new Set(), amounts: new Map(), recipients: tx.solRecipients });
            const b = batches.get(tx.sig);
            b.recipients = Math.max(b.recipients, tx.solRecipients);
            if (tx.amount >= MIN_FUNDING_LAMPORTS) {
              b.to.add(peer);
              b.amounts.set(peer, tx.amount);
            }
          }
        }
      }
    }
  }
  return { byId, wallets, funders, batches, activity };
}

export function scoreLinks(input = {}, { history = new Map(), holders = [], markets = [] } = {}) {
  const { byId, wallets, funders, batches, activity } = collectEvidence(input);
  const pairs = new Map();
  const link = (a, b, key, weight, reason) => {
    if (a === b || !wallets.has(a) || !wallets.has(b)) return;
    const k = pairKey(a, b);
    if (!pairs.has(k)) pairs.set(k, { source: a < b ? a : b, target: a < b ? b : a, signals: new Map() });
    const p = pairs.get(k);
    const prev = p.signals.get(key);
    if (!prev || prev.weight < weight) p.signals.set(key, { weight, reason });
  };

  // Same payment batch: one transaction paid several wallets.
  for (const b of batches.values()) {
    const { from, to } = b;
    if (isService(from, byId.get(from))) continue;
    const list = [...to].filter((w) => wallets.has(w));
    if (list.length < 2 || b.recipients > FUNDER_FANOUT + 4) continue;
    const amounts = list.map((w) => b.amounts.get(w)).filter((x) => x > 0);
    const equal = amounts.length >= 2 && (Math.max(...amounts) - Math.min(...amounts)) / Math.max(...amounts) <= 0.02;
    // Many recipients paid the same amount looks like a payout or airdrop.
    const payout = b.recipients >= DUST_RECIPIENTS && equal;
    let w = WEIGHTS.sameBatch * fanoutFactor(b.recipients);
    if (payout) w *= 0.3;
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++)
        link(list[i], list[j], 'sameBatch', w,
          'Funded in the same payment batch from ' + short(from) +
            (payout ? ' (one of ' + b.recipients + ' equal-amount recipients, looks like a payout)' : ''));
  }

  // Shared funder, skipping exchanges, programs and high-fanout funders.
  const funded = new Map(); // funder -> Set(wallets)
  for (const [wallet, m] of funders)
    for (const funder of m.keys()) {
      if (!funded.has(funder)) funded.set(funder, new Set());
      funded.get(funder).add(wallet);
    }
  for (const [funder, set] of funded) {
    if (set.size < 2 || set.size > FUNDER_FANOUT || isService(funder, byId.get(funder))) continue;
    const list = [...set];
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const a = funders.get(list[i]).get(funder);
        const b = funders.get(list[j]).get(funder);
        link(list[i], list[j], 'sharedFunder', WEIGHTS.sharedFunder * fanoutFactor(set.size),
          'Both funded by ' + short(funder) + (set.size > 3 ? ' (which funded ' + set.size + ' wallets here)' : ''));
        // Same transaction: the identical time is the batch itself, not separate timing evidence.
        if (a.time && b.time && a.sig !== b.sig && Math.abs(a.time - b.time) <= 3600)
          link(list[i], list[j], 'fundedClose', WEIGHTS.fundedClose,
            'Funded by ' + short(funder) + ' ' + gap(a.time - b.time) + ' apart');
        if (a.amount > 0 && b.amount > 0 && Math.abs(a.amount - b.amount) / Math.max(a.amount, b.amount) <= 0.02)
          link(list[i], list[j], 'matchingAmount', WEIGHTS.matchingAmount,
            'Received matching amounts (' + fmtSol(a.amount) + ' and ' + fmtSol(b.amount) + ')');
      }
  }
  // Direct funding between two wallets in the graph.
  for (const [wallet, m] of funders)
    for (const funder of m.keys())
      if (wallets.has(funder) && !isService(funder, byId.get(funder)))
        link(wallet, funder, 'directFunding', WEIGHTS.directFunding, short(funder) + ' sent SOL directly to ' + short(wallet));

  // Creation / first-activity closeness from the capped history lookups.
  const created = [...history.entries()].filter(([id, h]) => wallets.has(id) && h?.time);
  for (let i = 0; i < created.length; i++)
    for (let j = i + 1; j < created.length; j++) {
      const [a, ha] = created[i];
      const [b, hb] = created[j];
      const dt = Math.abs(ha.time - hb.time);
      if (dt <= 600)
        link(a, b, 'createdClose', WEIGHTS.createdClose * (1 - dt / 1200), 'First on-chain activity ' + gap(dt) + ' apart');
      if (ha.funder && ha.funder === hb.funder && !isService(ha.funder, byId.get(ha.funder))) {
        link(a, b, 'sharedFunder', WEIGHTS.sharedFunder, 'Both first funded by ' + short(ha.funder));
        if (dt <= 3600)
          link(a, b, 'fundedClose', WEIGHTS.fundedClose, 'First funded ' + gap(dt) + ' apart');
      }
    }

  // Same slot / same second activity, and shared distinctive programs.
  const list = [...wallets];
  const programUsers = new Map();
  for (const [w, acts] of activity)
    for (const p of new Set(acts.flatMap((a) => a.programs))) {
      if (!programUsers.has(p)) programUsers.set(p, new Set());
      programUsers.get(p).add(w);
    }
  for (let i = 0; i < list.length; i++)
    for (let j = i + 1; j < list.length; j++) {
      const a = activity.get(list[i]) || [];
      const b = activity.get(list[j]) || [];
      if (!a.length || !b.length) continue;
      let slotHit = null;
      let secondHit = null;
      outer: for (const x of a)
        for (const y of b) {
          if (x.sig && x.sig === y.sig) continue; // the same transaction is a transfer, not coordination
          if (x.slot && y.slot && x.slot === y.slot) {
            slotHit = x.slot;
            break outer;
          }
          if (!slotHit && x.time && y.time && x.time === y.time) secondHit = x.time;
        }
      if (slotHit) link(list[i], list[j], 'sameSlot', WEIGHTS.sameSlot, 'Both active in slot ' + slotHit);
      else if (secondHit) link(list[i], list[j], 'sameSecond', WEIGHTS.sameSecond, 'Both active in the same second');
      const pa = new Set(a.flatMap((x) => x.programs));
      const shared = [...new Set(b.flatMap((x) => x.programs))].filter(
        (p) => pa.has(p) && (programUsers.get(p)?.size || 0) <= Math.max(2, wallets.size * PROGRAM_SHARE),
      );
      if (shared.length)
        link(list[i], list[j], 'sharedPrograms', WEIGHTS.sharedPrograms,
          'Used the same program' + (shared.length > 1 ? 's' : '') + ' (' + shared.slice(0, 2).map(short).join(', ') + ')');
    }

  // Alias / creator overlap.
  const names = (n) =>
    new Set([n?.name, ...(n?.aliases || []).map((x) => x.name)].filter(Boolean).map((s) => String(s).toLowerCase()));
  for (let i = 0; i < list.length; i++)
    for (let j = i + 1; j < list.length; j++) {
      const na = byId.get(list[i]);
      const nb = byId.get(list[j]);
      if (na?.creator?.label && nb?.creator?.label) {
        const ma = new Set((na.creator.launches || []).map((l) => l.mint));
        const sharedMint = (nb.creator.launches || []).find((l) => ma.has(l.mint));
        if (sharedMint)
          link(list[i], list[j], 'creatorOverlap', WEIGHTS.creatorOverlap,
            'Both tied to the launch of ' + (sharedMint.symbol || short(sharedMint.mint)));
      }
      const nbNames = names(nb);
      const sharedName = [...names(na)].find((x) => nbNames.has(x));
      if (sharedName) link(list[i], list[j], 'aliasOverlap', WEIGHTS.aliasOverlap, 'Share the alias "' + sharedName + '"');
    }

  // Top-holder overlap supplied by the client (support only).
  const holderSet = new Set((holders || []).filter((h) => wallets.has(h)));
  const hl = [...holderSet];
  for (let i = 0; i < hl.length; i++)
    for (let j = i + 1; j < hl.length; j++)
      link(hl[i], hl[j], 'holderOverlap', WEIGHTS.holderOverlap, 'Both are top holders of the same token');

  // CoinGecko market behaviour, per token.
  for (const mk of markets || []) {
    if (!mk || !Array.isArray(mk.trades)) continue;
    const sym = mk.symbol || short(mk.mint);
    const trades = mk.trades.filter((t) => t && wallets.has(t.address) && Number.isFinite(t.time));
    if (!trades.length) continue;
    const created = Number.isFinite(mk.created) ? mk.created : null;
    const covered = created != null && Math.min(...mk.trades.map((t) => t.time)) - created <= 120;
    const byWallet = new Map();
    for (const t of trades) {
      if (!byWallet.has(t.address)) byWallet.set(t.address, []);
      byWallet.get(t.address).push(t);
    }
    const prof = new Map();
    for (const [w, list] of byWallet) {
      list.sort((a, b) => a.time - b.time);
      const buys = list.filter((t) => t.side === 'buy');
      const sells = list.filter((t) => t.side === 'sell');
      const bought = buys.reduce((s, t) => s + (t.amount || 0), 0);
      const sold = sells.reduce((s, t) => s + (t.amount || 0), 0);
      prof.set(w, {
        firstBuy: buys[0]?.time ?? null,
        lastSell: sells.length ? sells[sells.length - 1].time : null,
        buys, sells,
        exitShare: bought > 0 ? sold / bought : null,
        pnl: list.reduce((s, t) => s + (t.side === 'sell' ? t.usd || 0 : -(t.usd || 0)), 0),
      });
    }
    // Popular seconds: many distinct buyers in one second is normal launch traffic.
    const buyersAt = new Map();
    for (const t of mk.trades) if (t.side === 'buy') {
      if (!buyersAt.has(t.time)) buyersAt.set(t.time, new Set());
      buyersAt.get(t.time).add(t.address);
    }
    const ws = [...prof.keys()];
    for (let i = 0; i < ws.length; i++)
      for (let j = i + 1; j < ws.length; j++) {
        const a = prof.get(ws[i]);
        const b = prof.get(ws[j]);
        if (covered && a.firstBuy != null && b.firstBuy != null && a.firstBuy - created <= 60 && b.firstBuy - created <= 60)
          link(ws[i], ws[j], 'launchSnipe', WEIGHTS.launchSnipe,
            'Both bought ' + sym + ' within a minute of launch (' + Math.max(0, a.firstBuy - created) + 's and ' + Math.max(0, b.firstBuy - created) + 's after pool creation)');
        let co = null;
        for (const x of a.buys) {
          if (!b.buys.some((y) => y.time === x.time && y.signature !== x.signature)) continue;
          const crowd = buyersAt.get(x.time)?.size || 0;
          if (crowd > 6) continue;
          co = { dt: created != null ? x.time - created : null, crowd };
          break;
        }
        if (co)
          link(ws[i], ws[j], 'coBuy', WEIGHTS.coBuy,
            'Bought ' + sym + ' in the same second' + (co.dt != null && co.dt >= 0 ? ' (' + gap(co.dt) + ' after launch)' : '') + ', with only ' + co.crowd + ' buyers that second');
        if (a.firstBuy != null && b.firstBuy != null && a.lastSell != null && b.lastSell != null) {
          const entry = Math.abs(a.firstBuy - b.firstBuy);
          const exit = Math.abs(a.lastSell - b.lastSell);
          if (entry <= 300 && exit <= 300 && !(a.firstBuy === b.firstBuy && a.lastSell === b.lastSell && entry === 0 && exit === 0 && a.buys[0]?.signature === b.buys[0]?.signature))
            link(ws[i], ws[j], 'correlatedTrades', WEIGHTS.correlatedTrades,
              'Entered ' + sym + ' ' + gap(entry) + ' apart and made their last sale ' + gap(exit) + ' apart');
        }
        let pump = null;
        outer: for (const x of a.sells)
          for (const y of b.sells) {
            if (x.signature === y.signature || Math.abs(x.time - y.time) > 120) continue;
            const before = mk.trades.filter((t) => t.time <= x.time && t.time >= x.time - 900 && t.price > 0);
            const low = before.length ? Math.min(...before.map((t) => t.price)) : null;
            if (low && x.price >= low * 1.3) { pump = Math.abs(x.time - y.time); break outer; }
          }
        if (pump != null)
          link(ws[i], ws[j], 'soldSamePump', WEIGHTS.soldSamePump,
            'Sold ' + sym + ' ' + gap(pump) + ' apart, both into a price rise of 30% or more');
        if (a.exitShare != null && b.exitShare != null && a.exitShare >= 0.8 && b.exitShare >= 0.8 &&
            a.pnl !== 0 && Math.sign(a.pnl) === Math.sign(b.pnl) &&
            Math.abs(a.pnl - b.pnl) / Math.max(Math.abs(a.pnl), Math.abs(b.pnl)) <= 0.35)
          link(ws[i], ws[j], 'similarPnl', WEIGHTS.similarPnl,
            'Both sold nearly all their ' + sym + ' and ended with similar profit or loss');
      }
    const holders = new Set((mk.holders || []).map((h) => (typeof h === 'string' ? h : h?.address)).filter((h) => wallets.has(h)));
    const hs = [...holders];
    for (let i = 0; i < hs.length; i++)
      for (let j = i + 1; j < hs.length; j++)
        link(hs[i], hs[j], 'topHolders', WEIGHTS.topHolders, 'Both are top holders of ' + sym);
  }

  const edges = [];
  const lowEdges = [];
  for (const p of pairs.values()) {
    const signals = [...p.signals.entries()];
    const families = [...new Set(signals.map(([k]) => FAMILY[k]).filter(Boolean))];
    // Precision over recall: at least two independent families must agree.
    if (families.length < 2) continue;
    const total = signals.reduce((s, [, v]) => s + v.weight, 0);
    const score = Math.round((1 - Math.exp(-total)) * 100) / 100;
    if (score < TIERS.floor) continue;
    const tier = tierOf(score);
    const edge = {
      source: p.source,
      target: p.target,
      score,
      tier,
      families,
      reasons: signals.sort((a, b) => b[1].weight - a[1].weight).map(([, v]) => v.reason),
      signals: signals.map(([k]) => k),
    };
    (tier === 'low' ? lowEdges : edges).push(edge);
  }
  edges.sort((a, b) => b.score - a.score);
  lowEdges.sort((a, b) => b.score - a.score);
  return { edges: edges.slice(0, MAX_EDGES), low: lowEdges.slice(0, MAX_EDGES), wallets: wallets.size };
}

// Oldest successful transaction for a wallet, via Helius when available.
// Returns { time, slot, funder } or null. Never throws.
export async function firstActivity(address, rpcUrl) {
  const base = rpcUrl || DEFAULT_RPC_URL;
  try {
    if (!rpcUrl && new URL(DEFAULT_RPC_URL).hostname === 'mainnet.helius-rpc.com') {
      const page = await rpc('getTransactionsForAddress', [address, {
        transactionDetails: 'full', encoding: 'jsonParsed', maxSupportedTransactionVersion: 0,
        commitment: 'finalized', limit: 3, sortOrder: 'asc', filters: { status: 'succeeded' },
      }], undefined, { signal: AbortSignal.timeout(7000) });
      const tx = page?.data?.[0];
      if (!tx) return null;
      let funder = null;
      for (const ix of tx.transaction?.message?.instructions || []) {
        const info = ix?.parsed?.info;
        if (ix?.program === 'system' && ix?.parsed?.type === 'transfer' && info?.destination === address) {
          funder = info.source;
          break;
        }
      }
      return { time: tx.blockTime || null, slot: tx.slot ?? null, funder };
    }
    return null;
  } catch {
    return null;
  }
  void base;
}

export function createLinkService({ lookup = firstActivity, marketEvidence = null } = {}) {
  const cache = new Map(); // key -> { expires, value }
  const history = new Map(); // wallet -> { expires, value }
  let lookups = 0;
  let windowStart = Date.now();
  return async function links(body, rpcUrl, cgKey) {
    const nodes = Array.isArray(body?.nodes) ? body.nodes.slice(0, 1500) : [];
    const scans = Array.isArray(body?.scans) ? body.scans.slice(0, 60) : [];
    const holders = Array.isArray(body?.holders) ? body.holders.filter(isAddress).slice(0, 50) : [];
    const key = JSON.stringify([
      nodes.map((n) => n.id).sort(),
      scans.map((s) => s.address).sort(),
      holders.slice().sort(),
      candidateMints({ ...body, scans }).slice(0, 3),
    ]);
    const hit = cache.get(key);
    if (hit && hit.expires > Date.now()) return { ...hit.value, cached: true };

    const { wallets, byId } = collectEvidence({ nodes, scans });
    const order = [...wallets].sort(
      (a, b) => Number(b === body?.root) - Number(a === body?.root) ||
        Number(!!byId.get(b)?.creator) - Number(!!byId.get(a)?.creator) ||
        (byId.get(b)?.degree || 0) - (byId.get(a)?.degree || 0),
    );
    const found = new Map();
    let checked = 0;
    let skipped = 0;
    if (Date.now() - windowStart > 60_000) {
      windowStart = Date.now();
      lookups = 0;
    }
    const todo = [];
    for (const id of order) {
      const h = history.get(id);
      if (h && h.expires > Date.now()) {
        if (h.value) found.set(id, h.value);
        checked++;
      } else if (todo.length < HISTORY_LOOKUPS) todo.push(id);
    }
    const budgeted = todo.splice(0, Math.max(0, 240 - lookups));
    skipped = todo.length;
    lookups += budgeted.length;
    for (let i = 0; i < budgeted.length; i += 5) {
      const chunk = budgeted.slice(i, i + 5);
      const results = await Promise.all(chunk.map((id) => lookup(id, rpcUrl)));
      results.forEach((value, j) => {
        history.set(chunk[j], { expires: Date.now() + (value ? 6 * 3600_000 : 120_000), value });
        if (value) {
          found.set(chunk[j], value);
          checked++;
        }
      });
    }
    if (history.size > 5000) history.delete(history.keys().next().value);
    let market = { status: 'none', markets: [], tokens: [] };
    if (marketEvidence) {
      try {
        market = await marketEvidence(candidateMints({ ...body, scans }), cgKey);
      } catch {
        market = { status: 'unavailable', markets: [], tokens: [] };
      }
    } else market = { status: 'unavailable', markets: [], tokens: [] };
    const result = scoreLinks({ nodes, scans }, { history: found, holders, markets: market.markets });
    const value = {
      ...result,
      history: { checked, limit: HISTORY_LOOKUPS, partial: skipped > 0 },
      market: {
        status: market.status,
        tokens: market.tokens,
        note: market.status === 'unavailable' ? 'CoinGecko evidence unavailable' : null,
      },
    };
    cache.set(key, { expires: Date.now() + 5 * 60_000, value });
    if (cache.size > 200) cache.delete(cache.keys().next().value);
    return value;
  };
}
