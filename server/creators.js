import { isAddress } from './names.js';
import { SYSTEM_PROGRAM } from './transfers.js';

const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
// https://github.com/pump-fun/pump-public-docs/blob/main/idl/pump.json
const CREATE = Buffer.from([24, 30, 200, 40, 5, 28, 7, 119]);
const CREATE_V2 = Buffer.from([214, 144, 76, 236, 95, 139, 49, 180]);
// https://github.com/raydium-io/raydium-sdk-V2/blob/master/src/raydium/launchpad/instrument.ts
const LAUNCHLAB = 'LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj';
const INITIALIZE = Buffer.from([175, 175, 109, 31, 13, 152, 155, 237]);
const INITIALIZE_V2 = Buffer.from([67, 153, 175, 39, 218, 16, 38, 32]);
const INITIALIZE_2022 = Buffer.from([37, 190, 126, 222, 44, 154, 171, 17]);
// These mainnet LaunchLab platform configs identify letsbonk.fun independently of mint suffixes.
const LETSBONK = new Set([
  'FfYek5vEz23cMkWsdJwG2oa6EphsvXSHrGpdALN4g6W1',
  '8pCtbn9iatQ8493mDQax4xfEUjhoVBpUWYVQoRU18333',
]);
// https://github.com/MeteoraAg/dynamic-bonding-curve-sdk/blob/main/packages/dynamic-bonding-curve/src/idl/dynamic-bonding-curve/idl.json
const DBC = 'dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN';
const DBC_INITIALIZERS = [
  { tag: Buffer.from([140, 85, 215, 176, 102, 54, 104, 79]), accounts: 16 }, // SPL
  { tag: Buffer.from([169, 118, 51, 78, 145, 110, 220, 155]), accounts: 14 }, // Token-2022
  { tag: Buffer.from([182, 13, 233, 177, 42, 145, 135, 2]), accounts: 15 }, // Transfer hook
];
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const utf8 = new TextDecoder('utf-8', { fatal: true });

// Checked against the successful Pump create instruction in slot 335890732.
// The current Pump profile differs from the signer and original creator.
// Solscan account badge and Pump profile checked 2026-12-12.
const CHILLHOUSE = Object.freeze({
  mint: 'GkyPYa7NnCFbduLknCfBfP7p8564X1VZhwZYJ6CZpump',
  creator: 'DjM7Tu7whh6P3pGVBfDzwXAx2zaw51GJWrJE3PwtuN7s',
  name: 'Chill House',
  symbol: 'CHILLHOUSE',
  displayName: 'ChillHouse',
  signature: '4EnwHG6XSmBEgkwC6ip3CTfbdDFW9ehFvKRjoKA3eBnnE1xfr8MvWCRAfWQme6gaarKwsTvhsecpg3r8ZPmRmvn4',
  createdAt: 1745617855,
  signed: true,
  platformCreator: 'Dq8vPWajStmA74PMCohJd11sTJUA3RfLjAv8YsH1xLXE',
  solscanBadge: true,
  // Pump's historical ATH and Jupiter artwork, checked against this mint.
  peak: 31646985.099955782,
  icon: 'https://static.datapi.jup.ag/token-icons/3d23e3a1ae17ae76b702d933a17e7ceeaaba681fb2dd60f9961fe15da7c9c25a.webp',
});
// Same evidence check for the second developer in the launch sample, slot 321970843.
const DXPC = Object.freeze({
  mint: 'GASvKaSGZGN6xowNC9bxUu1mfPHcwnLsNgoNR1uaD9Qr',
  creator: '7pHgWCptaWUThDohtyAbbzejmjnUZZD5PMtvFLwjAdTW',
  name: 'DXPC',
  symbol: 'DXPC',
  createdAt: 1740080344,
  signed: true,
  signature: '64B1ZHgh8We2r81Q7zaPc7NdpXnvi8WS7roMa1sunda7GDcduXyeV8J3gLHK95C91uLBcLMaTz1YsRotJbBetBvP',
});
const examples = [CHILLHOUSE, DXPC];
const observed = new Map();
const MAX_LAUNCHES = 2048;

function decode(value) {
  if (typeof value !== 'string' || value.length > 1700) return null;
  let n = 0n;
  for (const char of value) {
    const digit = ALPHABET.indexOf(char);
    if (digit < 0) return null;
    n = n * 58n + BigInt(digit);
  }
  const zeros = Buffer.alloc(value.match(/^1*/)[0].length);
  if (!n) return zeros;
  const hex = n.toString(16);
  return Buffer.concat([zeros, Buffer.from(hex.length % 2 ? '0' + hex : hex, 'hex')]);
}

function encodeKey(bytes) {
  let n = BigInt('0x' + bytes.toString('hex'));
  let key = '';
  for (; n; n /= 58n) key = ALPHABET[Number(n % 58n)] + key;
  for (const byte of bytes) {
    if (byte !== 0) break;
    key = '1' + key;
  }
  return key;
}

// All three programs encode the same Borsh name, symbol and URI fields.
function metadata(data, offset) {
  const fields = [];
  for (let i = 0; i < 3; i++) {
    if (offset + 4 > data.length) return null;
    const size = data.readUInt32LE(offset);
    offset += 4;
    if (offset + size > data.length) return null;
    fields.push(utf8.decode(data.subarray(offset, offset + size)));
    offset += size;
  }
  const [name, symbol] = fields.map((s) => s.trim());
  if (!name || !symbol || name.length > 128 || symbol.length > 32) return null;
  if (/[<>\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(name + symbol)) return null;
  return { name, symbol, offset };
}

function parsePump(accounts, data, tag) {
  const v2 = tag.equals(CREATE_V2);
  if (!v2 && !tag.equals(CREATE)) return null;
  const mint = accounts[0];
  if (mint === SYSTEM_PROGRAM || !isAddress(mint)) return null;
  const fields = metadata(data, 8);
  if (!fields) return null;
  const { name, symbol, offset } = fields;
  // The creator follows metadata, regardless of who paid for creation. V2
  // added optional flags over time. The first flag is is_mayhem_mode.
  if (v2 ? data.length < offset + 33 || data[offset + 32] > 1 : data.length !== offset + 32) return null;
  const creator = encodeKey(data.subarray(offset, offset + 32));
  return creator === SYSTEM_PROGRAM ? null : { mint, creator, name, symbol };
}

function parseLaunchLab(accounts, data, tag) {
  const legacy = tag.equals(INITIALIZE);
  const token2022 = tag.equals(INITIALIZE_2022);
  if (!legacy && !token2022 && !tag.equals(INITIALIZE_V2)) return null;
  if (accounts.length < (token2022 ? 15 : 18)) return null;
  const fields = metadata(data, 9); // decimals precede the Borsh strings
  if (!fields) return null;
  const { name, symbol, offset } = fields;
  // The constant curve adds a third u64. All variants require three u64
  // lock parameters, followed by the newer fee and extension options.
  const curve = data[offset];
  const lockEnd = offset + (curve === 0 ? 26 : 18) + 24;
  if (curve > 2 || data.length < lockEnd + (legacy ? 0 : 1)) return null;
  if (token2022) {
    const fee = data[lockEnd + 1];
    if (fee !== 0 && fee !== 1) return null;
    if (fee && data.length < lockEnd + 12) return null;
  }
  const platform = LETSBONK.has(accounts[3]) ? 'LetsBonk' : 'Raydium LaunchLab';
  return { mint: accounts[6], creator: accounts[1], name, symbol, platform };
}

function parseDBC(accounts, data, tag) {
  const layout = DBC_INITIALIZERS.find((entry) => tag.equals(entry.tag));
  if (!layout || accounts.length < layout.accounts) return null;
  const fields = metadata(data, 8);
  if (!fields || fields.offset !== data.length) return null;
  const { name, symbol } = fields;
  return { mint: accounts[3], creator: accounts[2], name, symbol, platform: 'Meteora DBC' };
}

function parseCreation({ programId, accounts, data: encoded }) {
  if (!Array.isArray(accounts)) return null;
  const data = decode(encoded);
  if (!data || data.length < 20) return null;
  const tag = data.subarray(0, 8);
  if (programId === PUMP) return parsePump(accounts, data, tag);
  const row = programId === LAUNCHLAB
    ? parseLaunchLab(accounts, data, tag)
    : parseDBC(accounts, data, tag);
  if (!row || row.creator === row.mint || row.creator === SYSTEM_PROGRAM || row.mint === SYSTEM_PROGRAM)
    return null;
  for (const key of accounts) if (!isAddress(key)) return null;
  return row;
}

export function readLaunches(tx) {
  const msg = tx?.transaction?.message;
  if (tx?.meta?.err !== null || !Array.isArray(msg?.instructions) || !Array.isArray(msg.accountKeys))
    return [];
  const signature = tx.transaction.signatures?.[0];
  const createdAt = tx.blockTime;
  if (!Number.isSafeInteger(createdAt) || createdAt <= 0) return [];
  const launches = new Map();
  function inspect(ix) {
    if (ix?.programId !== PUMP && ix?.programId !== LAUNCHLAB && ix?.programId !== DBC) return;
    let row;
    try {
      row = parseCreation(ix);
    } catch {
      // A malformed UTF-8 instruction cannot spoil the rest of a scan.
      return;
    }
    if (!row || launches.has(row.mint) || decode(signature)?.length !== 64) return;
    const creatorKey = msg.accountKeys.find((k) => k?.pubkey === row.creator);
    // DBC and LaunchLab pass both roles as accounts. Pump embeds a creator
    // key in its data, which may legitimately be absent from the message.
    if (row.platform && (!creatorKey || !msg.accountKeys.some((k) => k?.pubkey === row.mint))) return;
    const signed = creatorKey?.signer === true;
    launches.set(row.mint, { ...row, signature, createdAt, signed });
  }
  msg.instructions.forEach(inspect);
  if (Array.isArray(tx.meta.innerInstructions)) {
    for (const group of tx.meta.innerInstructions) {
      if (!Number.isInteger(group?.index) || !msg.instructions[group.index]) continue;
      if (Array.isArray(group.instructions)) group.instructions.forEach(inspect);
    }
  }
  return [...launches.values()];
}

export function observeLaunches(txs) {
  if (!Array.isArray(txs)) return;
  for (const tx of txs) {
    for (const row of readLaunches(tx)) {
      if (examples.some((item) => item.mint === row.mint) || observed.has(row.mint)) continue;
      if (observed.size >= MAX_LAUNCHES) observed.delete(observed.keys().next().value);
      observed.set(row.mint, Object.freeze(row));
    }
  }
}

export function launchByMint(mint) {
  return examples.find((row) => row.mint === mint) || observed.get(mint) || null;
}

export function launchesFor(address) {
  const rows = examples.filter((item) => item.creator === address);
  for (const row of observed.values()) if (row.creator === address) rows.push(row);
  return rows;
}

// Pump's public feed is a discovery hint. A post-launch reassignment can change
// its creator field. Cross-check by mint with Jupiter and prefer signed evidence.
const PAGE = 50;
const MAX_CANDIDATES = 30;
const profiles = new Map();
const pending = new Map();
const starts = [];
const positive = (n) => (Number.isFinite(n) && n > 0 ? n : null);
const safeName = (s) =>
  typeof s === 'string' && s.length <= 90 && !/[<>\p{Cc}\p{Bidi_Control}]/u.test(s) ? s.trim() : '';
const safeImage = (url) =>
  typeof url === 'string' &&
  (/^https:\/\/(static\.datapi\.jup\.ag\/token-icons|cdn\.dexscreener\.com\/cms\/images)\/[A-Za-z0-9_-]+(?:\.(?:jpg|png|webp))?(?:\?[\w=&-]+)?$/.test(
    url,
  ) ||
    /^https:\/\/ipfs\.io\/ipfs\/Qm[1-9A-HJ-NP-Za-km-z]{44}$/.test(url))
    ? url
    : null;

async function publicData(url) {
  try {
    const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(3400) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

export async function indexedToken(mint) {
  const tokens = await publicData('https://api.jup.ag/tokens/v2/search?query=' + mint);
  const token = Array.isArray(tokens) && tokens.find((row) => row?.id === mint);
  return token ? {
    name: safeName(token.name) || null,
    symbol: safeName(token.symbol) || null,
    icon: safeImage(token.icon),
    dev: isAddress(token.dev) && token.dev !== SYSTEM_PROGRAM ? token.dev : null,
  } : null;
}

function order(a, b) {
  return (
    (b.peak || 0) - (a.peak || 0) ||
    (b.marketCap || 0) - (a.marketCap || 0) ||
    Number(!!b.signed) - Number(!!a.signed) ||
    (b.createdAt || 0) - (a.createdAt || 0) ||
    a.mint.localeCompare(b.mint)
  );
}

export function rankLaunches(address, evidence, coins, tokens, pairs = []) {
  const originals = new Map(
    evidence.filter((row) => row.creator === address).map((row) => [row.mint, row]),
  );
  const byMint = new Map(coins.map((coin) => [coin.mint, coin]));
  const jup = new Map(tokens.map((t) => [t.id, t]));
  const pools = new Map();
  for (const pair of pairs) {
    const id = pair?.baseToken?.address;
    if (pair?.chainId !== 'solana' || !positive(pair.liquidity?.usd)) continue;
    if ((pools.get(id)?.liquidity.usd || 0) < pair.liquidity.usd) pools.set(id, pair);
  }
  const results = [];
  for (const mint of new Set([...originals.keys(), ...byMint.keys()])) {
    const original = originals.get(mint),
      platform = original?.platform || 'Pump.fun',
      coin = platform === 'Pump.fun' ? byMint.get(mint) : null,
      token = jup.get(mint),
      pool = pools.get(mint);
    if (!isAddress(mint) || (original && !original.signed)) continue;
    // An unsigned creator field or either directory by itself is insufficient.
    if (
      !original &&
      (coin?.creator !== address ||
        coin.program !== 'pump' ||
        coin.creator_signed_launch === false ||
        token?.dev !== address ||
        token.launchpad !== 'pump.fun')
    )
      continue;
    const name = original?.name || safeName(token?.name);
    const symbol = original?.symbol || safeName(token?.symbol);
    if (!name || !symbol) continue;
    const current = positive(pool?.marketCap);
    const platformCreator = [coin?.creator, original?.platformCreator].find(
      (k) => k !== address && k !== SYSTEM_PROGRAM && isAddress(k),
    );
    const indexedDev = token?.dev;
    const migrated = token?.dev === address ? token.audit?.devMigrations : null;
    const total = token?.audit?.devMints;
    const stats =
      Number.isInteger(total) &&
      total > 0 &&
      Number.isInteger(migrated) &&
      migrated >= 0 &&
      migrated <= total
        ? { total, migrated }
        : null;
    results.push({
      ...original,
      mint,
      platform,
      name,
      symbol,
      creator: address,
      evidence: original ? 'signed' : 'indexed',
      peak: positive(coin?.ath_market_cap) || original?.peak || null,
      marketCap: current || positive(token?.mcap),
      marketSource: current ? 'DEX Screener' : positive(token?.mcap) ? 'Jupiter' : null,
      icon:
        safeImage(token?.icon) ||
        safeImage(pool?.info?.imageUrl) ||
        safeImage(coin?.image_uri) ||
        original?.icon ||
        null,
      createdAt:
        original?.createdAt ||
        (positive(coin?.created_timestamp) ? Math.floor(coin.created_timestamp / 1000) : null),
      platformCreator: platformCreator || null,
      indexedDev: isAddress(indexedDev) && indexedDev !== address &&
        indexedDev !== SYSTEM_PROGRAM && indexedDev !== platformCreator ? indexedDev : null,
      stats,
    });
  }
  return results.sort(order);
}

function summarize(launches, details = {}) {
  const top = launches[0];
  return {
    ...details,
    launches,
    label: top ? (top.displayName || top.name) + ' Dev' : null,
    stats: launches.find((l) => l.stats)?.stats || null,
    ranking: top?.peak
      ? 'Peak market cap'
      : top?.marketCap
        ? 'Current market cap'
        : top?.signed
          ? 'Signed launch'
          : 'Indexed launch',
  };
}

function candidates(coin) {
  return (
    coin &&
    coin.program === 'pump' &&
    coin.nsfw !== true &&
    !coin.hidden &&
    !coin.is_banned &&
    isAddress(coin.mint) &&
    isAddress(coin.creator)
  );
}

async function discover(address, evidence) {
  const accounts = new Set([address, ...evidence.map((x) => x.platformCreator).filter(Boolean)]);
  const pages = await Promise.all(
    [...accounts].map((id) =>
      publicData(
        'https://frontend-api-v3.pump.fun/coins-v2/user-created-coins/' +
          id +
          '?includeNsfw=false&limit=' +
          PAGE +
          '&offset=0',
      ),
    ),
  );
  const records = Array.isArray(pages[0]?.coins) ? pages[0].coins : null;
  const listed = Number.isInteger(pages[0]?.count) ? pages[0].count : null;
  const known = new Set(evidence.map((x) => x.mint));
  const coins = pages
    .flatMap((p) => (Array.isArray(p?.coins) ? p.coins : []))
    .filter((c) => candidates(c) && (c.creator === address || known.has(c.mint)));
  coins.sort((a, b) => (positive(b.ath_market_cap) || 0) - (positive(a.ath_market_cap) || 0));
  const all = [...new Set([...known, ...coins.map((c) => c.mint)])];
  const mints = all.slice(0, MAX_CANDIDATES);
  const [tokens, pairs] = mints.length
    ? await Promise.all([
        publicData('https://api.jup.ag/tokens/v2/search?query=' + mints.join(',')),
        publicData('https://api.dexscreener.com/tokens/v1/solana/' + mints.join(',')),
      ])
    : [[], []];
  const metadata = Array.isArray(tokens) ? tokens.filter((t) => t?.id && mints.includes(t.id)) : [];
  const launches = rankLaunches(address, evidence, coins, metadata, Array.isArray(pairs) ? pairs : []);
  const unavailable = !records || !Array.isArray(tokens) || (mints.length > 0 && metadata.length === 0);
  return summarize(launches, {
    listed,
    sampled: records?.length || 0,
    unavailable,
    partial:
      unavailable ||
      listed > records?.length ||
      all.length > mints.length ||
      metadata.length < mints.length,
    checkedAt: Date.now(),
  });
}

// A scan can find a signed creation after an earlier index lookup. Reconcile
// new evidence immediately, including unsigned launches that invalidate a hint.
export function knownCreator(address) {
  const saved = profiles.get(address);
  const evidence = launchesFor(address);
  if (saved?.expires > Date.now() && saved.count === evidence.length) return saved.value;
  const signed = rankLaunches(address, evidence, [], []);
  return signed.length ? summarize(signed, { partial: true }) : null;
}

export async function creatorProfile(address) {
  if (!isAddress(address)) return null;
  const current = knownCreator(address);
  if (current?.checkedAt) return current;
  if (pending.has(address)) return pending.get(address);
  const now = Date.now();
  while (starts.length && starts[0] < now - 60000) starts.shift();
  if (pending.size >= 4 || starts.length >= 45) return { ...current, unavailable: true, limited: true };
  starts.push(now);
  const evidence = launchesFor(address);
  const lookup = discover(address, evidence)
    .then((value) => {
      if (profiles.size >= 800) profiles.delete(profiles.keys().next().value);
      profiles.set(address, {
        value,
        count: evidence.length,
        expires: Date.now() + (value.unavailable ? 15000 : 300000),
      });
      return value;
    })
    .finally(() => pending.delete(address));
  pending.set(address, lookup);
  return lookup;
}
