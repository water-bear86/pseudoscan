import { indexedToken, knownCreator, launchByMint, observeLaunches, readLaunches } from './creators.js';
import { isAddress } from './names.js';
import { DEFAULT_RPC_URL, rpc } from './rpc.js';
import { readMintEvidence } from './mintEvidence.js';
import { isSignature } from './transfers.js';

const PAGE_SIZE = 1000;
const MAX_PAGES = 3;
const MAX_RECEIPTS = 5;

// A busy mint can accrue thousands of references on day one. When the
// selected endpoint supports oldest-first ordering, skip the backwards crawl.
async function firstSignatures(mint, rpcUrl, signal) {
  try {
    const host = new URL(rpcUrl || DEFAULT_RPC_URL).hostname;
    if (host !== 'mainnet.helius-rpc.com' && host !== 'mainnet.helius.xyz') return [];
    const result = await rpc('getTransactionsForAddress', [
      mint, {
        transactionDetails: 'signatures',
        sortOrder: 'asc',
        filters: { status: 'succeeded' },
        limit: MAX_RECEIPTS,
        commitment: 'finalized',
      },
    ], rpcUrl, { signal: AbortSignal.any([signal, AbortSignal.timeout(3500)]) });
    if (!Array.isArray(result?.data)) return [];
    const ids = result.data.filter(row => row?.err === null && isSignature(row.signature))
      .map(row => row.signature);
    return [...new Set(ids)].slice(0, MAX_RECEIPTS);
  } catch {
    // Availability depends on the provider and plan. Standard RPC still works.
    return [];
  }
}

// The oldest available references can include failed launches or unrelated
// transfers. Order alone never establishes who created a mint.
async function oldestSignatures(mint, read, warnings) {
  let before;
  const oldest = new Set();
  for (let page = 0; page < MAX_PAGES; page++) {
    const options = { limit: PAGE_SIZE, commitment: 'finalized' };
    if (before) options.before = before;
    const rows = await read('getSignaturesForAddress', [mint, options]);
    if (!Array.isArray(rows)) break;
    for (const row of rows) {
      if (row?.err !== null || !isSignature(row.signature)) continue;
      oldest.add(row.signature);
      if (oldest.size > MAX_RECEIPTS) oldest.delete(oldest.values().next().value);
    }
    if (rows.length < PAGE_SIZE) break;
    const cursor = rows.at(-1)?.signature;
    if (cursor === before || !isSignature(cursor)) break;
    if (page === MAX_PAGES - 1)
      warnings.add(
        'This mint has at least 3,000 references. Its launch may be outside the search window.',
      );
    before = cursor;
  }
  return [...oldest].reverse();
}

async function findLaunch(mint, rpcUrl, signature, warnings) {
  const cached = !rpcUrl && launchByMint(mint);
  if (cached && !signature) return cached;

  const signal = AbortSignal.timeout(10000);
  const read = async (method, params) => {
    try {
      signal.throwIfAborted();
      return await rpc(method, params, rpcUrl, { signal });
    } catch {
      warnings.add(
        signal.aborted ? 'The launch lookup timed out.' : 'Some RPC history was unavailable.',
      );
      return null;
    }
  };
  let signatures = signature ? [signature] : await firstSignatures(mint, rpcUrl, signal);
  if (!signatures.length) signatures = await oldestSignatures(mint, read, warnings);
  for (const id of signatures) {
    if (signal.aborted) break;
    const tx = await read('getTransaction', [
      id,
      { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 1 },
    ]);
    if (!tx || tx.transaction?.signatures?.[0] !== id) {
      warnings.add('A requested transaction could not be verified.');
      continue;
    }
    const row = readLaunches(tx).find((launch) => launch.mint === mint);
    if (!row) {
      const evidence = readMintEvidence(tx, mint);
      if (evidence) return evidence;
      continue;
    }
    // Never allow a browser-supplied endpoint to affect the shared label cache.
    if (!rpcUrl) observeLaunches([tx]);
    if (
      cached &&
      cached.signature === row.signature &&
      cached.creator === row.creator &&
      cached.signed === row.signed
    )
      return cached;
    return row;
  }
  warnings.add(
    signature
      ? 'The supplied transaction did not confirm creation of this mint.'
      : 'No creation receipt was found in the history checked. Try the original launch signature.',
  );
  return null;
}

export async function lookupLaunch(mint, rpcUrl, signature) {
  if (!isAddress(mint)) throw new Error('Invalid Solana mint.');
  if (signature !== undefined && !isSignature(signature)) throw new Error('Invalid launch signature.');
  const warnings = new Set();
  const [launch, token] = await Promise.all([
    findLaunch(mint, rpcUrl, signature, warnings),
    indexedToken(mint),
  ]);
  const indexedDev = token?.dev ?? null;
  const signed = launch?.signed === true;
  if (launch?.creator && !signed)
    warnings.add('The launch names this creator, but that address did not sign the transaction.');
  if (launch?.creator && indexedDev && launch.creator !== indexedDev)
    warnings.add('Jupiter lists a different developer from the original creation instruction.');
  if (!launch?.creator && indexedDev)
    warnings.add('Jupiter’s developer label alone cannot verify who created the token.');
  const profile = signed ? knownCreator(launch.creator) : null;
  return {
    mint,
    name: launch?.name ?? token?.name ?? null,
    symbol: launch?.symbol ?? token?.symbol ?? null,
    icon: launch?.icon ?? token?.icon ?? null,
    signed,
    platform: launch?.platform ?? (launch?.creator ? 'Pump.fun' : null),
    mintEvidence: launch?.mintEvidence ?? null,
    creator: launch?.creator ?? null,
    signature: launch?.signature ?? null,
    createdAt: launch?.createdAt ?? null,
    indexedDev,
    platformCreator: launch?.platformCreator ?? null,
    partial: !signed || warnings.size > 0,
    warnings: [...warnings],
    ...(profile?.label ? { profile } : {}),
  };
}
