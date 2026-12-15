import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SOL, RAY_V4, inspectHolders, infrastructure, percent, holderModel,
  marketTargets, sampleValue, relationshipValues, marketModel } from '../src/market.js';
import { searchTarget } from '../src/api.js';
import { fmtUsd } from '../src/util.js';

const mint = 'GASvKaSGZGN6xowNC9bxUu1mfPHcwnLsNgoNR1uaD9Qr';
const signer = '7pHgWCptaWUThDohtyAbbzejmjnUZZD5PMtvFLwjAdTW';
const pool = { address: RAY_V4, rank: 1, percentage: 99.3255 };
const creator = { address: signer, rank: 2, percentage: 0.5244 };
const market = { tokens: { [SOL]: { priceUsd: 100 }, [mint]: { priceUsd: 2, decimals: 5 } }, wallets: {} };

test('infrastructure uses full addresses and leaves the supply denominator intact', () => {
  const key = RAY_V4.slice(0, -1) + '2';
  assert.equal(infrastructure(key), null);
  const { rows, total, match, services } = inspectHolders({ topHolders: [pool, pool, creator] }, signer);
  assert.equal(rows.length, 2);
  assert.equal(services.length, 1);
  assert.equal(services[0].infrastructure.name, 'Raydium V4 authority');
  assert.equal(match.address, signer);
  assert.equal(percent(total), '99.85%');
  assert.equal(inspectHolders({ topHolders: [pool] }, signer).match, undefined);
});

test('missing or inconsistent percentages do not become a concentration claim', () => {
  assert.equal(inspectHolders({}).total, null);
  for (const percentage of [null, -1, NaN, 101, 3]) {
    assert.equal(inspectHolders({ topHolders: [pool, { ...creator, percentage }] }).total, null);
  }
  assert.deepEqual([null, 0, 0.00002, 99.999, 100].map(percent), ['—', '0%', '<0.01%', '>99.99%', '100%']);
});

test('holdings are membership links with unique addresses, no transfer events', () => {
  const model = holderModel(mint, { symbol: 'DXPC', topHolders: [pool, creator] }, signer);
  assert.equal(model.nodes[2].name, 'Signed creator');
  assert.ok(model.nodes[1].tradeSize > model.nodes[2].tradeSize);
  assert.ok(model.nodes.every(n => n.tradePosition.length === 3));
  assert.deepEqual(model.links.map(l => l.source), [mint, mint]);
  assert.deepEqual(model.events, []);
});

test('quotes cover at most 30 mints, prioritizing SOL, focus and expanded wallets', () => {
  const inflows = Array.from({ length: 60 }, (_, i) => ({
    address: 'peer' + i, count: i, inMints: { ['mint' + i]: 1 },
  }));
  const flow = { address: signer, inflows, outflows: [{ address: RAY_V4, outSol: 1, count: 80 }] };
  const next = { address: 'expanded', inflows: [], outflows: [] };
  const targets = marketTargets(flow, [next], null, 'selected', 4);
  assert.deepEqual(targets.wallets, ['selected', signer, 'expanded', 'peer59']);
  assert.equal(targets.mints[0], SOL);
  assert.equal(targets.mints.length, 30);
  assert.equal(inflows[0].address, 'peer0');
});

test('transfer estimates use direction, decimals and quote coverage', () => {
  const row = { inSol: 2e9, inMints: { [mint]: '250000', other: 10 }, outMints: { [mint]: 50000 } };
  assert.deepEqual(sampleValue(row, market, 'in'), { value: 205, partial: true });
  assert.deepEqual(sampleValue(row, market, 'out'), { value: 1, partial: false });
  assert.deepEqual(sampleValue({ mints: { missing: 1 } }, { tokens: { missing: { priceUsd: 1 } } }),
    { value: null, partial: true });
  assert.equal(sampleValue({}, market).value, null);
  assert.notEqual(fmtUsd(0.000000011), '$0.0000');
  assert.equal(fmtUsd(null), null);
});

test('revisiting a wallet keeps one observed relationship and skips unpriced path edges', () => {
  const wallet = { address: 'peer', sol: 1e9 };
  const source = { address: signer, inflows: [wallet], outflows: [wallet] };
  const branch = { address: 'branch', inflows: [{ ...wallet, sol: 6e9 }], outflows: [] };
  assert.deepEqual(relationshipValues(source, [branch], null, market).get('peer'),
    { value: 100, partial: false, peer: signer });
  const graph = { links: [{ source: signer, target: 'unpriced' }, { source: { id: signer }, target: { id: 'peer' }, sol: 2e9 }] };
  const values = relationshipValues(null, [], graph, market);
  assert.equal(values.size, 1);
  assert.equal(values.get('peer').value, 200);
});

test('profit distinguishes unknown, loss and zero without mutating the underlying graph', () => {
  const graph = { root: mint, nodes: [mint, 'lost', 'unknown', 'flat'].map(id => ({ id })) };
  const wallets = { lost: { totalPnlUsd: -1 }, flat: { totalPnlUsd: 0 } };
  const model = marketModel(graph, new Map(), { wallets }, 'profit');
  assert.equal(model.nodes[1].metricLabel, 'PnL -$1.00');
  assert.equal(model.nodes[2].metricLabel, undefined);
  assert.notEqual(model.nodes[3].tradeColor, model.nodes[2].tradeColor);
  assert.equal(graph.nodes[1].metricLabel, undefined);
});

test('PSEUDO report links are recognized locally only for the canonical host and path', () => {
  const url = 'https://pseudoscan.xyz/token/' + mint;
  assert.deepEqual(searchTarget(url), { kind: 'mint', id: mint });
  assert.equal(searchTarget(url + '/extra'), null);
  assert.equal(searchTarget(url.replace('.xyz', '.xyz.example.org')), null);
  assert.equal(searchTarget(url + '?cluster=devnet'), null);
});
