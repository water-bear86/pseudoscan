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

// Compact USD. Returns null for a non-finite input so callers can hide a row
// rather than print "$NaN". Never render a misleading "0" for missing data.
export function fmtUsd(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const sign = n < 0 ? '-' : '';
  const a = Math.abs(n);
  if (a === 0) return '$0.00';
  if (a < 0.0001) return sign + '$' + a.toExponential(2);
  const body =
    a >= 1e9 ? (a / 1e9).toFixed(2) + 'B' :
    a >= 1e6 ? (a / 1e6).toFixed(2) + 'M' :
    a >= 1e3 ? (a / 1e3).toFixed(1) + 'k' :
    a >= 100 ? a.toFixed(0) :
    a >= 1 ? a.toFixed(2) :
    a.toFixed(4);
  return sign + '$' + body;
}

export function pnlClass(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n === 0) return 'flat';
  return n > 0 ? 'up' : 'down';
}
