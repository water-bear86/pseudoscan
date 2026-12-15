import { useEffect, useMemo, useRef, useState } from 'react';
import { getReplay, getReplayFunding } from './api.js';
import { short } from './util.js';
import {
  atTime, buyersSnapshot, fundingSnapshot, fundingTargets, groupAt, holdingsSnapshot,
  MINIMUM_BUYS, previousBuy, replayPath, snapshot, timeline, withDepth,
} from './replay/model.js';
import { WalletActions } from './WalletActions.jsx';
import { createScene } from './flight/scene.js';
import { positionLabel, replayLayout, tokens, tradeGraph } from './replay/scene.js';
import './flight/flight.css';
import './replay/replay.css';

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const tokenAmount = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 12 });
const dollars = (n) => (n > 0 && n < 0.01 ? '<$0.01' : usd.format(n));
const price = (n) => '$' + n.toLocaleString('en-US', { maximumSignificantDigits: 5 });
const stamp = (t) => new Date(t * 1000).toISOString();
const clock = (t) => stamp(t).slice(11, 19);
const date = (t) => stamp(t).slice(0, 10);
const endpoint = (t, multiDay) => (multiDay ? date(t).slice(5) + ' ' + clock(t).slice(0, 5) : clock(t));
const poolName = (dex) => ({ 'pump-fun': 'Pump.fun', pumpswap: 'PumpSwap' })[dex] || dex;

function TransportIcon({ step, reverse, paused }) {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <g transform={reverse ? 'translate(20 0) scale(-1 1)' : undefined}>
        {paused ? <path d="M4 3h4v14H4zm8 0h4v14h-4z" /> : step
          ? <path d="M3 3v14l10-7zM14 3h2.5v14H14z" /> : <path d="M5 2v16l12-8z" />}
      </g>
    </svg>
  );
}

function PriceStrip({ frames, index, peak, seek }) {
  const [hover, setHover] = useState(null);
  const last = frames.length - 1;
  const x = (i) => (last ? (1000 * i) / last : 500);
  const chart = useMemo(() => {
    const logs = frames.map((f) => Math.log(f.price));
    const low = Math.min(...logs);
    const span = Math.max(...logs) - low;
    const y = (i) => (span ? 60 - ((logs[i] - low) / span) * 52 : 35);
    const points = [],
      gaps = [],
      volumes = [];
    frames.forEach((f, i) => {
      const pos = x(i).toFixed(2);
      const gap = i && f.time - frames[i - 1].time > 1;
      if (gap) gaps.push('M' + x(i - 1) + ',' + y(i - 1) + 'L' + pos + ',' + y(i));
      points.push((!i || gap ? 'M' : 'L') + pos + ',' + y(i).toFixed(2));
      volumes.push('M' + pos + ',84v-' + (23 * Math.sqrt(f.usd / frames[peak].usd)).toFixed(2));
    });
    return { line: points.join(''), gaps: gaps.join(''), volume: volumes.join(''), y };
  }, [frames, peak]);
  const preview = frames[hover];
  return (
    <div
      className="rp-strip"
      onPointerMove={(event) => {
        const r = event.currentTarget.getBoundingClientRect();
        setHover(Math.max(0, Math.min(last, Math.round((last * (event.clientX - r.left)) / r.width))));
      }}
      onPointerLeave={() => setHover(null)}
    >
      <svg viewBox="0 0 1000 84" preserveAspectRatio="none" aria-hidden="true">
        <path
          d={chart.volume}
          stroke="#407577"
          strokeWidth={Math.max(0.7, Math.min(5, 700 / frames.length))}
        />
        <path d={chart.gaps} fill="none" stroke="#688497" strokeDasharray="3 4" />
        <path
          d={chart.line}
          fill="none"
          stroke="#70f7dc"
          strokeWidth="1.6"
          vectorEffect="non-scaling-stroke"
        />
        <path d={'M' + x(peak) + ',2v82'} stroke="#ffbd74" strokeDasharray="2 3" />
        <path d={'M' + x(index) + ',0v84'} stroke="white" strokeWidth="1.5" />
      </svg>
      <i style={{ left: x(index) / 10 + '%', top: (chart.y(index) / 84) * 100 + '%' }} />
      {preview && (
        <span style={{ left: 'clamp(75px,' + x(hover) / 10 + '%,100% - 75px)' }}>
          {clock(preview.time)} · {price(preview.price)}
        </span>
      )}
      <input
        type="range"
        aria-label="Replay timeline"
        min="0"
        max={last || 1}
        disabled={!last}
        value={index}
        aria-valuetext={date(frames[index].time) + ' ' + clock(frames[index].time) + ' UTC'}
        onChange={(event) => seek(Number(event.target.value))}
      />
    </div>
  );
}

const countText = (n) => n.toLocaleString('en-US');
const minimumText = (n) => n < 1 && n > 0 ? usd.format(n) : '$' + countText(n);

function BuyerFilter({ view, minimum, onChange }) {
  const hidden = view.total - view.count;
  const stop = MINIMUM_BUYS.indexOf(minimum);
  return (
    <div className="rp-filter">
      <div className="rp-impact">
        <span><b>{countText(view.count)}</b>{hidden > 0 && ' of ' + countText(view.total)}{' '}
          {view.total === 1 ? 'buyer' : 'buyers'}</span>
        <TradeKey />
        {hidden > 0
          ? <span>{countText(hidden)} hidden · <strong>{dollars(view.excludedUsd)}</strong> spent</span>
          : <span>{countText(view.buys)} {view.buys === 1 ? 'buy' : 'buys'} · {dollars(view.usd)}</span>}
      </div>
      <div className="rp-threshold">
        <label htmlFor="rp-minimum">Minimum buy</label>
        <output htmlFor="rp-minimum">{minimumText(minimum)}</output>
        <input id="rp-minimum" type="range" min={0} max={MINIMUM_BUYS.length - 1}
          value={stop} style={{ '--level': 100 * stop / (MINIMUM_BUYS.length - 1) + '%' }}
          aria-valuetext={(minimum ? minimumText(minimum) + ' per buy' : 'All buys') + ', ' + countText(view.count) + ' buyers'}
          onChange={(event) => onChange(MINIMUM_BUYS[Number(event.target.value)])} />
        <button aria-pressed={!minimum} onClick={() => onChange(0)}>All</button>
        <button aria-pressed={minimum === 0.01} title="Only buys of at least one cent"
          onClick={() => onChange(0.01)}>1¢</button>
      </div>
    </div>
  );
}

const emptyBranches = new Set();
const idle = () => {};

const sideText = side => side === 'both' ? 'Buy + sell' : side ? 'Last ' + side : 'No swaps';

function TradeKey() {
  return (
    <span className="rp-trade-key" title="Latest trade per wallet. A split dot means both sides traded in the same second.">
      <b className="buy">● Buy</b> <b className="sell">● Sell</b>
    </span>
  );
}

function depthText({ activeSeconds, soldFraction }) {
  if (!activeSeconds) return 'No trades yet';
  const reduction = soldFraction == null ? 'Position unknown'
    : soldFraction === 0 ? 'At peak'
    : soldFraction === 1 ? 'Estimated exit'
    : (soldFraction < 0.01 ? '<1' : soldFraction > 0.99 ? '>99' : Math.round(soldFraction * 100)) + '% below peak';
  return reduction + ' · ' + countText(activeSeconds) + (activeSeconds === 1 ? ' active second' : ' active seconds');
}

function walletMetric(view, node) {
  if (view.mode === 'holdings') return positionLabel(node);
  if (view.mode === 'buyers') return node.buys + (node.buys === 1 ? ' buy' : ' buys') + ' · ' + dollars(node.usd);
  return node.side ? sideText(node.side) + ' · ' + dollars(node.usd) + ' in 60s' : 'No swaps in 60s';
}

const sol = new Intl.NumberFormat('en-US', { maximumFractionDigits: 9 });
const MAX_SOURCES = 5;

function useSharedFunding(mint, view, firstBuys, memory) {
  const [open, setOpen] = useState(memory.current.fundingOpen || false);
  const [source, setSource] = useState(memory.current.source || null);
  const [report, setReport] = useState(memory.current.report || null);
  useEffect(() => {
    Object.assign(memory.current, { fundingOpen: open && !!report, source, report });
  }, [memory, open, source, report]);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState('');
  const request = useRef(null);
  useEffect(() => () => request.current?.abort(), []);
  const active = open && view.mode !== 'activity';
  const targets = useMemo(() => fundingTargets(view, firstBuys), [view, firstBuys]);
  const snapshot = useMemo(() => fundingSnapshot(targets, report), [targets, report]);
  const focused = snapshot.groups.find((g) => g.address === source);
  const shown = useMemo(() => {
    if (!active) return null;
    if (focused) return [focused];
    return snapshot.groups.filter((g) => !g.service).slice(0, MAX_SOURCES);
  }, [active, snapshot, focused]);

  // Scan the cohort at click time. A seek only filters the evidence already
  // collected, so playing or loading history cannot schedule more RPC work.
  async function scan() {
    if (request.current || targets.length < 2) return;
    const controller = new AbortController();
    request.current = controller;
    setError('');
    setProgress({ phase: 'history', checked: 0, total: targets.length });
    try {
      const result = await getReplayFunding(mint, targets, setProgress, controller.signal);
      if (!controller.signal.aborted) setReport(result);
    } catch (e) {
      if (!controller.signal.aborted) setError(e.message || 'Funding scan unavailable.');
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setProgress(null);
    }
  }
  function toggle() {
    setOpen(!open);
    if (!open && (!report || snapshot.missing > 0) && !error) scan();
  }
  return { active, toggle, snapshot, progress, error, scan, shown, focused, setSource, report };
}

function FundingPanel({ funding, buyers, onInspect, onSelect, onClose, onWallet, onTrace }) {
  const { snapshot, progress, error, scan, focused, report } = funding;
  const { groups, checked, total, limited, missing, failed } = snapshot;
  const direct = groups.filter((g) => !g.service);
  const services = groups.filter((g) => g.service);
  const retry = !!error || failed > 0 || missing > 0;
  const sourceRow = (g) => (
    <button className="rp-source" key={g.address} title={g.address} data-shown={funding.shown.includes(g)}
      onClick={() => onInspect(g.address)}>
      <span>
        {g.service || <code>{short(g.address)}</code>}
        {g.batch && <small>Batch payout</small>}
      </span>
      <span>{g.payments.length} {buyers ? 'buyers' : 'holders'} ›</span>
    </button>
  );
  return (
    <aside className="rp-tape rp-funding" aria-label="Shared funding evidence">
      <div className="rp-tapehead">
        <h2>Shared funders</h2>
        <button aria-label="Close shared funders" onClick={onClose}>✕</button>
      </div>
      {progress ? (
        <div className="rp-scan" role="status">
          <span>{progress.phase === 'receipts' ? 'Verifying receipts' : 'Checking wallets'}</span>
          <code>{progress.checked} / {progress.total}</code>
          <progress aria-label="Funding scan" value={progress.checked} max={progress.total || 1} />
        </div>
      ) : (
        <div className="rp-scan">
          <span>{checked} of {total} {total === 1 ? 'wallet' : 'wallets'} checked</span>
          {total >= 2 && retry && (
            <button onClick={scan}>{missing && !error ? 'Scan current' : 'Retry'}</button>
          )}
        </div>
      )}
      <div className="rp-rows" key={focused?.address || 'overview'}>
        {error && <p role="alert">{error}</p>}
        {report && (
          <div className="rp-coverage">
            {failed > 0 && <span>{failed} unavailable</span>}
            {missing > 0 && <span>{missing} unchecked</span>}
            {limited > 0 && <span>{limited} partial {limited === 1 ? 'check' : 'checks'}</span>}
          </div>
        )}
        {buyers && <p className="rp-scope">Checks up to 100 buyers by qualifying spend, including those who sold.</p>}
        <details className="rp-method">
          <summary>How funding is checked</summary>
          Higher purple markers have more verified recipients.
          Up to 40 incoming transfers per wallet, before its first loaded buy.
          Only signed direct payments of at least 0.001 SOL count.
          Partial checks mean history or receipts were capped or unavailable.
          The scan checks up to 120 receipts, prioritizing recent, larger payments to distinct wallets.
        </details>
        {focused ? (
          <>
            <div className="rp-origin">
              <button onClick={() => onInspect(null)}>‹ All sources</button>
              <strong>{focused.service || 'Unlabelled sender'}</strong>
              <code>{focused.address}</code>
              <WalletActions address={focused.address} onWallet={onWallet} />
              {focused.batch && <small>Includes a multi-recipient payment.</small>}
              {focused.service && <small>Service customers may be unrelated.</small>}
            </div>
            <div className="rp-payment-label">Latest payment per {buyers ? 'buyer' : 'holder'} · UTC</div>
            {focused.payments.map((payment) => (
              <div className="rp-payment" key={payment.to}>
                <button title={payment.to} onClick={() => onSelect(payment.to)}>
                  <code>{short(payment.to)}</code>
                  <time>{date(payment.blockTime)} {clock(payment.blockTime)}</time>
                </button>
                <button className="rp-receipt" title={payment.signature}
                  aria-label={'Trace funding transaction ' + payment.signature}
                  onClick={() => onTrace(payment.signature)}>
                  <code>{sol.format(Number(payment.lamports) / 1e9)} SOL</code>
                  <span>Receipt ↗</span>
                </button>
              </div>
            ))}
          </>
        ) : (
          <>
            {total < 2 ? <p>{buyers ? 'Show at least two buyers to scan for shared funders.' : 'Move to a second with at least two open positions.'}</p>
              : report && !groups.length && !progress && checked > 0 && (
                <p>No shared sender verified among the wallets checked at this second.</p>
              )}
            {!!groups.length && (
              <p className="rp-caution">
                {direct.length} unlabelled · {services.length} known {services.length === 1 ? 'service' : 'services'}<br />
                A shared sender doesn’t prove common ownership or what paid for a buy.
              </p>
            )}
            {direct.length > 0 && (
              <>
                <div className="rp-payment-label">
                  {direct.length > MAX_SOURCES ? 'Showing first ' + MAX_SOURCES + ' of ' : ''}{direct.length}
                  {direct.length === 1 ? ' source' : ' sources'} · Select for receipts
                </div>
                {direct.map(sourceRow)}
              </>
            )}
            {services.length > 0 && (
              <>
                <div className="rp-payment-label">Known services · hidden on graph</div>
                {services.map(sourceRow)}
              </>
            )}
          </>
        )}
        {progress && !report && <p>Looking for direct SOL payments before each wallet’s first loaded buy.</p>}
      </div>
    </aside>
  );
}

function WalletScene({ view, arrivals, mint, symbol, selected, onSelect, onMode, funding, onToggle, memory, resetRef, preview, onHover }) {
  const holdings = view.mode === 'holdings';
  const buyers = view.mode === 'buyers';
  const camera = memory.current.camera;
  const firstBuild = useRef(true);
  const host = useRef(null);
  const scene = useRef(null);
  const select = useRef(onSelect);
  select.current = onSelect;
  const [hover, setHover] = useState(null);
  const [orbit, setOrbit] = useState(memory.current.orbit ?? true);
  const [labels, setLabels] = useState(memory.current.labels ?? true);
  const [spread, setSpread] = useState(memory.current.spread ?? 0.84);
  const [side, setSide] = useState(memory.current.sideView ?? false);
  const scale = useRef(null);
  const showExit = !holdings || view.nodes.some(n => n.soldFraction === 1);
  const [hint, setHint] = useState(!memory.current.explored);
  useEffect(() => {
    Object.assign(memory.current, { orbit, labels, spread, sideView: side });
  }, [memory, orbit, labels, spread, side]);
  useEffect(() => {
    if (!hint) return;
    const timer = setTimeout(() => setHint(false), 6000);
    return () => clearTimeout(timer);
  }, [hint, orbit]);
  function preset(next) {
    setSide(next);
    setHint(false);
    if (next && spread < 0.42) setSpread(0.84);
    scene.current?.home(next);
  }
  useEffect(() => {
    resetRef.current = () => {
      setSide(false);
      scene.current?.home();
    };
    return () => { resetRef.current = null; };
  }, [resetRef]);
  const [failed, setFailed] = useState(false);
  const [stretch, setStretch] = useState(1);
  const { shown, active, focused } = funding;
  const model = useMemo(() => tradeGraph(view, mint, symbol, stretch, shown, arrivals),
    [view, mint, symbol, stretch, shown, arrivals]);
  useEffect(() => {
    // Fit the same arrival rings to the viewport in every Replay view.
    const observer = new ResizeObserver(([{ contentRect: { width, height } }]) => {
      if (height) setStretch(Math.max(1, Math.min(1.85, (0.76 * width) / height)));
    });
    observer.observe(host.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (failed) return;
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    const reduce = () => scene.current?.set({ reduced: motion.matches });
    try {
      scene.current = createScene(host.current, {
        select: (id) => select.current(id === model.root ? null : id),
        hover: (id) => {
          setHover(id);
          onHover(id);
        },
        failed: () => setFailed(true),
        // Time is controlled by the trade tape. Orbiting never seeks or loads a wallet.
        tick: idle, layer: idle, edge: idle,
        manual: () => {
          memory.current.explored = true;
          setHint(false);
        },
      });
    } catch {
      setFailed(true);
      return;
    }
    reduce();
    motion.addEventListener('change', reduce);
    return () => {
      motion.removeEventListener('change', reduce);
      camera.pose = scene.current?.snapshot();
      firstBuild.current = true;
      scene.current?.destroy();
      scene.current = null;
    };
  }, [failed, model.root, memory, onHover, camera]);
  useEffect(() => {
    if (!scene.current) return;
    scene.current.build(model, emptyBranches, spread);
    if (firstBuild.current) {
      firstBuild.current = false;
      scene.current.restore(camera.pose);
    }
  }, [model, spread, failed, camera]);
  const focus = active && focused ? focused.address
    : preview && view.nodes.some((n) => n.address === preview) ? preview : selected;
  useEffect(() => {
    scene.current?.set({ orbit, labels, focus });
  }, [orbit, labels, focus, failed]);
  // Project the depth key through the actual camera, including zoom and pan.
  useEffect(() => {
    if (!side || failed) return;
    const guide = scale.current;
    const marks = Array.from(guide.children);
    return scene.current?.watchMap((camera, pose, _, __, depth) => {
      const point = camera.position.clone();
      const height = guide.clientHeight;
      let last = -Infinity;
      for (const mark of marks) {
        point.set(0, 0, Number(mark.dataset.z) * depth).project(camera);
        const y = (1 - point.y) * height / 2;
        mark.hidden = pose.pitch > -1.26 || y < 45 || y > height - 9 || y - last < 16;
        if (mark.hidden) continue;
        mark.style.top = y + 'px';
        last = y;
      }
    });
  }, [side, failed, model.root, active, showExit]);
  const node = view.nodes.find((n) => n.address === (hover || focus));
  const source = shown?.find((g) => g.address === (hover || focus));
  const first = arrivals.get(node?.address)?.time;
  return (
    <div className="rp-orbit">
      <div className="map-sky" />
      <div
        ref={host}
        className="map-viewport rp-scene"
        role="application"
        tabIndex={0}
        aria-label={`3D trade replay. Drag to ${orbit ? 'orbit' : 'pan'}, scroll or pinch to zoom. Press plus or minus to zoom or Escape to go back.`}
        onKeyDown={(e) => {
          if (e.altKey || e.ctrlKey || e.metaKey) return;
          if (e.key === '+' || e.key === '=') scene.current?.zoom(1.25);
          else if (e.key === '-') scene.current?.zoom(0.8);
          else return;
          e.preventDefault();
        }}
      />
      <div className="rp-tools" data-mode={view.mode}>
        <div className="rp-modes" role="group" aria-label="Replay view">
          <button aria-pressed={holdings} onClick={() => onMode('holdings')}>Holdings</button>
          <button aria-pressed={view.mode === 'activity'} onClick={() => onMode('activity')}>Activity</button>
          <button aria-pressed={buyers} onClick={() => onMode('buyers')}
            title="Filter buying wallets by minimum purchase size">Buyers</button>
        </div>
        <button className="rp-funder-toggle" aria-pressed={active} onClick={onToggle}
          title={buyers ? 'Check up to 100 buyers by qualifying spend for direct SOL payments from the same sender'
            : 'Check which visible holders received SOL from the same sender before buying'}>
          <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
            <path d="M10 6v4m-6 4v-2q0-2 2-2h8q2 0 2 2v2" />
            <circle cx="10" cy="4" r="2.5" /><circle cx="4" cy="16" r="2.5" /><circle cx="16" cy="16" r="2.5" />
          </svg>
          Shared funders
        </button>
        {!holdings && !buyers && <span className="rp-window">Last 60 seconds</span>}
      </div>
      {failed ? (
        <div className="rp-fallback" role="status">
          <span>3D requires WebGL 2. The timeline and trade list are still available.</span>
          <button onClick={() => setFailed(false)}>Retry 3D</button>
        </div>
      ) : (
        <div className="rp-camera">
          <label title="Separate the layers. More active seconds move a wallet farther from the disc.">
            Depth
            <input type="range" aria-label="Trade graph depth" min={0} max={1} step={0.01}
              value={spread} onChange={(e) => setSpread(Number(e.target.value))} />
          </label>
          <button className="rp-side" aria-pressed={side} onClick={() => preset(!side)}
            title={side ? 'Return to the disc' : 'View funders above the disc and estimated sales below'}>
            {side ? 'Disc' : 'Side'}
          </button>
          <button aria-pressed={orbit} title={orbit ? 'Dragging orbits the graph. Switch to pan' : 'Dragging pans the graph. Switch to orbit'}
            onClick={() => { setOrbit(!orbit); setHint(true); }}>
            <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              {orbit ? <><circle cx="10" cy="10" r="2" /><ellipse cx="10" cy="10" rx="9" ry="4" transform="rotate(-35 10 10)" /></>
                : <path d="M10 2v16M2 10h16M7 5l3-3 3 3M7 15l3 3 3-3M5 7l-3 3 3 3M15 7l3 3-3 3" />}
            </svg>
            {orbit ? 'Orbit' : 'Pan'}
          </button>
          <button aria-pressed={labels} onClick={() => setLabels(!labels)}>Labels</button>
          <button
            className="rp-reset"
            aria-label="Reset camera"
            title="Reset camera"
            onClick={() => preset(false)}
          >
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none"
              stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          </button>
        </div>
      )}
      {side && !failed && (
        <div className="rp-depth-scale" ref={scale} aria-hidden="true">
          {active && <span data-z="82" className="rp-lines" hidden>Funders</span>}
          <span data-z="14" hidden>Holding</span>
          <span data-z="-43" hidden>Reduced</span>
          {showExit && <span data-z="-102" hidden>Est. exit</span>}
        </div>
      )}
      {!failed && buyers && !node && <div className="rp-mobile-key"><TradeKey /></div>}
      {!failed && side && !node && !!view.count && <div className="rp-hint rp-depth-hint">
        {active ? 'Higher funders paid more wallets · Select a source for receipts'
          : 'More trading seconds add depth · Wallets below the disc have sold down from peak'}
      </div>}
      {!failed && !side && hint && !focus && !node && !active && !!view.count && (
        <div className="rp-hint" aria-hidden="true" key={String(orbit)}>
          Drag to {orbit ? 'orbit' : 'pan'} · <span>Scroll to zoom · Click</span><span>Pinch to zoom · Tap</span> to inspect
        </div>
      )}
      {!failed && !source && node && (
        <div className="rp-tip">
          <code>{short(node.address)}</code>
          {first <= view.time && <span>First buy {clock(first)}</span>}
          <span className={node.side}>{buyers && sideText(node.side) + ' · '}{walletMetric(view, node)}</span>
          <span className="rp-depth-stat">{depthText(node)}</span>
        </div>
      )}
      {!failed && !view.count && !selected && (
        <p className="rp-empty">
          {buyers ? view.total ? 'No matching buyers. Lower the minimum buy.' : 'No buys yet in these swaps.'
            : holdings ? 'No open positions from loaded swaps at this second.' : 'No group trades in the last 60 seconds.'}
        </p>
      )}
    </div>
  );
}

function WalletList({ view, frame, onSelect, grouped, hovered, preview }) {
  const buyers = view.mode === 'buyers';
  const [limit, setLimit] = useState(100);
  const list = useRef(null);
  useEffect(() => {
    if (!buyers) return;
    list.current.scrollTop = 0;
    setLimit(100);
  }, [buyers, view.minimum]);
  useEffect(() => () => preview(null), [preview]);
  return (
    <aside className="rp-tape" aria-label={buyers ? 'Buying wallets' : 'Estimated top holders'}>
      <div className="rp-tapehead">
        <h2>{buyers ? 'Buying wallets' : grouped ? 'Group holdings' : 'Top 100 holders'}</h2>
        <time>{clock(frame.time)} UTC</time>
      </div>
      <p className="rp-estimate">
        {buyers ? 'Earlier buyers sit closer to the mint. Size shows qualifying spend. Colour follows the latest trade.'
          : 'Earlier buyers sit closer to the mint. Estimates use loaded swaps and exclude opening balances and transfers.'}
      </p>
      <div className="rp-cols rp-rank">
        <span>#</span>
        <span>Wallet</span>
        <span>{buyers ? 'Spent' : 'Est. tokens'}</span>
      </div>
      <div className="rp-rows" ref={list}>
        {(buyers ? view.nodes.slice(0, limit) : view.nodes).map(({ address, side, rank, amount, active, usd, buys }, i) => (
          <button
            key={address}
            className="rp-rank rp-holder"
            title={address + ' · ' + (buyers ? walletMetric(view, { buys, usd }) : tokenAmount.format(amount) + ' tokens')}
            onClick={() => onSelect(address)}
            onPointerEnter={(event) => { if (event.pointerType === 'mouse') preview(address); }}
            onPointerLeave={() => preview(null)}
            onFocus={(event) => { if (event.target.matches(':focus-visible')) preview(address); }}
            onBlur={() => preview(null)}
            data-highlight={address === hovered}
            data-current={active}
          >
            <span>{buyers ? i + 1 : rank}</span>
            <code><i className={side} role="img" aria-label={sideText(side)} title={sideText(side)} />{short(address)}</code>
            <span>{buyers ? dollars(usd) : tokens(amount)}</span>
            <i aria-hidden="true" className={'rp-bar ' + side}
              style={{ width: 100 * (buyers ? usd / (view.nodes[0].usd || 1) : amount / view.nodes[0].amount) + '%' }} />
          </button>
        ))}
        {buyers && limit < view.count && (
          <button className="rp-next" onClick={() => setLimit(limit + 100)}>Show more buyers</button>
        )}
        {!view.count && <p>{buyers ? 'No matching buys by this second.' : 'No open positions at this second. Try Activity to see recent trades.'}</p>}
      </div>
    </aside>
  );
}

function TradeList({ view, rows, firstBuy, selected, onSelect, onTrace, onWallet, frame, seekTime }) {
  const pin = selected && view.nodes.find((n) => n.address === selected);
  const [count, setCount] = useState(50);
  const list = useRef(null);
  useEffect(() => {
    list.current.scrollTop = 0;
    setCount(50);
  }, [selected, frame.time]);
  return (
    <aside className="rp-tape" aria-label="Trade details">
      <div className="rp-tapehead">
        <h2>{selected ? 'Wallet trades' : 'This second'}</h2>
        {selected ? (
          <button onClick={() => onSelect(null)} aria-label="Close wallet">
            ✕
          </button>
        ) : (
          <time>{clock(frame.time)} UTC</time>
        )}
      </div>
      {selected && (
        <div className="rp-account">
          <code>{selected}</code>
          {pin && (
            <span className="rp-pin">
              {view.mode !== 'buyers' && 'Pinned · '}{walletMetric(view, pin)}
              {view.mode === 'buyers' && view.minimum > 0 && ' · min ' + minimumText(view.minimum)}
              {pin.pinned && pin.rank ? ' · Outside top 100' : ''}
            </span>
          )}
          {pin && <small>
            {firstBuy <= frame.time ? 'First buy ' + (date(firstBuy) !== date(frame.time) ? date(firstBuy) + ' ' : '') + clock(firstBuy) + ' UTC' : 'No buy observed yet'}
            {pin.side && <> · <span className={pin.side}>{sideText(pin.side)}</span></>}
          </small>}
          {pin && <small>{depthText(pin)}</small>}
          {pin && <small>Position estimates use loaded swaps only. Peak resets after an exit.</small>}
          <WalletActions address={selected} onWallet={onWallet} />
          <small>{view.mode === 'buyers' ? 'All swaps through ' + clock(frame.time) + ' UTC' : 'All loaded swaps · supply held unknown'}</small>
        </div>
      )}
      <div className="rp-cols">
        <span>{selected ? 'Time (UTC)' : 'Wallet'}</span>
        <span>USD</span>
        <span>Trace</span>
      </div>
      <div className="rp-rows" ref={list}>
        {rows.slice(0, count).map((t, i) => (
          <div
            key={t.signature + ':' + i}
            className="rp-trade"
            data-current={!!selected && t.time === frame.time}
          >
            <button
              className="rp-who"
              title={selected ? date(t.time) + ' ' + clock(t.time) + ' UTC' : t.address}
              onClick={() => (selected ? seekTime(t.time) : onSelect(t.address))}
            >
              <span className={t.side}>{t.side === 'buy' ? 'B' : 'S'}</span>
              <code>{selected ? clock(t.time) : short(t.address)}</code>
            </button>
            <span
              className={t.side}
              title={tokenAmount.format(t.amount) + ' tokens at ' + price(t.price)}
            >
              {dollars(t.usd)}
            </span>
            <button
              className="rp-trace"
              onClick={() => onTrace(t.signature)}
              aria-label={'Trace transaction ' + t.signature}
              title={'Trace ' + t.signature}
            >
              ↗
            </button>
          </div>
        ))}
        {!rows.length && <p>No matching trades this second.</p>}
        {count < rows.length && (
          <button className="rp-next" onClick={() => setCount(count + 50)}>
            Show more trades
          </button>
        )}
      </div>
    </aside>
  );
}
export default function ReplayView({ data, memory, onData, onWallet, onTrace, blocked }) {
  const { frames, peak, positions, firstBuys } = useMemo(() => timeline(data.trades), [data]);
  const arrivals = useMemo(() => replayLayout(firstBuys), [firstBuys]);
  const [mode, setMode] = useState(memory.current.mode || 'holdings');
  const holdings = mode === 'holdings';
  const buyers = mode === 'buyers';
  const [minimum, setMinimum] = useState(memory.current.minimum || 0);
  const [time, setTime] = useState(() => memory.current.at || frames[peak].time);
  const index = atTime(frames, time, peak);
  const frame = frames[index];
  const [wallet, setWallet] = useState(memory.current.selected || null);
  const [group, setGroup] = useState(memory.current.group || null);
  const [direction, setDirection] = useState(0);
  const [preview, setPreview] = useState(null);
  const [hovered, setHovered] = useState(null);
  const [speed, setSpeed] = useState(memory.current.speed || 1);
  const [expanded, setExpanded] = useState(memory.current.expanded || false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [copied, setCopied] = useState(false);
  const request = useRef(null);
  const resetRef = useRef(null);
  const replayRef = useRef(null);
  const members = useMemo(() => groupAt(frames, group), [frames, group]);
  const pin = members && !members.has(wallet) ? null : wallet;
  const prior = useMemo(() => members ? previousBuy(frames, index, members) : -1, [frames, index, members]);
  const view = useMemo(() => {
    const current = buyers ? buyersSnapshot(frames, index, members, minimum)
      : holdings ? holdingsSnapshot(frames, positions, index, members, pin)
      : snapshot(frames, index, members, pin);
    return withDepth(current, positions, index);
  }, [buyers, minimum, holdings, frames, positions, index, members, pin]);
  const selected = buyers && pin && !view.nodes.some(n => n.address === pin) ? null : pin;
  const funding = useSharedFunding(data.mint, view, firstBuys, memory);
  const drawer = useRef(null);
  const walletRows = useMemo(
    () => selected ? data.trades.filter(t => t.address === selected &&
      (!buyers || t.time <= frame.time)).reverse() : null,
    [data, selected, buyers, frame.time],
  );

  useEffect(() => {
    Object.assign(memory.current, { at: frame.time, selected, group, mode, minimum, speed, expanded });
  }, [frame.time, selected, group, mode, minimum, speed, expanded, memory]);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!direction) return;
    const next = frames[index + direction];
    if (!next) {
      setDirection(0);
      return;
    }
    const id = setTimeout(() => setTime(next.time), 1000 / speed);
    return () => clearTimeout(id);
  }, [frames, index, speed, direction]);
  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(id);
  }, [copied]);

  function seek(i) {
    setDirection(0);
    if (frames[i]) setTime(frames[i].time);
  }
  function play(dir) {
    if (direction === dir) return setDirection(0);
    if (!frames[index + dir]) setTime(frames[dir === 1 ? 0 : frames.length - 1].time);
    setDirection(dir);
  }
  function select(address) {
    setDirection(0);
    setWallet(address);
  }
  function toggleFunding() {
    if (!funding.active) setDirection(0);
    funding.toggle();
  }
  function inspectSource(address) {
    setDirection(0);
    funding.setSource(address);
    if (address && drawer.current?.offsetWidth) setExpanded(true);
  }
  function openHolder(address) {
    if (funding.active) funding.toggle();
    select(address);
  }
  function selectNode(address) {
    if (!address && expanded && drawer.current?.offsetWidth) {
      setExpanded(false);
      return;
    }
    if (funding.active && (!address || funding.shown.some((source) => source.address === address))) {
      inspectSource(address);
      return;
    }
    openHolder(address);
    if (address && drawer.current?.offsetWidth) setExpanded(true);
  }
  function isolate(side) {
    select(null);
    setGroup(side ? { side, time: frame.time } : null);
    setExpanded(false);
  }
  function filterBuys(value) {
    setDirection(0);
    setMinimum(value);
  }
  function changeMode(next) {
    if (next !== mode) {
      setExpanded(false);
      setMode(next);
    }
  }
  function trace(signature) {
    setDirection(0);
    onTrace(signature);
  }

  // Native form controls own their keys. Escape unwinds one visible layer.
  useEffect(() => {
    function keys(e) {
      if (blocked || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing ||
          e.target.closest('input,textarea,select,[contenteditable],dialog,[role=dialog]')) return;
      if (e.key === 'Escape') {
        if (e.repeat) return;
        if (expanded && drawer.current?.offsetWidth) {
          setExpanded(false);
          drawer.current.focus({ preventScroll: true });
        } else if (funding.active && funding.focused) inspectSource(null);
        else if (funding.active) toggleFunding();
        else if (selected) select(null);
        else if (group) isolate(null);
        else if (direction) setDirection(0);
        else resetRef.current?.();
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        seek(index + (e.key === 'ArrowLeft' ? -1 : 1));
      } else if (e.code === 'Space' && !e.target.closest('button,a,summary')) {
        if (!e.repeat && frames.length > 1) {
          if (direction) setDirection(0);
          else play(1);
        }
      } else return;
      e.preventDefault();
    }
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  });

  async function more() {
    setDirection(0);
    setPending(true);
    setMessage('');
    const controller = new AbortController();
    request.current = controller;
    try {
      const result = await getReplay(data.mint, data.batch + 1, controller.signal);
      if (!controller.signal.aborted) {
        if (result.trades.length <= data.trades.length) {
          setMessage('No earlier trades returned. Retry in a moment.');
        } else onData(result);
      }
    } catch (e) {
      if (!controller.signal.aborted) setMessage(e.message);
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  }
  async function copy() {
    const url = new URL(replayPath(data.mint, {
      at: frame.time, mode, minimum, selected, group: members ? group : null,
    }), location.origin);
    try {
      await navigator.clipboard.writeText(url.href);
      setCopied(true);
    } catch {
      setMessage('Link to this second: ' + url.href);
    }
  }
  const visible = view.nodes.length - (view.nodes.some((n) => n.pinned) ? 1 : 0);
  const last = frames.length - 1;
  const multiDay = date(frames[0].time) !== date(frames[last].time);
  const change =
    frames[index - 1]?.time === frame.time - 1
      ? 100 * (frame.price / frames[index - 1].price - 1)
      : null;
  const notice =
    message ||
    (frame.time !== time
      ? 'Requested second unavailable. Showing the highest volume second loaded.'
      : group && !members
        ? 'That wallet group is outside the loaded history.'
        : data.warnings.join(' '));
  const panelName = funding.active ? 'Shared funders' : selected ? 'Wallet trades'
    : buyers ? 'Buying wallets' : !holdings ? 'This second' : members ? 'Group holdings' : 'Top 100 holders';
  const { progress, focused, snapshot: evidence } = funding;
  const detail = funding.active
    ? progress ? (progress.phase === 'receipts' ? 'Receipts ' : 'Wallets ') + progress.checked + '/' + progress.total
      : funding.error ? 'Scan unavailable' : focused ? 'Receipts' : evidence.groups.length + (evidence.groups.length === 1 ? ' source' : ' sources')
    : selected ? short(selected) : holdings || buyers ? countText(visible) + (visible === 1 ? ' wallet' : ' wallets')
      : view.trades.length + (view.trades.length === 1 ? ' trade' : ' trades');
  return (
    <section className="rp" aria-label="Market replay" ref={replayRef} tabIndex={-1}>
      <div className="rp-globe">
        <header className="rp-head">
          <div className="rp-title">
            <h1 title={data.mint}>{data.symbol}</h1>
            <span className="rp-price" title="Last indexed swap in this second, in USD">
              {price(frame.price)}
            </span>
            {change != null && (
              <span className={change >= 0 ? 'buy' : 'sell'}>
                {change >= 0 ? '+' : ''}
                {change.toFixed(2)}% <small>1s</small>
              </span>
            )}
          </div>
          <div className={'rp-metadata' + (data.limited || data.warnings.length ? ' rp-partial' : '')}>
            <span>
              {data.trades.length.toLocaleString('en-US')} {data.trades.length === 1 ? 'swap' : 'swaps'}{' '}
              · {data.limited || data.warnings.length ? 'Partial history' : '30d window'}
            </span>
            {data.hasMore && (
              <button onClick={more} disabled={pending}>
                {pending ? 'Loading…' : 'Load earlier'}
              </button>
            )}
            <button
              className="rp-copy"
              onClick={copy}
              title={copied ? 'Copied!' : 'Copy link to this second'}
              aria-label={copied ? 'Copied!' : 'Copy link'}
            >
              <span>{copied ? 'Copied!' : 'Copy link'}</span>
              <svg
                viewBox="0 0 24 24"
                width="17"
                height="17"
                stroke="currentColor"
                strokeWidth="2"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d={
                    copied
                      ? 'M4 13l5 5L20 6'
                      : 'M9 15l6-6M10 7l3-3a5 5 0 0 1 7 7l-3 3M14 17l-3 3a5 5 0 0 1-7-7l3-3'
                  }
                />
              </svg>
            </button>
          </div>
        </header>
        {notice && (
          <div className="rp-notice" role="status">
            {notice}
          </div>
        )}
        <WalletScene
          view={view}
          mint={data.mint}
          arrivals={arrivals}
          symbol={data.symbol}
          selected={selected}
          onSelect={selectNode}
          onMode={changeMode}
          funding={funding}
          onToggle={toggleFunding}
          memory={memory}
          resetRef={resetRef}
          preview={preview}
          onHover={setHovered}
        />
        {buyers ? (
          <BuyerFilter view={view} minimum={minimum} onChange={filterBuys} />
        ) : (
          <div className="rp-key">
            {funding.active ? (
              <span className="rp-lines">◆ Direct SOL payments</span>
            ) : (
              <span>
                <TradeKey /><span className="rp-last"> · latest trade</span>
              </span>
            )}
            <span title={holdings
              ? 'Top 100 open positions from loaded swaps. Opening balances and transfers are excluded. Bright dots traded this second.'
              : 'Total USD traded in the last 60 seconds. Bright dots traded this second.'}>
              {visible < view.count && (holdings ? 'Top ' : '') + visible + ' of '}
              {view.count.toLocaleString('en-US')}<span className="rp-count-unit"> {view.count === 1 ? 'wallet' : 'wallets'}</span> ·{' '}
              <span className="rp-by">size by </span>{holdings ? 'est. tokens' : '60s volume'}
            </span>
          </div>
        )}
        {(!buyers || members) && (
          <div className="rp-focus">
            {members ? (
              <>
                <span>
                  {members.size} {group.side === 'sell' ? 'seller' : 'buyer'}
                  {members.size === 1 ? '' : 's'} at <time>{clock(group.time)}</time>
                </span>
                <button disabled={prior < 0} onClick={() => seek(prior)}>
                  {prior >= 0 ? '← Previous buy' : 'No earlier buy loaded'}
                </button>
                <button onClick={() => isolate(null)}>Clear</button>
              </>
            ) : (
              <>
                <span>Isolate</span>
                <button className="buy" disabled={!frame.buys} onClick={() => isolate('buy')}>
                  {frame.buys} {frame.buys === 1 ? 'buy' : 'buys'}
                </button>
                <button className="sell" disabled={!frame.sells} onClick={() => isolate('sell')}>
                  {frame.sells} {frame.sells === 1 ? 'sell' : 'sells'}
                </button>
                <strong>{dollars(frame.usd)}</strong>
              </>
            )}
          </div>
        )}
      </div>
      <div className="rp-inspector" data-expanded={expanded}>
        <button className="rp-drawer" ref={drawer} aria-expanded={expanded} aria-controls="rp-details"
          onClick={() => { setExpanded(!expanded); setDirection(0); }}>
          {panelName} <span>{detail}</span>
          <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M4 13l6-6 6 6" />
          </svg>
        </button>
        <div id="rp-details">
          {funding.active ? (
            <FundingPanel funding={funding} buyers={buyers} onInspect={inspectSource}
              onClose={toggleFunding} onSelect={openHolder} onWallet={onWallet} onTrace={trace} />
          ) : (holdings || buyers) && !selected ? (
            <WalletList view={view} frame={frame} onSelect={select} grouped={!!members}
              hovered={hovered} preview={setPreview} />
          ) : (
            <TradeList
              view={view}
              firstBuy={firstBuys.get(selected)}
              frame={frame}
              rows={walletRows || view.trades}
              selected={selected}
              onSelect={select}
              onWallet={onWallet}
              onTrace={trace}
              seekTime={(t) => seek(atTime(frames, t))}
            />
          )}
        </div>
      </div>
      <div className="rp-deck" onFocus={() => setExpanded(false)}>
        <div className="rp-controls">
          <div className="rp-transport" role="group" aria-label="Playback"
            onClick={(event) => {
              // Return pointer users to the player so space can toggle playback.
              if (event.detail && event.target.closest('button')) replayRef.current.focus({ preventScroll: true });
            }}>
            <button
              aria-label="Play from start" title="Play from the first loaded swap"
              disabled={!last} onClick={() => {
                setTime(frames[0].time);
                setDirection(1);
              }}>
              <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6"
                strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
                <path d="M3 3v5h5M3.5 7.5A7 7 0 1 1 4 14" />
                <path d="M9 7.5v5l4-2.5z" fill="currentColor" strokeWidth="1" />
              </svg>
            </button>
            <button
              title="Previous active second (←)" aria-keyshortcuts="ArrowLeft"
              aria-label="Previous active second"
              disabled={!index}
              onClick={() => seek(index - 1)}
            >
              <TransportIcon step reverse />
            </button>
            <button
              aria-label={direction === -1 ? 'Pause rewind' : 'Rewind'}
              title={direction === -1 ? 'Pause rewind' : 'Play backwards'}
              className={direction === -1 ? 'rp-on' : ''}
              disabled={!last}
              onClick={() => play(-1)}
            >
              <TransportIcon reverse paused={direction === -1} />
            </button>
            <button
              aria-label={direction === 1 ? 'Pause' : 'Play'}
              title={direction === 1 ? 'Pause (Space)' : 'Play forwards (Space)'} aria-keyshortcuts="Space"
              className={direction === -1 ? '' : 'rp-play'}
              disabled={!last}
              onClick={() => play(1)}
            >
              <TransportIcon paused={direction === 1} />
            </button>
            <button
              title="Next active second (→)" aria-keyshortcuts="ArrowRight"
              aria-label="Next active second"
              disabled={index === last}
              onClick={() => seek(index + 1)}
            >
              <TransportIcon step />
            </button>
            <select
              aria-label="Playback speed"
              value={speed}
              onChange={(e) => setSpeed(Number(e.target.value))}
            >
              {[1, 4, 16, 32].map((s) => (
                <option key={s} value={s}>
                  {s}×
                </option>
              ))}
            </select>
          </div>
          <time>
            {date(frame.time)} <b>{clock(frame.time)}</b> UTC
          </time>
          <button className="rp-peak" title="Jump to the highest volume second" onClick={() => seek(peak)}>
            Peak volume
          </button>
        </div>
        <PriceStrip frames={frames} index={index} peak={peak} seek={seek} />
        <footer>
          <time>{endpoint(frames[0].time, multiDay)}</time>
          <span title="Log scale. Idle seconds and gaps in loaded history are skipped.">
            Swap price · active seconds
          </span>
          <time>{endpoint(frames[last].time, multiDay)}</time>
        </footer>
        <div className="rp-sources">
          <span>
            {data.pools.map((p) => (
              <a
                key={p.address}
                href={'https://www.geckoterminal.com/solana/pools/' + p.address}
                target="_blank"
                rel="noreferrer"
              >
                {poolName(p.dex)} ↗
              </a>
            ))}
          </span>
          <span className="rp-keys"><kbd>Space</kbd> Play / pause <kbd>←</kbd><kbd>→</kbd> Step</span>
          <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">
            Data by CoinGecko API
          </a>
        </div>
      </div>
    </section>
  );
}
