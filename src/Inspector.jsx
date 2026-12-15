import { useEffect, useState } from 'react';
import GeckoCredit from './GeckoCredit.jsx';
import { getAccount } from './api.js';
import { short, solOf, fmtAmount, fmtUsd, pnlClass } from './util.js';

export function walletBalance(balance) {
  // The RPC wraps a real balance in { value }. The server returns bare 0 on failure.
  const lamports = balance?.value;
  if (!Number.isInteger(lamports) || lamports < 0) return 'Unavailable';
  if (lamports > 0 && lamports < 10_000_000)
    return (lamports / 1e9).toFixed(9).replace(/0+$/, '') + ' SOL';
  return solOf(lamports);
}

export default function Inspector({
  node, neighbors, onClose, onCrawlHere, onPathTo, onExpand, onCollapse, expanded, expanding, rpcUrl, market,
}) {
  const [acct, setAcct] = useState(null);
  const [err, setErr] = useState(null);
  const id = node?.id;
  const pnl = id ? market?.wallets?.[id] : null;

  useEffect(() => {
    if (!id) return;
    setAcct(null);
    setErr(null);
    let alive = true;
    getAccount(id, rpcUrl)
      .then((d) => alive && setAcct(d))
      .catch((e) => alive && setErr(e.message));
    return () => {
      alive = false;
    };
  }, [id, rpcUrl]);

  if (!node) return null;

  return (
    <aside className="inspector">
      <header className="inspector-head">
        <span className="inspector-title">Account</span>
        <button className="icon-btn" onClick={onClose} aria-label="Close">
          ×
        </button>
      </header>

      <div className="inspector-body">
        {node.name && <div className="inspector-name">{node.name}</div>}
        {(node.label || (node.kind && node.kind !== 'wallet')) && (
          <div className="inspector-label">
            {node.label || node.kind}
            {node.kind && node.kind !== 'wallet' ? ` · ${node.kind}` : ''}
          </div>
        )}
        <div className="mono-addr">{node.id}</div>
        <div className="row-stats">
          <div className="stat">
            <span className="stat-k">Depth</span>
            <span className="stat-v">{node.depth}</span>
          </div>
          <div className="stat">
            <span className="stat-k">Links</span>
            <span className="stat-v">{node.degree || 0}</span>
          </div>
        </div>

        {err && <div className="muted small">{err}</div>}
        {acct && (
          <div className="balance-block">
            <div className="bal-row">
              <span className="stat-k">SOL</span>
              <span className="stat-v">{walletBalance(acct.sol)}</span>
            </div>
            {acct.tokens.length > 0 && (
              <div className="token-list">
                {acct.tokens.slice(0, 8).map((t) => (
                  <div className="bal-row" key={t.mint}>
                    <span className="muted small">{t.symbol || short(t.mint)}</span>
                    <span className="mono small">{fmtAmount(t.uiAmountString)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {(!node.kind || node.kind === 'wallet') && pnl && (
          <div className="market-block">
            <div className="section-label">Solana wallet PnL · all tokens</div>
            <div className="bal-row">
              <span className="stat-k">Realized</span>
              <span className={'stat-v ' + pnlClass(pnl.realizedPnlUsd)}>{fmtUsd(pnl.realizedPnlUsd) || '—'}</span>
            </div>
            <div className="bal-row">
              <span className="stat-k">Unrealized</span>
              <span className={'stat-v ' + pnlClass(pnl.unrealizedPnlUsd)}>{fmtUsd(pnl.unrealizedPnlUsd) || '—'}</span>
            </div>
            <div className="bal-row">
              <span className="stat-k">Net</span>
              <span className={'stat-v ' + pnlClass(pnl.totalPnlUsd)}>{fmtUsd(pnl.totalPnlUsd) || '—'}</span>
            </div>
            {pnl.top?.length > 0 && (
              <div className="market-tokens">
                {pnl.top.map((t) => (
                  <div className="bal-row" key={t.symbol + ':' + pnl.top.indexOf(t)}>
                    <span className="muted small">{t.symbol}</span>
                    <span className={'stat-v small ' + pnlClass(t.realizedPnlUsd)}>
                      {fmtUsd(t.realizedPnlUsd) || '—'}
                    </span>
                  </div>
                ))}
              </div>
            )}
            <GeckoCredit />
          </div>
        )}

        <div className="actions">
          <button className="btn primary" disabled={!!expanding} aria-expanded={expanded}
            onClick={() => expanded ? onCollapse(id) : onExpand(id)}>
            {expanding === id ? 'Expanding…' : expanded ? 'Collapse' : 'Expand'}
          </button>
          <button className="btn ghost" onClick={() => onCrawlHere(node.id)}>
            Re-root
          </button>
          <button className="btn ghost" onClick={() => onPathTo(node.id)}>
            Find path to…
          </button>
        </div>

        {neighbors.length > 0 && (
          <div className="neighbors">
            <div className="section-label">Connections</div>
            {neighbors.map((n) => (
              <div className="neighbor-row" key={n.id}>
                <span className="mono small">{short(n.id)}</span>
                <span className="muted small">{n.count} txs</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}
