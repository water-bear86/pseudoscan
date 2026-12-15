// Shared wallet-adjacency logic: resolve an address's transfer neighbors.

import { observeLaunches } from './creators.js';
import {
  getSignaturesForAddress,
  getTokenAccountsByOwner,
  getTransactions,
  getMultipleAccounts,
} from './rpc.js';
import {
  extractTransfers,
  SKIP,
  TOKEN_PROGRAM,
  TOKEN_2022,
  SYSTEM_PROGRAM,
  KNOWN_PROGRAM,
} from './transfers.js';

// Root (landing) budget — rich enough to list direct counterparties.
const WALLET_SIG_LIMIT = 60;
const TOKEN_SIG_LIMIT = 20;
const MAX_TOKEN_ACCOUNTS = 6;
const MAX_TX_PER_NODE = 100;
// Shallow budget — used for wallets beyond the first hop.
const SHALLOW_WALLET_SIG = 25;
const SHALLOW_TOKEN_SIG = 12;
const SHALLOW_MAX_TX = 40;

async function signatureAddresses(address, opts) {
  const out = [address];
  try {
    for (const prog of [TOKEN_PROGRAM, TOKEN_2022]) {
      const res = await getTokenAccountsByOwner(address, prog, opts.rpcUrl, opts);
      for (const a of res.value || []) {
        const amount = Number(
          a.account?.data?.parsed?.info?.tokenAmount?.amount || 0
        );
        if (amount > 0) out.push(a.pubkey);
        if (out.length - 1 >= MAX_TOKEN_ACCOUNTS) break;
      }
      if (out.length - 1 >= MAX_TOKEN_ACCOUNTS) break;
    }
  } catch {
    opts.signal?.throwIfAborted();
    opts.onPartial?.();
  }
  return out;
}

/**
 * Classify a batch of addresses as wallet | program | token | pda via one
 * batched getMultipleAccounts call (executable flag + owner).
 */
async function classifyAccounts(addresses, opts) {
  const out = new Map();
  for (let i = 0; i < addresses.length; i += 100) {
    const chunk = addresses.slice(i, i + 100);
    const res = await getMultipleAccounts(chunk, opts.rpcUrl, opts);
    const value = res?.value || [];
    if (value.length !== chunk.length) opts.onPartial?.();
    value.forEach((acct, idx) => {
      const a = chunk[idx];
      let kind = 'wallet';
      let owner = null;
      if (acct) {
        owner = acct.owner || null;
        if (acct.executable) kind = 'program';
        else if (owner === TOKEN_PROGRAM || owner === TOKEN_2022) kind = 'token';
        else if (owner !== SYSTEM_PROGRAM) kind = 'pda';
      }
      // Label a vault/PDA by the program that owns it, so a Raydium pool vault
      // reads "Raydium AMM" instead of a bare "pda".
      const known = KNOWN_PROGRAM[a] || (kind === 'pda' ? KNOWN_PROGRAM[owner] : null);
      out.set(a, {
        kind,
        label: known || null,
        executable: !!acct?.executable,
        owner,
      });
    });
  }
  return out;
}

// Count distinct recipients for the same sender within one transaction.
// A tiny payment can be one instruction in a much larger batch.
export function settledTransfers(tx) {
  if (tx?.meta?.err !== null) return [];
  const transfers = extractTransfers(tx);
  const recipients = new Map();
  for (const t of transfers) {
    if (t.kind !== 'sol' || !(t.amount > 0)) continue;
    if (!recipients.has(t.from)) recipients.set(t.from, new Set());
    recipients.get(t.from).add(t.to);
  }
  for (const t of transfers) {
    if (t.kind === 'sol') t.solRecipients = recipients.get(t.from)?.size;
  }
  return transfers;
}

/**
 * Neighbors of `address`: each entry is a counterparty with aggregated transfer
 * stats. `seenSigs` dedupes transactions across the whole crawl so edges are
 * never double-counted. `opts.rpcUrl` overrides the endpoint; `opts.shallow`
 * uses a reduced budget for wallets beyond the first hop.
 */
export async function getNeighbors(address, seenSigs, opts = {}) {
  const { rpcUrl, shallow } = opts;
  const wSig = shallow ? SHALLOW_WALLET_SIG : WALLET_SIG_LIMIT;
  const tSig = shallow ? SHALLOW_TOKEN_SIG : TOKEN_SIG_LIMIT;
  const maxTx = shallow ? SHALLOW_MAX_TX : MAX_TX_PER_NODE;

  const addrs = await signatureAddresses(address, opts);
  const sigSet = new Set();

  const walletSigs = await getSignaturesForAddress(address, wSig, rpcUrl, opts);
  for (const s of walletSigs || []) sigSet.add(s.signature);
  for (const a of addrs.slice(1)) {
    const sigs = await getSignaturesForAddress(a, tSig, rpcUrl, opts);
    for (const s of sigs || []) sigSet.add(s.signature);
  }

  const fresh = [...sigSet].filter((s) => !seenSigs.has(s));
  if (fresh.length > maxTx) fresh.length = maxTx;
  fresh.forEach((s) => seenSigs.add(s));

  const txs = await getTransactions(fresh, rpcUrl, opts);
  opts.signal?.throwIfAborted();
  // A browser-supplied RPC cannot populate the shared mainnet evidence cache.
  if (!rpcUrl) observeLaunches(txs);
  const counts = new Map();

  for (const [index, tx] of txs.entries()) {
    if (opts.path && (!tx || tx.transaction?.signatures?.[0] !== fresh[index])) {
      opts.onPartial?.();
      continue;
    }
    if (!tx) continue;
    const blockTime = tx.blockTime || null;
    const sig = tx.transaction?.signatures?.[0] || null;
    for (const t of settledTransfers(tx)) {
      if (opts.path && !(t.amount > 0)) continue;
      let other;
      let dir;
      if (t.from === address) {
        other = t.to;
        dir = 'out';
      } else if (t.to === address) {
        other = t.from;
        dir = 'in';
      } else {
        continue;
      }
      if (!other || other === address || SKIP.has(other)) continue;
      let c = counts.get(other);
      if (!c) {
        c = {
          address: other,
          count: 0,
          sol: 0,
          token: 0,
          mints: {},
          inCount: 0,
          outCount: 0,
          inSol: 0,
          outSol: 0,
          inMints: {},
          outMints: {},
          txs: [],
        };
        counts.set(other, c);
      }
      c.count++;
      if (c.txs.length < 12) {
        c.txs.push({
          sig, blockTime, amount: t.amount, mint: t.mint, kind: t.kind, dir,
          solRecipients: t.solRecipients,
        });
      }
      if (dir === 'in') c.inCount++;
      else c.outCount++;
      if (t.kind === 'sol') {
        c.sol += t.amount;
        if (dir === 'in') c.inSol += t.amount;
        else c.outSol += t.amount;
      } else {
        c.token++;
        if (t.mint) {
          c.mints[t.mint] = (c.mints[t.mint] || 0) + (t.amount || 0);
          const m = dir === 'in' ? c.inMints : c.outMints;
          m[t.mint] = (m[t.mint] || 0) + (t.amount || 0);
        }
      }
    }
  }

  const neighbors = [...counts.values()];
  const info = await classifyAccounts(neighbors.map((n) => n.address), opts);
  for (const n of neighbors) {
    // Unavailable owner metadata must not turn a vault into a link between users.
    const c = info.get(n.address) || { kind: opts.path ? 'unknown' : 'wallet', label: null };
    n.kind = c.kind;
    n.label = c.label;
  }
  return neighbors;
}
