import { useEffect, useState } from 'react';
import { getAccount } from './api.js';
import { short, solOf, fmtAmount } from './util.js';

export default function Inspector({
  node, neighbors, onClose, onCrawlHere, onPathTo, onExpand, onCollapse, expanded, expanding, rpcUrl,
}) {
  const [acct, setAcct] = useState(null);
  const [err, setErr] = useState(null);
  const id = node?.id;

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
              <span className="stat-v">{solOf(acct.sol)}</span>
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
