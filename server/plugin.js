// Shared by the development server and the standalone production server.

import { traceFunding, FundingError } from './funding.js';
import { createReplayService, ReplayError } from './replay.js';
import { createGecko, enrich } from './coingecko.js';
import { createLinkService } from './links.js';
import { createMarketEvidence } from './linkMarket.js';
import { randomUUID } from 'node:crypto';
import { crawl } from './crawl.js';
import { findPath } from './pathfind.js';
import { getNeighbors } from './graph.js';
import { rpc, DEFAULT_RPC_URL, getBalance, getTokenAccountsByOwner } from './rpc.js';
import { transactionReceipt, isSignature, TOKEN_PROGRAM, TOKEN_2022, KNOWN_MINT } from './transfers.js';
import { lookupLaunch } from './launchLookup.js';
import { traceOnward } from './trace.js';
import { observeLaunches, knownCreator, creatorProfile } from './creators.js';
import { aliasesFor } from './identities.js';
import { resolveNames, resolveAddress, isAddress } from './names.js';

const json = (res, code, obj) => {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(obj));
};

async function readBody(req) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 32768) throw new Error('Request too large');
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString());
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid body');
  return body;
}

// Keep a small working set of public mainnet results. Concurrent requests for
// the same evidence share the provider call, including when that call fails.
function responseCache() {
  const saved = new Map();
  const pending = new Map();
  return async (res, key, ttl, read, valid) => {
    if (!key) return json(res, 200, await read());
    const hit = saved.get(key);
    if (hit?.until > Date.now()) {
      res.setHeader('X-Pseudo-Cache', 'HIT');
      return json(res, 200, hit.value);
    }
    saved.delete(key);
    let job = pending.get(key);
    res.setHeader('X-Pseudo-Cache', job ? 'SHARED' : 'MISS');
    if (!job) {
      job = read().then(value => {
        if (valid(value) && Buffer.byteLength(JSON.stringify(value)) <= 128 * 1024) {
          if (saved.size >= 160) saved.delete(saved.keys().next().value);
          saved.set(key, { value, until: Date.now() + ttl });
        }
        return value;
      }).finally(() => pending.delete(key));
      pending.set(key, job);
    }
    return json(res, 200, await job);
  };
}

function requestBudget() {
  const clients = new Map();
  let reset = 0;
  let total = 0;
  return (req, path) => {
    const now = Date.now();
    if (now >= reset) {
      reset = now + 60_000;
      total = 0;
      clients.clear();
    }
    const ip = req.headers['x-forwarded-for']?.split(',').at(-1).trim() || req.socket.remoteAddress;
    const cost = path === '/api/path' || path === '/api/crawl' ? 25 :
      path === '/api/funding' ? 15 : path.startsWith('/api/creator/') ? 2 : 5;
    const count = (clients.get(ip) || 0) + cost;
    if (count > 240 || total + cost > 2400) return false;
    total += cost;
    clients.set(ip, count);
    return true;
  };
}

// Key caches only by public mainnet signature. Never reuse a custom RPC's
// answer in a different session or include a private endpoint in an error.
const receipts = new Map();
async function receiptFor(signature, endpoint) {
  if (!endpoint && receipts.has(signature)) return receipts.get(signature);
  const tx = await rpc(
    'getTransaction',
    [
      signature,
      {
        commitment: 'finalized',
        encoding: 'jsonParsed',
        maxSupportedTransactionVersion: 1,
      },
    ],
    endpoint,
    { signal: AbortSignal.timeout(10000) },
  );
  if (!tx) return null;
  if (tx.transaction?.signatures?.[0] !== signature) throw new Error('Receipt mismatch');
  const data = transactionReceipt(tx);
  if (!endpoint) {
    observeLaunches([tx]);
    if (receipts.size >= 96) receipts.delete(receipts.keys().next().value);
    receipts.set(signature, data);
  }
  return data;
}

async function handleLookup(body, res, path, cached) {
  const launch = path === '/api/launch';
  const funding = path === '/api/funding';
  const { signature, mint, account, rpcUrl } = body || {};
  if ((launch || funding) && !isAddress(mint))
    return json(res, 400, { error: 'Enter a valid Solana token mint address.' });
  if ((!launch || signature != null) && !isSignature(signature))
    return json(res, 400, {
      error: 'Check the transaction signature. Paste the full Solana transaction ID.',
    });
  try {
    const key = !rpcUrl && (funding || launch) && [path, mint, signature].join(':');
    if (funding)
      return await cached(res, key, 300_000, () => traceFunding(mint, signature, rpcUrl),
        data => data.funding && !data.interrupted);
    if (launch)
      return await cached(res, key, 60_000, () => lookupLaunch(mint, rpcUrl, signature || undefined),
        data => !!data.signature);
    const receipt = await receiptFor(signature, rpcUrl || undefined);
    if (!receipt)
      return json(res, 404, {
        error: 'No finalized transaction found. Check the signature or try an RPC with more history.',
      });
    if (account === undefined) return json(res, 200, receipt);
    const item = receipt.recipients.find((r) => r.account === account && r.mint === mint);
    if (!item)
      return json(res, 400, {
        error: 'This account and asset did not receive a transfer in the transaction.',
      });
    const result = await traceOnward(receipt, item, rpcUrl || undefined);
    return json(res, 200, result);
  } catch (e) {
    if (e instanceof FundingError) return json(res, e.status, { error: e.message });
    if (e.message?.startsWith('This transaction failed.')) return json(res, 422, { error: 'This transaction failed.' });
    return json(res, 502, {
      error: launch
        ? 'Could not verify the launch. Check your RPC and try again.'
        : 'Could not read the transaction. Check your RPC or retry.',
    });
  }
}

async function account(address, rpcUrl) {
  const sol = await getBalance(address, rpcUrl);
  const tokens = [];
  for (const prog of [TOKEN_PROGRAM, TOKEN_2022]) {
    const res = await getTokenAccountsByOwner(address, prog, rpcUrl);
    for (const a of res.value || []) {
      const d = a.account?.data?.parsed?.info;
      const ui = Number(d?.tokenAmount?.uiAmount || 0);
      if (ui <= 0) continue;
      tokens.push({
        mint: d.mint,
        symbol: KNOWN_MINT[d.mint] || null,
        uiAmountString: d.tokenAmount?.uiAmountString ?? String(ui),
      });
    }
  }
  tokens.sort((a, b) => Number(b.uiAmountString) - Number(a.uiAmountString));
  return { sol, tokens: tokens.slice(0, 20) };
}

export function pseudoApi() {
  const mount = async (server) => {
    const { loadEnv } = await import('vite');
    const { COINGECKO_API_KEY } = loadEnv(server.config.mode, server.config.root, 'COINGECKO_API_KEY');
    server.middlewares.use(createApi({ coinGeckoKey: COINGECKO_API_KEY, hosted: !!server.config.isPreview }));
  };
  return { name: 'psuedo-api', configureServer: mount, configurePreviewServer: mount };
}

// Solana Blink (Actions) payload for a token analysis. A GET returns a card —
// title, a grounded market summary, and an "Open in PSEUDO" external link — so
// sharing the action URL unfurls as a Blink on supporting clients (X, Phantom).
function actionBase(req) {
  const host = req.headers.host || 'pseudoscan.xyz';
  const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
  return `${proto}://${host}`;
}

function compactUsd(n) {
  const sign = n < 0 ? '-' : '';
  const a = Math.abs(n);
  return sign + (a >= 1e9 ? (a / 1e9).toFixed(2) + 'B' : a >= 1e6 ? (a / 1e6).toFixed(2) + 'M' : a >= 1e3 ? (a / 1e3).toFixed(1) + 'k' : a.toFixed(2));
}

async function tokenAction(mint, gecko, base) {
  const open = `${base}/?mint=${encodeURIComponent(mint)}`;
  const icon = `${base}/pseudo-mark.svg`;
  const generic = {
    icon,
    title: 'Solana token',
    description: 'Trace who is behind this token on PSEUDO.',
    label: 'Open in PSEUDO',
    links: { actions: [{ label: 'Open in PSEUDO', href: open }] },
  };
  let m = null;
  try {
    m = await gecko.tokenMarket(mint);
  } catch {
    return generic;
  }
  if (!m) return generic;
  const name = m.name || m.symbol || 'Solana token';
  const top = m.topHolders || [];
  const conc = top.reduce((s, h) => s + (h.percentage || 0), 0);
  const bits = [];
  if (m.priceUsd != null) {
    const p = m.priceUsd >= 1 ? '$' + m.priceUsd.toFixed(2) : m.priceUsd >= 0.01 ? '$' + m.priceUsd.toFixed(4) : '$' + m.priceUsd.toExponential(2);
    bits.push(p);
  }
  if (m.marketCapUsd != null) bits.push('mcap $' + compactUsd(m.marketCapUsd));
  if (m.holdersCount != null) bits.push(m.holdersCount.toLocaleString() + ' holders');
  bits.push('trace creator, funders & holders');
  const description =
    bits.join(' · ') + (top.length ? ` — top ${top.length} wallets hold ${conc.toFixed(1)}% of supply.` : '.');
  return {
    icon: m.image || icon,
    title: name + (m.symbol && m.symbol !== name ? ` (${m.symbol})` : ''),
    description,
    label: 'Open in PSEUDO',
    links: { actions: [{ label: 'Open in PSEUDO', href: open }] },
  };
}

export function createApi({ hosted = false, coinGeckoKey } = {}) {
  // One CoinGecko client (market + replay) per resolved key. The server key is
  // the default; a dev can supply their own per-request without restarting.
  const envKey = coinGeckoKey || '';
  const services = new Map();
  const getServices = (key) => {
    const k = (key || envKey || '').trim();
    if (!services.has(k)) services.set(k, { gecko: createGecko(k), replay: createReplayService(k) });
    return services.get(k);
  };
  const marketEvidence = createMarketEvidence({
    replayFor: (k) => getServices(k).replay,
    geckoFor: (k) => getServices(k).gecko,
  });
  const linkService = createLinkService({ marketEvidence });
  const jobs = new Map();
  const cached = responseCache();
  const allow = requestBudget();
  let active = 0;
  let runningJobs = 0;
  const busy = res => json(res, 429, { error: 'Other searches are running. Try again shortly.' });
  return async (req, res, next) => {
    if (!req.url.startsWith('/api/')) return next();
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    if (p === '/api/health') {
      return json(res, 200, hosted ? { ok: true } : { ok: true, rpc: new URL(DEFAULT_RPC_URL).origin });
    }
    if (hosted && req.headers['sec-fetch-site'] === 'cross-site' && !p.startsWith('/api/actions/'))
      return json(res, 403, { error: 'Open this search on PSEUDO.' });
    if (p.startsWith('/api/actions/token/') && req.method === 'GET') {
      const mint = p.slice('/api/actions/token/'.length);
      if (!isAddress(mint)) return json(res, 400, { error: 'Invalid token mint.' });
      try {
        return json(res, 200, await tokenAction(mint, getServices().gecko, actionBase(req)));
      } catch {
        return json(res, 502, { error: 'Unavailable.' });
      }
    }
    if (p.startsWith('/api/job/') && req.method === 'GET') {
      const job = jobs.get(p.slice('/api/job/'.length));
      if (!job) return json(res, 404, { error: 'job not found' });
      return json(res, 200, job);
    }
    if (active >= 20 || (hosted && !allow(req, p))) return busy(res);
    active++;
    try {
      let params = {};
      if (req.method === 'POST') {
        try {
          params = await readBody(req);
        } catch {
          return json(res, 400, { error: 'Expected a JSON object up to 32 KB.' });
        }
      }
      if (hosted && (url.searchParams.has('rpc') || url.searchParams.has('rpcUrl') ||
          params.rpcUrl != null || params.rpc != null))
        return json(res, 403, { error: 'Custom RPC endpoints are disabled.' });
      const rpcUrl = (params.rpcUrl ?? url.searchParams.get('rpc')) || undefined;
      if (rpcUrl && (typeof rpcUrl !== 'string' || rpcUrl.length > 2048 ||
          !URL.canParse(rpcUrl) || new URL(rpcUrl).protocol !== 'https:'))
        return json(res, 400, { error: 'Use an HTTPS Solana RPC endpoint.' });
      // A dev can bring their own CoinGecko key in the settings panel; the
      // hosted server always uses its own key and never accepts one from a
      // browser, so the secret is not logged or forwarded.
      const cgKey = hosted ? undefined : ((params.cgKey ?? url.searchParams.get('cgKey')) || '').trim() || undefined;

      if (p === '/api/replay' && req.method === 'GET') {
        try {
          const data = await getServices(cgKey).replay(url.searchParams.get('mint'), Number(url.searchParams.get('batch') || 1));
          return json(res, 200, data);
        } catch (e) {
          if (e instanceof ReplayError) return json(res, e.status, { error: e.message });
          return json(res, 502, { error: 'Unable to load this replay. Try again shortly.' });
        }
      }

      if (p === '/api/enrich' && req.method === 'POST') {
        const mints = Array.isArray(params.mints) ? params.mints : [];
        const wallets = Array.isArray(params.wallets) ? params.wallets : [];
        if (mints.length > 30 || wallets.length > 40 || mints.length + wallets.length > 70)
          return json(res, 400, { error: 'Too many items to enrich at once.' });
        try {
          return json(res, 200, await enrich(getServices(cgKey).gecko, { mints, wallets }));
        } catch {
          return json(res, 502, { error: 'Market enrichment is unavailable.' });
        }
      }

      if (p === '/api/links' && req.method === 'POST') {
        if (!Array.isArray(params.nodes) || !Array.isArray(params.scans))
          return json(res, 400, { error: 'Send the loaded graph nodes and scans.' });
        try {
          return json(res, 200, await linkService(params, rpcUrl, cgKey));
        } catch {
          return json(res, 200, { edges: [], partial: true, error: 'Connector unavailable.' });
        }
      }

      if (req.method === 'POST' && ['/api/trace', '/api/launch', '/api/funding'].includes(p)) {
        return await handleLookup({ ...params, rpcUrl }, res, p, cached);
      }

      if (p.startsWith('/api/account/')) {
        const address = p.split('/').pop();
        if (!isAddress(address)) return json(res, 400, { error: 'Invalid address' });
        return json(res, 200, await account(address, rpcUrl));
      }

      if (p === '/api/names' && req.method === 'POST') {
        if (params.addresses?.length > 120) return json(res, 400, { error: 'Too many addresses' });
        const ids = Array.isArray(params?.addresses)
          ? [...new Set(params.addresses.filter(isAddress))]
          : [];
        const [names, aliases] = await Promise.all([resolveNames(ids), aliasesFor(ids)]);
        for (const id of ids) {
          const creator = knownCreator(id);
          if (aliases[id] || creator?.label)
            names[id] = {
              ...names[id],
              aliases: aliases[id] || [],
              creator: creator?.label ? creator : null,
            };
        }
        return json(res, 200, names);
      }

      if (p.startsWith('/api/creator/') && req.method === 'GET') {
        const address = p.slice('/api/creator/'.length);
        if (!isAddress(address)) return json(res, 400, { error: 'Invalid address' });
        try {
          const [creator, aliases] = await Promise.all([creatorProfile(address), aliasesFor([address])]);
          return json(res, 200, { creator, aliases: aliases[address] || [] });
        } catch {
          return json(res, 503, { error: 'Creator lookup unavailable' });
        }
      }

      if (p === '/api/neighbors' && req.method === 'GET') {
        const address = url.searchParams.get('address') || '';
        if (!isAddress(address)) return json(res, 400, { error: 'Invalid address' });
        return await cached(res, !rpcUrl && 'neighbors:' + address, 30_000, async () => {
          const neighbors = await getNeighbors(address, new Set(), { rpcUrl, shallow: false });
          const inflows = neighbors.filter((n) => (n.inCount || 0) > 0);
          const outflows = neighbors.filter((n) => (n.outCount || 0) > 0);
          return { address, inflows, outflows };
        }, data => data.inflows.length + data.outflows.length > 0);
      }

      if (p.startsWith('/api/resolve/') && req.method === 'GET') {
        const name = p.split('/').pop();
        const address = await resolveAddress(name);
        return json(res, 200, { address: address || null });
      }

      if (req.method === 'POST' && (p === '/api/crawl' || p === '/api/path')) {
        const scanning = p === '/api/crawl';
        const { address, from, to, depth = 1, maxDepth = 2, maxNodes = 300 } = params;
        if ((scanning ? !isAddress(address) : !isAddress(from) || !isAddress(to)) ||
            ![1, 2, 3].includes(scanning ? depth : maxDepth) ||
            !Number.isInteger(maxNodes) || maxNodes < 1 || maxNodes > 300)
          return json(res, 400, { error: 'Invalid search parameters.' });
        if (runningJobs >= 3 || jobs.size >= 100) return busy(res);
        const id = randomUUID();
        const job = { status: 'running', progress: {}, result: null, error: null };
        jobs.set(id, job);
        runningJobs++;
        const fn = scanning ? crawl : findPath;
        const opts = { address, from, to, depth, maxDepth, maxNodes, rpcUrl,
          onProgress: (pg) => Object.assign(job.progress, pg) };
        fn(opts)
          .then((result) => {
            job.status = 'done';
            job.result = result;
          })
          .catch(() => {
            job.status = 'error';
            job.error = 'The graph search failed. Please try again.';
          })
          .finally(() => {
            runningJobs--;
            setTimeout(() => jobs.delete(id), 120_000).unref();
          });
        return json(res, 200, { jobId: id });
      }

      next();
    } catch {
      return json(res, 502, { error: 'Search unavailable. Please try again.' });
    } finally {
      active--;
    }
  };
}
