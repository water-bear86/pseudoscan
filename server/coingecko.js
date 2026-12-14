// CoinGecko long-tail market enrichment for PSEUDO.
//
// PSEUDO answers topology questions (who funded whom, which wallets cluster);
// this module answers the market questions that turn a graph into a story:
// what a token is worth, who holds it, and who is profiting from a position.
//
// All calls are read-only and go through CoinGecko's Pro onchain API. The
// client is budgeted and single-flight cached like replay.js, and every call
// degrades to `null` — a missing key, a 404 for an un-indexed mint, or a rate
// limit must never break a graph render.

import { isAddress } from './names.js';

const ROOT = 'https://pro-api.coingecko.com/api/v3/onchain/';
const TTL = 5 * 60_000;
const MAX_CACHE = 256;
const MAX_ITERMS = 40;

export class GeckoError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const num = (v) => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const str = (v, max = 200) =>
  typeof v === 'string' && v.trim() && !/[<>\p{Cc}\p{Bidi_Control}]/u.test(v)
    ? v.trim().slice(0, max)
    : null;

// CoinGecko serves token artwork from a small set of hosts. Only those pass.
export function imageUrl(value) {
  return typeof value === 'string' &&
    /^https:\/\/(assets|coin-images)\.coingecko\.com\/[A-Za-z0-9._~\/-]+$/.test(value)
    ? value
    : null;
}

const isAddressLike = (v) => typeof v === 'string' && isAddress(v);

// ------------------------- response normalizers (pure) ---------------------
// Exposed for the test suite: they map documented CoinGecko JSON to the flat
// shapes the graph renders. Each returns null when the payload is unusable.

export function normalizeTokenInfo(mint, body) {
  const a = body?.data?.attributes;
  if (!a || !isAddressLike(a.address) || a.address !== mint) return null;
  const dist = a.holders?.distribution_percentage || {};
  return {
    symbol: str(a.symbol, 40),
    name: str(a.name, 128),
    image: imageUrl(a.image),
    description: str(a.description, 2000),
    categories: Array.isArray(a.categories)
      ? a.categories.map((c) => str(c, 60)).filter(Boolean).slice(0, 8)
      : [],
    holdersCount: num(a.holders?.count),
    distribution: {
      top10: num(dist.top_10),
      '11_20': num(dist['11_20']),
      '21_40': num(dist['21_40']),
      rest: num(dist.rest),
    },
    developerAddress: isAddressLike(a.developer_address) ? a.developer_address : null,
    developerPct: num(a.developer_holding_percentage),
    isNsfw: a.is_nsfw === true,
    gtVerified: a.gt_verified === true,
  };
}

export function normalizeTokenData(body) {
  const a = body?.data?.attributes;
  if (!a) return null;
  const decimals = (() => {
    for (const key of ['decimals', 'decimal', 'decimal_place']) {
      const v = num(a[key]);
      if (Number.isInteger(v) && v >= 0 && v <= 255) return v;
    }
    return null;
  })();
  const price = num(a.price_usd) ?? num(a.price) ?? num(a.close) ?? null;
  return {
    decimals,
    priceUsd: price,
    marketCapUsd: num(a.market_cap_usd) ?? num(a.mcap) ?? num(a.market_cap) ?? null,
    fdvUsd: num(a.fdv_usd) ?? num(a.fully_diluted_valuation) ?? null,
    volumeUsd:
      num(a.volume_usd_h24) ?? num(a.volume_usd) ?? num(a.total_volume) ?? null,
    reserveUsd: num(a.total_reserve_in_usd) ?? null,
    totalSupply: num(a.total_supply) ?? null,
    circulatingSupply: num(a.circulating_supply) ?? null,
  };
}

export function normalizeTopHolders(body) {
  const a = body?.data?.attributes;
  if (!Array.isArray(a?.holders)) return null;
  const rows = [];
  for (const h of a.holders.slice(0, MAX_ITERMS)) {
    // A holder without a wallet address cannot be cross-checked against the
    // graph, so drop it rather than render a nameless percentage.
    if (!isAddressLike(h.address)) continue;
    rows.push({
      address: h.address,
      rank: Number.isInteger(h.rank) ? h.rank : rows.length + 1,
      amount: h.amount != null ? String(h.amount) : null,
      percentage: num(h.percentage),
      valueUsd: num(h.value),
      averageBuyUsd: num(h.average_buy_price_usd),
      buyCount: Number.isInteger(h.total_buy_count) ? h.total_buy_count : null,
      sellCount: Number.isInteger(h.total_sell_count) ? h.total_sell_count : null,
      realizedPnlUsd: num(h.realized_pnl_usd),
      unrealizedPnlUsd: num(h.unrealized_pnl_usd),
      realizedPnlPct: num(h.realized_pnl_percentage),
      unrealizedPnlPct: num(h.unrealized_pnl_percentage),
    });
  }
  return rows.length ? rows : null;
}

export function normalizeWalletPnl(body) {
  const a = body?.data?.attributes;
  if (!a) return null;
  const realized = num(a.total_realized_pnl_usd);
  const unrealized = num(a.total_unrealized_pnl_usd);
  const stats = (Array.isArray(a.token_stats) ? a.token_stats : []).filter(
    (t) => t && str(t.symbol) != null,
  );
  return {
    realizedPnlUsd: realized,
    unrealizedPnlUsd: unrealized,
    totalPnlUsd: realized != null || unrealized != null ? (realized ?? 0) + (unrealized ?? 0) : null,
    tokenCount: Number.isInteger(a.total_tokens) ? a.total_tokens : null,
    top: stats.slice(0, 6).map((t) => ({
      symbol: str(t.symbol, 40),
      realizedPnlUsd: num(t.realized_pnl_usd),
      unrealizedPnlUsd: num(t.unrealized_pnl_usd),
      averageBuyUsd: num(t.average_buy_price_usd),
      averageSellUsd: num(t.average_sell_price_usd),
      buyCount: Number.isInteger(t.total_buy_count) ? t.total_buy_count : null,
      sellCount: Number.isInteger(t.total_sell_count) ? t.total_sell_count : null,
    })),
  };
}

// ------------------------------ client -------------------------------------
export function createGecko(key, fetchFn = fetch) {
  key = typeof key === 'string' ? key.trim() : '';
  const cache = new Map();
  const pending = new Map();
  let budget = 0;
  let windowStart = 0;

  async function request(path, search = '') {
    if (!key) throw new GeckoError(401, 'No CoinGecko key.');
    if (Date.now() - windowStart >= 60_000) {
      windowStart = Date.now();
      budget = 250;
    }
    if (budget-- <= 0) throw new GeckoError(429, 'CoinGecko busy. Try again shortly.');
    let res;
    try {
      res = await fetchFn(ROOT + path + search, {
        headers: { 'x-cg-pro-api-key': key, accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.any([AbortSignal.timeout(12000)]),
      });
    } catch {
      throw new GeckoError(503, 'CoinGecko did not respond.');
    }
    if (res.status === 401 || res.status === 403)
      throw new GeckoError(res.status, 'CoinGecko rejected the key.');
    if (res.status === 429) throw new GeckoError(429, 'CoinGecko rate limit reached.');
    if (res.status === 404) throw new GeckoError(404, 'Not found.');
    if (!res.ok) throw new GeckoError(res.status, 'CoinGecko error ' + res.status + '.');
    return res.json();
  }

  // Single-flight cache; failures are cached only as their null result (no).
  const read = async (cacheKey, loader) => {
    const hit = cache.get(cacheKey);
    if (hit?.until > Date.now()) return hit.value;
    if (pending.has(cacheKey)) return pending.get(cacheKey);
    const job = loader()
      .then((value) => {
        if (value == null) return null;
        if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
        cache.set(cacheKey, { value, until: Date.now() + TTL });
        return value;
      })
      .catch(() => null)
      .finally(() => pending.delete(cacheKey));
    pending.set(cacheKey, job);
    return job;
  };

  const tokenInfo = (mint) =>
    read('info:' + mint, async () => normalizeTokenInfo(mint, await request('networks/solana/tokens/' + mint + '/info')));

  const tokenData = (mint) =>
    read('data:' + mint, async () => normalizeTokenData(await request('networks/solana/tokens/' + mint)));

  const topHolders = (mint, count = 10) =>
    read('holders:' + mint, async () =>
      normalizeTopHolders(
        await request('networks/solana/tokens/' + mint + '/top_holders?holders=' + count + '&include_pnl_details=true'),
      ),
    );

  const walletPnl = (address) =>
    read('pnl:' + address, async () =>
      normalizeWalletPnl(await request('wallets/' + address + '/pnl?networks=solana')),
    );

  // Static metadata + market data for a mint, merged for the graph. Two
  // requests share one cache entry so a render never fires them twice.
  const tokenMarket = (mint) =>
    read('market:' + mint, async () => {
      const [info, data, holders] = await Promise.all([
        tokenInfo(mint),
        tokenData(mint),
        topHolders(mint, 10),
      ]);
      if (!info && !data) return null;
      return { ...(info || {}), ...(data || {}), topHolders: holders || null };
    });

  return { tokenInfo, tokenData, topHolders, walletPnl, tokenMarket, hasKey: !!key };
}

// Orchestrate a bounded batch. `mints` and `wallets` are deduped, validated,
// and resolved with partial results — an unavailable token never blocks the
// rest of the batch.
export async function enrich(gecko, { mints = [], wallets = [] } = {}) {
  const uniqueMints = [...new Set((mints || []).filter(isAddress))].slice(0, 30);
  const uniqueWallets = [...new Set((wallets || []).filter(isAddress))].slice(0, 40);
  if (!gecko.hasKey)
    return {
      tokens: {},
      wallets: {},
      unavailable: !gecko.hasKey ? 'CoinGecko key not set.' : false,
    };
  const [tokenRows, walletRows] = await Promise.all([
    Promise.allSettled(uniqueMints.map((mint) => gecko.tokenMarket(mint))),
    Promise.allSettled(uniqueWallets.map((address) => gecko.walletPnl(address))),
  ]);
  const tokenMap = {};
  let unavailable = false;
  uniqueMints.forEach((mint, i) => {
    const row = tokenRows[i];
    if (row.status === 'fulfilled' && row.value) tokenMap[mint] = row.value;
    // A rejected mint is a signal other mints may also be un-indexed, not a hard failure.
    if (row.status === 'rejected') unavailable = true;
  });
  const walletMap = {};
  uniqueWallets.forEach((address, i) => {
    const row = walletRows[i];
    if (row.status === 'fulfilled' && row.value) walletMap[address] = row.value;
  });
  return { tokens: tokenMap, wallets: walletMap, unavailable };
}
