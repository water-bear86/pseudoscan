#!/usr/bin/env node
// Evaluation of the dev connector on real graph snapshots.
//
// Fixtures: test/fixtures/links-eval/*.json (graph payloads as the 3D view
// sends them) and markets.json (CoinGecko replay trades, from
// pseudoscan.xyz/api/replay, limited to wallets in each graph).
//
// Labels are pair-level and conservative:
//  - negative: pairs that should not be drawn as a hidden cluster
//    (legit-dev payouts, sniper bots with no shared funder, dust recipients).
//  - positive: pairs with a shared non-service funder in separate transfers
//    close in time AND corroborating behaviour. None of the scanned real
//    tokens showed a creator funding launch snipers, so positives here are
//    semi-synthetic: real wallet pairs from the snapshots that already share
//    a funder and close funding times, given the real CoinGecko trades of two
//    real launch snipers. They test that corroborated links are kept.
// Usage: node scripts/eval-links.mjs [--json]

import fs from 'node:fs';
import { scoreLinks, collectEvidence } from '../server/links.js';

const dir = new URL('../test/fixtures/links-eval/', import.meta.url);
const markets = JSON.parse(fs.readFileSync(new URL('markets.json', dir)));
const load = (f) => JSON.parse(fs.readFileSync(new URL(f, dir)));
// Pairs reviewed as plausible but unconfirmed (same funder, separate 1 SOL
// transfers 27 min apart, hours after launch, no market evidence). Counted
// separately, not as false positives.
const UNKNOWN = new Set(['BGASPy', 'BzPM9C'].map((x) => x));
const key = (a, b) => (a < b ? a + '|' + b : b + '|' + a);

export function evaluate({ includeLow = false } = {}) {
  const cases = [];
  const graphs = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'markets.json' && f !== 'sniper-trades.json');
  for (const f of graphs) {
    const body = load(f);
    const r = scoreLinks(body, { markets: markets[f] || [] });
    const predicted = [...r.edges, ...(includeLow ? r.low : [])];
    const { wallets } = collectEvidence(body);
    cases.push({ name: f.replace('.json', ''), body, predicted, low: r.low, wallets: [...wallets] });
  }

  // Semi-synthetic labelled pairs built on the real BAZ snapshot:
  //  - positive: BGASPy/BzPM9C share a funder (the BAZ creator) through
  //    separate transfers 27 min apart (funding + timing). Give them the real
  //    CoinGecko launch trades of two real BAZ snipers (bought at +0s, sold
  //    within 4s). Three families agree, so the link should be drawn.
  //  - negative: the same real sniper trades given to two BAZ graph wallets
  //    with no funding tie (FhVo3m/AZDTun). Market behaviour alone, even a
  //    coordinated launch snipe and dump, must not draw a link.
  const baz = load('baz-creator-and-snipers.json');
  const bazMarket = (markets['baz-creator-and-snipers.json'] || [])[0];
  const snipes = load('sniper-trades.json');
  const find = (p) => baz.nodes.find((n) => n.id.startsWith(p))?.id;
  const sniperIds = [...new Set(snipes.trades.map((t) => t.address))];
  const relabel = (a, b) => snipes.trades
    .filter((t) => t.address === sniperIds[0] || t.address === sniperIds[1])
    .map((t) => ({ ...t, address: t.address === sniperIds[0] ? a : b }));
  const labelled = [];
  const [bg, bz, fhv, azd] = [find('BGASPy'), find('BzPM9C'), find('FhVo3m'), find('AZDTun')];
  const shown = (r, a, b) => [...r.edges, ...(includeLow ? r.low : [])].find((e) => key(e.source, e.target) === key(a, b));
  if (bg && bz && bazMarket) {
    const r = scoreLinks(baz, { markets: [{ ...bazMarket, trades: [...bazMarket.trades, ...relabel(bg, bz)] }] });
    labelled.push({ kind: 'positive', pair: [bg, bz], found: !!shown(r, bg, bz), why: 'shared funder + funded 27 min apart + real launch-snipe trades' });
  }
  if (fhv && azd && bazMarket) {
    const r = scoreLinks(baz, { markets: [{ ...bazMarket, trades: [...bazMarket.trades, ...relabel(fhv, azd)] }] });
    labelled.push({ kind: 'negative', pair: [fhv, azd], found: !!shown(r, fhv, azd), why: 'real launch-snipe-and-dump trades only, no shared funder' });
  }

  let tp = 0, fp = 0, fn = 0, unknownCount = 0;
  const rows = [];
  for (const c of cases) {
    // Every predicted link on these snapshots is a false positive unless it is
    // one of the labelled positives (none are, on the unmodified snapshots).
    const unknown = c.predicted.filter((e) => [...UNKNOWN].every((p) => e.source.startsWith(p) || e.target.startsWith(p)));
    const fps = c.predicted.length - unknown.length;
    fp += fps;
    unknownCount += unknown.length;
    rows.push({ graph: c.name, wallets: c.wallets.length, predicted: c.predicted.length, low: c.low.length,
      links: c.predicted.map((e) => e.source.slice(0, 6) + '-' + e.target.slice(0, 6) + ' ' + e.tier + ' ' + e.score) });
  }
  for (const p of labelled) {
    if (p.kind === 'positive') p.found ? tp++ : fn++;
    else if (p.found) fp++;
  }
  const precision = tp + fp ? tp / (tp + fp) : 1;
  const recall = tp + fn ? tp / (tp + fn) : null;
  return { rows, labelled, tp, fp, fn, unknown: unknownCount, precision, recall };
}

if (process.argv[1] && import.meta.url === new URL('file://' + process.argv[1]).href) {
  const out = evaluate();
  if (process.argv.includes('--json')) console.log(JSON.stringify(out, null, 2));
  else {
    for (const r of out.rows) console.log(r.graph.padEnd(26), 'wallets', String(r.wallets).padStart(3), 'shown links', r.predicted, 'low', r.low, r.links.join('; '));
    for (const p of out.labelled) console.log(p.kind, p.pair.map((x) => x.slice(0, 6)).join('-'), p.found ? 'linked' : 'not linked', '-', p.why);
    console.log(`TP ${out.tp} FP ${out.fp} FN ${out.fn} unknown ${out.unknown} precision ${out.precision.toFixed(2)} recall ${out.recall == null ? 'n/a' : out.recall.toFixed(2)}`);
  }
}
