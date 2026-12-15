export async function post(path, body, signal) {
  const r = await fetch(path, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(j.error || `HTTP ${r.status}`);
  }
  return r.json();
}

export async function getJob(id) {
  const r = await fetch(`/api/job/${id}`);
  if (!r.ok) throw new Error('job fetch failed');
  return r.json();
}

export async function getNeighborsOf(address, rpcUrl) {
  const q = new URLSearchParams({ address });
  if (rpcUrl) q.set('rpc', rpcUrl);
  const r = await fetch(`/api/neighbors?${q}`);
  if (!r.ok) throw new Error('neighbors fetch failed');
  return r.json();
}

export async function getAccount(address, rpcUrl) {
  const q = rpcUrl ? `?rpc=${encodeURIComponent(rpcUrl)}` : '';
  const r = await fetch(`/api/account/${address}${q}`);
  if (!r.ok) throw new Error('account fetch failed');
  return r.json();
}

export async function health() {
  try {
    const r = await fetch('/api/health');
    return r.json();
  } catch {
    return { ok: false };
  }
}

export async function getNames(addresses) {
  try {
    const r = await fetch('/api/names', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ addresses }),
    });
    if (!r.ok) return {};
    return r.json();
  } catch {
    return {};
  }
}

export async function resolveName(name) {
  try {
    const r = await fetch(`/api/resolve/${encodeURIComponent(name)}`);
    if (!r.ok) return null;
    const j = await r.json();
    return j.address || null;
  } catch {
    return null;
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function runJob(endpoint, body, onProgress) {
  const { jobId } = await post(endpoint, body);
  while (true) {
    await sleep(600);
    const j = await getJob(jobId);
    if (onProgress && j.progress) onProgress(j.progress);
    if (j.status === 'done') return j.result;
    if (j.status === 'error') throw new Error(j.error || 'job failed');
  }
}

export async function getCreator(address, signal) {
  const res = await fetch('/api/creator/' + encodeURIComponent(address), { signal });
  if (!res.ok) throw new Error('Creator lookup unavailable');
  return res.json();
}

export function getTrace(signature, rpcUrl, recipient) {
  return post('/api/trace', { signature, rpcUrl, account: recipient?.account, mint: recipient?.mint });
}

export function getLaunch(mint, rpcUrl, signature) {
  return post('/api/launch', { mint, rpcUrl, signature });
}

export function getFunding(mint, signature, rpcUrl, signal) {
  return post('/api/funding', { mint, signature, rpcUrl }, signal);
}

// Parse known share URLs locally. A pasted URL is never fetched.
export function searchTarget(raw, mode = 'explore') {
  const text = raw.trim();
  if (/^https?:\/\//i.test(text)) {
    let url;
    try {
      url = new URL(text);
    } catch {
      return null;
    }
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    const [prefix, id, ...rest] = url.pathname.split('/').filter(Boolean);
    if (
      !id ||
      rest.length ||
      (url.searchParams.has('cluster') && url.searchParams.get('cluster') !== 'mainnet-beta')
    )
      return null;
    if (host === 'pump.fun' && prefix === 'coin') return { kind: 'mint', id };
    if (!['solscan.io', 'explorer.solana.com', 'solana.fm'].includes(host)) return null;
    if (prefix === 'tx') return { kind: 'transaction', id };
    if (prefix === 'token') return { kind: 'mint', id };
    if (prefix === 'account' || prefix === 'address')
      return { kind: mode === 'mint' ? 'mint' : 'wallet', id };
    return null;
  }
  return {
    kind:
      mode === 'mint'
        ? 'mint'
        : text.length >= 64 && !/\.(sns|sol)$/i.test(text)
          ? 'transaction'
          : 'wallet',
    id: text,
  };
}

export async function getReplay(mint, batch, signal) {
  const qs = new URLSearchParams({ mint, batch });
  const response = await fetch('/api/replay?' + qs, { signal });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.trades?.length)
    throw new Error(data?.error || 'Replay data unavailable. Try again shortly.');
  return data;
}

// Best-effort market enrichment. Never throws: a missing key, an un-indexed
// mint, or a down provider all collapse to an empty result so a graph still
// renders its topology.
export async function enrich(mints = [], wallets = [], cgKey) {
  try {
    const r = await fetch('/api/enrich', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mints, wallets, cgKey }),
    });
    if (!r.ok) return { tokens: {}, wallets: {} };
    return r.json();
  } catch {
    return { tokens: {}, wallets: {} };
  }
}

// Dev connector: heuristic "likely same operator" links for the loaded graph.
// Never throws; a failure returns no edges so the graph still renders.
export async function getLinks(body, signal) {
  try {
    const r = await fetch('/api/links', {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!r.ok) return { edges: [], error: 'Connector unavailable.' };
    return r.json();
  } catch {
    return { edges: [], error: 'Connector unavailable.' };
  }
}
