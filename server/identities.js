// Optional, attributed directory aliases only. Never promote a name to proof of
// ownership, a brand match, or a token creation event.
const providers = [
  {
    source: 'Vybe',
    key: () => process.env.VYBE_API_KEY,
    url: 'https://api.vybenetwork.com/wallets/known-accounts?ownerAddress=',
    // https://docs.vybenetwork.com/docs/labeled-wallets
    read(body, address, add) {
      if (!Array.isArray(body?.data)) return false;
      for (const row of body.data) {
        if (row?.ownerAddress !== address) continue;
        const labels = Array.isArray(row.labels) ? row.labels : [];
        add(row.name || row.entityName, labels.includes('KOL') ? 'KOL' : labels[0]);
      }
      return true;
    },
  },
  {
    source: 'OpenDEX',
    key: () => process.env.OPENDEX_API_KEY,
    url: 'https://api.opendex.ws/v2/wallets/labeled?chain=SOL&query=',
    // https://portal.opendex.ws/api-reference/wallets_labeled
    // Search is case-insensitive and also matches label text.
    read(body, address, add) {
      if (!Array.isArray(body?.wallets)) return false;
      for (const row of body.wallets) {
        if (row?.chain !== 'SOL' || row.walletAddress !== address || !Array.isArray(row.labels))
          continue;
        for (const entry of row.labels) add(entry?.label || entry?.handle, entry?.source);
      }
      return true;
    },
  },
];

function plain(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text.length <= 100 && !/[<>\p{Cc}\p{Bidi_Control}]/u.test(text) ? text : '';
}

async function request(provider, key, address, timeout) {
  const res = await fetch(provider.url + address, {
    headers: { 'X-API-Key': key, Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) {
    if ([401, 403, 429].includes(res.status)) provider.pauseUntil = Date.now() + 60_000;
    return null;
  }
  const body = await res.json();
  const aliases = [];
  const valid = provider.read(body, address, (name, category) => {
    name = plain(name);
    if (!name || name === address || aliases.some((item) => item.name === name)) return;
    aliases.push({ name, source: provider.source, category: plain(category) || 'Other' });
  });
  return valid && !body.error ? aliases : null;
}

// One worker per service per batch. Share pending lookups and limit total work
// across simultaneous scans. A timeout or rejected response is never a miss.
async function resolve(provider, addresses) {
  const key = provider.key()?.trim();
  const result = new Map();
  if (!key) return result;
  const cache = (provider.cache ??= new Map());
  const pending = (provider.pending ??= new Map());
  const recent = (provider.recent ??= []);
  const deadline = Date.now() + 4000;
  let remaining = 8;
  for (const address of addresses) {
    const now = Date.now();
    const cached = cache.get(address);
    if (cached?.expires > now) {
      result.set(address, cached.aliases);
      continue;
    }
    let lookup = pending.get(address);
    if (!lookup) {
      while (recent.length && recent[0] <= now - 60_000) recent.shift();
      if (
        now < provider.pauseUntil ||
        now >= deadline ||
        !remaining ||
        recent.length >= 30 ||
        pending.size >= 2
      )
        continue;
      remaining--;
      recent.push(now);
      lookup = request(provider, key, address, Math.min(2000, deadline - now))
        .then((aliases) => {
          if (aliases) {
            if (cache.size >= 2000) cache.delete(cache.keys().next().value);
            cache.set(address, { aliases, expires: Date.now() + (aliases.length ? 600_000 : 60_000) });
          }
          return aliases;
        })
        .catch(() => null)
        .finally(() => pending.delete(address));
      pending.set(address, lookup);
    }
    const aliases = await lookup;
    if (aliases) result.set(address, aliases);
    else remaining = 0;
  }
  return result;
}

export async function aliasesFor(addresses) {
  if (!Array.isArray(addresses)) return {};
  const unique = [
    ...new Set(
      addresses.filter((a) => typeof a === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)),
    ),
  ];
  const matches = await Promise.all(providers.map((provider) => resolve(provider, unique)));
  const result = {};
  for (const address of unique) {
    const aliases = matches.flatMap((rows) => rows.get(address) || []);
    const local = publicAlias(address);
    if (local) aliases.unshift(local);
    if (aliases.length) result[address] = aliases;
  }
  return result;
}

// Public Solscan display labels checked 2026-12-12. These are profile hints only.
// Each source is the account page for that exact address.
const publicProfiles = new Map([
  ['DjM7Tu7whh6P3pGVBfDzwXAx2zaw51GJWrJE3PwtuN7s', 'chillhousedev'], // https://solscan.io/account/DjM7Tu7whh6P3pGVBfDzwXAx2zaw51GJWrJE3PwtuN7s
  ['suqh5sHtr8HyJ7q8scBimULPkPpA557prMG47xCHQfK', 'cupseyy'], // https://solscan.io/account/suqh5sHtr8HyJ7q8scBimULPkPpA557prMG47xCHQfK
  ['DfMxre4cKmvogbLrPigxmibVTTQDuzjdXojWzjCXXhzj', 'Euris'], // https://solscan.io/account/DfMxre4cKmvogbLrPigxmibVTTQDuzjdXojWzjCXXhzj
  ['CyaE1VxvBrahnPWkqm5VsdCvyS2QmNht2UFrKJHga54o', 'cented69420'], // https://solscan.io/account/CyaE1VxvBrahnPWkqm5VsdCvyS2QmNht2UFrKJHga54o
  ['2fg5QD1eD7rzNNCsvnhmXFm5hqNgwTTG8p7kQ6f3rx6f', 'cupseyyyyy'], // https://solscan.io/account/2fg5QD1eD7rzNNCsvnhmXFm5hqNgwTTG8p7kQ6f3rx6f
  ['4Be9CvxqHW6BYiRAxW9Q3xu1ycTMWaL5z8NX4HR3ha7t', 'mitch'], // https://solscan.io/account/4Be9CvxqHW6BYiRAxW9Q3xu1ycTMWaL5z8NX4HR3ha7t
  ['G6fUXjMKPJzCY1rveAE6Qm7wy5U3vZgKDJmN1VPAdiZC', 'clukz'], // https://solscan.io/account/G6fUXjMKPJzCY1rveAE6Qm7wy5U3vZgKDJmN1VPAdiZC
  ['FAicXNV5FVqtfbpn4Zccs71XcfGeyxBSGbqLDyDJZjke', 'radianceee'], // https://solscan.io/account/FAicXNV5FVqtfbpn4Zccs71XcfGeyxBSGbqLDyDJZjke
  ['GJA1HEbxGnqBhBifH9uQauzXSB53to5rhDrzmKxhSU65', 'Latuche95'], // https://solscan.io/account/GJA1HEbxGnqBhBifH9uQauzXSB53to5rhDrzmKxhSU65
  ['4BdKaxN8G6ka4GYtQQWk4G4dZRUTX2vQH9GcXdBREFUk', 'jijo'], // https://solscan.io/account/4BdKaxN8G6ka4GYtQQWk4G4dZRUTX2vQH9GcXdBREFUk
  ['EHg5YkU2SZBTvuT87rUsvxArGp3HLeye1fXaSDfuMyaf', 'tils'], // https://solscan.io/account/EHg5YkU2SZBTvuT87rUsvxArGp3HLeye1fXaSDfuMyaf
  ['DYAn4XpAkN5mhiXkRB7dGq4Jadnx6XYgu8L5b3WGhbrt', 'KayThedoc'], // https://solscan.io/account/DYAn4XpAkN5mhiXkRB7dGq4Jadnx6XYgu8L5b3WGhbrt
  ['6HJetMbdHBuk3mLUainxAPpBpWzDgYbHGTS2TqDAUSX2', 'onlyljc'], // https://solscan.io/account/6HJetMbdHBuk3mLUainxAPpBpWzDgYbHGTS2TqDAUSX2
  ['5B52w1ZW9tuwUduueP5J7HXz5AcGfruGoX6YoAudvyxG', 'Yennii56'], // https://solscan.io/account/5B52w1ZW9tuwUduueP5J7HXz5AcGfruGoX6YoAudvyxG
]);

export function publicAlias(address) {
  const name = publicProfiles.get(address);
  return name ? { name, source: 'Solscan profile', category: 'Public label' } : null;
}
