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
const MAX_HOLDERS = 40;
const MAX_ACTIVE = 8;
const MAX_WAITING = 48;

export class GeckoError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const num = (v) => {
  if (typeof v !== 'number' && (typeof v !== 'string' || !v.trim())) return null;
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
    priceUsd: price != null && price >= 0 ? price : null,
    marketCapUsd: num(a.market_cap_usd) ?? num(a.mcap) ?? num(a.market_cap) ?? null,
    fdvUsd: num(a.fdv_usd) ?? num(a.fully_diluted_valuation) ?? null,
    volumeUsd:
      num(a.volume_usd_h24) ?? num(a.volume_usd?.h24) ?? num(a.volume_usd) ?? num(a.total_volume) ?? null,
    reserveUsd: num(a.total_reserve_in_usd) ?? null,
    totalSupply: num(a.total_supply) ?? null,
    circulatingSupply: num(a.circulating_supply) ?? null,
  };
}

export function normalizeTopHolders(body) {
  const a = body?.data?.attributes;
  if (!Array.isArray(a?.holders)) return null;
  const rows = [];
  const seen = new Set();
  for (const [i, h] of a.holders.slice(0, MAX_HOLDERS).entries()) {
    // A holder without a wallet address cannot be cross-checked against the
    // graph, so drop it rather than render a nameless percentage.
    if (!isAddressLike(h?.address) || seen.has(h.address)) continue;
    seen.add(h.address);
    const percentage = num(h.percentage);
    rows.push({
      address: h.address,
      rank: Number.isInteger(h.rank) && h.rank > 0 ? h.rank : i + 1,
      amount: h.amount != null ? String(h.amount) : null,
      percentage: percentage != null && percentage >= 0 && percentage <= 100 ? percentage : null,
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
    totalPnlUsd: realized != null && unrealized != null ? num(realized + unrealized) : null,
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
  const waiting = [];
  let active = 0;
  let budget = 250;
  let windowStart = Date.now();

  // Limit all requests sharing a key, including concurrent graph expansions.
  async function request(path) {
    if (!key) throw new GeckoError(401, 'No CoinGecko key.');
    if (Date.now() - windowStart >= 60_000) {
      windowStart = Date.now();
      budget = 250;
    }
    if (budget <= 0 || waiting.length >= MAX_WAITING)
      throw new GeckoError(429, 'CoinGecko busy. Try again shortly.');
    budget--;
    const signal = AbortSignal.timeout(12_000);
    if (active < MAX_ACTIVE) active++;
    else await new Promise(resolve => waiting.push(resolve));
    try {
      signal.throwIfAborted();
      const res = await fetchFn(ROOT + path, {
        headers: { 'x-cg-pro-api-key': key, accept: 'application/json' },
        redirect: 'error',
        signal,
      });
      if (!res.ok) throw new GeckoError(res.status, 'CoinGecko error ' + res.status + '.');
      return await res.json();
    } finally {
      // Transfer this slot directly to the next waiter.
      if (waiting.length) waiting.shift()();
      else active--;
    }
  }

  // Cache each component with its actual retrieval time. A transient error
  // never poisons the market snapshot for other requests sharing this key.
  async function read(path, decode, onUnavailable) {
    const hit = cache.get(path);
    if (hit?.until > Date.now()) return hit;
    if (!pending.has(path)) {
      const job = request(path)
        .then(body => {
          const value = decode(body);
          if (value == null) throw new GeckoError(502, 'Malformed response.');
          return value;
        })
        .catch(error => {
          if (error instanceof GeckoError && error.status === 404) return null;
          throw error;
        })
        .then(value => {
          const fetchedAt = Date.now();
          const row = { value, fetchedAt, until: fetchedAt + (value == null ? 30_000 : TTL) };
          if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
          cache.set(path, row);
          return row;
        })
        .finally(() => pending.delete(path));
      pending.set(path, job);
    }
    try {
      return await pending.get(path);
    } catch {
      onUnavailable?.();
      return { value: null, fetchedAt: null };
    }
  }

  const tokenInfo = (mint, fail) =>
    read('networks/solana/tokens/' + mint + '/info', body => normalizeTokenInfo(mint, body), fail);
  const tokenData = (mint, fail) =>
    read('networks/solana/tokens/' + mint, body => {
      const address = body?.data?.attributes?.address;
      return address != null && address !== mint ? null : normalizeTokenData(body);
    }, fail);
  const topHolders = (mint, count = 10, fail) =>
    read('networks/solana/tokens/' + mint + '/top_holders?holders=' + count + '&include_pnl_details=true',
      body => Array.isArray(body?.data?.attributes?.holders) ? normalizeTopHolders(body) || [] : null, fail);

  async function walletPnl(address, fail) {
    const row = await read('wallets/' + address + '/pnl?networks=solana', body => {
      const id = body?.data?.attributes?.wallet_address;
      return id != null && id !== address ? null : normalizeWalletPnl(body);
    }, fail);
    return row.value;
  }

  async function tokenMarket(mint, fail) {
    const [info, data, holders] = await Promise.all([
      tokenInfo(mint, fail), tokenData(mint, fail), topHolders(mint, 10, fail),
    ]);
    if (!info.value && !data.value && !holders.value?.length) return null;
    const sources = [info, data, holders].filter(row => row.value != null);
    return {
      ...info.value, ...data.value,
      topHolders: holders.value,
      fetchedAt: Math.min(...sources.map(row => row.fetchedAt)),
    };
  }

  // A graph needs prices and decimals, not a separate holder report per
  // token. Sorting makes identical selections share the same request.
  async function quotes(mints, fail) {
    if (!mints.length) return {};
    const wanted = new Set(mints);
    const row = await read('networks/solana/tokens/multi/' + [...wanted].sort().join(','), body => {
      if (!Array.isArray(body?.data)) return null;
      const tokens = {};
      for (const data of body.data) {
        const a = data?.attributes;
        if (!wanted.has(a?.address)) continue;
        tokens[a.address] = { ...normalizeTokenData({ data }), symbol: str(a.symbol, 40) };
      }
      return tokens;
    }, fail);
    const result = {};
    for (const [mint, token] of Object.entries(row.value || {}))
      result[mint] = { ...token, fetchedAt: row.fetchedAt };
    return result;
  }

  return {
    tokenInfo: async mint => (await tokenInfo(mint)).value,
    tokenData: async mint => (await tokenData(mint)).value,
    topHolders: async (mint, count) => (await topHolders(mint, count)).value,
    walletPnl, tokenMarket, quotes, hasKey: !!key,
  };
}

// Keep successful rows even when another source fails. A 404 indicates
// missing coverage, while a provider or transport failure sets unavailable.
export async function enrich(gecko, { mints = [], wallets = [], quotesOnly = false } = {}) {
  if (!gecko.hasKey) return { tokens: {}, wallets: {}, unavailable: 'CoinGecko key not set.' };
  const uniqueMints = [...new Set((mints || []).filter(isAddressLike))].slice(0, 30);
  const uniqueWallets = [...new Set((wallets || []).filter(isAddressLike))].slice(0, 40);
  let unavailable = false;
  const failed = () => { unavailable = true; };
  async function collect(addresses, lookup) {
    const result = {};
    const entries = addresses.values();
    async function next() {
      for (const address of entries) {
        try {
          const row = await lookup(address, failed);
          if (row) result[address] = row;
        } catch {
          failed();
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(6, addresses.length) }, next));
    return result;
  }
  const [tokens, walletMap] = await Promise.all([
    quotesOnly === true
      ? gecko.quotes(uniqueMints, failed)
      : collect(uniqueMints, gecko.tokenMarket),
    collect(uniqueWallets, gecko.walletPnl),
  ]);
  return { tokens, wallets: walletMap, unavailable };
}
