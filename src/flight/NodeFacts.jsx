import { short, fmtUsd, pnlClass } from '../util.js';
import { balanceSol, when } from './nodeInfo.js';

const fmtSol = (n) =>
  n == null ? '—' : n.toLocaleString('en-US', { maximumFractionDigits: n < 1 ? 4 : 3 }) + ' SOL';
const num = (n) => Number(n || 0).toLocaleString('en-US');

// Selected-node facts: flow sample stats, optional CoinGecko PnL and the
// current on-chain balance. Missing market data simply hides its rows.
function NodeFacts({ facts, account, marketState }) {
  const balance = balanceSol(account);
  const pnl = facts.pnl;
  const tokens = facts.tokens.slice(0, 6);
  const held = (account?.tokens || []).length;
  return (
    <section className="node-facts" aria-label="Account details">
      <div className="fact-grid">
        {balance != null && (
          <div>
            <small>Balance</small>
            <b>{fmtSol(balance)}</b>
            {held > 0 && <em>{held} token{held === 1 ? '' : 's'} held</em>}
          </div>
        )}
        <div>
          <small>Transfers{facts.scanned ? '' : ' seen'}</small>
          <b>{num(facts.txCount)}</b>
          <em>
            {num(facts.inCount)} in · {num(facts.outCount)} out
          </em>
        </div>
        {(facts.solIn > 0 || facts.solOut > 0) && (
          <div>
            <small>SOL flow{facts.usd != null ? ' · ≈ ' + fmtUsd(facts.usd) : ''}</small>
            <b>↓ {fmtSol(facts.solIn / 1e9)}</b>
            <em>↑ {fmtSol(facts.solOut / 1e9)}</em>
          </div>
        )}
        <div>
          <small>Connections</small>
          <b>{num(facts.counterparties)}</b>
          <em>in this view</em>
        </div>
      </div>
      {pnl && (
        <div className="fact-pnl">
          <small>PnL · CoinGecko</small>
          <span className={pnlClass(pnl.totalPnlUsd)}>net {fmtUsd(pnl.totalPnlUsd) || '—'}</span>
          {pnl.realizedPnlUsd != null && <span>realized {fmtUsd(pnl.realizedPnlUsd)}</span>}
          {pnl.unrealizedPnlUsd != null && (
            <span className={pnlClass(pnl.unrealizedPnlUsd)}>unrealized {fmtUsd(pnl.unrealizedPnlUsd)}</span>
          )}
        </div>
      )}
      {(facts.firstSeen || facts.lastSeen) && (
        <div className="fact-times">
          <div className="map-row">
            <small>First seen in sample</small>
            <span>{when(facts.firstSeen)}</span>
          </div>
          <div className="map-row">
            <small>Last seen in sample</small>
            <span>{when(facts.lastSeen)}</span>
          </div>
        </div>
      )}
      {tokens.length > 0 && (
        <div className="fact-tokens" title={tokens.map((t) => t.mint).join('\n')}>
          <small>Tokens moved</small>
          <span>
            {tokens.map((t) => t.label).join(' · ')}
            {facts.tokens.length > tokens.length ? ' · +' + (facts.tokens.length - tokens.length) : ''}
          </span>
        </div>
      )}
    </section>
  );
}

function HoverCard({ hover, facts, account }) {
  if (!hover || !facts) return null;
  const { node } = hover;
  const balance = balanceSol(account);
  const pnl = facts.pnl;
  return (
    <div
      className="map-hover"
      style={{
        left: 'clamp(8px, ' + Math.round(hover.x + 18) + 'px, calc(100% - 236px))',
        top: Math.max(8, Math.round(hover.y - 20)),
      }}
      role="tooltip"
    >
      <b>{node.name || node.label || short(node.id)}</b>
      <small>
        {node.kind || 'wallet'} · layer {node.layer > 0 ? '+' + node.layer : node.layer || 0}
      </small>
      <span>
        {num(facts.txCount)} transfers · {num(facts.counterparties)} links
      </span>
      {balance != null && <span>{fmtSol(balance)}</span>}
      {facts.usd != null && <span>≈ {fmtUsd(facts.usd)} sampled flow</span>}
      {pnl?.totalPnlUsd != null && <span className={pnlClass(pnl.totalPnlUsd)}>PnL {fmtUsd(pnl.totalPnlUsd)}</span>}
      {facts.lastSeen && <span>last {when(facts.lastSeen)}</span>}
    </div>
  );
}

export { NodeFacts, HoverCard };
