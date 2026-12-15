import { fmtUsd, idOf, short } from './util.js';
import { identity } from './flight/labels.js';

export const SOL = 'So11111111111111111111111111111111111111112';
export const RAY_V4 = '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1';
export const RAY_SOURCE = 'https://github.com/raydium-io/raydium-ui/blob/master/src/utils/pools.ts';

// Exact public keys only. Never infer a service from an address prefix or nickname.
export function infrastructure(address) {
  if (address === RAY_V4)
    return { name: 'Raydium V4 authority', source: 'AMM authority', brand: 'raydium', url: RAY_SOURCE };
  const label = identity(address);
  if (label.source !== 'Solscan' && label.source !== 'Solscan service' && label.source !== 'Program address')
    return null;
  return { ...label, url: 'https://solscan.io/account/' + address };
}

export function percent(value) {
  if (!Number.isFinite(value)) return '—';
  if (value > 0 && value < 0.01) return '<0.01%';
  if (value < 100 && value > 99.99) return '>99.99%';
  return Number(value.toFixed(2)) + '%';
}

export function inspectHolders(token, signer) {
  const seen = new Set();
  const rows = [];
  for (const holder of (token?.topHolders || []).slice(0, 10)) {
    const id = holder.address;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const pct = holder.percentage;
    rows.push({ ...holder, infrastructure: infrastructure(id),
      percentage: Number.isFinite(pct) && pct >= 0 && pct <= 100 ? pct : null });
  }
  const sum = rows.reduce((s, h) => s + h.percentage, 0);
  const complete = rows.length && rows.every(h => h.percentage != null) && sum <= 100.005;
  return {
    rows, total: complete ? Math.min(100, sum) : null,
    services: rows.filter(h => h.infrastructure),
    match: signer ? rows.find(h => h.address === signer) : undefined,
  };
}

// Bound PnL requests even when opening a dense exchange node. Quotes are batched.
export function marketTargets(flow, branches = [], graph, selected, limit = 8) {
  const mints = new Set();
  const wallets = new Set();
  const add = id => { if (id && !infrastructure(id)) wallets.add(id); };
  const assets = n => {
    if (n.sol || n.inSol || n.outSol) mints.add(SOL);
    for (const key of ['mints', 'inMints', 'outMints'])
      for (const mint of Object.keys(n[key] || {})) mints.add(mint);
  };
  const account = n => { if (!n.kind || n.kind === 'wallet') add(n.address || n.id); };
  if (selected) add(selected);
  if (graph) {
    graph.nodes.forEach(account);
    graph.links.forEach(assets);
  } else if (flow) {
    add(flow.address);
    for (const row of [...branches].reverse()) add(row.address);
    for (const row of [flow, ...branches]) {
      const nodes = [...row.inflows, ...row.outflows].sort((a, b) => b.count - a.count);
      for (const n of nodes) { account(n); assets(n); }
    }
  }
  if (mints.has(SOL)) { mints.delete(SOL); return { wallets: [...wallets].slice(0, limit), mints: [SOL, ...[...mints].slice(0, 29)] }; }
  return { wallets: [...wallets].slice(0, limit), mints: [...mints].slice(0, 30) };
}

// Revalue recorded base units at current spot quotes. Never guess token decimals.
export function sampleValue(row, market, dir) {
  const quotes = market?.tokens || {};
  let value = 0, priced = 0, missing = 0;
  const add = (mint, raw, decimals) => {
    if (!raw) return;
    const price = quotes[mint]?.priceUsd;
    if (!Number.isFinite(price) || price <= 0 || !Number.isInteger(decimals) || decimals < 0 ||
        decimals > 255 || !Number.isFinite(Number(raw)) || Number(raw) < 0) { missing++; return; }
    const usd = Number(raw) / 10 ** decimals * price;
    if (!Number.isFinite(usd)) { missing++; return; }
    value += usd;
    priced++;
  };
  add(SOL, dir ? row[dir + 'Sol'] : row.sol, 9);
  for (const [mint, raw] of Object.entries((dir ? row[dir + 'Mints'] : row.mints) || {}))
    add(mint, raw, mint === SOL ? 9 : quotes[mint]?.decimals);
  return { value: priced ? value : null, partial: missing > 0 };
}

// Choose one sampled relationship per discovered node so repeated branch scans
// cannot silently inflate its weight. Search-only path edges have no amounts.
export function relationshipValues(flow, branches, graph, market) {
  const values = new Map();
  if (graph) {
    for (const link of graph.links) {
      const value = sampleValue(link, market);
      if (value.value == null) continue;
      const peer = idOf(link.target);
      if (!values.has(peer)) values.set(peer, { ...value, peer: idOf(link.source) });
    }
  } else if (flow) {
    for (const row of [flow, ...branches]) {
      for (const n of [...row.inflows, ...row.outflows]) {
        if (n.address === flow.address || values.has(n.address)) continue;
        values.set(n.address, { ...sampleValue(n, market), peer: row.address });
      }
    }
  }
  return values;
}

export function marketModel(base, values, market, lens) {
  const profit = lens === 'profit';
  const rows = base.nodes.map(n => ({
    n, info: infrastructure(n.id),
    value: profit ? market.wallets[n.id]?.totalPnlUsd : values.get(n.id)?.value,
  }));
  const peak = Math.max(1, ...rows.map(r => Math.abs(r.value || 0)));
  const nodes = rows.map(({ n, value, info }) => {
    const item = info ? { ...n, ...info } : { ...n };
    if (Number.isFinite(value)) {
      const fraction = Math.log1p(Math.abs(value)) / Math.log1p(peak);
      if (n.id !== base.root) item.tradeSize = 22 + fraction * 61;
      item.metricLabel = (profit ? 'PnL ' : '≈ ') + fmtUsd(value) + (!profit && values.get(n.id)?.partial ? '*' : '');
      if (profit) item.tradeColor = value > 0 ? '#62ffce' : value < 0 ? '#ff997b' : '#b0bdcc';
    } else if (profit) {
      item.tradeColor = '#75889d';
      if (n.id !== base.root) item.tradeSize = 22;
    }
    return item;
  });
  return { ...base, nodes };
}

export function holderModel(mint, token, signer) {
  const { rows } = inspectHolders(token, signer);
  const nodes = [{ id: mint, name: token.symbol || short(mint), layer: 0, degree: rows.length,
    tradePosition: [0, 0, 0], tradeSize: 95, tradeColor: '#f2ffff' }];
  rows.forEach((h,i) => {
    const angle = Math.PI * 2 * i / rows.length;
    nodes.push({ id: h.address, name: h.infrastructure?.name || (signer === h.address ? 'Signed creator' : short(h.address)),
      brand: h.infrastructure?.brand, degree: 1, layer: 0, parent: mint, side: 'link',
      tradePosition: [172 * Math.cos(angle), 100 * Math.sin(angle), 64 * Math.sin(angle * 3 + 0.3)],
      tradeSize: 34 + 98 * Math.sqrt((h.percentage || 0) / 100),
      tradeColor: h.infrastructure ? '#ffbb76' : h.address === signer ? '#e3acf7' : '#65f8d5',
      metricLabel: '#' + h.rank + ' · ' + percent(h.percentage),
    });
  });
  return { root: mint, path: [mint], events: [], nodes,
    links: nodes.slice(1).map(n => ({ source: mint, target: n.id, dir: 'link' })) };
}
