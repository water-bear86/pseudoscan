import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeTokenInfo,
  normalizeTokenData,
  normalizeTopHolders,
  normalizeWalletPnl,
  createGecko,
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
