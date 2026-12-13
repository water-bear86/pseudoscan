import { rpc } from './rpc.js';
import { accountBalances, KNOWN_PROGRAM, transactionReceipt } from './transfers.js';

const PAGE_SIZE = 1000;
const MAX_PAGES = 8;
const MAX_FOLLOWING = 24;
const BATCH = 3;
const integer = (value) => (typeof value === 'string' && /^\d+$/.test(value) ? BigInt(value) : null);
const min = (a, b) => (a < b ? a : b);
const positive = (a) => (a > 0n ? a : 0n);
const knownProgram = (id) => Object.hasOwn(KNOWN_PROGRAM, id);

// A block signature supplies a "before" cursor even if this account was
// inactive in that block. Start wide for sparse accounts, then shorten the
// interval for busy ones. A cursor is never itself proof of continuity.
async function earlyWindow(receipt, account, oldest, read) {
  let span = Math.min(432000, Math.floor((oldest - receipt.slot) / 2));
  if (!Number.isSafeInteger(span) || span < 1000) return null;
  let closest = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const start = receipt.slot + span;
    const blocks = await read('getBlocksWithLimit', [start, 1, { commitment: 'finalized' }]);
    const slot = blocks?.[0];
    if (!Number.isSafeInteger(slot) || slot < start || slot >= oldest) break;
    const block = await read('getBlock', [
      slot,
      {
        transactionDetails: 'signatures',
        rewards: false,
        commitment: 'finalized',
        maxSupportedTransactionVersion: 1,
      },
    ]);
    const before = block?.signatures?.[0];
    if (!before) break;
    const page = await read('getSignaturesForAddress', [
      account,
      { before, limit: PAGE_SIZE, commitment: 'finalized' },
    ]);
    if (!Array.isArray(page) || !page.length || page[0]?.slot > slot) break;
    if (page.some((r) => r?.signature === receipt.signature && r.slot === receipt.slot))
      return { page, slot };
    if (page.length < PAGE_SIZE || page.at(-1)?.slot <= receipt.slot) break;
    closest = { page, slot };
    oldest = page.at(-1).slot;
    span = Math.min(Math.floor(span / 48), Math.floor((oldest - receipt.slot) / 2));
    if (span < 1) break;
  }
  return closest;
}

// Fetch newest first, retaining the records *closest to the receipt*. A full
// page of recent activity alone tells us nothing about the first onward spend.
async function history(receipt, account, read, warn) {
  const seen = new Set();
  const rows = [];
  let before;
  let previousSlot = Infinity;
  let scanned = 0;
  let anchored = false;
  let ambiguous = false;
  for (let i = 0; i < MAX_PAGES; i++) {
    const options = { limit: PAGE_SIZE, commitment: 'finalized' };
    if (before) options.before = before;
    let page = await read('getSignaturesForAddress', [account, options]);
    if (!Array.isArray(page)) break;
    if (!i && page.length === PAGE_SIZE) {
      const window = await earlyWindow(receipt, account, page.at(-1)?.slot, read);
      if (window) {
        page = window.page;
        warn(
          'Early history only. Activity from slot ' + window.slot + ' onward is outside this search.',
        );
      }
    }
    for (const item of page) {
      if (!item?.signature || !Number.isSafeInteger(item.slot) || item.slot > previousSlot) {
        warn('The history provider returned inconsistent signature order.');
        return { rows: [], scanned };
      }
      previousSlot = item.slot;
      if (item.signature === receipt.signature) {
        anchored = item.slot === receipt.slot;
        break;
      }
      if (item.slot < receipt.slot) break;
      if (seen.has(item.signature)) continue;
      seen.add(item.signature);
      if (item.slot === receipt.slot) {
        ambiguous = true;
        warn('Other activity in the starting slot has ambiguous order and was excluded.');
        continue;
      }
      rows.push(item);
      scanned++;
    }
    if (rows.length > MAX_FOLLOWING) rows.splice(0, rows.length - MAX_FOLLOWING);
    const cursor = page.at(-1)?.signature;
    if (
      anchored ||
      page.length < PAGE_SIZE ||
      previousSlot < receipt.slot ||
      !cursor ||
      cursor === before
    )
      break;
    before = cursor;
  }
  if (!anchored) {
    warn(
      'Could not reach the starting transaction within the available history. Try an archival RPC or a newer transaction.',
    );
    return { rows: [], scanned };
  }
  if (!scanned) warn('No later signatures returned for this account. History coverage may be limited.');
  if (scanned > MAX_FOLLOWING)
    warn('Only the first ' + MAX_FOLLOWING + ' later signatures were checked.');
  return { rows: rows.reverse(), scanned, ambiguous };
}

// Group repeat payments to a destination in one transaction, excluding
// transfers of other assets and debits by accounts sharing the same owner.
function flows(transfers, account, mint, available) {
  const outputs = new Map();
  let incoming = 0n;
  let outgoing = 0n;
  let depleted = available === 0n;
  for (const t of transfers) {
    if (t.mint !== mint || t.source === t.target) continue;
    const amount = integer(t.amount);
    if (!amount) continue;
    if (t.target === account) {
      incoming += amount;
      if (available != null) available += amount;
    }
    if (t.source !== account) continue;
    outgoing += amount;
    if (depleted) continue;
    if (available != null) {
      available -= amount;
      depleted = available === 0n;
    }
    const payment = outputs.get(t.target) || { ...t, units: 0n };
    payment.units += amount;
    outputs.set(t.target, payment);
  }
  return { outputs, incoming, outgoing, depleted };
}

function programActivity(tx) {
  const known = (ix) => knownProgram(ix?.programId);
  return (
    tx.transaction.message.instructions.some(known) ||
    (Array.isArray(tx.meta.innerInstructions) &&
      tx.meta.innerInstructions.some(
        (group) => Array.isArray(group?.instructions) && group.instructions.some(known),
      ))
  );
}

// Scores are solely for sorting. Competing upper bounds are alternative
// allocations of the same money, never amounts to be summed.
function rank(leads, seed) {
  const counts = new Map();
  for (const lead of leads) counts.set(lead.amount, (counts.get(lead.amount) || 0) + 1);
  for (const lead of leads) {
    const amount = BigInt(lead.amount);
    const similarity = Number((min(amount, seed) * 1000n) / (amount > seed ? amount : seed));
    const matches = counts.get(lead.amount);
    if (amount === seed) lead.reasons.push('Same amount');
    else if ((amount > seed ? amount - seed : seed - amount) * 20n <= seed)
      lead.reasons.push('Within 5% of receipt');
    if (matches > 1) lead.reasons.push(matches + ' same-size payments');
    const recency = lead.delay == null ? 0 : 300 / (1 + lead.delay / 300);
    lead.score += similarity + recency - (matches > 1 ? 120 : 0);
  }
  leads.sort((a, b) => b.score - a.score || a.slot - b.slot || a.account.localeCompare(b.account));
  return leads.map(({ score, ...lead }) => lead);
}

export async function traceOnward(receipt, recipient, rpcUrl, request = rpc) {
  const { account, mint } = recipient;
  const seed = integer(recipient.amount);
  const warnings = new Set();
  const warn = (text) => warnings.add(text);
  const candidates = [];
  let scanned = 0;
  let checked = 0;
  let exhausted = false;
  const result = () => ({
    leads: rank(candidates, seed),
    checked,
    scanned,
    exhausted,
    partial: warnings.size > 0,
    warnings: [...warnings],
  });
  if (!seed || !account || !receipt.signature || !Number.isSafeInteger(receipt.slot)) {
    warn('The starting transfer could not be verified.');
    return result();
  }
  if (knownProgram(account) || knownProgram(recipient.owner)) {
    warn(
      'A known program received this transfer. Pooled activity cannot identify a customer withdrawal.',
    );
    return result();
  }
  let balance = integer(recipient.after);
  if (balance === 0n) {
    exhausted = true;
    return result();
  }

  const signal = AbortSignal.timeout(12000);
  const read = async (method, args) => {
    try {
      signal.throwIfAborted();
      return await request(method, args, rpcUrl, { signal });
    } catch {
      warn(
        signal.aborted ? 'The history request timed out.' : 'Some RPC requests failed. Try again later.',
      );
      return null;
    }
  };
  const page = await history(receipt, account, read, warn);
  scanned = page.scanned;
  const { rows } = page;
  if (!rows.length) return result();

  // Bounds start at the amount actually credited. Never assert a lower
  // bound across missing transactions, mixed debits or an unexplained delta.
  let low = seed;
  let high = seed;
  const initial = integer(recipient.before);
  let bounded =
    balance != null &&
    initial != null &&
    initial + seed === balance &&
    !recipient.intermediate &&
    !page.ambiguous;
  if (!bounded)
    warn('The starting balance or transfer order is uncertain. Amount bounds are unavailable.');
  if (recipient.intermediate)
    warn('Funds moved again in the starting transaction. Later activity may be unrelated.');

  for (let offset = 0; offset < rows.length && !signal.aborted && !exhausted; offset += BATCH) {
    const batch = rows.slice(offset, offset + BATCH);
    const txs = await Promise.all(
      batch.map(({ signature }) =>
        read('getTransaction', [
          signature,
          { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'finalized' },
        ]),
      ),
    );
    for (const [i, tx] of txs.entries()) {
      const index = offset + i;
      const { signature, slot } = rows[index];
      checked++;
      let parsed;
      try {
        if (
          !tx?.meta ||
          tx.transaction?.signatures?.[0] !== signature ||
          tx.slot !== slot ||
          tx.meta.err === undefined
        )
          throw Error();
        // Failed transactions may still charge the SOL fee payer.
        if (tx.meta.err === null) parsed = transactionReceipt(tx);
      } catch {
        bounded = false;
        warn('Some transactions could not be read. Later amounts cannot be attributed.');
        continue;
      }
      const balances = accountBalances(tx, account, mint);
      const before = integer(balances.before);
      const after = integer(balances.after);
      if (before === 0n) {
        exhausted = true;
        break;
      }
      const first = tx.transaction.message?.accountKeys?.[0];
      const feePayer = first?.pubkey ?? first;
      const paysFee = mint === null && feePayer === account;
      const fee = paysFee ? integer(parsed?.fee ?? String(tx.meta.fee)) : 0n;
      if (fee == null || (before != null && fee > before) || parsed?.partial) {
        bounded = false;
        warn('Some later transactions were only partially decoded. Amount bounds stop at the gap.');
      }
      // Network fees are charged before execution. A subsequent credit or a
      // new deposit after an intra-transaction zero is a separate balance.
      const available = before != null && fee != null && !parsed?.partial ? before - fee : null;
      const { incoming, outgoing, outputs, depleted } = flows(
        parsed?.transfers || [],
        account,
        mint,
        available,
      );
      if (rows[index - 1]?.slot === slot || rows[index + 1]?.slot === slot) {
        bounded = false;
        warn('Multiple transactions share a slot. Their exact order is uncertain.');
      }
      if (
        before === null ||
        after === null ||
        balance !== before ||
        fee == null ||
        before + incoming - outgoing - fee !== after
      ) {
        bounded = false;
        warn('Balance changes are incomplete or unexplained. Later amounts cannot be attributed.');
      }
      const delay =
        Number.isFinite(receipt.blockTime) &&
        Number.isFinite(tx.blockTime) &&
        tx.blockTime >= receipt.blockTime
          ? tx.blockTime - receipt.blockTime
          : null;
      const program = outputs.size > 0 && programActivity(tx);
      for (const t of outputs.values()) {
        const maximum = bounded ? min(t.units, min(high, available)) : null;
        const minimum = bounded ? min(maximum, positive(t.units - (before + incoming - low))) : null;
        if (maximum === 0n) continue;
        const reasons = [];
        let score = 0;
        if (minimum != null && minimum > 0n) {
          reasons.push('Prior funds alone insufficient');
          score += 350;
        } else if (bounded) {
          reasons.push('Other funds could cover payment');
          score -= 150;
        } else {
          reasons.push('Uncertain balance history');
          score -= 250;
        }
        if (outputs.size > 1) {
          reasons.push(outputs.size + ' recipients in batch');
          score -= 100;
        }
        if (program || knownProgram(t.target) || knownProgram(t.targetOwner)) {
          reasons.push('Program involved · possible pooled activity');
          score -= 150;
        }
        candidates.push({
          signature,
          slot,
          blockTime: parsed.blockTime,
          account: t.target,
          owner: t.targetOwner,
          mint,
          decimals: t.decimals ?? recipient.decimals,
          amount: String(t.units),
          delay,
          min: minimum?.toString() ?? null,
          max: maximum?.toString() ?? null,
          reasons,
          score,
        });
      }
      if (bounded) {
        low = positive(low - outgoing - fee);
        high = min(high, min(after, positive(before - fee)));
      }
      balance = after;
      if (depleted || after === 0n || high === 0n) {
        exhausted = true;
        break;
      }
    }
  }
  if (signal.aborted && !exhausted) warn('The history request timed out.');
  return result();
}
