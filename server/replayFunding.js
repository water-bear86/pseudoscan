import { infrastructure } from '../src/market.js';
import { FundingError, NATIVE_SOL, MIN_LAMPORTS, PAGE, parsed, payment, transferRows } from './funding.js';
import { isAddress } from './names.js';
import { rpc } from './rpc.js';
import { SKIP } from './transfers.js';

const MAX_RECEIPTS = 120;

export function validReplayFunding({ mint, holders }) {
  const now = Math.floor(Date.now() / 1000);
  return isAddress(mint) && Array.isArray(holders) && holders.length >= 2 && holders.length <= 100 &&
    holders.every(h => isAddress(h?.address) && Number.isSafeInteger(h.before) && h.before > 0 && h.before <= now) &&
    new Set(holders.map(h => h.address)).size === holders.length;
}

// These caches only see finalized data from the server RPC. A failed lookup
// must be retried, and a newly loaded, earlier buy needs its own history page.
function evidenceCache() {
  const saved = new Map();
  return async (key, load) => {
    const hit = saved.get(key);
    if (hit?.until > Date.now()) return hit.value;
    saved.delete(key);
    const value = await load();
    if (value && Buffer.byteLength(JSON.stringify(value)) <= 32 * 1024) {
      if (saved.size >= 400) saved.delete(saved.keys().next().value);
      saved.set(key, { value, until: Date.now() + 300_000 });
    }
    return value;
  };
}

async function workers(items, phase, onProgress, visit) {
  let checked = 0;
  const pending = items.entries();
  const progress = () => onProgress?.({ phase, checked, total: items.length });
  progress();
  async function run() {
    for (const [i, item] of pending) {
      await visit(item, i);
      checked++;
      progress();
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, items.length) }, run));
}

function sharedCandidates(holders, pages) {
  const senders = new Map();
  holders.forEach((holder, i) => {
    for (const row of pages[i] || []) {
      const from = row.fromUserAccount;
      if (SKIP.has(from) || row.blockTime >= holder.before) continue;
      if (!senders.has(from)) senders.set(from, new Map());
      const pairs = senders.get(from);
      if (!pairs.has(holder)) pairs.set(holder, { holder, rows: [], best: null });
      pairs.get(holder).rows.push(row);
    }
  });
  // Check each pair's newest candidate first. A batch can pay several
  // holders, but should cost one receipt and must pass each holder's cutoff.
  const groups = [];
  const candidates = [];
  for (const [from, pairs] of senders) {
    if (pairs.size < 2) continue;
    const service = !!infrastructure(from);
    groups.push(pairs);
    const ordered = [...pairs.values()];
    for (const pair of ordered) pair.rows.sort((a, b) => b.slot - a.slot);
    ordered.sort((a, b) => Number(b.rows[0].amount) - Number(a.rows[0].amount));
    // A source needs two independent recipients. Rank by the smaller of
    // those two transfers so one large payment can't promote a dust match.
    const second = Number(ordered[1].rows[0].amount);
    ordered.forEach((pair, index) => {
      const value = Math.min(second, Number(pair.rows[0].amount));
      pair.rows.forEach((row, rank) => candidates.push({ row, pair, service, rank, value, extra: index > 1 }));
    });
  }
  // Prioritize two recipients per source within each order of magnitude.
  // Repeated small transfers can otherwise exhaust the whole receipt budget.
  candidates.sort((a, b) => a.rank - b.rank ||
    Math.floor(Math.log10(b.value)) - Math.floor(Math.log10(a.value)) ||
    a.service - b.service || a.extra - b.extra || b.value - a.value);
  const receipts = new Map();
  for (const item of candidates) {
    const id = item.row.signature;
    if (!receipts.has(id)) receipts.set(id, []);
    receipts.get(id).push(item);
  }
  return { groups, receipts: [...receipts] };
}

export function createReplayFunding(request = rpc) {
  const history = evidenceCache();
  const receipt = evidenceCache();
  return async ({ holders: input, onProgress }) => {
    const signal = AbortSignal.timeout(50_000);
    const read = (method, params) => request(method, params, undefined, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    });
    const holders = input.map(({ address, before }) => ({ address, before, checked: false, limited: false }));
    const pages = [];
    let unavailable = false;
    await workers(holders, 'history', onProgress, async (holder, i) => {
      const { address, before } = holder;
      try {
        if (unavailable || signal.aborted) return;
        const page = await history(address + ':' + before, async () => {
          const result = await read('getTransfersByAddress', [address, {
            direction: 'in', mint: NATIVE_SOL, solMode: 'separate', topLevelInstruction: true,
            limit: PAGE, sortOrder: 'desc', commitment: 'finalized',
            filters: { blockTime: { lt: before }, amount: { gte: MIN_LAMPORTS } },
          }]);
          const rows = transferRows(result, address, 'in');
          return { rows, limited: !!result.paginationToken || result.data.length >= PAGE };
        });
        pages[i] = page.rows;
        holder.checked = true;
        holder.limited = page.limited;
      } catch (error) {
        if (error?.message === 'getTransfersByAddress not supported by RPC') unavailable = true;
      }
    });
    if (!holders.some(h => h.checked))
      throw new FundingError(503, signal.aborted ? 'Funding history timed out. Try again shortly.' :
        'Funding history unavailable. Check the server’s Helius transfer history access and retry.');

    const { groups, receipts } = sharedCandidates(holders, pages);
    let received = 0;
    await workers(receipts.slice(0, MAX_RECEIPTS), 'receipts', onProgress, async ([signature, items]) => {
      if (items.every(({ row, pair }) => pair.best?.slot >= row.slot)) return;
      const tx = !signal.aborted && await receipt(signature, async () => {
        const data = await read('getTransaction', [signature, parsed]);
        const message = data?.transaction?.message;
        if (data?.transaction?.signatures?.[0] !== signature || data.meta?.err === undefined ||
            !Number.isSafeInteger(data.slot) || data.slot <= 0 ||
            !Number.isSafeInteger(data.blockTime) || data.blockTime <= 0 ||
            !Array.isArray(message?.accountKeys) || !Array.isArray(message.instructions)) return null;
        return data;
      }).catch(() => null);
      if (tx) received++;
      for (const { pair, row } of items) {
        const verified = tx && payment(tx, row);
        if (!verified) {
          pair.holder.limited = true;
          continue;
        }
        if (verified.blockTime < pair.holder.before && (!pair.best || verified.slot > pair.best.slot))
          pair.best = { from: row.fromUserAccount, to: row.toUserAccount, ...verified };
      }
    });
    if (receipts.length && !received)
      throw new FundingError(503, 'Could not read finalized funding receipts. Try again shortly.');
    for (const [, items] of receipts.slice(MAX_RECEIPTS)) {
      for (const { pair, row } of items)
        if (!pair.best || row.slot > pair.best.slot) pair.holder.limited = true;
    }
    const payments = [];
    for (const pairs of groups) {
      const verified = [...pairs.values()].map(pair => pair.best).filter(Boolean);
      if (verified.length >= 2) payments.push(...verified);
    }
    return { holders, payments, partial: holders.some(h => !h.checked || h.limited) };
  };
}
