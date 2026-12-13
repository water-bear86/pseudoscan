import { isAddress } from './names.js';
import { isSignature } from './transfers.js';

const ROOT = 'https://pro-api.coingecko.com/api/v3/onchain/networks/solana/';
const PAGE_BATCH = 12;
const MAX_PAGES = 60;
const TTL = 5 * 60_000;

export class ReplayError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// A mint can be the quote asset in another token's launch. Only include
// its own curve and destination, or the primary market for other tokens.
export function selectPools(mint, token, data) {
  const launch = token.launchpad_details;
  const destination = launch?.migrated_destination_pool_address;
  const eligible = data.filter(p => p.relationships?.base_token?.data?.id === 'solana_' + mint &&
    isAddress(p.attributes?.address));
  const dex = p => p.relationships.dex?.data?.id;
  const pool = p => ({
    address: p.attributes.address,
    dex: dex(p) || 'DEX',
    created: Date.parse(p.attributes.pool_created_at) / 1000 || null,
  });
  const curve = eligible.find(p => dex(p) === 'pump-fun');
  const pools = curve ? [pool(curve)] : [];
  if (isAddress(destination) && destination !== curve?.attributes.address) {
    const target = eligible.find(p => p.attributes.address === destination);
    pools.push(target ? pool(target) : {
      address: destination, dex: 'migration', created: Date.parse(launch.completed_at) / 1000 || null,
    });
  } else if (!curve || launch?.completed !== false) {
    const main = eligible.find(p => dex(p) === 'pumpswap') || (!curve && eligible[0]);
    if (main) pools.push(pool(main));
  }
  return pools;
}

export function normalizeTrade(item, mint, pool) {
  const a = item?.attributes;
  if (!a || !isAddress(a.tx_from_address) || !isSignature(a.tx_hash)) return null;
  const buy = a.to_token_address === mint;
  if (buy === (a.from_token_address === mint)) return null;
  const time = Math.floor(Date.parse(a.block_timestamp) / 1000);
  const amount = Number(buy ? a.to_token_amount : a.from_token_amount);
  const usd = Number(a.volume_in_usd);
  const price = Number(buy ? a.price_to_in_usd : a.price_from_in_usd) || usd / amount;
  if (!Number.isSafeInteger(time) || ![amount, usd, price].every(n => n > 0 && Number.isFinite(n))) return null;
  return { time, pool, side: buy ? 'buy' : 'sell', address: a.tx_from_address,
    signature: a.tx_hash, amount, usd, price };
}

export function createReplayService(key, request = fetch) {
  const cache = new Map();
  const pending = new Map();
  let budget = 180;
  let start = 0;

  async function read(path, signal) {
    if (Date.now() - start >= 60_000) {
      start = Date.now();
      budget = 180;
    }
    if (budget-- <= 0) throw new ReplayError(429, 'Replay is busy. Try again in a minute.');
    let response;
    try {
      response = await request(ROOT + path, {
        headers: { 'x-cg-pro-api-key': key, accept: 'application/json' },
        redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(9000)]),
      });
    } catch {
      throw new ReplayError(503, 'CoinGecko did not respond. Try again shortly.');
    }
    if (response.status === 429) throw new ReplayError(429, 'CoinGecko rate limit reached. Try again shortly.');
    if (response.status === 404) throw new ReplayError(404, 'No CoinGecko market found for this mint.');
    if ([401, 403].includes(response.status))
      throw new ReplayError(503, 'CoinGecko rejected Replay access. Check the server key and plan.');
    if (!response.ok) throw new ReplayError(502, 'CoinGecko could not return market data.');
    return response.json();
  }

  async function discover(mint, signal) {
    const [token, markets] = await Promise.all([
      read('tokens/' + mint, signal),
      read('tokens/' + mint + '/pools?include=base_token,quote_token', signal),
    ]);
    const info = token.data?.attributes;
    if (info?.address !== mint || !Array.isArray(markets.data))
      throw new ReplayError(502, 'CoinGecko returned incomplete token information.');
    const pools = selectPools(mint, info, markets.data);
    if (!pools.length) throw new ReplayError(404, 'No supported trading pool found for this mint.');
    return {
      mint, symbol: String(info.symbol || mint.slice(0, 6)).slice(0, 28),
      pools, scans: pools.map(() => ({ pages: 0, cursor: null, rows: [], ids: new Set(), skipped: 0 })),
      expires: Date.now() + TTL,
    };
  }

  async function scan(state, index, pages, signal) {
    const { mint, pools, scans } = state;
    const scan = scans[index];
    while (scan.pages < pages && (!scan.pages || scan.cursor)) {
      const qs = new URLSearchParams({ trading_period: '30d', per_page: '300' });
      if (scan.cursor) qs.set('cursor', scan.cursor);
      const page = await read('pools/' + pools[index].address + '/trades?' + qs, signal);
      if (!Array.isArray(page.data) || (page.meta?.next_cursor && page.meta.next_cursor === scan.cursor))
        throw new ReplayError(502, 'CoinGecko returned an incomplete trade page.');
      for (const entry of page.data) {
        // A routed transaction can contain more than one swap.
        if (entry?.id && scan.ids.has(entry.id)) continue;
        const row = normalizeTrade(entry, mint, index);
        if (entry?.id) scan.ids.add(entry.id);
        if (row) scan.rows.push(row);
        else scan.skipped++;
      }
      scan.pages++;
      scan.cursor = page.meta?.next_cursor || null;
    }
  }

  async function load(mint, batch) {
    const signal = AbortSignal.timeout(26_000);
    let state = cache.get(mint);
    if (!state || state.expires < Date.now()) state = await discover(mint, signal);
    const { symbol, pools, scans } = state;
    // A single request may advance by one batch per pool, even on deep links.
    const result = await Promise.allSettled(scans.map((s, i) =>
      scan(state, i, Math.min(s.pages + PAGE_BATCH, batch * PAGE_BATCH), signal)
    ));
    const trades = [];
    const warnings = [];
    let hasMore = false;
    let limited = false;
    scans.forEach((s, i) => {
      if (result[i].status === 'rejected') warnings.push('Some trade pages could not be read.');
      if (s.skipped) warnings.push(s.skipped + ' swaps lacked valid price or transaction data.');
      if (s.cursor) {
        limited = true;
        if (s.pages < MAX_PAGES) hasMore = true;
      }
      // CoinGecko returns newest first. Never count a cut-off second as complete.
      const boundary = s.cursor && s.rows.at(-1)?.time;
      const allInOneSecond = boundary && boundary === s.rows[0]?.time;
      if (allInOneSecond) warnings.push('The oldest second is incomplete.');
      for (let j = s.rows.length - 1; j >= 0; j--) {
        if (s.rows[j].time !== boundary || allInOneSecond) trades.push(s.rows[j]);
      }
    });
    if (!trades.length) {
      const failure = result.find(r => r.status === 'rejected');
      if (failure) throw failure.reason;
      throw new ReplayError(404, 'No usable trades in the past 30 days for these pools.');
    }
    cache.delete(mint);
    cache.set(mint, state);
    if (cache.size > 8) cache.delete(cache.keys().next().value);
    return {
      mint, symbol, pools, trades: trades.sort((a, b) => a.time - b.time),
      warnings: [...new Set(warnings)], limited, hasMore,
      batch: Math.ceil(Math.max(...scans.map(s => s.pages)) / PAGE_BATCH),
    };
  }

  return async (mint, batch = 1) => {
    if (!isAddress(mint)) throw new ReplayError(400, 'Enter a valid Solana mint.');
    if (!Number.isInteger(batch) || batch < 1 || batch > MAX_PAGES / PAGE_BATCH)
      throw new ReplayError(400, 'Invalid replay range.');
    if (!key) throw new ReplayError(503, 'Replay needs COINGECKO_API_KEY on the server.');
    if (pending.has(mint)) return pending.get(mint);
    if (pending.size >= 3) throw new ReplayError(429, 'Other replays are loading. Try again shortly.');
    const job = load(mint, batch).finally(() => pending.delete(mint));
    pending.set(mint, job);
    return job;
  };
}
