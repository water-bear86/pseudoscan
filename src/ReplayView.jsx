import { useEffect, useMemo, useRef, useState } from 'react';
import { getReplay } from './api.js';
import { short } from './util.js';
import { atTime, groupAt, previousBuy, snapshot, timeline } from './replay/model.js';
import { createScene } from './flight/scene.js';
import { tradeGraph } from './replay/scene.js';
import './flight/flight.css';
import './replay/replay.css';

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const dollars = (n) => (n > 0 && n < 0.01 ? '<$0.01' : usd.format(n));
const price = (n) => '$' + n.toLocaleString('en-US', { maximumSignificantDigits: 5 });
const stamp = (t) => new Date(t * 1000).toISOString();
const clock = (t) => stamp(t).slice(11, 19);
const date = (t) => stamp(t).slice(0, 10);
const endpoint = (t, multiDay) => (multiDay ? date(t).slice(5) + ' ' + clock(t).slice(0, 5) : clock(t));
const poolName = (dex) => ({ 'pump-fun': 'Pump.fun', pumpswap: 'PumpSwap' })[dex] || dex;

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

const emptyBranches = new Set();
const idle = () => {};

function WalletScene({ view, mint, symbol, selected, onSelect }) {
  const host = useRef(null);
  const scene = useRef(null);
  const select = useRef(onSelect);
  select.current = onSelect;
  const [hover, setHover] = useState(null);
  const [orbit, setOrbit] = useState(true);
  const [labels, setLabels] = useState(true);
  const [spread, setSpread] = useState(0.72);
  const [failed, setFailed] = useState(false);
  const [stretch, setStretch] = useState(1);
  const model = useMemo(() => tradeGraph(view, mint, symbol, stretch), [view, mint, symbol, stretch]);
  useEffect(() => {
    // Give the two arms more room on wide screens without altering camera zoom.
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
        hover: (id) => setHover(id),
        failed: () => setFailed(true),
        // Time is controlled by the trade tape. Orbiting never seeks or loads a wallet.
        tick: idle, layer: idle, manual: idle, expand: idle, edge: idle,
      });
    } catch {
      setFailed(true);
      return;
    }
    reduce();
    motion.addEventListener('change', reduce);
    return () => {
      motion.removeEventListener('change', reduce);
      scene.current?.destroy();
      scene.current = null;
    };
  }, [failed, model.root]);
  useEffect(() => {
    scene.current?.build(model, emptyBranches, spread);
  }, [model, spread, failed]);
  useEffect(() => {
    scene.current?.set({ orbit, labels, focus: selected });
  }, [orbit, labels, selected, failed]);
  const node = view.nodes.find((n) => n.address === (hover || selected));
  return (
    <div className="rp-orbit">
      <div className="map-sky" />
      <div
        ref={host}
        className="map-viewport rp-scene"
        role="application"
        tabIndex={0}
        aria-label="3D trade replay. Drag to move, scroll to zoom. Use plus and minus to zoom or Escape to reset."
        onKeyDown={(e) => {
          if (e.key === 'Escape') scene.current?.home();
          else if (e.key === '+' || e.key === '=') scene.current?.zoom(1.25);
          else if (e.key === '-') scene.current?.zoom(0.8);
          else return;
          e.preventDefault();
        }}
      />
      {failed ? (
        <div className="rp-fallback" role="status">
          <span>3D requires WebGL 2. The timeline and trade list are still available.</span>
          <button onClick={() => setFailed(false)}>Retry 3D</button>
        </div>
      ) : (
        <div className="rp-camera">
          <label title="Spread the two trading arms in depth">
            Depth
            <input type="range" aria-label="Trade graph depth" min={0} max={1} step={0.01}
              value={spread} onChange={(e) => setSpread(Number(e.target.value))} />
          </label>
          <button aria-pressed={orbit} title="Toggle drag between orbit and pan"
            onClick={() => setOrbit(!orbit)}>{orbit ? 'Orbit' : 'Pan'}</button>
          <button aria-pressed={labels} onClick={() => setLabels(!labels)}>Labels</button>
          <button
            className="rp-reset"
            aria-label="Reset camera"
            title="Reset camera"
            onClick={() => scene.current?.home()}
          >
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none"
              stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          </button>
        </div>
      )}
      {!failed && node && (
        <div className="rp-tip">
          <code>{short(node.address)}</code>
          <span className={node.side}>Last {node.side} · {dollars(node.usd)} in 60s</span>
        </div>
      )}
      {!failed && !view.count && <p className="rp-empty">No trades from this group in the last 60 seconds.</p>}
    </div>
  );
}

function TradeList({ rows, selected, onSelect, onTrace, onWallet, frame, seekTime }) {
  const [count, setCount] = useState(50);
  const list = useRef(null);
  useEffect(() => {
    if (selected && matchMedia('(max-width:820px)').matches)
      list.current.closest('aside').scrollIntoView({ block: 'nearest' });
  }, [selected]);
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
          <button onClick={() => onWallet(selected)}>Explore wallet ↗</button>
          <small>All loaded swaps · supply held unknown</small>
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
              title={t.amount.toLocaleString('en-US') + ' tokens at ' + price(t.price)}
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
export default function ReplayView({ data, memory, onData, onWallet, onTrace }) {
  const { frames, peak } = useMemo(() => timeline(data.trades), [data]);
  const [time, setTime] = useState(() => memory.current.at || frames[peak].time);
  const index = atTime(frames, time, peak);
  const frame = frames[index];
  const [selected, setSelected] = useState(memory.current.selected || null);
  const [group, setGroup] = useState(memory.current.group || null);
  const [direction, setDirection] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [copied, setCopied] = useState(false);
  const request = useRef(null);
  const members = useMemo(() => groupAt(frames, group), [frames, group]);
  const prior = useMemo(() => members ? previousBuy(frames, index, members) : -1, [frames, index, members]);
  const view = useMemo(
    () => snapshot(frames, index, members, selected),
    [frames, index, members, selected],
  );
  const walletRows = useMemo(
    () => (selected ? data.trades.filter((t) => t.address === selected).reverse() : null),
    [data, selected],
  );

  useEffect(() => {
    memory.current = { at: time, selected, group };
  }, [time, selected, group, memory]);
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
    setSelected(address);
  }
  function isolate(side) {
    select(null);
    setGroup(side ? { side, time: frame.time } : null);
  }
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
    const url = new URL('/', location.origin);
    url.searchParams.set('replay', data.mint);
    url.searchParams.set('at', frame.time);
    if (members) {
      url.searchParams.set('side', group.side);
      url.searchParams.set('group', group.time);
    }
    if (selected) url.searchParams.set('wallet', selected);
    try {
      await navigator.clipboard.writeText(url.href);
      setCopied(true);
    } catch {
      setMessage('Link to this second: ' + url.href);
    }
  }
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
  return (
    <section className="rp" aria-label="Market replay">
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
          <div className="rp-metadata">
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
        <WalletScene view={view} mint={data.mint} symbol={data.symbol} selected={selected} onSelect={select} />
        <div className="rp-key">
          <span>
            <b className="buy">● Buy</b> <b className="sell">● Sell</b><span className="rp-last"> · last side</span>
          </span>
          <span title="Each dot uses the wallet’s last side and total USD traded in the last 60 seconds. Bright dots traded this second.">
            {view.nodes.length < view.count ? 'Showing ' + view.nodes.length + ' of ' : ''}
            {view.count.toLocaleString('en-US')} {view.count === 1 ? 'wallet' : 'wallets'} ·{' '}
            <span className="rp-by">size by </span>60s volume
          </span>
        </div>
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
      </div>
      <TradeList
        frame={frame}
        rows={walletRows || view.trades}
        selected={selected}
        onSelect={select}
        onWallet={onWallet}
        onTrace={onTrace}
        seekTime={(t) => seek(atTime(frames, t))}
      />
      <div className="rp-deck">
        <div className="rp-controls">
          <div className="rp-transport">
            <button
              title="Previous active second"
              aria-label="Previous active second"
              disabled={!index}
              onClick={() => seek(index - 1)}
            >
              ‹
            </button>
            <button
              aria-label={direction === -1 ? 'Pause rewind' : 'Rewind'}
              title="Rewind"
              className={direction === -1 ? 'rp-on' : ''}
              disabled={!last}
              onClick={() => play(-1)}
            >
              {direction === -1 ? 'Ⅱ' : '◀'}
            </button>
            <button
              aria-label={direction === 1 ? 'Pause' : 'Play'}
              title="Play"
              className="rp-play"
              disabled={!last}
              onClick={() => play(1)}
            >
              {direction === 1 ? 'Ⅱ' : '▶'}
            </button>
            <button
              title="Next active second"
              aria-label="Next active second"
              disabled={index === last}
              onClick={() => seek(index + 1)}
            >
              ›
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
          <button className="rp-peak" onClick={() => seek(peak)}>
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
          <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">
            Data by Coingecko API
          </a>
        </div>
      </div>
    </section>
  );
}
