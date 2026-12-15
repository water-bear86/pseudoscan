import test from 'node:test';
import assert from 'node:assert/strict';
import { nodeFacts, balanceSol } from '../src/flight/nodeInfo.js';

const tx = (sig, blockTime, dir, amount = 1e9) => ({ sig, blockTime, dir, amount, kind: 'sol', mint: null });
const flow = {
  address: 'ROOT',
  inflows: [
    { address: 'A', inCount: 2, outCount: 0, inSol: 3e9, outSol: 0, inMints: {}, outMints: {}, txs: [tx('s1', 100, 'in'), tx('s2', 300, 'in')] },
  ],
  outflows: [
    { address: 'B', inCount: 0, outCount: 1, inSol: 0, outSol: 5e9, inMints: {}, outMints: { MINT1: 7 }, txs: [tx('s3', 200, 'out')] },
  ],
};
const branch = {
  address: 'B',
  inflows: [{ address: 'ROOT', inCount: 1, outCount: 0, inSol: 5e9, outSol: 0, txs: [tx('s3', 200, 'in')] }],
  outflows: [{ address: 'C', inCount: 0, outCount: 3, outSol: 2e9, outMints: { MINT2: 1 }, txs: [tx('s4', 400, 'out')] }],
};

test('origin facts aggregate its own scan', () => {
  const f = nodeFacts('ROOT', { flow, branches: [] });
  assert.equal(f.scanned, true);
  assert.equal(f.inCount, 2);
  assert.equal(f.outCount, 1);
  assert.equal(f.firstSeen, 100);
  assert.equal(f.lastSeen, 300);
  assert.equal(f.counterparties, 2);
  assert.deepEqual(f.tokens.map((t) => t.mint), ['MINT1']);
});

test('expanded node uses its own branch scan, directions flipped for peers', () => {
  const f = nodeFacts('B', { flow, branches: [branch] });
  assert.equal(f.scanned, true);
  assert.equal(f.inCount, 1);
  assert.equal(f.outCount, 3);
  assert.equal(f.lastSeen, 400);
  assert.equal(f.counterparties, 2);
});

test('unexpanded counterparty flips the scan direction', () => {
  const f = nodeFacts('A', { flow, branches: [] });
  assert.equal(f.scanned, false);
  assert.equal(f.outCount, 2);
  assert.equal(f.solOut, 3e9);
  assert.equal(f.firstSeen, 100);
});

test('USD flow uses CoinGecko prices and PnL is attached when present', () => {
  const market = { tokens: { So11111111111111111111111111111111111111112: { priceUsd: 100 } }, wallets: { ROOT: { totalPnlUsd: 12 } } };
  const f = nodeFacts('ROOT', { flow, branches: [], market });
  assert.equal(f.usd, 800);
  assert.equal(f.pnl.totalPnlUsd, 12);
  assert.equal(nodeFacts('ROOT', { flow, branches: [] }).usd, null);
});

test('balance accepts raw lamports or the RPC response object', () => {
  assert.equal(balanceSol({ sol: 2e9 }), 2);
  assert.equal(balanceSol({ sol: { value: 1.5e9 } }), 1.5);
  assert.equal(balanceSol(null), null);
});
