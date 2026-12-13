export const short = (a) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : '');

export const idOf = (x) =>
  x && typeof x === 'object' ? (x.id ?? x.pubkey ?? '') : String(x ?? '');

export const canon = (a, b) => [idOf(a), idOf(b)].sort().join('|');

export const solOf = (lamports) => (Number(lamports || 0) / 1e9).toFixed(2) + ' SOL';

export function fmtAmount(amount, decimals = 0) {
  const n = Number(amount || 0) / Math.pow(10, decimals);
  if (n >= 1e9) return n.toExponential(2);
  if (n >= 1000) return n.toLocaleString(undefined, { maximumFractionDigits: 0 });
  return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}
