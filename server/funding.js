import { identity } from '../src/flight/labels.js';
import { observeLaunches, readLaunches } from './creators.js';
import { isAddress } from './names.js';
import { rpc } from './rpc.js';
import { isSignature, SKIP, SYSTEM_PROGRAM } from './transfers.js';

const NATIVE_SOL = 'So11111111111111111111111111111111111111111';
const MIN_LAMPORTS = 1_000_000;
const MAX_PEERS = 8;
const PAGE = 40;
const HISTORY = 64;
const parsed = { commitment: 'finalized', encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 };
const validSlot = n => Number.isSafeInteger(n) && n > 0;

export { NATIVE_SOL, MIN_LAMPORTS, PAGE, parsed, payment, transferRows };

export class FundingError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// The transfer index supplies candidates. A receipt must independently show
// the source signed a direct System transfer, not an inner swap or fee.
function payment(tx, row) {
  const msg = tx?.transaction?.message;
  const from = row.fromUserAccount;
  const to = row.toUserAccount;
  if (tx?.slot !== row.slot || tx?.transaction?.signatures?.[0] !== row.signature ||
      tx.meta?.err !== null || !validSlot(tx.blockTime) || !Array.isArray(msg?.accountKeys) ||
      !Array.isArray(msg.instructions) || !msg.accountKeys.some(k => k?.pubkey === from && k.signer === true))
    return null;
  const index = msg.accountKeys.findIndex(k => k?.pubkey === to);
  if (index < 0) return null;
  const before = tx.meta.preBalances?.[index], after = tx.meta.postBalances?.[index];
  if (Number.isSafeInteger(before) && Number.isSafeInteger(after) && after <= before) return null;
  const recipients = new Set();
  let match = false;
  for (const ix of msg.instructions) {
    const info = ix?.parsed?.info;
    if (ix?.programId !== SYSTEM_PROGRAM || ix.parsed?.type !== 'transfer' ||
        info?.source !== from || !isAddress(info.destination) || !Number.isSafeInteger(info.lamports) ||
        info.lamports <= 0 || info.destination === from) continue;
    recipients.add(info.destination);
    if (info.destination === to && String(info.lamports) === row.amount) match = true;
  }
  return match ? {
    signature: row.signature, slot: tx.slot, blockTime: tx.blockTime, lamports: row.amount,
    batchSize: recipients.size,
  } : null;
}

function transferRows(result, address, direction) {
  if (!Array.isArray(result?.data)) throw new FundingError(503, 'Transfer history is unavailable.');
  return result.data.slice(0, PAGE).filter(row =>
    row?.type === 'transfer' && row.mint === NATIVE_SOL && row.decimals === 9 &&
    isSignature(row.signature) && validSlot(row.slot) &&
    isAddress(row.fromUserAccount) && isAddress(row.toUserAccount) &&
    row.fromUserAccount !== row.toUserAccount &&
    (direction === 'in' ? row.toUserAccount : row.fromUserAccount) === address &&
    typeof row.amount === 'string' && /^\d{1,20}$/.test(row.amount) && Number(row.amount) >= MIN_LAMPORTS
  );
}

export async function traceFunding(mint, signature, rpcUrl) {
  if (!isAddress(mint) || !isSignature(signature))
    throw new FundingError(400, 'Enter a mint and its launch transaction.');
  const signal = AbortSignal.timeout(18_000);
  const read = async (method, params) => {
    try {
      return await rpc(method, params, rpcUrl, { signal });
    } catch {
      throw new FundingError(503, signal.aborted
        ? 'Funding search timed out. Try again.'
        : 'Funding history is unavailable. Use a Helius endpoint with history access.');
    }
  };
  const receipt = sig => read('getTransaction', [sig, parsed]);
  const seed = await receipt(signature);
  const launch = readLaunches(seed).find(r => r.signature === signature && r.mint === mint && r.signed);
  if (!launch || !validSlot(seed.slot))
    throw new FundingError(422, 'This receipt does not verify a signed launch for the requested mint.');
  const { creator } = launch;
  const warnings = new Set();
  const limits = new Set();
  const report = { creator, funding: null, peers: [], checked: 0, total: 0, interrupted: false };
  const finish = () => ({
    ...report, partial: warnings.size + limits.size > 0, warnings: [...warnings], limits: [...limits],
  });

  const transfers = async (address, direction, slot, sortOrder) => {
    const page = await read('getTransfersByAddress', [address, {
      direction, mint: NATIVE_SOL, solMode: 'separate', topLevelInstruction: true,
      limit: PAGE, sortOrder, commitment: 'finalized', filters: { slot },
    }]);
    if (page?.paginationToken || page?.data?.length >= PAGE)
      limits.add(direction === 'out'
        ? `Checked up to ${PAGE} outgoing transfers on each side of the payment.`
        : `Checked the first ${PAGE} incoming transfers before launch.`);
    if (page?.data?.some?.(r => Number(r?.amount) < MIN_LAMPORTS))
      limits.add('Transfers below 0.001 SOL were excluded.');
    return transferRows(page, address, direction);
  };

  const incoming = await transfers(creator, 'in', { lt: seed.slot }, 'asc');
  const candidates = incoming.filter(r => r.slot < seed.slot && !SKIP.has(r.fromUserAccount))
    .sort((a, b) => a.slot - b.slot);
  for (const row of candidates.slice(0, 4)) {
    const verified = payment(await receipt(row.signature), row);
    if (!verified) {
      warnings.add('An earlier payment could not be verified as direct funding.');
      continue;
    }
    const address = row.fromUserAccount;
    report.funding = { ...verified, address, service: identity(address).name || null };
    break;
  }
  const origin = report.funding;
  if (!origin) {
    warnings.add('No direct SOL funding was verified in the earliest pre-launch transfers checked.');
    return finish();
  }
  if (origin.batchSize > 1) warnings.add('The funding transaction paid multiple recipients.');
  if (origin.service) {
    warnings.add('This is a known service. Its customers may be unrelated, so wallet matching stopped here.');
    return finish();
  }

  const pages = await Promise.allSettled([
    transfers(origin.address, 'out', { lt: origin.slot }, 'desc'),
    transfers(origin.address, 'out', { gte: origin.slot }, 'asc'),
  ]);
  const nearby = new Map();
  for (const page of pages) {
    if (page.status === 'rejected') {
      report.interrupted = true;
      warnings.add('Some outgoing transfers were unavailable.');
      continue;
    }
    for (const row of page.value) {
      const address = row.toUserAccount;
      if (address === creator || address === mint || SKIP.has(address) || identity(address).name) continue;
      // Prefer the earliest observed payment so a later top-up cannot hide a launch.
      if (!nearby.has(address) || row.slot < nearby.get(address).slot) nearby.set(address, row);
    }
  }
  report.total = nearby.size;
  const distance = row => Math.abs(row.slot - origin.slot);
  const rows = [...nearby.values()].sort((a, b) =>
    Number(b.signature === origin.signature) - Number(a.signature === origin.signature) ||
    distance(a) - distance(b));
  if (rows.filter(row => distance(row) <= 1500).length >= 15)
    warnings.add('Many wallets received SOL in a short time. This may be a payout service.');
  if (rows.length > MAX_PEERS) limits.add('Checked the same payment first, then the closest transfers in time.');

  // One oldest-first history request verifies both sides of each candidate.
  const check = async row => {
    const address = row.toUserAccount;
    const page = await read('getTransactionsForAddress', [address, {
      ...parsed, transactionDetails: 'full', sortOrder: 'asc', limit: HISTORY,
      filters: { status: 'succeeded', slot: { gte: row.slot } },
    }]);
    if (!Array.isArray(page?.data)) throw new Error('Missing history');
    const history = page.data.slice(0, HISTORY);
    const transfer = payment(history.find(t => t?.transaction?.signatures?.[0] === row.signature), row);
    if (!transfer) {
      report.interrupted = true;
      warnings.add('Some recipient payments could not be verified.');
      return;
    }
    report.checked++;
    for (const tx of history) {
      if (!validSlot(tx?.slot) || tx.slot <= row.slot || tx.transaction?.signatures?.[0] === row.signature) continue;
      const other = readLaunches(tx).find(r => r.signed && r.creator === address && r.mint !== mint);
      if (!other) continue;
      if (!rpcUrl) observeLaunches([tx]);
      const { name, symbol, signature, createdAt, platform = 'Pump.fun' } = other;
      return { address, ...transfer, launch: { mint: other.mint, name, symbol, signature, createdAt, platform } };
    }
    if (page.paginationToken || history.length >= HISTORY)
      limits.add(`Checked up to ${HISTORY} successful transactions per recipient starting at the payment slot.`);
  };
  for (let i = 0; i < Math.min(MAX_PEERS, rows.length); i += 2) {
    if (signal.aborted) {
      report.interrupted = true;
      warnings.add('The search timed out before all recipients were checked.');
      break;
    }
    const pair = await Promise.allSettled(rows.slice(i, i + 2).map(check));
    for (const result of pair) {
      if (result.status === 'rejected') {
        report.interrupted = true;
        warnings.add('Some recipient histories were unavailable.');
      } else if (result.value) report.peers.push(result.value);
    }
  }
  return finish();
}
