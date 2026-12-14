import { useEffect, useRef, useState } from 'react';
import { short, fmtUsd, pnlClass } from './util.js';

const SOL_MINT = 'So11111111111111111111111111111111111111112';

// Common mint -> symbol for readable spoke labels (fallback to short mint).
const MINT_SYMBOL = {
  So11111111111111111111111111111111111111112: 'SOL',
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC',
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT',
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: 'BONK',
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: 'JUP',
  '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R': 'RAY',
  '7i5KKsX2weiTkry7jA4ZwSuXGhs5eJBEjY8vVxR4pfRx': 'GIGA',
  '6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN': 'TRUMP',
  '2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv': 'PENGU',
  EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm: 'WIF',
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: 'mSOL',
  jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v: 'jupSOL',
  '7dHbWXmci3dT8UFYWYZweBLXgycu7Y3iL6trKn1Y7ARj': 'stSOL',
};

const MINT_DECIMALS = {
  So11111111111111111111111111111111111111112: 9,
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: 9,
  jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v: 9,
  '7dHbWXmci3dT8UFYWYZweBLXgycu7Y3iL6trKn1Y7ARj': 9,
};

const fmtSol = (lamports) => {
  const v = (Number(lamports) || 0) / 1e9;
  if (v === 0) return '0';
  if (v >= 10000) return v.toLocaleString(undefined, { maximumFractionDigits: 0 });
  if (v >= 100) return v.toFixed(1);
  if (v >= 1) return v.toFixed(2);
  return v.toFixed(4);
};

const tokenChips = (mints) => {
  if (!mints) return [];
  const out = [];
  for (const m of Object.keys(mints)) out.push(MINT_SYMBOL[m] || short(m));
  return out;
};

const fmtToken = (mint, raw) => {
  const dec = MINT_DECIMALS[mint] ?? 6;
  const v = (Number(raw) || 0) / Math.pow(10, dec);
  const sym = MINT_SYMBOL[mint] || short(mint);
  const s =
    v >= 1000
      ? v.toLocaleString(undefined, { maximumFractionDigits: 0 })
      : v >= 1
        ? v.toFixed(2)
        : v.toFixed(4);
  return `${s} ${sym}`;
};

const flowSummary = (n, dir) => {
  const sol = dir === 'in' ? n.inSol : n.outSol;
  const mints = dir === 'in' ? n.inMints : n.outMints;
  const parts = [];
  if (sol > 0 && sol / 1e9 >= 0.0001) parts.push(`◎ ${fmtSol(sol)}`);
  const entries = Object.entries(mints || {}).sort((a, b) => b[1] - a[1]);
  for (const [m, raw] of entries) {
    parts.push(fmtToken(m, raw));
    if (parts.length >= 2) break;
  }
  return parts.length ? parts.join(' · ') : '—';
};

const fmtTxAmount = (t) => {
  if (t.kind === 'sol') return `◎ ${fmtSol(t.amount)}`;
  if (!t.mint) return 'token';
  return fmtToken(t.mint, t.amount);
};

const timeAgo = (ts) => {
  if (!ts) return '';
  const s = Math.max(0, Math.floor(Date.now() / 1000 - ts));
  if (s < 60) return 'now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d`;
  const mo = Math.floor(d / 30);
  if (mo < 12) return `${mo}mo`;
  return `${Math.floor(mo / 12)}y`;
};

// Aggregate USD value of a counterparty's recorded flow, folding SOL and SPL
// transfers together with CoinGecko prices. Returns null when nothing is
// priced, so the UI can hide the readout instead of printing a fake zero.
function flowUsd(n, market) {
  const tokens = market?.tokens;
  if (!tokens) return null;
  let total = 0;
  let any = false;
  const solPrice = tokens[SOL_MINT]?.priceUsd;
  if (solPrice != null && n.sol) {
    total += (Number(n.sol) / 1e9) * solPrice;
    any = true;
  }
  for (const [mint, raw] of Object.entries(n.mints || {})) {
    const t = tokens[mint];
    if (t?.priceUsd == null) continue;
    total += (Number(raw) / Math.pow(10, t.decimals ?? 6)) * t.priceUsd;
    any = true;
  }
  return any ? total : null;
}

const CARD_W = 216;
const CARD_H = 64;
const GAP = 16;
const W = 1500;
const MARGIN = 90;
const IN_X = 170;
const OUT_X = W - 170 - CARD_W;
const WALLET_R = 96;
const EXPAND_H = 250;

function NodeCard({ n, dir, x, y, expanded, onToggle, onRecenter, disabled, market }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(null);

  const count = dir === 'in' ? n.inCount : n.outCount;
  const chips = tokenChips(dir === 'in' ? n.inMints : n.outMints);
  const allChips = tokenChips(n.mints);
  const label = n.name || n.label || short(n.address);
  const infra = n.kind && n.kind !== 'wallet';
  const amount = flowSummary(n, dir);
  const mixed = n.inCount > 0 && n.outCount > 0;
  const pnl = market?.wallets?.[n.address];
  const usd = flowUsd(n, market);

  const onClick = (e) => {
    e.stopPropagation();
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => onToggle(n.address, dir), 250);
  };
  const onDouble = (e) => {
    e.stopPropagation();
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!disabled) onRecenter(n.address);
  };
  const copy = (e) => {
    e.stopPropagation();
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(n.address).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      });
    }
  };

  return (
    <div
      className={`flow-node ${dir}${infra ? ' infra' : ''}${expanded ? ' expanded' : ''}`}
      role="button"
      tabIndex={0}
      style={{ left: x, top: y, width: CARD_W, height: expanded ? EXPAND_H : CARD_H }}
      onClick={onClick}
      onDoubleClick={onDouble}
      title={
        expanded
          ? ''
          : `${n.address}\n${count} transfer${count === 1 ? '' : 's'} · double-click to recenter`
      }
    >
      <span className="fn-name">{label}</span>
      <span className="fn-row">
        <span className="fn-arrow">{dir === 'in' ? '▲' : '▼'}</span>
        <span className="fn-amount">{amount}</span>
        {pnl?.totalPnlUsd != null && (
          <span className={'fn-pnl ' + pnlClass(pnl.totalPnlUsd)}>
            {fmtUsd(pnl.totalPnlUsd)}
          </span>
        )}
        <span className="fn-count">
          {count} tx{count === 1 ? '' : 's'}
        </span>
      </span>
      {!expanded && chips.length > 0 && (
        <span className="fn-chips">{chips.slice(0, 4).join(' · ')}</span>
      )}
      {expanded && (
        <div className="fn-detail">
          <span className="fn-addr" onClick={copy} title="click to copy">
            {copied ? 'copied ✓' : n.address}
          </span>
          <span className="fn-meta">
            <span className="fn-kind">{n.label || n.kind}</span>
            {mixed && <span className="fn-split"> · {n.inCount} in / {n.outCount} out</span>}
          </span>
          {usd != null && <span className="fn-usd">≈ {fmtUsd(usd)} in this sample</span>}
          {pnl && (
            <span className="fn-market">
              {pnl.realizedPnlUsd != null && (
                <span className="market-real">realized {fmtUsd(pnl.realizedPnlUsd)}</span>
              )}
              {pnl.unrealizedPnlUsd != null && (
                <span className={'market-unreal ' + pnlClass(pnl.unrealizedPnlUsd)}>
                  unrealized {fmtUsd(pnl.unrealizedPnlUsd)}
                </span>
              )}
              {pnl.top?.length > 0 && (
                <span className="market-tokens">{pnl.top.map(t => t.symbol).slice(0, 4).join(' · ')}</span>
              )}
            </span>
          )}
          {allChips.length > 0 && <span className="fn-chips">{allChips.join(' · ')}</span>}
          {n.txs && n.txs.length > 0 ? (
            <div className="fn-txs">
              {n.txs.map((t, i) => (
                <div className="fn-tx" key={i}>
                  <span className={`fn-tx-arrow ${t.dir}`}>{t.dir === 'in' ? '▲' : '▼'}</span>
                  <span className="fn-tx-amt">{fmtTxAmount(t)}</span>
                  <span className="fn-tx-time">{timeAgo(t.blockTime)}</span>
                </div>
              ))}
            </div>
          ) : (
            <span className="fn-none">no transfers recorded</span>
          )}
        </div>
      )}
    </div>
  );
}

export default function FlowView({ center, centerName, data, market, loading, pending, onRecenter }) {
  const scrollRef = useRef(null);
  const drag = useRef(null);
  const [expanded, setExpanded] = useState(null); // { dir, address } | null

  const inflows = data?.inflows || [];
  const outflows = data?.outflows || [];
  const centerPnl = market?.wallets?.[center];

  const isExp = (dir, a) => expanded && expanded.dir === dir && expanded.address === a;

  const colH = (nodes, dir) => {
    let h = 0;
    for (const n of nodes) h += (isExp(dir, n.address) ? EXPAND_H : CARD_H) + GAP;
    if (nodes.length) h -= GAP;
    return h;
  };

  const inH = colH(inflows, 'in');
  const outH = colH(outflows, 'out');
  const H = Math.max(560, Math.max(inH, outH) + MARGIN * 2);
  const CX = W / 2;
  const CY = H / 2;

  const placeY = (nodes, dir) => {
    const cH = colH(nodes, dir);
    let y = Math.max(MARGIN, CY - cH / 2);
    const ys = [];
    for (const n of nodes) {
      ys.push(y);
      y += (isExp(dir, n.address) ? EXPAND_H : CARD_H) + GAP;
    }
    return ys;
  };

  const inYs = placeY(inflows, 'in');
  const outYs = placeY(outflows, 'out');
  const inNodes = inflows.map((n, i) => ({ ...n, x: IN_X, y: inYs[i] }));
  const outNodes = outflows.map((n, i) => ({ ...n, x: OUT_X, y: outYs[i] }));

  const transitioning = !!(loading && data && pending);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !data) return;
    el.scrollLeft = W / 2 - el.clientWidth / 2;
    el.scrollTop = H / 2 - el.clientHeight / 2;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const toggle = (address, dir) => {
    setExpanded((e) => (e && e.address === address && e.dir === dir ? null : { address, dir }));
  };

  const onPointerDown = (e) => {
    if (e.target.closest('.flow-node')) return;
    drag.current = {
      x: e.clientX,
      y: e.clientY,
      left: scrollRef.current.scrollLeft,
      top: scrollRef.current.scrollTop,
    };
    scrollRef.current.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e) => {
    if (!drag.current) return;
    scrollRef.current.scrollLeft = drag.current.left - (e.clientX - drag.current.x);
    scrollRef.current.scrollTop = drag.current.top - (e.clientY - drag.current.y);
  };
  const onPointerUp = () => {
    drag.current = null;
  };

  return (
    <div
      className="flow"
      ref={scrollRef}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <div className={`flow-canvas${transitioning ? ' transitioning' : ''}`} style={{ width: W, height: H }}>
        <svg className="flow-svg" width={W} height={H}>
          <defs>
            <marker id="arrowIn" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" fill="#34d399" />
            </marker>
            <marker id="arrowOut" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" fill="#fbbf24" />
            </marker>
          </defs>

          <line x1="30" y1={CY} x2={W - 30} y2={CY} stroke="rgba(148,163,184,0.15)" strokeDasharray="3 6" />

          {inNodes.map((n) => {
            const sx = n.x + CARD_W;
            const sy = n.y + CARD_H / 2;
            return (
              <path
                key={`in-${n.address}`}
                d={`M ${sx} ${sy} C ${sx + 90} ${sy}, ${CX - 90} ${CY - WALLET_R - 6}, ${CX} ${CY - WALLET_R - 6}`}
                fill="none"
                stroke="rgba(52,211,153,0.4)"
                strokeWidth={1 + Math.min(3, Math.log(1 + (n.inCount || 0)))}
                markerEnd="url(#arrowIn)"
              />
            );
          })}

          {outNodes.map((n) => {
            const ex = n.x;
            const ey = n.y + CARD_H / 2;
            return (
              <path
                key={`out-${n.address}`}
                d={`M ${CX} ${CY + WALLET_R + 6} C ${CX + 90} ${CY + WALLET_R + 6}, ${ex - 90} ${ey}, ${ex} ${ey}`}
                fill="none"
                stroke="rgba(251,191,36,0.4)"
                strokeWidth={1 + Math.min(3, Math.log(1 + (n.outCount || 0)))}
                markerEnd="url(#arrowOut)"
              />
            );
          })}
        </svg>

        <div className="flow-caption in" style={{ left: IN_X, top: 24 }}>
          IN — who funded it
        </div>
        <div className="flow-caption out" style={{ left: OUT_X, top: 24 }}>
          OUT — where it sent
        </div>

        <div
          className={`flow-wallet${transitioning ? ' pending' : ''}`}
          style={{
            left: CX,
            top: CY,
            width: WALLET_R * 2,
            height: WALLET_R * 2,
            marginLeft: -WALLET_R,
            marginTop: -WALLET_R,
          }}
        >
          {transitioning ? (
            <>
              <span className="fw-label">loading</span>
              <span className="fw-addr">{short(pending.address)}</span>
              <span className="fw-spin" />
            </>
          ) : (
            <>
              <span className="fw-label">{centerName || 'wallet'}</span>
              <span className="fw-addr">{short(center)}</span>
              {centerPnl?.totalPnlUsd != null && (
                <span className={'fw-pnl ' + pnlClass(centerPnl.totalPnlUsd)}>
                  {fmtUsd(centerPnl.totalPnlUsd)}
                </span>
              )}
              <span className="fw-hint">click to inspect · double-click to recenter</span>
            </>
          )}
        </div>

        {inNodes.map((n) => (
          <NodeCard
            key={`in-${n.address}`}
            n={n}
            dir="in"
            x={n.x}
            y={n.y}
            expanded={isExp('in', n.address)}
            onToggle={toggle}
            onRecenter={onRecenter}
            disabled={transitioning}
            market={market}
          />
        ))}
        {outNodes.map((n) => (
          <NodeCard
            key={`out-${n.address}`}
            n={n}
            dir="out"
            x={n.x}
            y={n.y}
            expanded={isExp('out', n.address)}
            onToggle={toggle}
            onRecenter={onRecenter}
            disabled={transitioning}
            market={market}
          />
        ))}

        {loading && !data && (
          <div className="flow-loading">
            <div className="spinner" />
          </div>
        )}
      </div>
    </div>
  );
}
