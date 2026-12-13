import { KNOWN_PROGRAM } from '../../server/transfers.js';

// Public labels checked against https://solscan.io/account/<full address>.
// An exchange account does not identify the customer on the other side.
const exchanges = new Map();
function register(brand, accounts) {
  for (const [id, name] of Object.entries(accounts))
    exchanges.set(id, { brand, name, source: 'Solscan' });
}
register('binance', {
  '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM': 'Binance 3',
  '8DfHuYFv7VQ6wgcGtVDN2vtFn5ezF52hHNtPWYcqm8hU': 'Binance Hot Wallet',
  c5f9zfpkKMD9N8uLqJcFeJAAz7v12vDMnup9Y6EeQkk: 'Binance Cold Wallet',
  '38xCLm9kSExfGU1GdyVuX4vop7SZns9kU2mQyTmmMdUP': 'Binance Cold Wallet',
  '53unSgGWqEWANcPYRF35B2Bgf8BkszUtcccKiXwGGLyr': 'Binance.US Hot Wallet',
});
register('coinbase', {
  FpwQQhQQoEaVu3WU2qZMfF1hx48YyfwsLoRgXG83E99Q: 'Coinbase Hot Wallet 1',
  GJRs4FwHtemZ5ZE9x3FNvJ8TMwitKTh21yxdRPqn7npE: 'Coinbase Hot Wallet 2',
  '5g7yNHyGLJ7fiQ9SN9mf47opDnMjc585kqXWt6d7aBWs': 'Coinbase Hot Wallet',
});
register('kraken', {
  '6LY1JzAFVZsP2a2xKrtU6znQMQ5h4i7tocWdgrkZzkzF': 'Kraken Hot Wallet',
  CDhUgGEiUxx1aTbnoiSAKcmBhnGUFRQ6AMzuLQRD5VFZ: 'Kraken Hot Wallet',
  '9cNE6KBg2Xmf34FPMMvzDF8yUHMrgLRzBV3vD7b1JnUS': 'Kraken Cold Wallet',
  F7RkX6Y1qTfBqoX5oHoZEgrG1Dpy55UZ3GfWwPbM58nQ: 'Kraken Cold Wallet',
});
register('bybit', {
  '7cAui6ADtxLnpRr2wYvwJWTkzwgmVF2LYKnjKTLx4xR8': 'Bybit Wallet 1',
  iGdFcQoyR2MwbXMHQskhmNsqddZ6rinsipHc4TNSdwu: 'Bybit Wallet 10',
  '2qo8jvuc49pFmTjmUHLiARSV6ppPTaE7gw27ZJ6DnNZy': 'Bybit Wallet 12',
  '5LZkATrLwHYCQj2YuVbjjgsDZzBk6YfL4pFQRJmtboT2': 'Bybit Wallet 15',
});
register('okx', {
  is6MTRHEgyFLNTfYcuV4QBWLjrZBfmhVNYR6ccgr8KV: 'OKX Hot Wallet 1',
  '8wM44Ryv9DFCSfkgUnPEPgnsc53arT4cnmXL6LnnC4UW': 'OKX Hot Wallet',
  C1Fr2dLHvNMWKFuiM5nK5StfgWjbM6QcZcC5nkcYghkJ: 'OKX Hot Wallet',
  '2YxQCXt9spMwoQZiwFLwdjHtscVvXi4nmxCkQCD6Rvgg': 'OKX Hot Wallet',
});
register('robinhood', {
  DwdrYTtTWHfnfJBiN2RH6EgPbquDQLjZTfTwpykPEq1g: 'Robinhood Hot Wallet',
  '8Tp9fFkZ2KcRBLYDTUNXo98Ez6ojGb6MZEPXfGDdeBzG': 'Robinhood Cold Wallet',
});
register('kucoin', {
  HVh6wHNBAsG3pq1Bj5oCzRjoWKVogEDHwUHkRz3ekFgt: 'KuCoin Cold Wallet',
  FZ1t8TZtx7VSCQdBsxvFJiezj9paUBF6Ub7RKA2eTGyE: 'KuCoin Cold Wallet',
  '6BhBoBB47wSGjK5uzcGWNcTf2oNRPQNuv6GVdkNyj9PB': 'KuCoin Cold Wallet',
});
register('crypto-com', {
  '9VWD3xbXWtC2aGN1mQcVFwZMRPSjJfknNYq4DqGQ7B8B': 'Crypto.com Hot Wallet',
  AobVSwdW9BbpMdJvTqeCN4hPAmh4rHm7vwLnQ5ATSyrS: 'Crypto.com Hot Wallet 2',
});
register('mexc', {
  ASTyfSima4LLAdDgoFGkgqoKowG1LZFDr9fAQrg7iaJZ: 'MEXC',
  '5PAhQiYdLBd6SVdjzBQDxUAEFyDdF5ExNPQfcscnPRj5': 'MEXC 2',
});

const programs = new Set(Object.values(KNOWN_PROGRAM));
const protocols = new Map([
  ['Pump.fun', 'pump'],
  ['PumpSwap', 'pump'],
  ['Jupiter', 'jupiter'],
  ['Raydium', 'raydium'],
  ['Orca', 'orca'],
  ['Meteora', 'meteora'],
]);

export function brandImage(brand) {
  return '/brands/' + brand + (brand === 'orca' ? '.png' : brand === 'pump' ? '.ico' : '.svg');
}

export function identity(id, data = {}) {
  if (exchanges.has(id)) return exchanges.get(id);
  // Only the scanner's owner classification can label a program-owned account.
  // A self-selected SNS domain can never grant a logo.
  const direct = Object.hasOwn(KNOWN_PROGRAM, id) && KNOWN_PROGRAM[id];
  const program = direct || (data.kind === 'pda' && programs.has(data.label) && data.label);
  if (program)
    return {
      name: program,
      source: direct ? 'Program address' : 'Program owner',
      brand: protocols.get(program.split(' ')[0]) || null,
    };
  const base = { name: data.name || null, source: data.nameSource || null, brand: null };
  if (data.aliases?.length) base.aliases = data.aliases;
  if (data.creator?.label) base.creator = data.creator;
  return base;
}

// Keep only evidence for this exact public key. A name is never a brand.
export function withName(n, names = {}) {
  const id = n.address || n.id;
  const entry = names[id];
  const known = identity(id, n);
  if (known.brand || known.source === 'Program owner' || known.source === 'Program address')
    return { ...n, name: known.name, nameSource: known.source };
  if (!entry) return n;
  const aliases = [...(n.aliases || []), ...(entry.aliases || [])];
  if (entry.name)
    aliases.push({
      name: entry.name,
      source:
        entry.source === 'sns'
          ? 'SNS primary domain'
          : entry.source === 'arkham'
            ? 'Arkham'
            : entry.source,
    });
  const distinct = aliases.filter(
    (a, i) => a.name && aliases.findIndex((b) => b.name === a.name && b.source === a.source) === i,
  );
  const creator =
    entry.creator?.label && entry.creator.launches?.[0]?.creator === id ? entry.creator : n.creator;
  const preferred =
    distinct.find((a) => a.source === 'Solscan profile') ||
    distinct.find((a) => a.source === 'SNS primary domain') ||
    distinct[0];
  const name = creator?.label || preferred?.name || n.name;
  const nameSource = creator?.label
    ? creator.launches[0].signed
      ? 'Signed launch'
      : 'Pump + Jupiter'
    : preferred?.source || n.nameSource;
  return { ...n, name, nameSource, aliases: distinct, creator };
}

export function withLabels(row, names = {}) {
  const center = withName(
    {
      address: row.address,
      name: row.centerName,
      nameSource: row.centerSource,
      aliases: row.centerAliases,
      creator: row.centerCreator,
    },
    names,
  );
  return {
    ...row,
    centerName: center.name,
    centerSource: center.nameSource,
    centerAliases: center.aliases,
    centerCreator: center.creator,
    inflows: row.inflows.map((n) => withName(n, names)),
    outflows: row.outflows.map((n) => withName(n, names)),
  };
}

export function profileGraph(model, profiles) {
  const nodes = model.nodes.map((n) => {
    if (!profiles[n.id] || n.brand || n.kind !== 'wallet') return n;
    const next = withName({ ...n, nameSource: n.source }, profiles);
    return { ...n, ...identity(n.id, next) };
  });
  return { ...model, nodes };
}

export function flowIds(row) {
  const candidates = [...row.inflows, ...row.outflows].filter((n) => !n.name && !n.label);
  return [row.address, ...candidates.map((n) => n.address)];
}

// Resolve all unique candidates in bounded groups. An unavailable name service
// should never prevent opening the graph or replace a previously known name.
export async function lookupNames(ids, request, current) {
  const addresses = [...new Set(ids)].filter((id) => id && !identity(id).name);
  const names = {};
  for (let i = 0; i < addresses.length && current(); i += 60) {
    try {
      Object.assign(names, await request(addresses.slice(i, i + 60)));
    } catch {
      /* Keep the local labels on failed batches. */
    }
  }
  return names;
}
