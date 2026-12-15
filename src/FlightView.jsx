import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { getTrace, getNeighborsOf, getNames, getCreator, getAccount, enrich, getLinks } from './api.js';
import { profileGraph, brandImage, withLabels, lookupNames, flowIds } from './flight/labels.js';
import { short } from './util.js';
import { nodeFacts } from './flight/nodeInfo.js';
import { NodeFacts, HoverCard } from './flight/NodeFacts.jsx';
import { KNOWN_MINT } from '../server/transfers.js';
import { makeGraph, traceGraph, unitString, combine, collapseFlow, developerTransfers, hiddenByCollapse, scansAtOrBeyond, reachableBranches } from './flight/graph.js';
import { createScene, routeIds, createLandingFlight, drawLandingStill } from './flight/scene.js';
import './flight/flight.css';

const paths = {
  dev: 'm7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  close: 'm6 6 12 12M18 6 6 18',
  left: 'm14 5-7 7 7 7',
  right: 'm10 5 7 7-7 7',
  home: 'M12 1v5m0 12v5M1 12h5m12 0h5M12 4a8 8 0 1 0 0 16 8 8 0 1 0 0-16M12 10a2 2 0 1 0 0 4 2 2 0 1 0 0-4',
  fit: 'M3 9V3h6m6 0h6v6m0 6v6h-6M9 21H3v-6',
  identities: 'M8 8a4 4 0 1 0 8 0 4 4 0 1 0-8 0M4 21a8 7 0 0 1 16 0M18 4l1.5 1.5L23 2',
  labels: 'M3 6v-2h18v2M12 4v16m-4 0h8',
  play: 'M6 3 21 12 6 21Z',
  pause: 'M6 4h4v16H6zm8 0h4v16h-4z',
  orbit: 'M12 9a3 3 0 1 0 0 6 3 3 0 1 0 0-6M3 18C-2 12 18 0 21 6S6 24 3 18Z',
  copy: 'M9 9h11v12H9zM15 6V3H4v12h2',
  clock: 'M12 3a9 9 0 1 1 0 18 9 9 0 1 1 0-18M12 7v5l4 2',
  route: 'M4 5h11a4 4 0 0 1 0 8H9a3 3 0 0 0 0 6h11m-3-3 3 3-3 3',
  expand: 'M4 12h16M12 4v16',
  spread: 'm2 7 10-5 10 5-10 5Z M2 12l10 5 10-5 M2 17l10 5 10-5',
  fold: 'M3 3l7 7M4 10h6V4m11 17-7-7m0 6v-6h6',
  reset: 'M4 10a8 8 0 1 1 1 7M4 4v6h6',
};
function Icon({ name, size = 18 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill={name === 'play' || name === 'pause' ? 'currentColor' : 'none'}
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
function Tool({ title, icon, ...props }) {
  return (
    <button type="button" title={title} aria-label={title} {...props}>
      <Icon name={icon} />
    </button>
  );
}

const money = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  notation: 'compact',
  maximumFractionDigits: 2,
});
function Artwork({ launch }) {
  return (
    <span className="launch-art">
      <span aria-hidden="true">{launch.symbol.slice(0, 2)}</span>
      {launch.icon && (
        <img
          key={launch.icon}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          src={launch.icon}
          onError={(event) => (event.currentTarget.hidden = true)}
        />
      )}
    </span>
  );
}

function launchUrl({ platform, mint }) {
  return (platform === 'Pump.fun' ? 'https://pump.fun/coin/' : 'https://solscan.io/token/') + mint;
}

function CreatorDetails({ profile }) {
  const [showAll, setShowAll] = useState(false);
  const [top, ...others] = profile.launches;
  const stats = profile.stats;
  const metric = top.peak || top.marketCap;
  return (
    <section className="creator-detail" aria-label="Creator history">
      <div className="creator-heading">
        <span>{top.signed ? 'Signed launch' : 'Indexed launch'}</span>
        <a href={'https://solscan.io/account/' + top.creator} target="_blank" rel="noreferrer">
          {top.solscanBadge ? 'Token Creator' : 'Solscan'} ↗
        </a>
      </div>
      <a
        className="launch-link top-launch"
        href={launchUrl(top)}
        title={top.mint}
        target="_blank"
        rel="noreferrer"
      >
        <Artwork launch={top} />
        <span className="launch-title">
          <strong>{top.displayName || top.name}</strong>
          <small>{top.platform} {short(top.mint)}&nbsp;↗</small>
        </span>
        {metric && (
          <span className="launch-price">
            {money.format(metric)}
            <small>{top.peak ? 'Peak cap' : 'Current cap'}</small>
          </span>
        )}
      </a>
      {stats && (
        <div className="graduations" title="Migrations divided by mints, as indexed by Jupiter">
          <div>
            <span>Graduated</span>
            <strong>{((100 * stats.migrated) / stats.total).toFixed(1)}%</strong>
          </div>
          <div className="graduation-track">
            <i style={{ width: (100 * stats.migrated) / stats.total + '%' }} />
          </div>
          <small>
            {stats.migrated} of {stats.total} mints · Jupiter
          </small>
        </div>
      )}
      {top.signature && (
        <a
          className="launch-proof"
          href={'https://solscan.io/tx/' + top.signature}
          target="_blank"
          rel="noreferrer"
        >
          Launch transaction
          {top.createdAt
            ? ' · ' +
              new Date(top.createdAt * 1000).toLocaleDateString('en-US', {
                timeZone: 'UTC',
                month: 'short',
                day: 'numeric',
                year: 'numeric',
              })
            : ''}{' '}
          ↗
        </a>
      )}
      {!top.signed && (
        <div className="creator-caption">
          Pump and Jupiter list this address. Launch signature unconfirmed.
        </div>
      )}
      {top.platformCreator && (
        <div className="creator-conflict">
          Pump lists{' '}
          <a href={'https://pump.fun/profile/' + top.platformCreator} target="_blank" rel="noreferrer">
            {short(top.platformCreator)} ↗
          </a>{' '}
          on the current profile. This label follows the original launch.
        </div>
      )}
      {top.indexedDev && (
        <div className="creator-conflict">
          Jupiter lists{' '}
          <a href={'https://solscan.io/account/' + top.indexedDev} target="_blank" rel="noreferrer">
            {short(top.indexedDev)} ↗
          </a>{' '}
          as developer. This label follows the signed launch.
        </div>
      )}
      <div className="creator-caption">
        {top.peak
          ? 'Peak cap from Pump'
          : top.marketSource
            ? 'Current cap from ' + top.marketSource
            : top.signed
              ? 'On-chain creation'
              : 'Pump + Jupiter'}
        {profile.partial ? ' · Partial history' : ''}
      </div>
      {others.length > 0 && (
        <details onToggle={(e) => setShowAll(e.currentTarget.open)}>
          <summary>
            {others.length} other {others.length === 1 ? 'launch' : 'launches'}
          </summary>
          {showAll && (
            <>
              <div className="creator-caption">
                Indexed matches require Pump and Jupiter to agree on the creator.{' '}
                {profile.sampled > 0 &&
                  'Checked ' +
                    profile.sampled +
                    (profile.listed ? ' of ' + profile.listed : '') +
                    ' Pump entries.'}
              </div>
              {others.map((item) => (
                <div key={item.mint} className="other-launch">
                  <a
                    className="launch-link"
                    href={launchUrl(item)}
                    title={item.mint}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <Artwork launch={item} />
                    <span className="launch-title">
                      <strong>{item.name}</strong>
                      <small>{item.platform} {short(item.mint)}&nbsp;↗</small>
                    </span>
                    <span className="launch-price">
                      {item.peak || item.marketCap ? money.format(item.peak || item.marketCap) : '—'}
                      <small>{item.peak ? 'Peak' : item.marketCap ? 'Current' : 'No cap'}</small>
                    </span>
                  </a>
                  {item.signature && (
                    <a href={'https://solscan.io/tx/' + item.signature} target="_blank" rel="noreferrer">
                      Signed launch ↗
                    </a>
                  )}
                </div>
              ))}
            </>
          )}
        </details>
      )}
    </section>
  );
}

function useCreatorChecks(addresses, setProfiles) {
  const [status, setStatus] = useState({});
  const [retryCount, retry] = useState(0);
  const seen = useRef(new Set());
  const key = addresses.join(',');
  useEffect(() => {
    const controller = new AbortController();
    const remaining = key.split(',').filter((id) => id && !seen.current.has(id));
    async function worker() {
      while (remaining.length && !controller.signal.aborted) {
        const id = remaining.shift();
        setStatus((prev) => ({ ...prev, [id]: 'checking' }));
        try {
          const info = await getCreator(id, controller.signal);
          if (controller.signal.aborted) return;
          if (!info.creator?.unavailable) seen.current.add(id);
          if (info.creator?.label || info.aliases?.length)
            setProfiles((prev) => ({ ...prev, [id]: info }));
          const result = info.creator?.limited
            ? 'limited'
            : info.creator?.unavailable
              ? 'offline'
              : info.creator?.label
                ? 'found'
                : 'empty';
          setStatus((prev) => ({ ...prev, [id]: result }));
        } catch {
          if (!controller.signal.aborted) setStatus((prev) => ({ ...prev, [id]: 'offline' }));
        }
      }
    }
    worker();
    worker();
    return () => controller.abort();
  }, [key, setProfiles, retryCount]);
  return [status, () => retry((count) => count + 1)];
}

function AccountName({ node }) {
  const name = node?.name || node?.label;
  return (
    <span className="map-account">
      {node?.creator?.label && <Artwork launch={node.creator.launches[0]} />}
      {node?.brand && (
        <img src={brandImage(node.brand)} alt="" onError={(e) => (e.currentTarget.hidden = true)} />
      )}
      <span>
        {name || short(node?.id)}
        {name && <small>{short(node.id)}</small>}
      </span>
    </span>
  );
}

export default function FlightView(props) {
  if (props.landing) return <LandingFlight motion={props.motion} />;
  return props.trace ? <TransactionView {...props} /> : <WalletView {...props} />;
}

function WalletView({
  onTrace,
  center,
  flow,
  branches,
  setBranches,
  graph,
  path,
  profiles,
  setProfiles,
  onFallback,
  rpcUrl,
  onExpandPath,
  onCollapsePath,
  onRestorePath,
  openedPath,
  loading,
  market,
  pathScans,
}) {
  const el = useRef(null),
    scene = useRef(null),
    latest = useRef(null);
  const busy = useRef(false);
  const [pending, setPending] = useState(null);
  const [picked, pick] = useState(null);
  const [devs, setDevs] = useState(false);
  const [budget, setBudget] = useState(16);
  const [note, setNote] = useState('');
  const [copied, setCopied] = useState(false);
  const [wide, setWide] = useState(false);
  const [identities, setIdentities] = useState(false);
  const [orbit, setOrbit] = useState(false);
  const [labels, setLabels] = useState(true);
  const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [mode, setMode] = useState('tour');
  const [playing, setPlaying] = useState(false);
  const [started, setStarted] = useState(false);
  const [progress, setProgress] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [spread, setSpread] = useState(0.4);
  const [choice, setChoice] = useState('');
  const [showList, setShowList] = useState(false);
  const [side, setSide] = useState(0);
  const [layer, setLayer] = useState(0);
  const [undoStack, setUndoStack] = useState([]);
  const knownKids = useRef(new Map());
  const [operatorOn, setOperatorOn] = useState(true);
  const [showLowLinks, setShowLowLinks] = useState(false);
  const [operator, setOperator] = useState({ edges: [], loading: false, error: null, history: null });

  const base = useMemo(
    () =>
      graph
        ? makeGraph({ graph, path })
        : combine([
            makeGraph({ center, flow }),
            ...branches.map((row) => makeGraph({ center: row.address, flow: row })),
          ]),
    [center, flow, branches, graph, path],
  );
  const model = useMemo(() => profileGraph(base, profiles), [base, profiles]);
  const candidates = useMemo(
    () =>
      base.nodes
        .filter((n) => n.kind === 'wallet' && !n.brand)
        .sort((a, b) => Number(b.id === base.root) - Number(a.id === base.root) || b.degree - a.degree)
        .map((n) => n.id),
    [base],
  );
  // Prioritize the selected wallet before checking more recipients.
  const checks = useMemo(() => {
    const target = devs ? budget : 4;
    const ids = candidates.slice(0, target);
    if (picked && candidates.includes(picked)) ids.unshift(picked);
    return [...new Set(ids)];
  }, [candidates, picked, budget, devs]);
  const [status, retryChecks] = useCreatorChecks(checks, setProfiles);
  const checking = checks.filter((id) => !status[id] || status[id] === 'checking').length;
  const incomplete = checks.some((id) => ['limited', 'offline'].includes(status[id]));
  const expanded = useMemo(
    () => new Set(graph ? openedPath : [center, ...branches.map((b) => b.address)]),
    [graph, center, branches, openedPath],
  );
  const route = useMemo(() => routeIds(model), [model]);
  const selected = model.nodes.find((n) => n.id === picked);
  // Richer node info. Balances and market PnL load lazily per selected or
  // hovered account and are cached for the life of this view.
  const [accounts, setAccounts] = useState({});
  const [localMarket, setLocalMarket] = useState({ tokens: {}, wallets: {} });
  const [hover, setHover] = useState(null);
  const asked = useRef({ accounts: new Set(), market: new Set() });
  const marketData = useMemo(() => {
    const tokens = { ...(localMarket.tokens || {}), ...(market?.tokens || {}) };
    const wallets = { ...(localMarket.wallets || {}), ...(market?.wallets || {}) };
    return { tokens, wallets };
  }, [market, localMarket]);
  const hoverId = hover?.id && hover.id !== picked ? hover.id : null;
  const wanted = [picked, hoverId].filter(Boolean).join('|');
  useEffect(() => {
    const ids = wanted.split('|').filter(Boolean);
    for (const id of ids) {
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(id)) continue;
      if (!asked.current.accounts.has(id)) {
        asked.current.accounts.add(id);
        getAccount(id, rpcUrl)
          .then((acct) => setAccounts((prev) => ({ ...prev, [id]: acct })))
          .catch(() => asked.current.accounts.delete(id));
      }
    }
    const missing = ids.filter(
      (id) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(id) && !marketData.wallets[id] && !asked.current.market.has(id),
    );
    if (!missing.length) return;
    missing.forEach((id) => asked.current.market.add(id));
    const mints = new Set(['So11111111111111111111111111111111111111112']);
    for (const id of missing)
      for (const m of nodeFacts(id, { flow, branches, graph: pathScans ? graph : null }).tokens) mints.add(m.mint);
    enrich([...mints].slice(0, 30), missing).then((result) => {
      if (!result?.wallets) return;
      setLocalMarket((prev) => ({
        tokens: { ...(prev.tokens || {}), ...(result.tokens || {}) },
        wallets: { ...(prev.wallets || {}), ...(result.wallets || {}) },
      }));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);
  const factsFor = (id) =>
    id ? nodeFacts(id, { flow, branches, graph: pathScans ? graph : null, market: marketData }) : null;
  const selectedFacts = selected ? factsFor(selected.id) : null;
  const marketState = (id) =>
    marketData.wallets[id] ? 'ok' : asked.current.market.has(id) ? 'none' : 'loading';
  const root = model.nodes[0];
  const nodes = model.nodes;
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const min = Math.min(0, ...nodes.map((n) => n.layer));
  const max = Math.max(0, ...nodes.map((n) => n.layer));
  const replay = mode === 'replay';
  const count = replay ? model.events.length : route.length;
  const available = replay ? count > 0 : count > 1;
  const index = replay
    ? Math.min(count - 1, Math.floor(progress * count))
    : (scene.current?.stopAt(progress) ?? 0);
  const currentEvent = started && replay ? model.events[index] : null;
  const epoch = useRef(null);

  function stop() {
    setStarted(false);
    setPlaying(false);
    setProgress(0);
    scene.current?.set({ tour: null, event: null });
  }
  function manual() {
    if (wide || (started && !replay)) scene.current?.hold();
    stop();
    setWide(false);
    scene.current?.set({ wide: false });
  }
  function reset() {
    manual();
    pick(null);
    setOrbit(false);
    setNote('');
    setShowList(false);
    scene.current?.home();
  }
  function play() {
    if (!available) return;
    if (progress >= 1) setProgress(0);
    setWide(false);
    setOrbit(false);
    setShowList(false);
    setStarted(true);
    setPlaying(!playing);
  }
  function seek(value) {
    setWide(false);
    setPlaying(false);
    setStarted(true);
    setProgress(value);
  }
  function tick(dt) {
    if (!playing) return;
    const duration = replay ? Math.max(5, Math.min(60, count * 0.85)) : Math.max(5, (count - 1) * 3.8);
    const next = Math.min(1, progress + (dt * speed) / duration);
    setProgress(next);
    if (next >= 1) setPlaying(false);
  }

  const snapshot = () =>
    graph ? { path: [...(pathScans || [])] } : { branches: [...branches] };
  const remember = () => setUndoStack((prev) => [...prev.slice(-19), snapshot()]);
  function undo() {
    const last = undoStack.at(-1);
    if (!last || busy.current || loading) return;
    manual();
    setUndoStack((prev) => prev.slice(0, -1));
    if (graph) onRestorePath?.(last.path);
    else setBranches(last.branches);
    setNote('Undid the last branch change.');
  }
  function toggle(id) {
    if (!id || busy.current || loading) return;
    if (!graph && id === center) return;
    if (expanded.has(id)) collapse(id);
    else expand(id);
  }
  function collapseLayer(id) {
    const node = byId.get(id);
    if (!node || busy.current || loading) return;
    const depth = Math.abs(node.layer || 0);
    const scans = graph ? pathScans || [] : branches;
    const layerOf = (scanId) => byId.get(scanId)?.layer ?? 0;
    const targets = scansAtOrBeyond(scans, layerOf, Math.max(1, depth)).filter((x) => graph || x !== center);
    if (!targets.length) {
      setNote('Nothing is expanded at this layer or beyond.');
      return;
    }
    remember();
    manual();
    setShowList(false);
    if (graph) {
      let kept = [...scans];
      for (const t of targets)
        if (kept.some((row) => row.address === t))
          kept = reachableBranches(path || [], kept, t, (row) => (row.nodes || []).map((n) => n.id?.id ?? n.id));
      onRestorePath?.(kept);
    } else {
      let rows = branches;
      for (const t of targets) if (rows.some((row) => row.address === t)) rows = collapseFlow(flow, rows, t);
      setBranches(rows);
    }
    setNote('Collapsed everything from layer ' + (node.layer > 0 ? '+' : '') + (node.layer || 0) + ' outward.');
  }

  async function expand(id) {
    if (!id || busy.current || loading || expanded.has(id)) return;
    if (wide || (started && !replay)) manual();
    busy.current = true;
    setPending(id);
    setNote('');
    const token = epoch.current;
    try {
      if (graph) {
        remember();
        const ok = await onExpandPath(id);
        if (ok === false) setUndoStack((prev) => prev.slice(0, -1));
        return;
      }
      const row = withLabels(await getNeighborsOf(id, rpcUrl));
      if (epoch.current !== token) return;
      knownKids.current.set(
        id,
        new Set([...(row.inflows || []), ...(row.outflows || [])].map((n) => n.address).filter((a) => a !== id)).size,
      );
      if (!row.inflows.length && !row.outflows.length) {
        setNote('No transfers returned. Check the RPC or try again.');
        return;
      }
      remember();
      setBranches((prev) => (prev.some((b) => b.address === id) ? prev : [...prev, row]));
      lookupNames(flowIds(row), getNames, () => epoch.current === token).then((names) => {
        if (epoch.current !== token) return;
        setBranches((prev) => prev.map((b) => (b.address === id ? withLabels(b, names) : b)));
      });
    } catch {
      setNote('Could not expand this account. Try again or check your RPC.');
    } finally {
      busy.current = false;
      setPending(null);
    }
  }

  function collapse(id) {
    if (busy.current || loading) return;
    remember();
    manual();
    setNote('');
    setShowList(false);
    if (graph) onCollapsePath(id);
    else setBranches(rows => id == null ? [] : collapseFlow(flow, rows, id));
    if (id == null) {
      pick(null);
      scene.current?.home();
    }
  }
  function select(id) {
    setCopied(false);
    pick(id);
    setShowList(false);
    setNote('');
    if (id && !started) expand(id);
  }
  function edge(dir) {
    if (graph) {
      setNote('End of this path. Choose an account to expand.');
      return;
    }
    const outer = dir < 0 ? min : max;
    const candidates = nodes.filter((n) => n.layer === outer && !expanded.has(n.id));
    const next = candidates.find((n) => n.id === picked);
    if (next) expand(next.id);
    else setNote('Select an account to open its next layer.');
  }
  function step(dir) {
    manual();
    setNote('');
    scene.current?.step(dir);
  }

  latest.current = {
    tick,
    select,
    manual,
    edge,
    failed: onFallback,
    step,
    play,
    reset,
    layer: setLayer,
    expand,
    toggle,
    hover: (id, x, y, node) => setHover(id ? { id, x, y, node } : null),
  };
  useEffect(() => {
    const key = Symbol();
    epoch.current = key;
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    const change = () => setReduced(motion.matches);
    motion.addEventListener('change', change);
    const actions = {};
    for (const key of ['tick', 'select', 'manual', 'edge', 'failed', 'layer', 'expand', 'hover', 'toggle'])
      actions[key] = (...args) => latest.current[key](...args);
    try {
      scene.current = createScene(el.current, actions);
    } catch {
      latest.current.failed();
    }
    const handle = (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.target.closest('input,textarea,select')) return;
      const a = latest.current;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') a.step(e.key === 'ArrowLeft' ? -1 : 1);
      else if (e.key === 'Escape') a.reset();
      else if (e.code === 'Space' && !e.target.closest('button')) a.play();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', handle);
    return () => {
      epoch.current = null;
      motion.removeEventListener('change', change);
      window.removeEventListener('keydown', handle);
      scene.current?.destroy();
      scene.current = null;
    };
  }, []);
  useEffect(() => {
    scene.current?.build(model, expanded, spread);
  }, [model, expanded, spread]);
  // +/− badges: open scans show how many accounts fold away; closed accounts
  // show how many neighbours were seen when they were last opened.
  const badges = useMemo(() => {
    const map = new Map();
    if (model.trace) return map;
    const scans = graph ? pathScans || [] : branches;
    const seeds = graph ? [...(path || [])] : [flow?.address, ...[...(flow?.inflows || []), ...(flow?.outflows || [])].map((n) => n.address)];
    for (const n of model.nodes) {
      const address = n.address || n.id;
      if (!graph && address === center) continue;
      if (expanded.has(address)) {
        if (!scans.some((row) => row.address === address)) continue;
        map.set(n.id, { open: true, count: hiddenByCollapse(seeds, scans, address) });
      } else {
        map.set(n.id, { open: false, count: knownKids.current.get(address) || 0 });
      }
    }
    return map;
    // knownKids is a ref filled as expansions complete; branches/pathScans change alongside it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, expanded, graph, pathScans, branches, flow, center, path]);
  useEffect(() => {
    scene.current?.set({ badges });
  }, [badges, model]);
  // Ask the server for likely-same-operator links whenever the loaded graph changes.
  const scanKey = graph
    ? 'path:' + (path || []).join(',') + ':' + (pathScans || []).map((s) => s.address).join(',')
    : [flow?.address, ...branches.map((b) => b.address)].join(',');
  useEffect(() => {
    if (model.trace) return;
    const controller = new AbortController();
    // Compact payload: only the fields the scorer reads, so large graphs stay
    // under the server's 32 KB request limit.
    const slim = (n, dir) => ({
      address: n.address,
      kind: n.kind,
      mints: Object.fromEntries(Object.keys(n.mints || {}).slice(0, 4).map((m) => [m, 1])),
      [dir + 'Count']: n[dir + 'Count'],
      txs: (n.txs || [])
        .filter((tx) => tx.dir === dir)
        .slice(0, 8)
        .map(({ sig, blockTime, slot, amount, kind, dir: d, solRecipients, programs }) => ({
          sig, blockTime, slot, amount, kind, dir: d, solRecipients, programs,
        })),
    });
    const scans = graph
      ? []
      : [flow, ...branches].filter((row) => row?.address).map((row) => ({
          address: row.address,
          inflows: (row.inflows || []).map((n) => slim(n, 'in')),
          outflows: (row.outflows || []).map((n) => slim(n, 'out')),
        }));
    if (!scans.length) {
      setOperator({ edges: [], loading: false, error: null, history: null });
      return;
    }
    const nodes = model.nodes.map((n) => ({
      id: n.id,
      kind: n.kind,
      brand: n.brand || null,
      name: n.name || null,
      aliases: n.aliases || [],
      creator: n.creator ? { label: n.creator.label, launches: (n.creator.launches || []).map((l) => ({ mint: l.mint, symbol: l.symbol })) } : null,
      degree: n.degree,
    }));
    const holders = [];
    for (const t of Object.values(market?.tokens || {}))
      for (const h of t?.topHolders || []) if (h.address) holders.push(h.address);
    setOperator((prev) => ({ ...prev, loading: true }));
    const timer = setTimeout(() => {
      const launchMints = [];
      for (const id of [model.root, ...branches.map((b) => b.address)])
        for (const l of profiles?.[id]?.creator?.launches || []) if (l?.mint) launchMints.push(l.mint);
      const body = { root: model.root, nodes, scans, holders: [...new Set(holders)].slice(0, 50), mints: [...new Set(launchMints)].slice(0, 6) };
      // Drop the oldest branch scans until the request fits comfortably.
      const size = () => new TextEncoder().encode(JSON.stringify(body)).length;
      while (body.scans.length > 1 && size() > 30000) body.scans.pop();
      // Still too large: thin the per-counterparty transaction samples.
      for (let keep = 4; size() > 30000 && keep >= 1; keep--)
        for (const scan of body.scans)
          for (const n of [...scan.inflows, ...scan.outflows]) n.txs = (n.txs || []).slice(0, keep);
      if (size() > 30000) body.nodes = body.nodes.map(({ id, kind, brand }) => ({ id, kind, brand }));
      getLinks(body, controller.signal).then(
        (result) => {
          if (controller.signal.aborted) return;
          setOperator({ edges: result.edges || [], loading: false, error: result.error || null, history: result.history || null, low: result.low || [], market: result.market || null });
        },
      );
    }, 400);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanKey, profiles]);
  const operatorEdges = useMemo(() => {
    const ids = new Set(model.nodes.map((n) => n.id));
    const rows = [...(operator.edges || []), ...(showLowLinks ? operator.low || [] : [])];
    return rows.filter((e) => ids.has(e.source) && ids.has(e.target));
  }, [operator, model, showLowLinks]);
  useEffect(() => {
    scene.current?.set({ operatorLinks: operatorEdges, operatorOn });
  }, [operatorEdges, operatorOn, model]);
  const operatorFor = (id) =>
    operatorEdges
      .filter((e) => e.source === id || e.target === id)
      .map((e) => ({ ...e, other: e.source === id ? e.target : e.source }));
  useEffect(() => {
    scene.current?.set({
      wide,
      labels,
      identities,
      devs,
      orbit,
      reduced,
      focus: picked,
      tour: started && !replay ? progress : null,
      event: currentEvent,
      badges,
      phase: progress === 1 ? 1 : (progress * count) % 1,
    });
  }, [
    wide,
    labels,
    identities,
    devs,
    orbit,
    reduced,
    picked,
    replay,
    started,
    progress,
    count,
    currentEvent,
    badges,
  ]);

  const devCount = nodes.filter((n) => n.creator?.label).length;
  const named = nodes.filter((n) => n.label || n.name).length;
  const filtered = showList
    ? nodes.filter(
        (n) =>
          (side === 0 ||
            Math.sign(n.layer) === side ||
            (side === 2 && (n.label || n.name)) ||
            (side === 3 && n.creator?.label)) &&
          [
            n.name,
            n.label,
            n.id,
            ...(n.aliases || []).map((a) => a.name),
            ...(n.creator?.launches || []).flatMap((t) => [t.name, t.symbol, t.mint]),
          ].some((value) => value?.toLowerCase().includes(choice.toLowerCase())),
      )
    : [];
  const openList = (dir) => {
    setSide(dir);
    setChoice('');
    pick(null);
    setShowList(true);
  };
  const active = selected || root;
  const origin = !graph && active?.id === center;
  const canFold = !origin && expanded.has(active?.id);
  const openCount = graph ? expanded.size : branches.length;
  const transfers = useMemo(
    () => (selected?.creator?.label ? developerTransfers(model, selected.id) : []),
    [model, selected],
  );
  const branchEdges = selected
    ? model.links.filter((l) => l.source === selected.id || l.target === selected.id)
    : [];
  const action = playing
    ? 'Pause'
    : progress === 1
      ? 'Restart'
      : started
        ? 'Resume'
        : replay
          ? 'Replay'
          : 'Fly through';

  const stepText = replay
    ? 'Sample ' + (index + 1) + ' / ' + count
    : 'Stop ' + (index + 1) + ' / ' + count;
  return (
    <section className="space-map" aria-label="3D Solana graph">
      <div className="map-sky" />
      <div
        className="map-viewport"
        ref={el}
        role="application"
        aria-label="Drag to explore. Use arrow keys to move between layers, Space to play or Esc to reset."
      />
      {hoverId && !showList && (
        <HoverCard hover={hover} facts={factsFor(hoverId)} account={accounts[hoverId]} />
      )}
      <div className="map-id">
        <div className="map-kicker">
          <i />
          {graph ? 'Interaction path' : 'Solana · Scan'}
        </div>
        <button className="map-root" onClick={() => select(root?.id)} title={root?.id}>
          {root?.name || short(root?.id)}
        </button>
        <div className="map-stats">
          <button onClick={() => openList(0)}>
            {nodes.length} {nodes.length === 1 ? 'account' : 'accounts'}
          </button>
          <em>·</em>
          <span>
            {model.links.length} {model.links.length === 1 ? 'link' : 'links'}
          </span>
          {named > 0 && <button onClick={() => openList(2)}>{named} labeled</button>}
          {devCount > 0 && (
            <button className="map-dev-count" onClick={() => openList(3)}>
              {devCount} {devCount === 1 ? 'dev' : 'devs'}
            </button>
          )}
        </div>
        <div className="map-dev-options">
          <button
            type="button"
            aria-pressed={devs}
            title="Show developer wallets only"
            onClick={() => {
              setDevs(!devs);
              setShowList(false);
              if (!devs && !selected?.creator) pick(null);
            }}
          >
            <Icon name="dev" size={15} />
            Devs only
          </button>
          <label className="map-spread" title="Separate branches in depth. Orbit to view them from the side.">
            <Icon name="spread" size={16} />
            Spread
            <input
              type="range"
              min="0"
              max="100"
              step="5"
              value={Math.round(spread * 100)}
              aria-label="Branch spread"
              aria-valuetext={Math.round(spread * 100) + '%'}
              style={{ '--level': spread * 100 + '%' }}
              onChange={e => {
                if (started) manual();
                setSpread(Number(e.target.value) / 100);
              }}
            />
          </label>
          {openCount > 0 && (
            <button type="button" disabled={!!pending || loading} onClick={() => collapse(null)}>
              <Icon name="fold" size={14} />
              Collapse all
            </button>
          )}
          {!graph && (
            <button
              type="button"
              className="map-operator-toggle"
              aria-pressed={operatorOn}
              title="Show dashed links between wallets that look like the same operator"
              onClick={() => setOperatorOn(!operatorOn)}
            >
              <Icon name="route" size={14} />
              {operator.loading ? 'Checking operators…' : 'Same operator' + (operatorEdges.length ? ' · ' + operatorEdges.length : '')}
            </button>
          )}
          {!graph && operatorOn && (operator.low || []).length > 0 && (
            <button
              type="button"
              className="map-operator-toggle map-operator-low"
              aria-pressed={showLowLinks}
              title="Low-confidence links are hidden by default"
              onClick={() => setShowLowLinks(!showLowLinks)}
            >
              {showLowLinks ? 'Hide' : 'Show'} {operator.low.length} low
            </button>
          )}
          {undoStack.length > 0 && (
            <button type="button" className="map-undo" disabled={!!pending || loading} onClick={undo} title="Undo the last expand or collapse">
              <Icon name="reset" size={14} />
              Undo
            </button>
          )}
          {devs && !checking && incomplete && (
            <button type="button" onClick={retryChecks}>
              Retry checks
            </button>
          )}
          {devs &&
            !checking &&
            candidates.length > budget &&
            !checks.some((id) => status[id] === 'limited') && (
              <button type="button" onClick={() => setBudget((prev) => prev + 16)}>
                Check {Math.min(candidates.length - budget, 16)} more
              </button>
            )}
        </div>
      </div>
      <div className="map-tools">
        <Tool
          icon="plus"
          title="Zoom in"
          onClick={() => {
            manual();
            scene.current.zoom(1.28);
          }}
        />
        <Tool
          icon="minus"
          title="Zoom out"
          onClick={() => {
            manual();
            scene.current.zoom(0.78);
          }}
        />
        <Tool icon="home" title="Return to origin (Esc)" onClick={reset} />
        <Tool
          icon="fit"
          title="Fit all layers"
          aria-pressed={wide}
          onClick={() => {
            stop();
            setWide(!wide);
          }}
        />
        <Tool
          icon="orbit"
          title="Orbit by dragging"
          aria-pressed={orbit}
          onClick={() => {
            manual();
            setOrbit(!orbit);
          }}
        />
        <Tool
          icon="identities"
          title="Highlight labeled accounts"
          aria-pressed={identities}
          onClick={() => setIdentities(!identities)}
        />
        <Tool
          icon="labels"
          title="Show account labels"
          aria-pressed={labels}
          onClick={() => setLabels(!labels)}
        />
      </div>
      {[-1, 1].map((dir) => (
        <div key={dir} className={'map-side ' + (dir < 0 ? 'in' : 'out')}>
          <button title={dir < 0 ? 'Move left' : 'Move right'} onClick={() => step(dir)}>
            <Icon name={dir < 0 ? 'left' : 'right'} size={24} />
          </button>
          <button onClick={() => openList(dir)}>
            {graph ? (dir < 0 ? 'Back' : 'Next') : dir < 0 ? 'Inflow' : 'Outflow'}
          </button>
        </div>
      ))}
      {showList && (
        <aside className="map-pop">
          <div className="map-row">
            <b>
              {side === 3
                ? 'Token developers'
                : side === 2
                  ? 'Labeled accounts'
                  : side < 0
                    ? 'Left layers'
                    : side > 0
                      ? 'Right layers'
                      : 'All accounts'}
            </b>
            <Tool title="Close" icon="close" onClick={() => setShowList(false)} />
          </div>
          <input
            value={choice}
            autoFocus
            onChange={(e) => setChoice(e.target.value)}
            placeholder="Filter name or address"
            aria-label="Filter accounts"
          />
          <div className="map-list">
            {filtered.map((n) => (
              <button key={n.id} onClick={() => select(n.id)}>
                <AccountName node={n} />
                <small>{n.degree} links</small>
              </button>
            ))}
            {!filtered.length && <span>No matching accounts</span>}
          </div>
        </aside>
      )}
      {selected && (
        <aside className={'map-pop' + (active.creator ? ' map-creator' : '')} key={active.id}>
          <div className="map-row">
            <b className="map-wallet">
              {active.creator?.label && (
                <span className="dev-reference">
                  <Icon name="dev" size={16} />
                </span>
              )}
              {active.brand && (
                <img
                  className="map-inspector-brand"
                  src={brandImage(active.brand)}
                  alt=""
                  onError={(e) => (e.currentTarget.hidden = true)}
                />
              )}
              {active.name || active.label || short(active.id)}
            </b>
            <Tool title="Close" icon="close" onClick={() => pick(null)} />
          </div>
          <div className="map-row">
            <code>{active.id}</code>
            <Tool
              title="Copy address"
              icon="copy"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(active.id);
                  setCopied(true);
                } catch {
                  setNote('Select the address to copy it.');
                }
              }}
            />
          </div>
          <div className="map-row">
            <small>{copied ? 'Copied' : active.kind + ' · ' + active.degree + ' connections'}</small>
            <a
              href={'https://explorer.solana.com/address/' + encodeURIComponent(active.id)}
              target="_blank"
              rel="noreferrer"
            >
              Explorer ↗
            </a>
          </div>
          {operatorOn && selected && operatorFor(selected.id).length > 0 && (
            <section className="operator-links" aria-label="Likely same operator">
              <small>Likely same operator · heuristic</small>
              {operator.market?.note && <em className="operator-note">{operator.market.note}</em>}
              {operator.market?.status === 'ok' || operator.market?.status === 'partial' ? (
                <em className="operator-note">
                  CoinGecko trades checked for {(operator.market.tokens || []).map((t) => t.symbol || t.mint.slice(0, 4)).join(', ')}
                </em>
              ) : null}
              {operatorFor(selected.id).map((e) => (
                <div className="operator-link" key={e.source + e.target}>
                  <button type="button" className="map-row operator-peer" onClick={() => select(e.other)}>
                    <AccountName node={byId.get(e.other)} />
                    <b className={'operator-score tier-' + (e.tier || 'medium')}>
                      {e.tier ? e.tier[0].toUpperCase() + e.tier.slice(1) + ' · ' : ''}{Math.round(e.score * 100)}%
                    </b>
                  </button>
                  <ul>
                    {e.reasons.map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                </div>
              ))}
              <em>Inferred from sampled funding, timing and labels. Not proof of ownership.</em>
            </section>
          )}
          {selectedFacts && (
            <NodeFacts facts={{ ...selectedFacts, kind: selected.kind }} account={accounts[active.id]} />
          )}
          <button
            className="map-expand"
            disabled={!!pending || origin || loading}
            onClick={() => {
              if (canFold) collapse(active.id);
              else {
                manual();
                expand(active.id);
              }
            }}
          >
            {!origin && pending !== active.id && <Icon name={canFold ? 'minus' : 'plus'} size={16} />}
            {pending === active.id
              ? 'Expanding…'
              : origin ? 'Origin wallet' : canFold ? 'Collapse branch' : 'Expand branches'}
          </button>
          {canFold && Math.abs(active.layer || 0) >= 1 && (
            <button
              type="button"
              className="map-expand map-fold-layer"
              disabled={!!pending || loading}
              onClick={() => collapseLayer(active.id)}
              aria-label="Collapse every opened branch at this layer or further out"
            >
              <Icon name="fold" size={15} />
              Collapse to this layer
            </button>
          )}
          {!canFold && undoStack.length > 0 && (
            <button type="button" className="map-expand map-fold-layer" disabled={!!pending || loading} onClick={undo}>
              <Icon name="reset" size={15} />
              Undo last change
            </button>
          )}
          {active.source && !active.creator && (
            <div className="map-row">
              <small>
                {active.source === 'Solscan'
                  ? 'Exchange wallet'
                  : active.source === 'Program owner'
                    ? 'Account owned by this program'
                    : active.source}
              </small>
              {(active.source === 'Solscan' || active.source === 'Solscan profile') && (
                <a target="_blank" rel="noreferrer" href={'https://solscan.io/account/' + active.id}>
                  Solscan ↗
                </a>
              )}
            </div>
          )}
          {active.creator?.label && <CreatorDetails profile={active.creator} />}
          {transfers.map((event, i) => {
            const sent = event.source === active.id;
            const peer = byId.get(sent ? event.target : event.source);
            const amount =
              event.amount < 1000000
                ? event.amount.toLocaleString('en-US') + (event.amount === 1 ? ' lamport' : ' lamports')
                : (event.amount / 1e9).toLocaleString('en-US', { maximumFractionDigits: 9 }) + ' SOL';
            return (
              <div className="dev-transfer" key={event.sig + i}>
                <div className="map-row">
                  <b>
                    {sent ? 'To ' : 'From '}
                    {peer.name}
                  </b>
                  <a href={'https://solscan.io/tx/' + event.sig} target="_blank" rel="noreferrer">
                    {amount} ↗
                  </a>
                </div>
                <button className="trace-event" disabled={loading} onClick={() => onTrace(event.sig)}>
                  Trace transaction →
                </button>
                <small>
                  {new Date(event.blockTime * 1000).toLocaleDateString('en-US', {
                    timeZone: 'UTC',
                    month: 'short',
                    day: 'numeric',
                    year: 'numeric',
                  })}
                  {event.solRecipients > 1 && ' · ' + event.solRecipients + ' recipients in batch'}
                </small>
              </div>
            );
          })}
          {active.aliases
            ?.filter((a) => a.name !== active.name)
            .map((a) => (
              <div className="map-row wallet-alias" key={a.source + a.name}>
                <b>{a.name}</b>
                {a.source === 'Solscan profile' ? (
                  <a target="_blank" rel="noreferrer" href={'https://solscan.io/account/' + active.id}>
                    Solscan ↗
                  </a>
                ) : (
                  <small>
                    {a.source}
                    {a.category === 'KOL' ? ' · KOL' : ''}
                  </small>
                )}
              </div>
            ))}
          {active.kind === 'wallet' && !active.brand && (
            <div className="map-row map-lookup">
              <small>
                {status[active.id] === 'checking'
                  ? 'Checking launches…'
                  : status[active.id] === 'limited'
                    ? 'Check limit reached'
                    : status[active.id] === 'offline'
                      ? 'Launch feed unavailable'
                      : active.creator
                        ? 'Wallet profiles'
                        : 'No matching launches found'}
              </small>
              <a
                href={'https://kolscan.io/account/' + encodeURIComponent(active.id)}
                target="_blank"
                rel="noreferrer"
              >
                Kolscan ↗
              </a>
            </div>
          )}
          <div className="map-list">
            {branchEdges.map((l) => {
              const id = l.source === active.id ? l.target : l.source;
              return (
                <button key={l.source + l.target} onClick={() => select(id)}>
                  <AccountName node={byId.get(id)} />
                  <small>
                    {l.dir === 'link'
                      ? 'Linked'
                      : (l.source === active.id ? 'Sent · ' : 'Received · ') + l.count}
                  </small>
                </button>
              );
            })}
          </div>
        </aside>
      )}
      {!started && max > min && (
        <nav className="layer-map" aria-label="Graph layers">
          <span>Layers</span>
          <div>
            {Array.from({ length: max - min + 1 }, (_, i) => i + min).map((d) => (
              <button
                key={d}
                aria-label={'Show layer ' + d}
                aria-pressed={!wide && layer === d}
                onClick={() => {
                  manual();
                  scene.current?.go(d);
                }}
              >
                {d > 0 ? '+' + d : d}
              </button>
            ))}
          </div>
        </nav>
      )}
      <div className="map-controls">
        <div className="map-hint" role="status">
          {pending
            ? 'Expanding ' + short(pending) + '…'
            : loading
              ? 'Scanning…'
              : note ||
                (started && available ? (
                  currentEvent ? (
                    <a
                      target="_blank"
                      rel="noreferrer"
                      href={'https://explorer.solana.com/tx/' + encodeURIComponent(currentEvent.sig)}
                    >
                      {byId.get(currentEvent.source)?.name || short(currentEvent.source)} →{' '}
                      {byId.get(currentEvent.target)?.name || short(currentEvent.target)} ·{' '}
                      {new Date(currentEvent.blockTime * 1000).toLocaleDateString()} ↗
                    </a>
                  ) : (
                    stepText + ' · ' + (byId.get(route[index])?.name || short(route[index]))
                  )
                ) : devs ? (
                  checking ? (
                    'Checking launches · ' + (checks.length - checking) + ' / ' + checks.length
                  ) : (
                    (devCount
                      ? devCount + ' developer' + (devCount === 1 ? '' : 's') + ' found'
                      : 'No devs found') +
                    ' · ' +
                    (incomplete ? 'Partial results' : checks.length + ' wallets checked')
                  )
                ) : identities && !named ? (
                  'No labeled accounts in these layers'
                ) : orbit ? (
                  'Drag to orbit · Scroll to zoom'
                ) : (
                  'Drag to explore · Select an account to expand'
                ))}
        </div>
        <div className="map-dock">
          <button className="map-play" onClick={play} disabled={!available} aria-label={action}>
            <Icon name={playing ? 'pause' : 'play'} size={15} />
            {action}
          </button>
          <input
            type="range"
            aria-label={replay ? 'Transfer replay' : 'Flythrough progress'}
            min="0"
            max="1000"
            value={Math.round(progress * 1000)}
            disabled={!available}
            onChange={(e) => seek(Number(e.target.value) / 1000)}
            style={{ '--played': progress * 100 + '%' }}
          />
          <button
            className="map-speed"
            aria-label="Change playback speed"
            onClick={() => setSpeed(speed === 1 ? 2 : speed === 2 ? 0.5 : 1)}
          >
            {speed}×
          </button>
          {!!model.events.length && (
            <Tool
              icon={replay ? 'route' : 'clock'}
              title={replay ? 'Switch to flythrough' : 'Replay sampled transfers'}
              aria-pressed={replay}
              onClick={() => {
                stop();
                setMode(replay ? 'tour' : 'replay');
              }}
            />
          )}
          {started && <Tool icon="close" title="Exit playback" onClick={stop} />}
        </div>
      </div>
    </section>
  );
}

function transferAmount(row, value = row.amount) {
  if (value == null) return 'Unknown';
  if (!row.mint && BigInt(value) < 1000000n && BigInt(value) > -1000000n && value !== '0')
    return unitString(value, 0) + (value === '1' || value === '-1' ? ' lamport' : ' lamports');
  const symbol = row.mint ? KNOWN_MINT[row.mint] || short(row.mint) : 'SOL';
  return unitString(value, row.decimals) + (row.decimals == null ? ' base units · ' : ' ') + symbol;
}
function elapsed(seconds) {
  if (seconds == null) return 'Later slot';
  if (seconds < 60) return '+' + seconds + 's';
  if (seconds < 3600) return '+' + Math.floor(seconds / 60) + 'm ' + (seconds % 60) + 's';
  if (seconds < 86400)
    return '+' + Math.floor(seconds / 3600) + 'h ' + Math.floor((seconds % 3600) / 60) + 'm';
  return '+' + Math.floor(seconds / 86400) + 'd ' + Math.floor((seconds % 86400) / 3600) + 'h';
}

function TraceLink({ id, type = 'tx', children }) {
  return (
    <a
      href={'https://solscan.io/' + type + '/' + encodeURIComponent(id)}
      target="_blank"
      rel="noreferrer"
      title={id}
    >
      {children || short(id)} ↗
    </a>
  );
}

function TraceMap({ model, selected, select, onFallback }) {
  const host = useRef(null);
  const scene = useRef(null);
  const latest = useRef(null);
  const [wide, setWide] = useState(true);
  const [tour, setTour] = useState(null);
  const [playing, setPlaying] = useState(false);
  const reduced = useRef(matchMedia('(prefers-reduced-motion: reduce)').matches);
  function manual() {
    if (wide || tour != null) scene.current?.hold();
    scene.current?.set({ wide: false, tour: null });
    setWide(false);
    setPlaying(false);
    setTour(null);
  }
  function fit() {
    setTour(null);
    setPlaying(false);
    setWide(true);
    scene.current?.home();
  }
  function tick(dt) {
    if (!playing) return;
    const next = Math.min(1, (tour || 0) + dt / 7);
    if (next === 1) setPlaying(false);
    setTour(next);
  }
  latest.current = { tick, select, manual };
  useEffect(() => {
    const actions = {
      failed: onFallback,
      edge: () => {},
      layer: () => {},
      expand: (id) => latest.current.select(id),
    };
    for (const key of ['tick', 'select', 'manual'])
      actions[key] = (...args) => latest.current[key](...args);
    try {
      scene.current = createScene(host.current, actions);
    } catch {
      onFallback();
    }
    return () => {
      scene.current?.destroy();
      scene.current = null;
    };
  }, []);
  useEffect(() => {
    scene.current?.build(model, new Set([model.root]));
  }, [model]);
  useEffect(() => {
    scene.current?.set({ wide, focus: selected, reduced: reduced.current, tour });
  }, [selected, wide, tour, model]);
  return (
    <>
      <div
        ref={host}
        className="map-viewport"
        aria-label="3D transaction map. Select a recipient on the map or in the list."
      />
      <div className="map-tools">
        <Tool
          icon="plus"
          title="Zoom in"
          onClick={() => {
            manual();
            scene.current?.zoom(1.25);
          }}
        />
        <Tool
          icon="minus"
          title="Zoom out"
          onClick={() => {
            manual();
            scene.current?.zoom(0.8);
          }}
        />
        <Tool icon="fit" title="Fit transaction" aria-pressed={wide} onClick={fit} />
      </div>
      {model.links.length > 0 && (
        <div className="map-controls">
          <div className="map-hint">
            {tour != null ? 'Following a recorded transfer' : 'Select a recipient to follow the money'}
          </div>
          <div className="map-dock">
            <button
              className="map-play"
              onClick={() => {
                if (tour == null || tour === 1) setTour(0);
                setPlaying(!playing);
              }}
            >
              <Icon size={16} name={playing ? 'pause' : 'play'} />
              {playing ? 'Pause' : tour === 1 ? 'Restart' : 'Fly through'}
            </button>
            <input
              type="range"
              aria-label="Flythrough progress"
              min="0"
              max="1000"
              value={Math.round(1000 * (tour || 0))}
              style={{ '--played': 100 * (tour || 0) + '%' }}
              onChange={(e) => {
                setPlaying(false);
                setTour(Number(e.target.value) / 1000);
              }}
            />
            {tour != null && <Tool icon="close" title="Exit playback" onClick={fit} />}
          </div>
        </div>
      )}
    </>
  );
}

function FlatTrace({ model, select, selected }) {
  const positions = new Map();
  const groups = [-1, 0, 1, 2].map((layer) => model.nodes.filter((n) => n.layer === layer));
  const height = Math.max(300, ...groups.map((g) => g.length * 39 + 42));
  groups.forEach((group, col) =>
    group.forEach((n, index) => {
      positions.set(n.id, { x: 100 + col * 212, y: height / 2 + (index - (group.length - 1) / 2) * 39 });
    }),
  );
  const viewport = useRef(null);
  const focus = positions.get(selected) || positions.get(model.root);
  // Tall transactions can leave the origin and every selected branch offscreen on phones.
  useLayoutEffect(() => {
    const el = viewport.current;
    el.scrollLeft = focus.x - el.clientWidth / 2;
    el.scrollTop = focus.y - el.clientHeight / 2;
  }, [focus.x, focus.y]);
  return (
    <div className="trace-flat" ref={viewport}>
      <svg
        width={groups[3].length ? 850 : 640}
        height={height}
        role="group"
        aria-label="Transfer diagram"
      >
        {model.links.map((l, i) => {
          const a = positions.get(l.source),
            b = positions.get(l.target);
          return (
            <path
              key={i}
              fill="none"
              d={
                'M' +
                a.x +
                ' ' +
                a.y +
                ' C' +
                (a.x + 120) +
                ' ' +
                a.y +
                ' ' +
                (b.x - 120) +
                ' ' +
                b.y +
                ' ' +
                b.x +
                ' ' +
                b.y
              }
              stroke={l.possible ? '#fbb669' : '#54d5c3'}
              strokeOpacity={l.source === selected || l.target === selected ? 1 : 0.48}
              strokeDasharray={l.possible ? '5 4' : undefined}
            />
          );
        })}
        {model.nodes.map((n) => {
          const { x, y } = positions.get(n.id);
          return (
            <g
              key={n.id}
              transform={'translate(' + x + ' ' + y + ')'}
              tabIndex={0}
              role="button"
              onClick={() => select(n.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') select(n.id);
              }}
            >
              <rect
                x="-82"
                y="-15"
                width="164"
                height="30"
                rx="7"
                fill={selected === n.id ? '#20514d' : '#0b1a26'}
                stroke={n.possible ? '#fbab5f' : '#368f85'}
              />
              <text y="5" textAnchor="middle" fill="#f0faff" fontSize="14">
                {(n.name || short(n.address)).slice(0, 20)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function TraceWarnings({ items }) {
  if (!items?.length) return null;
  return (
    <details className="trace-warnings">
      <summary>
        Partial coverage · {items.length} {items.length === 1 ? 'note' : 'notes'}
      </summary>
      {items.map((item) => (
        <p key={item}>{item}</p>
      ))}
    </details>
  );
}

function TransactionView({ trace, spatial, rpcUrl, onExit, onTrace, onWallet, onMint, onFallback }) {
  const [searches, setSearches] = useState({});
  const [selected, select] = useState(null);
  const [query, setQuery] = useState('');
  const [names, setNames] = useState({});
  const panel = useRef(null);
  const model = useMemo(() => traceGraph(trace, searches, names), [trace, searches, names]);
  const requested = useRef(new Set());
  const endpoint = useRef(rpcUrl);
  const current = useRef(0);
  useEffect(() => {
    if (endpoint.current !== rpcUrl) {
      current.current++;
      setSearches({});
      select(null);
      endpoint.current = rpcUrl;
    }
  }, [rpcUrl]);
  const addresses = useMemo(
    () => [...new Set(model.nodes.map((n) => n.address).filter(Boolean))].join(','),
    [model],
  );
  useEffect(() => {
    let active = true;
    const ids = addresses.split(',').filter((id) => id && !requested.current.has(id));
    if (ids.length)
      lookupNames(ids, getNames, () => active).then((data) => {
        if (!active) return;
        for (const id of ids) requested.current.add(id);
        setNames((prev) => ({ ...prev, ...data }));
      });
    return () => {
      active = false;
    };
  }, [addresses]);
  useEffect(() => {
    if (panel.current) panel.current.scrollTop = 0;
    const esc = (e) => {
      if (e.key === 'Escape') select(null);
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [selected]);
  const active = model.nodes.find((n) => n.id === selected && n.role);
  const senders = model.nodes.filter((n) => n.role === 'sender');
  const recipients = model.nodes.filter((n) => n.role === 'recipient');
  const leads = model.nodes.filter((n) => n.possible);
  const list = recipients.filter((n) =>
    [
      n.name,
      n.address,
      n.row.account,
      n.row.mint,
      KNOWN_MINT[n.row.mint] || (!n.row.mint ? 'SOL' : ''),
    ].some((t) => t?.toLowerCase().includes(query.trim().toLowerCase())),
  );
  const original = active?.possible ? model.nodes.find((n) => n.id === active.parent) : active;
  const result = searches[original?.id];
  const pending = Object.values(searches).some((s) => s.loading);
  const row = active?.row;
  async function follow(n) {
    if (pending || n.role !== 'recipient') return;
    const request = ++current.current;
    const update = (value) => {
      if (request === current.current) setSearches((prev) => ({ ...prev, [n.id]: value }));
    };
    update({ loading: true });
    try {
      update(await getTrace(trace.signature, rpcUrl, n.row));
    } catch (e) {
      update({ error: e.message });
    }
  }
  const title = (n) => n.name || short(n.address);
  const recipientRow = (n, i) => (
    <button
      className={'trace-item' + (n.possible ? ' possible' : '')}
      key={n.id}
      onClick={() => select(n.id)}
    >
      <span className="trace-index">
        {n.possible ? '#' : ''}
        {String(i + 1).padStart(2, '0')}
      </span>
      <span>
        <b>{title(n)}</b>
        <small className={n.name && !n.possible && !n.row.intermediate ? 'trace-account' : undefined}>
          {n.possible ? (
            <>
              <time>{elapsed(n.row.delay)}</time> · {n.row.reasons[0]}
            </>
          ) : n.row.intermediate ? (
            'Moved again in this transaction'
          ) : n.name ? (
            short(n.address)
          ) : n.row.mint ? (
            'Token account'
          ) : (
            'Solana account'
          )}
        </small>
      </span>
      <span className="trace-value">
        {transferAmount(n.row)}
        <small>
          {searches[n.id]?.loading
            ? 'Checking…'
            : searches[n.id]?.leads
              ? searches[n.id].leads.length + ' leads'
              : n.possible
                ? 'View lead'
                : 'Inspect'}{' '}
          →
        </small>
      </span>
    </button>
  );
  return (
    <section className="space-map trace-screen">
      <div className="trace-visual">
        <div className="map-sky" />
        {spatial ? (
          <TraceMap model={model} selected={selected} select={select} onFallback={onFallback} />
        ) : (
          <FlatTrace model={model} selected={selected} select={select} />
        )}
        <div className="trace-heading">
          <div className="map-kicker">
            <i />
            Solana · Transaction
          </div>
          <h1>
            {recipients.length} {recipients.length === 1 ? 'recipient' : 'recipients'}
          </h1>
          <div className="trace-meta">
            <TraceLink id={trace.signature} />
            {trace.blockTime &&
              ' · ' +
                new Date(trace.blockTime * 1000).toLocaleDateString('en-US', {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                  timeZone: 'UTC',
                })}
          </div>
          <div className="trace-key">
            <span>Recorded</span>
            <span>Possible onward{leads.length ? ' · ' + leads.length : ''}</span>
          </div>
        </div>
      </div>
      <aside className="trace-panel" ref={panel} aria-label="Transfer details">
        <div className="trace-top">
          <button
            className="trace-back"
            onClick={() => (active ? select(active.possible ? active.parent : null) : onExit())}
          >
            ← {active?.possible ? 'Onward leads' : active ? 'All recipients' : 'New search'}
          </button>
          {active ? (
            <Tool title="All recipients" icon="close" onClick={() => select(null)} />
          ) : (
            <span>Slot {trace.slot.toLocaleString('en-US')}</span>
          )}
        </div>
        {!active ? (
          <div className="trace-body">
            <h2>Where did it go?</h2>
            <p>
              {trace.transfers.length} recorded {trace.transfers.length === 1 ? 'transfer' : 'transfers'}{' '}
              · {senders.length} {senders.length === 1 ? 'sender' : 'senders'}
            </p>
            {senders.length === 1 && (
              <div className="trace-line">
                From <button onClick={() => select(senders[0].id)}>{title(senders[0])} →</button>
              </div>
            )}
            {senders.length > 1 && (
              <details>
                <summary>View senders</summary>
                {senders.map((n) => (
                  <div key={n.id} className="trace-line">
                    <button onClick={() => select(n.id)}>{title(n)} →</button>
                  </div>
                ))}
              </details>
            )}
            <div className="trace-line">
              Network fee <code>{transferAmount({ mint: null, amount: trace.fee, decimals: 9 })}</code>
            </div>
            <TraceWarnings items={trace.warnings} />
            {recipients.length > 0 && (
              <>
                <div className="trace-list-header">
                  Recipients <span>Amount received</span>
                </div>
                {recipients.length > 4 && (
                  <input
                    type="search"
                    placeholder="Filter by wallet or token"
                    aria-label="Filter by wallet or token"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                )}
                <div className="trace-list">{list.map(recipientRow)}</div>
                {!list.length && <p>No matching recipient.</p>}
              </>
            )}
            {!recipients.length && (
              <p>
                There are no decoded transfers to follow. Open the transaction to inspect other
                instructions.
              </p>
            )}
          </div>
        ) : (
          <div className="trace-body">
            <div className={'trace-type' + (active.possible ? ' possible' : '')}>
              {active.possible
                ? 'Possible continuation'
                : active.role === 'sender'
                  ? 'Recorded sender'
                  : 'Recorded recipient'}
            </div>
            <h2 className="trace-account">{title(active)}</h2>
            <div className="trace-address">
              <TraceLink type="account" id={active.address}>
                {active.address}
              </TraceLink>
            </div>
            <button className="trace-wallet" onClick={() => onWallet(active.address)}>
              Explore wallet ↗
            </button>
            {row.mint && (
              <div className="trace-line">
                Token{' '}
                <button className="trace-mint" onClick={() => onMint(row.mint)}>
                  {KNOWN_MINT[row.mint] || short(row.mint)} · FindMyRugger →
                </button>
              </div>
            )}
            {row.account !== active.address && (
              <div className="trace-line">
                Token account <TraceLink type="account" id={row.account} />
              </div>
            )}
            {active.role === 'sender' ? (
              <>
                <div className="trace-list-header">Sent to</div>
                {trace.transfers
                  .filter((t) => t.source === row.account)
                  .map((t, i) => (
                    <div className="trace-line" key={i}>
                      <button
                        onClick={() =>
                          select(
                            recipients.find((n) => n.row.account === t.target && n.row.mint === t.mint)
                              ?.id,
                          )
                        }
                      >
                        {short(t.targetOwner || t.target)} →
                      </button>
                      <code>{transferAmount(t)}</code>
                    </div>
                  ))}
              </>
            ) : active.possible ? (
              <>
                <div className="trace-line">
                  From <button onClick={() => select(active.parent)}>{title(original)} →</button>
                </div>
                <div className="trace-line">
                  Later payment <code>{transferAmount(row)}</code>
                </div>
                <div className="trace-line">
                  <time>{elapsed(row.delay)}</time> <TraceLink id={row.signature} />
                </div>
                <h3>Why it’s a lead</h3>
                <ul>
                  {row.reasons.map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
                {row.min != null && row.max != null && (
                  <>
                    <h3>Possible share of the original transfer</h3>
                    <strong className="trace-bound">
                      {transferAmount(row, row.min)} – {transferAmount(row, row.max)}
                    </strong>
                    <p>
                      Balance limits for this payment alone. Different leads may draw on the same funds.
                    </p>
                  </>
                )}
                <p>This later payment is recorded. Whether it used the original funds is uncertain.</p>
                <button className="trace-primary" onClick={() => onTrace(row.signature)}>
                  Trace this transaction →
                </button>
              </>
            ) : (
              <>
                <div className="trace-line">
                  Received <code>{transferAmount(row)}</code>
                </div>
                {row.senders.map((sender) => {
                  const n = senders.find((s) => s.row.account === sender);
                  return (
                    n && (
                      <div key={sender} className="trace-line">
                        From <button onClick={() => select(n.id)}>{title(n)} →</button>
                      </div>
                    )
                  );
                })}
                <div className="trace-line">
                  Balance before <code>{transferAmount(row, row.before)}</code>
                </div>
                <div className="trace-line">
                  Balance after <code>{transferAmount(row, row.after)}</code>
                </div>
                {row.intermediate && (
                  <p>This account also sent the asset onward in the original transaction.</p>
                )}
                {active.brand && (
                  <p>
                    This account may pool many users’ funds. A later withdrawal can belong to someone
                    else.
                  </p>
                )}
                {!result?.leads && (
                  <>
                    <p>
                      Check later transfers of the same asset from this account. Timing and size can
                      suggest a lead without proving a connection.
                    </p>
                    <button className="trace-primary" disabled={pending} onClick={() => follow(active)}>
                      {result?.loading
                        ? 'Checking later transfers…'
                        : result?.error
                          ? 'Retry search'
                          : 'Find onward transfers →'}
                    </button>
                  </>
                )}
                {result?.error && <p role="alert">{result.error}</p>}
                {result?.leads && (
                  <>
                    <h3>
                      {result.leads.length} possible onward{' '}
                      {result.leads.length === 1 ? 'transfer' : 'transfers'}
                    </h3>
                    <p>
                      {result.checked} later transactions checked.{' '}
                      {result.leads.length
                        ? 'Ranked by balance evidence, amount and time. Ownership remains unconfirmed.'
                        : result.exhausted
                          ? 'The balance ran out.'
                          : 'No matching payment in the history checked.'}
                    </p>
                    <TraceWarnings items={result.warnings} />
                    <div className="trace-list">
                      {leads.filter((n) => n.parent === active.id).map(recipientRow)}
                    </div>
                    <button className="trace-wallet" disabled={pending} onClick={() => follow(active)}>
                      Check again
                    </button>
                  </>
                )}
              </>
            )}
          </div>
        )}
      </aside>
    </section>
  );
}

function LandingFlight({ motion }) {
  const host = useRef(null);
  const flight = useRef(null);
  const [initial] = useState(() => {
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    return { skipIntro: motion.current.seen || reduced, startPaused: motion.current.paused || reduced };
  });
  const [arrived, setArrived] = useState(initial.skipIntro);
  const [paused, setPaused] = useState(initial.startPaused);
  const [available, setAvailable] = useState(true);
  useEffect(() => {
    // Returning from a search skips the camera move and respects a manual pause.
    motion.current.seen = true;
    const preference = matchMedia('(prefers-reduced-motion: reduce)');
    const onMotion = () => {
      if (preference.matches) flight.current?.settle();
      setPaused(preference.matches || motion.current.paused);
    };
    preference.addEventListener('change', onMotion);
    try {
      flight.current = createLandingFlight(host.current, {
        ...initial,
        onArrive: () => setArrived(true),
      });
      setAvailable(!!flight.current);
      onMotion();
    } catch {
      setAvailable(false);
    }
    return () => {
      preference.removeEventListener('change', onMotion);
      flight.current?.destroy();
      flight.current = null;
    };
  }, [initial, motion]);
  useEffect(() => {
    flight.current?.pause(paused);
  }, [paused]);
  const label = (paused ? 'Play ' : 'Pause ') + (arrived ? 'transfer lights' : 'background flight');
  return (
    <>
      <div className="landing-flight" ref={host} aria-hidden="true">
        {!available && <canvas ref={drawLandingStill} className="landing-static" />}
      </div>
      {available && (
        <button
          type="button"
          className="landing-pause"
          aria-label={label}
          title={label}
          onClick={() => {
            motion.current.paused = !paused;
            setPaused(!paused);
          }}
        >
          <Icon name={paused ? 'play' : 'pause'} size={18} />
        </button>
      )}
    </>
  );
}
