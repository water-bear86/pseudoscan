import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { evaluate } from '../scripts/eval-links.mjs';
import { scoreLinks } from '../server/links.js';
import { createMarketEvidence, candidateMints } from '../server/linkMarket.js';

const dir = new URL('./fixtures/links-eval/', import.meta.url);

test('eval: no shown links on the legit-dev ChillHouse snapshot (28 before)', () => {
  const body = JSON.parse(fs.readFileSync(new URL('chillhouse-legit-dev.json', dir)));
  const r = scoreLinks(body);
  assert.equal(r.edges.length, 0);
  assert.equal(r.low.length, 0);
});

test('eval: precision on labelled pairs, sniper-only behaviour is not a cluster', () => {
  const out = evaluate();
  assert.equal(out.fp, 0);
  assert.equal(out.fn, 0);
  assert.ok(out.precision >= 0.9);
  const neg = out.labelled.find((p) => p.kind === 'negative');
  assert.equal(neg.found, false);
});

test('market evidence degrades to unavailable without CoinGecko access', async () => {
  const evidence = createMarketEvidence({
    replayFor: () => async () => { throw new Error('no key'); },
    geckoFor: () => null,
  });
  const r = await evidence(['BKfpBjtnRYpVLxEET781Vpz8TATzesc1DNFF7voxpump']);
  assert.equal(r.status, 'unavailable');
  assert.deepEqual(r.markets, []);
  const none = await evidence([]);
  assert.equal(none.status, 'none');
});

test('market evidence caches per mint', async () => {
  let calls = 0;
  const evidence = createMarketEvidence({
    replayFor: () => async (mint) => {
      calls++;
      return { symbol: 'T', pools: [{ created: 100 }], hasMore: false, trades: [{ time: 100, side: 'buy', address: mint, signature: 's', amount: 1, usd: 1, price: 1 }] };
    },
    geckoFor: () => ({ topHolders: async () => [] }),
  });
  const mint = 'BKfpBjtnRYpVLxEET781Vpz8TATzesc1DNFF7voxpump';
  assert.equal((await evidence([mint])).status, 'ok');
  await evidence([mint]);
  assert.equal(calls, 1);
});

test('candidate mints prefer pump.fun mints and skip stablecoins', () => {
  const body = { scans: [{ inflows: [{ mints: { EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 1, BKfpBjtnRYpVLxEET781Vpz8TATzesc1DNFF7voxpump: 1 } }], outflows: [] }] };
  assert.deepEqual(candidateMints(body), ['BKfpBjtnRYpVLxEET781Vpz8TATzesc1DNFF7voxpump']);
});
