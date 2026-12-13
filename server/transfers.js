// Extract wallet-to-wallet transfer edges from a parsed transaction.

export const SYSTEM_PROGRAM = '11111111111111111111111111111111';
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

// Utility/system addresses we never want to show as wallet nodes.
export const SKIP = new Set([
  SYSTEM_PROGRAM,
  'ComputeBudget111111111111111111111111111111',
  'Sysvar1111111111111111111111111111111111111',
  'SysvarRent111111111111111111111111111111111',
  'SysvarC1ock11111111111111111111111111111111',
  'SysvarEpochSchedu1e111111111111111111111111',
  'SysvarInstructions1111111111111111111111111',
  'SysvarRecentB1ockHashes11111111111111111111',
  'Stake11111111111111111111111111111111111111',
  'Vote111111111111111111111111111111111111111',
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
  'BPFLoader1111111111111111111111111111111111',
  'BPFLoaderUpgradeab1e11111111111111111111111',
  'BPFLoader2111111111111111111111111111111111',
  'Feature111111111111111111111111111111111111',
  'Config1111111111111111111111111111111111111',
  'Ed25519SigVerify111111111111111111111111111',
  'Secp256k1SigVerify1111111111111111111111111',
  'Secp256r1SigVerify1111111111111111111111111',
]);

// Well-known mints for friendlier labels.
export const KNOWN_MINT = {
  'So11111111111111111111111111111111111111112': 'wSOL',
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v': 'USDC',
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB': 'USDT',
  'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263': 'BONK',
  'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN': 'JUP',
  '6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN': 'TRUMP',
  '2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv': 'PENGU',
  'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm': 'WIF',
  '7i5KKsX2weiTkry7jA4ZwSuXGhs5eJBEjY8vVxR4pfRx': 'GIGA',
  '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R': 'RAY',
  'MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5e': 'MEW',
  'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So': 'mSOL',
  '7dHbWXmci3dT8UFYWYZweBLXgycu7Y3iL6trKn1Y7ARj': 'stSOL',
  'jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v': 'jupSOL',
  '9n4nbM75f5Ui33ZbPYXn59EwSgE8CGsHtAeTH5YFeJ9E': 'ETH',
};

// Well-known program IDs -> human labels (pools / routers / launchpads).
// These render as collapsed "infrastructure" nodes rather than wallets.
export const KNOWN_PROGRAM = {
  // Pump.fun ecosystem
  '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P': 'Pump.fun',
  'BQFtMNSBKP3qLsoyocazbKA7fB8313jizRCSs1R6hBma': 'Pump.fun',
  'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA': 'PumpSwap',
  'pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ': 'PumpSwap fees',
  // Raydium
  '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8': 'Raydium AMM',
  'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK': 'Raydium CLMM',
  'CPMDWBwJDtYax9qW7AyRuVC19Cc4L4Vcy4n2BHAbHkCW': 'Raydium CPMM',
  // Jupiter
  'JUP4Fb2cqiRUcaTHdrPC8h2gNsA2ETXiPDD33WcGuJB': 'Jupiter',
  'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4': 'Jupiter',
  // Orca
  'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc': 'Orca Whirlpool',
  '9W959DqEETiGZocYWCQPaJ6sBmUzgfxXfqGeTEdp3aQP': 'Orca',
  // Meteora / others
  'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo': 'Meteora DLMM',
  'opnb2LAfJYbRMAHHvqjCwQxanZn7ReEHp1k81EohpZb': 'OpenBook',
  'PhoeNiXZ8ByJGLkxNfZRnkUfjvmuYqLR89jjFHGqdXY': 'Phoenix',
};

export function extractTransfers(tx) {
  if (!tx || !tx.transaction || !tx.transaction.message) return [];
  const msg = tx.transaction.message;
  const meta = tx.meta || {};
  const accountKeys = msg.accountKeys.map((k) => k.pubkey);

  // Map token account pubkey -> owner wallet (from token balances).
  const ownerByTokenAccount = {};
  for (const bal of [
    ...(meta.preTokenBalances || []),
    ...(meta.postTokenBalances || []),
  ]) {
    if (bal.accountIndex != null && bal.owner) {
      ownerByTokenAccount[accountKeys[bal.accountIndex]] = bal.owner;
    }
  }

  const transfers = [];
  const walk = (instructions) => {
    for (const ix of instructions || []) {
      const p = ix.parsed;
      if (!p || !p.info) continue;
      const prog = ix.program || '';

      if (prog === 'system' && p.type === 'transfer') {
        const from = p.info.source;
        const to = p.info.destination;
        const amount = Number(p.info.lamports || 0);
        if (from && to && from !== to) {
          transfers.push({ from, to, kind: 'sol', amount, mint: null });
        }
      } else if (
        (prog === 'spl-token' || prog === 'spl-token-2022') &&
        (p.type === 'transfer' || p.type === 'transferChecked')
      ) {
        const info = p.info;
        const from = ownerByTokenAccount[info.source] || info.authority || null;
        const to = ownerByTokenAccount[info.destination] || null;
        const mint = info.mint || info.tokenAmount?.mint || null;
        const amount =
          p.type === 'transferChecked'
            ? Number(info.tokenAmount?.amount || 0)
            : Number(info.amount || 0);
        if (from && to && from !== to) {
          transfers.push({ from, to, kind: 'token', amount, mint });
        }
      }
    }
  };

  walk(msg.instructions);
  for (const inner of meta.innerInstructions || []) walk(inner.instructions);
  return transfers;
}

// Transaction traces preserve raw accounts and integer amounts. The wallet
// graph above deliberately merges accounts belonging to the same owner.
function base58Size(value, bytes) {
  if (typeof value !== 'string' || value.length < bytes || value.length > Math.ceil((bytes * 8) / Math.log2(58)))
    return false;
  let n = 0n;
  for (const char of value) {
    const digit = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'.indexOf(char);
    if (digit < 0) return false;
    n = n * 58n + BigInt(digit);
  }
  const zeros = value.match(/^1*/)[0].length;
  return zeros + (n ? Math.ceil(n.toString(16).length / 2) : 0) === bytes;
}

export const isSignature = (value) => base58Size(value, 64);

function units(value) {
  if (Number.isSafeInteger(value) && value >= 0) return String(value);
  if (typeof value === 'string' && /^\d{1,20}$/.test(value) && BigInt(value) <= 0xffffffffffffffffn)
    return BigInt(value).toString();
  return null;
}

const assetKey = (account, mint) => account + '/' + (mint ?? '');
const validDecimals = (v) => Number.isInteger(v) && v >= 0 && v <= 255;
const list = (v) => (Array.isArray(v) ? v : []);
const addresses = (tx) => list(tx?.transaction?.message?.accountKeys).map((k) => k?.pubkey ?? k);

function balances(tx, keys, warn) {
  const meta = tx?.meta;
  const rows = new Map();
  for (const [i, account] of keys.entries()) {
    rows.set(assetKey(account, null), {
      account,
      mint: null,
      owner: account,
      decimals: 9,
      before: units(meta?.preBalances?.[i]),
      after: units(meta?.postBalances?.[i]),
    });
  }
  for (const side of ['before', 'after']) {
    for (const item of list(side === 'before' ? meta?.preTokenBalances : meta?.postTokenBalances)) {
      const account = keys[item?.accountIndex];
      if (!Number.isInteger(item?.accountIndex) || !account || !base58Size(item.mint, 32)) {
        warn('Some token balance records could not be identified.');
        continue;
      }
      const { mint, owner, uiTokenAmount } = item;
      const key = assetKey(account, mint);
      const row = rows.get(key) || { account, mint, before: null, after: null };
      row[side] = units(uiTokenAmount?.amount);
      if (base58Size(owner, 32)) {
        if (row.owner !== undefined && row.owner !== owner) {
          warn('A token account changed owners during this transaction.');
          row.owner = null;
        } else row.owner = owner;
      }
      if (validDecimals(uiTokenAmount?.decimals)) row.decimals = uiTokenAmount.decimals;
      rows.set(key, row);
    }
  }
  // Only infer an empty token balance for an account that did not exist
  // on that side (creation or closure). A missing RPC field alone is unknown.
  for (const row of rows.values()) {
    if (!row.mint) continue;
    const native = rows.get(assetKey(row.account, null));
    if (native.before === '0' && row.after !== null) row.before ??= '0';
    if (native.after === '0' && row.before !== null) row.after ??= '0';
  }
  return rows;
}

// Also valid for failed transactions, where a network fee can still be charged.
export function accountBalances(tx, account, mint = null) {
  const row = balances(tx, addresses(tx), () => {}).get(assetKey(account, mint));
  return { before: row?.before ?? null, after: row?.after ?? null };
}

export function transactionReceipt(tx) {
  if (!tx?.meta || tx.meta.err === undefined) throw new Error('No transaction receipt was available.');
  if (tx.meta.err !== null) throw new Error('This transaction failed. Its transfers did not settle.');
  const signature = tx.transaction?.signatures?.[0];
  const message = tx.transaction?.message;
  const keys = addresses(tx);
  if (
    !isSignature(signature) ||
    !Number.isSafeInteger(tx.slot) ||
    tx.slot < 0 ||
    !Array.isArray(message?.instructions) ||
    !keys.length ||
    keys.some((k) => !base58Size(k, 32))
  )
    throw new Error('The RPC returned a malformed transaction.');

  const warnings = new Set();
  const warn = (text) => warnings.add(text);
  const fee = units(tx.meta.fee);
  const feePayer = keys[0];
  const blockTime = Number.isSafeInteger(tx.blockTime) && tx.blockTime >= 0 ? tx.blockTime : null;
  if (fee === null) warn('The network fee is unavailable.');
  if (!Array.isArray(tx.meta.innerInstructions)) warn('The RPC did not return inner instructions.');
  const rows = balances(tx, keys, warn);
  const expected = new Map();
  if (fee !== null) expected.set(assetKey(feePayer, null), -BigInt(fee));
  const transfers = [];
  const credits = new Map();
  const mints = new Map();
  for (const { account, mint } of rows.values()) {
    if (!mint) continue;
    if (!mints.has(account)) mints.set(account, new Set());
    mints.get(account).add(mint);
  }

  function inspect(ix) {
    const system = ix?.programId ? ix.programId === SYSTEM_PROGRAM : ix?.program === 'system';
    const token = ix?.programId
      ? [TOKEN_PROGRAM, TOKEN_2022].includes(ix.programId)
      : ['spl-token', 'spl-token-2022'].includes(ix?.program);
    if (!system && !token) return;
    const { type, info } = ix.parsed || {};
    const supported = system
      ? ['transfer', 'transferWithSeed']
      : ['transfer', 'transferChecked', 'transferCheckedWithFee'];
    if (!supported.includes(type)) {
      if (!type || /transfer/i.test(type)) warn('Some instructions could not be decoded.');
      return;
    }
    const source = info?.source,
      target = info?.destination;
    const amount = units(system ? info?.lamports : (info?.tokenAmount?.amount ?? info?.amount));
    if (
      typeof source !== 'string' ||
      typeof target !== 'string' ||
      !rows.has(assetKey(source, null)) ||
      !rows.has(assetKey(target, null)) ||
      amount === null
    ) {
      warn('A transfer lacked valid accounts or an exact amount.');
      return;
    }
    if (source === target || amount === '0') return;
    let mint = null;
    if (token) {
      const choices = new Set([...(mints.get(source) || []), ...(mints.get(target) || [])]);
      if (info.mint) choices.add(info.mint);
      if (info.tokenAmount?.mint) choices.add(info.tokenAmount.mint);
      [mint] = choices;
      if (choices.size !== 1 || !base58Size(mint, 32)) {
        warn('A token transfer had a missing or ambiguous mint.');
        return;
      }
    }
    const from = assetKey(source, mint),
      to = assetKey(target, mint);
    const input = rows.get(from),
      output = rows.get(to);
    const sourceOwner = input?.owner ?? null,
      targetOwner = output?.owner ?? null;
    const decimals =
      [info.tokenAmount?.decimals, output?.decimals, input?.decimals].find(validDecimals) ?? null;
    if (!sourceOwner || !targetOwner || decimals === null)
      warn('Some token owner or decimal information was unavailable.');
    transfers.push({ source, target, sourceOwner, targetOwner, mint, decimals, amount });
    const value = BigInt(amount);
    expected.set(from, (expected.get(from) ?? 0n) - value);
    expected.set(to, (expected.get(to) ?? 0n) + value);
    if (credits.has(from)) credits.get(from).intermediate = true;
    let row = credits.get(to);
    if (!row) {
      const before = output?.before ?? null,
        after = output?.after ?? null;
      const net = before !== null && after !== null ? String(BigInt(after) - BigInt(before)) : null;
      row = {
        account: target,
        owner: targetOwner,
        mint,
        decimals,
        amount: '0',
        before,
        after,
        net,
        senders: [],
        intermediate: false,
      };
      credits.set(to, row);
    }
    row.amount = String(BigInt(row.amount) + value);
    if (!row.senders.includes(source)) row.senders.push(source);
  }

  const inner = new Map();
  for (const group of list(tx.meta.innerInstructions)) {
    if (
      !Number.isInteger(group?.index) ||
      !message.instructions[group.index] ||
      !Array.isArray(group.instructions) ||
      inner.has(group.index)
    ) {
      warn('Some inner instructions had missing or invalid positions.');
      continue;
    }
    inner.set(group.index, group.instructions);
  }
  // Interleave CPIs with the parent instructions to distinguish a pass-through
  // from an account that spent its own balance before receiving funds.
  message.instructions.forEach((ix, i) => {
    inspect(ix);
    inner.get(i)?.forEach(inspect);
  });
  for (const key of new Set([...rows.keys(), ...expected.keys()])) {
    const row = rows.get(key);
    if (row?.before == null || row?.after == null) {
      warn('Some balances were missing or outside the safe integer range.');
    } else if (BigInt(row.after) - BigInt(row.before) !== (expected.get(key) ?? 0n)) {
      warn(
        'Transfers and fees do not explain every balance change. Rent, minting or program activity may be involved.',
      );
    }
  }
  if (!transfers.length) warn('No supported SOL or token transfers were decoded.');
  return {
    signature,
    slot: tx.slot,
    blockTime,
    fee,
    feePayer,
    partial: warnings.size > 0,
    warnings: [...warnings],
    transfers,
    recipients: [...credits.values()],
  };
}
