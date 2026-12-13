// SNS primary domains are selected by the wallet owner. Arkham remains optional.
const SNS = 'https://sns-api.bonfida.com/v2/user/fav-domains/';
const WEB3BIO = 'https://api.web3.bio/ns/solana/';
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const cache = new Map();
const UNKNOWN = Object.freeze({ name: null, source: null });
const BATCH_SIZE = 20; // https://docs.sns.id/dev/sns-api/primary-domains

export function isAddress(value) {
  if (typeof value !== 'string' || value.length < 32 || value.length > 44) return false;
  // Count the leading zero bytes separately. A base58 regex alone admits
  // strings that decode to fewer or more than the required 32 bytes.
  let number = 0n;
  for (const char of value) {
    const digit = BASE58.indexOf(char);
    if (digit < 0) return false;
    number = number * 58n + BigInt(digit);
  }
  const zeros = value.match(/^1*/)[0].length;
  return zeros + (number ? Math.ceil(number.toString(16).length / 2) : 0) === 32;
}

async function request(url, deadline, headers) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error('Name resolution timed out');
  const res = await fetch(url, { signal: AbortSignal.timeout(Math.min(2400, remaining)), headers });
  if (!res.ok) throw new Error('Name lookup returned ' + res.status);
  const data = await res.json();
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.error) {
    throw new Error('Invalid name response');
  }
  return data;
}

async function limited(items, deadline, handle) {
  let next = 0;
  const worker = async () => {
    while (next < items.length && Date.now() < deadline) await handle(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(3, items.length) }, worker));
}

function save(address, value) {
  if (cache.size >= 5000) cache.delete(cache.keys().next().value);
  cache.set(address, { value, expires: Date.now() + (value.name ? 300_000 : 30_000) });
}

// The 2D graph library accepts HTML tooltips. Provider data must be plain
// text, without directional overrides that could disguise an address suffix.
function displayName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 255 || /[<>\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(name))
    return null;
  return name;
}

function snsName(identity) {
  const name = displayName(identity);
  if (!name || /\s/.test(name)) return null;
  return { name: /\.(sol|sns)$/i.test(name) ? name : name + '.sol', source: 'sns' };
}

export async function resolveNames(addresses) {
  const unique = [...new Set(Array.isArray(addresses) ? addresses.filter(isAddress) : [])];
  const result = {};
  const pending = [];
  const deadline = Date.now() + 5500;
  for (const address of unique) {
    const cached = cache.get(address);
    if (cached?.expires > Date.now()) {
      result[address] = cached.value;
    } else {
      cache.delete(address);
      result[address] = UNKNOWN;
      pending.push(address);
    }
  }
  const batches = [];
  for (let i = 0; i < pending.length; i += BATCH_SIZE) batches.push(pending.slice(i, i + BATCH_SIZE));
  const misses = new Set();
  await limited(batches, deadline, async (batch) => {
    try {
      const data = await request(SNS + batch.join(','), deadline);
      if (Object.keys(data).some((key) => !batch.includes(key))) return;
      for (const address of batch) {
        const label = snsName(data[address]);
        if (label) {
          result[address] = label;
          save(address, label);
        } else if (data[address] == null) {
          misses.add(address);
        }
      }
    } catch {
      // A failed batch is not evidence that these wallets have no names.
    }
  });

  // Never fan out a failed SNS batch into dozens of Web3.bio calls.
  if (unique.length === 1 && pending.length && !result[pending[0]].name) {
    const address = pending[0];
    try {
      const data = await request(WEB3BIO + address, deadline);
      const label = data.platform === 'sns' && data.identity !== address && snsName(data.identity);
      if (label) {
        result[address] = label;
        save(address, label);
      }
    } catch {
      misses.delete(address);
    }
  }

  const unresolved = pending.filter((address) => !result[address].name);
  if (process.env.ARKHAM_API_KEY) {
    await limited(unresolved, deadline, async (address) => {
      try {
        const data = await request('https://api.arkm.com/intelligence/address/' + address, deadline, {
          'API-Key': process.env.ARKHAM_API_KEY,
        });
        const name = displayName(data.arkhamEntity?.name || data.entity?.name || data.name);
        if (name) {
          result[address] = { name, source: 'arkham' };
          save(address, result[address]);
        } else if (misses.has(address)) save(address, UNKNOWN);
      } catch {
        // Optional provider. Leave failures retryable.
      }
    });
  } else {
    for (const address of unresolved) if (misses.has(address)) save(address, UNKNOWN);
  }
  return result;
}

export async function resolveName(address) {
  if (!isAddress(address)) return UNKNOWN;
  return (await resolveNames([address]))[address];
}

export async function resolveAddress(name) {
  if (typeof name !== 'string' || name.length > 255 || !/^\S+\.(sol|sns)$/i.test(name)) return null;
  try {
    const data = await request(WEB3BIO + encodeURIComponent(name), Date.now() + 2400);
    return isAddress(data.address) ? data.address : null;
  } catch {
    return null;
  }
}
