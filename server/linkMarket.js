// CoinGecko market evidence for the dev connector.
//
// For each token that appears in the loaded graph, load its trade history
// (the same CoinGecko data the Replay view uses) plus CoinGecko top holders.
// Results are cached per mint so repeated connector requests do not spend the
// CoinGecko budget again. Any failure degrades to "unavailable"; the scorer
// then runs on funding, timing and identity only and the UI says so.

import { isAddress } from './names.js';

const TTL = 10 * 60_000;
const FAIL_TTL = 60_000;
export const MAX_MINTS = 3;
const MAX_BATCH = 4;

export function createMarketEvidence({ replayFor, geckoFor } = {}) {
  const cache = new Map(); // mint -> { until, value }
  const pending = new Map();

  async function loadMint(mint, cgKey) {
    const hit = cache.get(mint);
    if (hit && hit.until > Date.now()) return hit.value;
    if (pending.has(mint)) return pending.get(mint);
    const job = (async () => {
      const replay = replayFor?.(cgKey);
      if (!replay) return null;
      let data = null;
      for (let batch = 1; batch <= MAX_BATCH; batch++) {
        try {
          data = await replay(mint, batch);
        } catch (e) {
          if (batch > 1 && data) break; // keep what we have
          throw e;
        }
        if (!data?.hasMore) break;
        // Stop once the trades reach back to pool creation.
        const created = Math.min(...(data.pools || []).map((p) => p.created).filter(Number.isFinite));
        const first = Math.min(...(data.trades || []).map((t) => t.time));
        if (Number.isFinite(created) && first - created <= 120) break;
      }
      if (!data?.trades?.length) return null;
      let holders = [];
      try {
        holders = (await geckoFor?.(cgKey)?.topHolders(mint, 20)) || [];
      } catch {
        holders = [];
      }
      const created = Math.min(...(data.pools || []).map((p) => p.created).filter(Number.isFinite));
      return {
        mint,
        symbol: data.symbol || null,
        created: Number.isFinite(created) ? created : null,
        complete: !data.hasMore,
        trades: data.trades.map(({ time, side, address, signature, amount, usd, price }) => ({ time, side, address, signature, amount, usd, price })),
        holders: holders.map((h) => h.address).filter(Boolean),
      };
    })()
      .then((value) => {
        cache.set(mint, { until: Date.now() + (value ? TTL : FAIL_TTL), value });
        return value;
      })
      .catch(() => {
        cache.set(mint, { until: Date.now() + FAIL_TTL, value: null });
        return null;
      })
      .finally(() => pending.delete(mint));
    pending.set(mint, job);
    if (cache.size > 60) cache.delete(cache.keys().next().value);
    return job;
  }

  return async function marketEvidence(mints, cgKey) {
    const list = [...new Set((mints || []).filter(isAddress))].slice(0, MAX_MINTS);
    if (!list.length) return { status: 'none', markets: [], tokens: [] };
    const rows = await Promise.all(list.map((m) => loadMint(m, cgKey)));
    const markets = rows.filter(Boolean);
    return {
      status: markets.length ? (markets.length < list.length ? 'partial' : 'ok') : 'unavailable',
      markets,
      tokens: markets.map((m) => ({ mint: m.mint, symbol: m.symbol, trades: m.trades.length, launchCovered: m.created != null && Math.min(...m.trades.map((t) => t.time)) - m.created <= 120 })),
    };
  };
}

const STABLES = new Set([
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
  'So11111111111111111111111111111111111111112',
]);

// Candidate mints: those the client names, plus token mints seen in the scans,
// ranked by how many graph rows touched them. pump.fun mints first.
export function candidateMints(body = {}) {
  const counts = new Map();
  const bump = (m, n = 1) => {
    if (!isAddress(m) || STABLES.has(m)) return;
    counts.set(m, (counts.get(m) || 0) + n);
  };
  for (const m of Array.isArray(body.mints) ? body.mints : []) bump(m, 5);
  for (const scan of Array.isArray(body.scans) ? body.scans : [])
    for (const row of [...(scan?.inflows || []), ...(scan?.outflows || [])])
      for (const key of ['mints', 'inMints', 'outMints'])
        for (const m of Object.keys(row?.[key] || {})) bump(m);
  return [...counts.entries()]
    .sort((a, b) => Number(b[0].endsWith('pump')) - Number(a[0].endsWith('pump')) || b[1] - a[1])
    .map(([m]) => m);
}
