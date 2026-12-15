import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeTokenInfo,
  normalizeTokenData,
  normalizeTopHolders,
  normalizeWalletPnl,
  createGecko,
  enrich,
  imageUrl,
} from '../server/coingecko.js';

const MINT = 'GkyPYa7NnCFbduLknCfBfP7p8564X1VZhwZYJ6CZpump';
const WALLET = 'DjM7Tu7whh6P3pGVBfDzwXAx2zaw51GJWrJE3PwtuN7s';

test('normalizeTokenInfo flattens documented metadata', () => {
  const info = normalizeTokenInfo(MINT, {
    data: {
      attributes: {
        address: MINT,
        symbol: 'CHILLHOUSE',
        name: 'Chill House',
        image: 'https://assets.coingecko.com/coins/images/1/logo.png',
        description: 'A house that chills.',
        categories: ['Meme', 'Solana Ecosystem'],
        holders: {
          count: 5123,
          distribution_percentage: { top_10: '61.9', '11_20': '12.1', '21_40': '9.4', rest: '16.6' },
        },
        developer_address: WALLET,
        developer_holding_percentage: '6.2',
        is_nsfw: false,
        gt_verified: false,
      },
    },
  });
  assert.equal(info.symbol, 'CHILLHOUSE');
  assert.equal(info.name, 'Chill House');
  assert.equal(info.holdersCount, 5123);
  assert.equal(info.distribution.top10, 61.9);
  assert.equal(info.distribution['11_20'], 12.1);
  assert.equal(info.developerAddress, WALLET);
  assert.equal(info.developerPct, 6.2);
});

test('normalizeTokenInfo rejects a mismatched address and script text', () => {
  assert.equal(normalizeTokenInfo(MINT, { data: { attributes: { address: 'other' } } }), null);
  const xss = normalizeTokenInfo(MINT, {
    data: { attributes: { address: MINT, symbol: '<script>alert(1)</script>' } },
  });
  assert.equal(xss.symbol, null);
});

test('normalizeTokenData reads price, market cap and each decimal key', () => {
  const viaDecimal = normalizeTokenData({
    data: { attributes: { price_usd: '0.00042', market_cap_usd: '120000', decimal: 6, volume_usd_h24: '5000' } },
  });
  assert.equal(viaDecimal.priceUsd, 0.00042);
  assert.equal(viaDecimal.marketCapUsd, 120000);
  assert.equal(viaDecimal.decimals, 6);

  const viaDecimals = normalizeTokenData({ data: { attributes: { price: '4.2', decimals: 9 } } });
  assert.equal(viaDecimals.priceUsd, 4.2);
  assert.equal(viaDecimals.decimals, 9);
});

test('normalizeTopHolders drops non-wallet rows and parses PnL details', () => {
  const rows = normalizeTopHolders({
    data: {
      attributes: {
        holders: [
          {
            rank: 1,
            address: WALLET,
            percentage: '31.0041',
            value: '6157733.22',
            realized_pnl_usd: '100.5',
            unrealized_pnl_usd: '-5.25',
            average_buy_price_usd: '0.01',
            total_buy_count: 3,
            total_sell_count: 0,
          },
          { rank: 2, address: 'not-a-base58-address', percentage: '9' },
        ],
      },
    },
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].address, WALLET);
  assert.equal(rows[0].percentage, 31.0041);
  assert.equal(rows[0].valueUsd, 6157733.22);
  assert.equal(rows[0].realizedPnlUsd, 100.5);
  assert.equal(rows[0].unrealizedPnlUsd, -5.25);
  assert.equal(rows[0].buyCount, 3);
});

test('normalizeWalletPnl flattens totals and per-token stats', () => {
  const pnl = normalizeWalletPnl({
    data: {
      attributes: {
        wallet_address: WALLET,
        total_realized_pnl_usd: '1284.52',
        total_unrealized_pnl_usd: '-312.90',
        total_tokens: 2,
        networks: [],
        token_stats: [
          {
            symbol: 'BONK',
            realized_pnl_usd: '540',
            unrealized_pnl_usd: null,
            average_buy_price_usd: '0.01',
            total_buy_count: 5,
            total_sell_count: 2,
          },
        ],
      },
    },
  });
  assert.equal(pnl.realizedPnlUsd, 1284.52);
  assert.equal(pnl.unrealizedPnlUsd, -312.9);
  assert.equal(pnl.totalPnlUsd, 971.62);
  assert.equal(pnl.tokenCount, 2);
  assert.equal(pnl.top[0].symbol, 'BONK');
  assert.equal(pnl.top[0].buyCount, 5);
});

test('createGecko degrades to null without a key, caches and single-flights with one', async () => {
  const noKey = createGecko('');
  assert.equal(noKey.hasKey, false);
  assert.equal(await noKey.tokenInfo(MINT), null);

  let calls = 0;
  const fetchFn = async () => {
    calls += 1;
    return Response.json({ data: { attributes: { address: MINT, symbol: 'CHILL', name: 'Chill' } } });
  };
  const g = createGecko('test-key', fetchFn);
  const a = await g.tokenInfo(MINT);
  const b = await g.tokenInfo(MINT);
  assert.equal(a.symbol, 'CHILL');
  assert.equal(b.symbol, 'CHILL');
  assert.equal(calls, 1);
});

test('imageUrl only accepts CoinGecko asset hosts', () => {
  assert.equal(imageUrl('https://assets.coingecko.com/coins/images/1/large/x.png'), 'https://assets.coingecko.com/coins/images/1/large/x.png');
  assert.equal(imageUrl('https://coin-images.coingecko.com/x.png'), 'https://coin-images.coingecko.com/x.png');
  assert.equal(imageUrl('javascript:alert(1)'), null);
  assert.equal(imageUrl('https://evil.example/x.png'), null);
});

const SOL = 'So11111111111111111111111111111111111111112';
const attrs = attributes => Response.json({ data: { attributes } });

test('quote mode coalesces unordered mints, filters unrelated addresses and fetches requested PnL', async () => {
  const calls = [];
  const client = createGecko('mock', async url => {
    calls.push(url);
    if (url.includes('/wallets/')) return attrs({
      wallet_address: WALLET, total_realized_pnl_usd: '35', total_unrealized_pnl_usd: '-3',
    });
    return Response.json({ data: [
      { attributes: { address: SOL, decimals: 9, symbol: 'SOL', price_usd: '156.5' } },
      { attributes: { address: MINT, price_usd: '0.2', volume_usd: { h24: '3.2' } } },
      { attributes: { address: WALLET, decimals: 6, price_usd: '1' } },
    ] });
  });
  const before = Date.now();
  const [a, b] = await Promise.all([
    enrich(client, { quotesOnly: true, mints: [MINT, SOL, MINT, 'bad'], wallets: [WALLET, WALLET] }),
    enrich(client, { quotesOnly: true, mints: [SOL, MINT] }),
  ]);
  assert.equal(calls.length, 2);
  assert.ok(calls.includes('https://pro-api.coingecko.com/api/v3/onchain/networks/solana/tokens/multi/' + MINT + ',' + SOL));
  assert.deepEqual(a.tokens, b.tokens);
  assert.equal(a.tokens[WALLET], undefined);
  assert.equal(a.tokens[SOL].priceUsd, 156.5);
  assert.equal(a.tokens[SOL].decimals, 9);
  assert.ok(a.tokens[SOL].fetchedAt >= before);
  assert.equal(a.tokens[MINT].decimals, null);
  assert.equal(a.tokens[MINT].volumeUsd, 3.2);
  assert.equal(a.wallets[WALLET].totalPnlUsd, 32);
  assert.equal(a.unavailable, false);
  assert.deepEqual((await enrich(client, { quotesOnly: true, mints: [SOL, MINT] })).tokens, a.tokens);
  assert.equal(calls.length, 2);
});

test('a failed holder lookup is partial and recoverable without refetching metadata', async () => {
  let calls = 0;
  let offline = true;
  const client = createGecko('mock', async url => {
    calls++;
    if (url.endsWith('/info')) return attrs({ address: MINT, symbol: 'ABC' });
    if (url.includes('/top_holders')) {
      if (offline) return new Response(null, { status: 429 });
      return attrs({ holders: [{ address: WALLET, percentage: '2.9' }] });
    }
    return attrs({ address: MINT, decimals: 6, price_usd: '0.1' });
  });
  const partial = await enrich(client, { mints: [MINT] });
  assert.equal(partial.unavailable, true);
  assert.equal(partial.tokens[MINT].priceUsd, 0.1);
  assert.equal(partial.tokens[MINT].symbol, 'ABC');
  assert.equal(partial.tokens[MINT].topHolders, null);
  assert.ok(Number.isSafeInteger(partial.tokens[MINT].fetchedAt));
  offline = false;
  const live = await enrich(client, { mints: [MINT] });
  assert.equal(live.unavailable, false);
  assert.equal(live.tokens[MINT].topHolders[0].address, WALLET);
  assert.equal(live.tokens[MINT].fetchedAt, partial.tokens[MINT].fetchedAt);
  assert.equal(calls, 4);
});

test('missing coverage is distinct from a timeout, missing key, malformed payload or provider outage', async () => {
  const missing = createGecko('mock', async () => new Response(null, { status: 404 }));
  const none = await enrich(missing, { mints: [MINT], wallets: [WALLET] });
  assert.deepEqual(none, { tokens: {}, wallets: {}, unavailable: false });
  for (const client of [
    createGecko('', () => assert.fail('unexpected request')),
    createGecko('mock', async () => { throw new Error('timeout'); }),
    createGecko('mock', async () => Response.json({})),
    createGecko('mock', async () => new Response(null, { status: 503 })),
  ]) {
    for (const quotesOnly of [true, false]) {
      const result = await enrich(client, { mints: [MINT], wallets: [WALLET], quotesOnly });
      assert.ok(result.unavailable);
      assert.deepEqual(result.tokens, {});
      assert.deepEqual(result.wallets, {});
    }
  }
});

test('partial PnL and malformed numeric data never create fake totals or prices', () => {
  for (const value of [null, '', ' ', false, ['2'], undefined]) {
    const pnl = normalizeWalletPnl({ data: { attributes: {
      total_realized_pnl_usd: '5', total_unrealized_pnl_usd: value,
    } } });
    assert.equal(pnl.totalPnlUsd, null);
    assert.equal(pnl.realizedPnlUsd, 5);
    assert.equal(normalizeTokenData({ data: { attributes: { price_usd: value } } }).priceUsd, null);
  }
  assert.equal(normalizeWalletPnl({ data: { attributes: {
    total_realized_pnl_usd: '0', total_unrealized_pnl_usd: '0',
  } } }).totalPnlUsd, 0);
  const rows = normalizeTopHolders({ data: { attributes: { holders: [
    null, { address: WALLET, percentage: '103' }, { address: WALLET, percentage: '3' },
  ] } } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].percentage, null);
  assert.equal(rows[0].rank, 2);
});

test('requests stay bounded and the quote endpoint receives at most 30 unique mints', async () => {
  const ids = Array.from('123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkm', c => '1'.repeat(31) + c);
  let peak = 0;
  let active = 0;
  let quotes = [];
  const client = createGecko('mock', async url => {
    active++;
    peak = Math.max(peak, active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    if (url.includes('/multi/')) {
      quotes = url.split('/multi/')[1].split(',');
      return Response.json({ data: [] });
    }
    return attrs({ total_realized_pnl_usd: 0, total_unrealized_pnl_usd: 0 });
  });
  const [a, b] = await Promise.all([
    enrich(client, { quotesOnly: true, mints: ids, wallets: ids.slice(0, 20) }),
    enrich(client, { quotesOnly: true, wallets: ids.slice(20) }),
  ]);
  assert.equal(peak, 8);
  assert.equal(quotes.length, 30);
  assert.equal(Object.keys(a.wallets).length + Object.keys(b.wallets).length, ids.length);
  assert.equal(a.unavailable || b.unavailable, false);
});
