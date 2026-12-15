import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import GraphCanvas from './GraphCanvas.jsx';
import FlowView from './FlowView.jsx';
import Inspector from './Inspector.jsx';
import {
  getCreator,
  getFunding,
  getReplay,
  getTrace,
  getLaunch,
  searchTarget,
  runJob,
  getNames,
  resolveName,
  getNeighborsOf,
  enrich,
} from './api.js';
import { short, canon, idOf, fmtUsd, pnlClass } from './util.js';

import { withLabels, lookupNames, flowIds, withName } from './flight/labels.js';
import { reachableBranches } from './flight/graph.js';

const ReplayView = lazy(() => import('./ReplayView.jsx'));
const FlightView = lazy(() => import('./FlightView.jsx'));
const isName = (s) => /\.(sol|sns)$/i.test(s.trim());
const hostOf = (u) => {
  try {
    return new URL(u).host;
  } catch {
    return u;
  }
};

export default function App() {
  const [mode, setMode] = useState('explore');
  const [replay, setReplay] = useState(null);
  const [replayQuery, setReplayQuery] = useState('');
  const replayMemory = useRef({});
  const [replayVersion, setReplayVersion] = useState(0);
  const replayRequest = useRef(null);
  const replayMode = mode === 'replay';
  const [trace, setTrace] = useState(null);
  const [mintQuery, setMintQuery] = useState('');
  const [launchResult, setLaunchResult] = useState(null);
  const displayTrace = mode === 'explore' && !!trace;
  const [addr, setAddr] = useState('');
  const inputValue = replayMode ? replayQuery : mode === 'mint' ? mintQuery : addr;
  const target = searchTarget(inputValue, replayMode ? 'mint' : mode);
  const [addrB, setAddrB] = useState('');
  const [graph, setGraph] = useState(null);
  const [pathResult, setPathResult] = useState(null);
  const [pathScans, setPathScans] = useState([]);
  const openedPath = useMemo(() => pathScans.map((scan) => scan.address), [pathScans]);
  const [expandingPath, setExpandingPath] = useState(null);
  const pathRequest = useRef(null);
  const [selectedId, setSelected] = useState(null);
  const selected = selectedId && graph?.nodes.find((n) => n.id === selectedId);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const [rpcUrl, setRpcUrl] = useState(() =>
    import.meta.env.PROD ? '' : localStorage.getItem('psuedo.rpcUrl') || '',
  );
  const [cgKey, setCgKey] = useState(() =>
    import.meta.env.PROD ? '' : localStorage.getItem('psuedo.cgKey') || '',
  );
  const [market, setMarket] = useState({ tokens: {}, wallets: {} });
  const [showSettings, setShowSettings] = useState(false);
  const [defaultRpc, setDefaultRpc] = useState('');
  const [spatial, setSpatial] = useState(true);
  const [profiles, setProfiles] = useState({});
  const [branches, setBranches] = useState([]);
  const [center, setCenter] = useState('');
  const [generation, setGeneration] = useState(0);
  const pathVersion = useRef(0);
  const search = useRef(null);
  const landingMotion = useRef({ seen: false, paused: false });
  const version = useRef(0);
  useEffect(() => {
    const focus = (e) => {
      if (e.key === '/' && !['INPUT', 'TEXTAREA'].includes(e.target.tagName)) {
        e.preventDefault();
        search.current?.focus();
      }
    };
    window.addEventListener('keydown', focus);
    return () => window.removeEventListener('keydown', focus);
  }, []);
  const [flow, setFlow] = useState(null);
  const landing = replayMode
    ? !replay
    : mode === 'mint'
      ? !launchResult
      : mode === 'path'
        ? !pathResult
        : !flow && !trace;
  const [history, setHistory] = useState([]); // [{ address, name }] visited series
  const [pending, setPending] = useState(null); // { address } next center loading (keep old view live)

  useEffect(() => {
    if (import.meta.env.PROD || (landing && !showSettings)) return;
    fetch('/api/health')
      .then((r) => r.json())
      .then((d) => setDefaultRpc(d.rpc || ''))
      .catch(() => {});
  }, [landing, showSettings]);

  const rpcParam = import.meta.env.PROD ? undefined : rpcUrl.trim() || undefined;
  // A view switch keeps the same search. Leaving it invalidates any outstanding crawl.
  useEffect(() => {
    setExpandingPath(null);
    return () => { pathRequest.current = null; };
  }, [mode, rpcParam, pathResult]);
  const effRpc = rpcParam || defaultRpc;
  const isPublic = !effRpc || effRpc.includes('api.mainnet-beta.solana.com');
  const updateRpc = (url) => {
    const v = (url || '').trim();
    setRpcUrl(v);
    if (v) localStorage.setItem('psuedo.rpcUrl', v);
    else localStorage.removeItem('psuedo.rpcUrl');
  };
  const updateCg = (key) => {
    const v = (key || '').trim();
    setCgKey(v);
    if (v) localStorage.setItem('psuedo.cgKey', v);
    else localStorage.removeItem('psuedo.cgKey');
  };
  const cgParam = import.meta.env.PROD ? undefined : cgKey.trim() || undefined;

  // Which mints and wallets to price/enrich for the current flow or graph.
  // wSOL is always included so SOL flows can be valued in USD.
  const marketTargets = (data = {}) => {
    const mints = new Set(['So11111111111111111111111111111111111111112']);
    const wallets = new Set();
    if (data.inflows || data.outflows) {
      if (data.address) wallets.add(data.address);
      for (const n of [...(data.inflows || []), ...(data.outflows || [])]) {
        if (!n.kind || n.kind === 'wallet') wallets.add(n.address);
        for (const key of ['mints', 'inMints', 'outMints'])
          for (const m of Object.keys(n[key] || {})) mints.add(m);
      }
    } else {
      for (const n of data.nodes || []) if (!n.kind || n.kind === 'wallet') wallets.add(n.id || n.address);
      for (const l of data.links || []) for (const m of Object.keys(l.mints || {})) mints.add(m);
    }
    return { mints: [...mints].slice(0, 30), wallets: [...wallets].slice(0, 40) };
  };

  // Fire-and-forget enrichment. `live()` lets a stale response drop out after
  // the user has already moved to a different search.
  const enrichMarket = (data, live) => {
    const { mints, wallets } = marketTargets(data);
    if (wallets.length + mints.length <= 1) return;
    enrich(mints, wallets, cgParam).then((result) => {
      if (result?.tokens && result?.wallets && live()) setMarket(result);
    });
  };

  const pathNodes = useMemo(() => {
    if (!pathResult?.found) return null;
    return new Set(pathResult.path);
  }, [pathResult]);

  const pathLinks = useMemo(() => {
    if (!pathResult?.found || !pathResult.path) return null;
    const s = new Set();
    for (let i = 0; i < pathResult.path.length - 1; i++) {
      s.add(canon(pathResult.path[i], pathResult.path[i + 1]));
    }
    return s;
  }, [pathResult]);

  const neighbors = useMemo(() => {
    if (!selected || !graph) return [];
    const id = selected.id;
    return graph.links
      .filter((l) => {
        const s = typeof l.source === 'object' ? l.source.id : l.source;
        const t = typeof l.target === 'object' ? l.target.id : l.target;
        return s === id || t === id;
      })
      .map((l) => {
        const s = typeof l.source === 'object' ? l.source.id : l.source;
        const t = typeof l.target === 'object' ? l.target.id : l.target;
        return { id: s === id ? t : s, count: l.count };
      })
      .sort((a, b) => b.count - a.count);
  }, [selected, graph]);

  function clearPath() {
    ++pathVersion.current;
    pathRequest.current = null;
    setExpandingPath(null);
    setPathScans([]);
    setPathResult(null);
    setGraph(null);
    setSelected(null);
  }

  function home() {
    if (loading) return;
    ++version.current;
    clearPath();
    setMode('explore');
    setAddr('');
    setAddrB('');
    setMintQuery('');
    setReplay(null);
    setReplayQuery('');
    replayMemory.current = {};
    setLaunchResult(null);
    setTrace(null);
    setFlow(null);
    setBranches([]);
    setProfiles({});
    setMarket({ tokens: {}, wallets: {} });
    setHistory([]);
    setError(null);
    setShowSettings(false);
    setCenter('');
    window.history.replaceState(null, '', window.location.pathname);
  }

  const loadFlow = async (address) => {
    setTrace(null);
    const id = ++version.current;
    setLoading(true);
    setError(null);
    clearPath();
    try {
      const n = await getNeighborsOf(address, rpcParam);
      if (id !== version.current) return null;
      setGeneration(id);
      setCenter(address);
      setBranches([]);
      const labeled = withLabels(n);
      setFlow(labeled);
      // Render local labels immediately, then add optional primary domains.
      lookupNames(flowIds(n), getNames, () => id === version.current).then((names) => {
        if (id === version.current) setFlow(withLabels(labeled, names));
      });
      enrichMarket(labeled, () => id === version.current);
      return labeled.centerName || null;
    } catch (e) {
      setError(e.message);
      return null;
    } finally {
      setLoading(false);
    }
  };

  const recenter = async (address) => {
    setPending({ address });
    const name = await loadFlow(address);
    setPending(null);
    setHistory((h) => {
      const last = h[h.length - 1];
      if (last && last.address === address) return h;
      return [...h, { address, name }];
    });
  };

  const jumpTo = async (idx) => {
    const target = history[idx];
    if (!target) return;
    setHistory((h) => h.slice(0, idx + 1));
    setPending({ address: target.address });
    await loadFlow(target.address);
    setPending(null);
  };

  const lookup = async (kind, id, proof) => {
    if (loading) return;
    if (!id) return setError('Enter a Solana token mint.');
    const seq = ++version.current;
    const launch = kind === 'mint';
    setMode(launch ? 'mint' : 'explore');
    setError(null);
    setLoading(true);
    setSelected(null);
    if (launch) {
      setMintQuery(id);
      if (!proof) setLaunchResult(null);
    } else {
      setAddr(id);
      setTrace(null);
    }
    try {
      const response = launch ? await getLaunch(id, rpcParam, proof) : await getTrace(id, rpcParam);
      if (version.current !== seq) return;
      if (launch) setLaunchResult(response);
      else {
        setTrace(response);
        setHistory([]);
      }
    } catch (e) {
      if (version.current === seq) setError(e.message);
    } finally {
      if (version.current === seq) setLoading(false);
    }
  };
  async function loadReplay(mint, params) {
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint || '')) {
      setError('Paste a Solana token mint or Pump.fun coin link.');
      return;
    }
    const controller = new AbortController();
    replayRequest.current = controller;
    setReplayQuery(mint);
    setMode('replay');
    setError(null);
    setLoading(true);
    try {
      const data = await getReplay(mint, 1, controller.signal);
      if (controller.signal.aborted) return;
      const side = params?.get('side');
      const time = Number(params?.get('group'));
      const selected = params?.get('wallet');
      replayMemory.current = {
        at: Number(params?.get('at')) || undefined,
        group: ['buy', 'sell'].includes(side) && Number.isSafeInteger(time) && time > 0 ? { side, time } : null,
        selected: selected && data.trades.some(t => t.address === selected) ? selected : null,
      };
      setReplayVersion(v => v + 1);
      setReplay(data);
    } catch (e) {
      if (!controller.signal.aborted) setError(e.message);
    } finally {
      if (replayRequest.current === controller) {
        replayRequest.current = null;
        setLoading(false);
      }
    }
  }

  const traceId = (id) => lookup('transaction', id);
  const openMint = (id) => lookup('mint', id);
  const openWallet = (id) => {
    if (loading) return;
    setMode('explore');
    setAddr(id);
    setHistory([]);
    loadFlow(id);
  };
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const tx = params.get('tx');
    const mint = params.get('mint');
    if (params.has('replay')) {
      setMode('replay');
      loadReplay(params.get('replay'), params);
    } else if (tx) traceId(tx);
    else if (mint) openMint(mint);
  }, []);

  const run = async () => {
    if (replayMode) return loadReplay(target?.kind === 'mint' ? target.id : null);
    let a = addr.trim();
    let b = addrB.trim();
    if (mode !== 'path') {
      if (!target) return setError('Use a mainnet Solscan, Solana Explorer or Pump.fun link.');
      if (mode === 'mint' && target.kind !== 'mint')
        return setError('Paste the token mint first. You can verify a transaction in the report.');
      if (target.kind !== 'wallet') return lookup(target.kind, target.id);
      a = target.id;
      if (!a) return setError('Enter a Solana wallet address, .sol name or transaction ID.');
    }
    if (mode === 'path' && (!a || !b)) return setError('Enter both addresses');
    if (
      [a, ...(mode === 'path' ? [b] : [])].some(
        (key) => !isName(key) && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(key),
      )
    )
      return setError('Check the Solana address, transaction ID or .sol name.');

    setError(null);
    clearPath();

    try {
      if (mode === 'explore') {
        let r = a;
        if (isName(a)) {
          setLoading(true);
          r = await resolveName(a);
          if (!r) throw new Error(`Could not resolve "${a}"`);
        }
        const name = await loadFlow(r);
        setHistory([{ address: r, name }]);
      } else {
        setLoading(true);
        setProgress(null);
        if (isName(a)) {
          const r = await resolveName(a);
          if (!r) throw new Error(`Could not resolve "${a}"`);
          a = r;
        }
        if (isName(b)) {
          const r = await resolveName(b);
          if (!r) throw new Error(`Could not resolve "${b}"`);
          b = r;
        }
        const r = await runJob(
          '/api/path',
          { from: a, to: b, maxDepth: 1, rpcUrl: rpcParam },
          setProgress,
        );
        setPathResult(r);
        const g = buildPathGraph(r);
        setGraph(g);
        enrich(g);
        {
          const pv = pathVersion.current;
          enrichMarket(g, () => pv === pathVersion.current);
        }
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
      setProgress(null);
    }
  };

  const enrich = async (g, id = pathVersion.current) => {
    if (!g || !g.nodes?.length) return;
    try {
      const names = await lookupNames(
        g.nodes.filter((n) => !n.name && !n.label).map((n) => n.id),
        getNames,
        () => id === pathVersion.current,
      );
      if (id !== pathVersion.current || !Object.keys(names).length) return;
      // Names can arrive after a later branch. Merge into the live model.
      setGraph(
        (current) =>
          current && {
            ...current,
            nodes: current.nodes.map((n) => withName(n, names)),
            links: current.links.map((l) => ({ ...l, source: idOf(l.source), target: idOf(l.target) })),
          },
      );
    } catch {
      /* names are best-effort */
    }
  };

  const crawlFrom = (id) => {
    setAddr(id);
    setMode('explore');
    loadFlow(id).then((name) => setHistory([{ address: id, name }]));
  };

  const expand = async (id) => {
    if (loading || pathRequest.current || openedPath.includes(id) ||
        !graph?.nodes.some((n) => n.id === id)) return false;
    const request = { id };
    pathRequest.current = request;
    setExpandingPath(id);
    setError(null);
    try {
      const add = await runJob('/api/crawl', { address: id, depth: 1, rpcUrl: rpcParam });
      if (pathRequest.current !== request) return false;
      if (!add.links.length) throw new Error('No transfers found for this account.');
      const scans = [...pathScans, { ...add, address: id }];
      setPathScans(scans);
      setGraph((current) => buildPathGraph(pathResult, scans, current));
      const known = new Set(graph.nodes.map((n) => n.id));
      enrich({ nodes: add.nodes.filter((n) => !known.has(n.id)) });
      {
        const pv = pathVersion.current;
        enrichMarket(
          { nodes: [...add.nodes, ...graph.nodes], links: [...add.links, ...graph.links] },
          () => pv === pathVersion.current,
        );
      }
      return true;
    } catch (e) {
      if (pathRequest.current === request) setError(e.message);
      return false;
    } finally {
      if (pathRequest.current === request) {
        pathRequest.current = null;
        setExpandingPath(null);
      }
    }
  };

  // Undo support: restore an earlier list of opened path scans.
  const restorePath = (scans) => {
    if (loading || pathRequest.current || !Array.isArray(scans)) return false;
    setPathScans(scans);
    setGraph((current) => buildPathGraph(pathResult, scans, current));
    setError(null);
    return true;
  };

  const collapsePath = (id) => {
    if (loading || pathRequest.current || !pathScans.length ||
        (id != null && !openedPath.includes(id))) return false;
    const scans = id == null ? [] : reachableBranches(
      pathResult.path, pathScans, id, (scan) => scan.nodes.map((n) => n.id),
    );
    setPathScans(scans);
    setGraph((current) => buildPathGraph(pathResult, scans, current));
    if (id == null) setSelected(null);
    setError(null);
    return true;
  };

  const pathTo = (id) => {
    setAddrB(id);
    setMode('path');
  };

  const root = graph?.root || addr;
  const display3d = spatial && (mode === 'explore' || (mode === 'path' && !!pathResult?.found));
  const flatFlow = useMemo(
    () => (!display3d && flow ? withLabels(flow, profiles) : flow),
    [display3d, flow, profiles],
  );
  const fallback = () => {
    setSpatial(false);
    setError('3D needs WebGL 2. Showing the 2D view.');
  };

  return (
    <div className={'app psuedo' + (display3d ? ' spatial' : '') + (landing ? ' landing' : '')}>
      {landing && (
        <Suspense fallback={null}>
          <FlightView landing motion={landingMotion} />
        </Suspense>
      )}
      <header className="topbar">
        <button
          className="brand"
          aria-label="PSEUDO — New search"
          title="New search"
          onClick={home}
          disabled={loading}
        >
          <img className="ps-mark" src="/pseudo-mark.svg" width="36" alt="" />
          <div>
            <img className="ps-wordmark" src="/pseudo.svg" width="5551" height="1024" alt="PSEUDO" />
            {!landing && <div className="brand-sub">Is Anon Anonymous?</div>}
          </div>
        </button>
        <div className="ps-query">
          {landing && (
            <div className="ps-intro">
              <h1>
                Is <em>Anon</em> Anonymous?
              </h1>
              <p>
                {replayMode
                  ? 'Replay the buys and sells behind a Solana token’s price.'
                  : mode === 'mint'
                    ? 'Find who signed a Solana token launch and explore the wallets involved.'
                    : mode === 'path'
                      ? 'See how two Solana wallets are connected through transfers.'
                      : 'Trace Solana transfers and discover the wallets behind them.'}
              </p>
            </div>
          )}
          <nav className="ps-tabs" aria-label="Search type">
            {[
              ['explore', landing ? 'Trace funds' : 'Explore'],
              ['path', landing ? 'Find a link' : 'Find link'],
              ['mint', 'FindMyRugger'],
              ['replay', 'Replay'],
            ].map(([id, label]) => (
              <button
                key={id}
                aria-pressed={mode === id}
                disabled={loading}
                onClick={() => {
                  if (id === 'path' && trace && addr === trace.signature) setAddr('');
                  if (id === 'explore' && trace) setAddr(trace.signature);
                  setMode(id);
                  setError(null);
                  setSelected(null);
                }}
              >
                {label}
              </button>
            ))}
          </nav>
          <form
            className="ps-search"
            onSubmit={(e) => {
              e.preventDefault();
              if (!loading) run();
            }}
          >
            <label>
              <svg
                viewBox="0 0 24 24"
                width="18"
                height="18"
                stroke="currentColor"
                strokeWidth="1.8"
                fill="none"
              >
                <circle cx="10" cy="10" r="6.8" />
                <path d="m15 15 5.5 5.5" />
              </svg>
              <input
                ref={search}
                aria-label={
                  mode === 'mint'
                    ? 'Token mint'
                    : replayMode
                      ? 'Replay token mint'
                      : mode === 'path'
                        ? 'From wallet'
                        : 'Wallet or transaction ID'
                }
                value={inputValue}
                onChange={(e) =>
                  replayMode
                    ? setReplayQuery(e.target.value)
                    : mode === 'mint'
                      ? setMintQuery(e.target.value)
                      : setAddr(e.target.value)
                }
                placeholder={
                  mode === 'mint'
                    ? 'Token mint or Solscan token link'
                    : replayMode
                      ? 'Token mint or Pump.fun link'
                      : mode === 'explore'
                        ? 'Wallet, .sol name or transaction ID'
                        : 'From wallet'
                }
                autoComplete="off"
                spellCheck="false"
              />
            </label>
            {mode === 'path' && (
              <input
                aria-label="Destination address"
                value={addrB}
                onChange={(e) => setAddrB(e.target.value)}
                placeholder="To wallet"
                spellCheck="false"
              />
            )}
            <button className="ps-scan" disabled={loading}>
              {loading
                ? 'Searching…'
                : replayMode
                  ? 'Replay'
                  : mode === 'path'
                    ? 'Find path'
                    : target?.kind === 'mint'
                      ? 'Look up'
                      : 'Trace'}
            </button>
          </form>
          {replayMode && loading && (
            <div className="replay-loading" role="status">
              Reading pool trades from CoinGecko…
              <button type="button" onClick={() => replayRequest.current?.abort()}>Cancel</button>
            </div>
          )}
          {landing && error && (
            <div role="alert" className="landing-error">
              {error}
            </div>
          )}
        </div>
        <div className="topbar-right">
          {landing && (
            <span className="ps-solana">
              <svg aria-hidden="true" viewBox="0 0 24 20" width="17" fill="currentColor">
                <path d="M4 1H24L20 5H0ZM0 8H20L24 12H4ZM4 15H24L20 19H0Z" />
              </svg>
              Solana
            </span>
          )}
          <div className="ps-switch" hidden={landing || mode === 'mint' || replayMode}>
            <button
              aria-pressed={!spatial}
              onClick={() => {
                setSpatial(false);
                setError(null);
              }}
            >
              2D
            </button>
            <button
              aria-pressed={spatial}
              onClick={() => {
                setSpatial(true);
                setError(null);
                setSelected(null);
              }}
            >
              3D
            </button>
          </div>
          {!import.meta.env.PROD && <div className="settings-wrap">
            <button
              className="icon-btn gear"
              onClick={() => setShowSettings(!showSettings)}
              title="RPC endpoint"
            >
              ⚙
            </button>
            {showSettings && (
              <div className="settings-pop">
                <div className="settings-title">RPC endpoint</div>
                <input
                  className="settings-input"
                  placeholder="Helius / QuickNode URL"
                  value={rpcUrl}
                  onChange={(e) => updateRpc(e.target.value)}
                  spellCheck={false}
                />
                <div className="settings-meta">
                  active: <span className="mono">{effRpc ? hostOf(effRpc) : 'server default'}</span>
                </div>
                <div className="settings-title" style={{ marginTop: 12 }}>CoinGecko API key</div>
                <input
                  className="settings-input"
                  type="password"
                  placeholder="paste your CoinGecko key"
                  value={cgKey}
                  onChange={(e) => updateCg(e.target.value)}
                  spellCheck={false}
                  autoComplete="off"
                />
                <div className="settings-meta">
                  {cgKey.trim()
                    ? 'USD values · wallet PnL · top holders'
                    : 'optional — unlocks USD values, wallet PnL and top holders'}
                </div>
              </div>
            )}
          </div>}
        </div>
      </header>

      {!landing && (
        <>
          {error && (
            <div className="error-banner" role="alert">
              {error}
            </div>
          )}

          {!spatial && !trace && mode === 'explore' && history.length > 0 && (
            <div className="breadcrumbs">
              <span className="crumb-label">trail</span>
              {history.map((h, i) => (
                <span className="crumb-wrap" key={`${i}-${h.address.slice(0, 8)}`}>
                  {i > 0 && <span className="crumb-sep">›</span>}
                  <button
                    className={i === history.length - 1 ? 'crumb current' : 'crumb'}
                    onClick={() => i < history.length - 1 && jumpTo(i)}
                    title={h.address}
                  >
                    {h.name || short(h.address)}
                  </button>
                </span>
              ))}
            </div>
          )}

          {!spatial && mode === 'path' && pathResult?.found && (
            <div className="path-banner">
              <span className="path-hops">
                {pathResult.hops} hop{pathResult.hops === 1 ? '' : 's'}
              </span>
              <div className="path-chain">
                {pathResult.path.map((p, i) => (
                  <span key={i} className="path-step">
                    <span className="mono">{short(p)}</span>
                    {i < pathResult.path.length - 1 && <span className="path-arrow">↔</span>}
                  </span>
                ))}
                {openedPath.length > 0 && (
                  <button className="btn ghost" disabled={!!expandingPath}
                    onClick={() => collapsePath(null)}>Collapse all</button>
                )}
              </div>
            </div>
          )}
          {mode === 'path' && pathResult && !pathResult.found && (
            <div className="path-banner none">
              No direct link or shared neighbor found in the transfers checked
              {pathResult.reason === 'budget' ? ' (search budget reached)' : ''} — tried{' '}
              {pathResult.explored} wallets.
            </div>
          )}

          <div className="stage">
            {replayMode ? (
              <Suspense
                fallback={
                  <div className="overlay">
                    <div className="spinner" />
                  </div>
                }
              >
                <ReplayView
                  key={replayVersion}
                  data={replay}
                  memory={replayMemory}
                  onData={setReplay}
                  onTrace={traceId}
                  onWallet={openWallet}
                />
              </Suspense>
            ) : mode === 'mint' ? (
              <section className="rug-view" aria-label="Token creator lookup">
                <RugReport
                  key={launchResult.mint + ':' + (launchResult.signature || '')}
                  result={launchResult}
                  rpcUrl={rpcParam}
                  onVerify={(sig) => lookup('mint', launchResult.mint, sig)}
                  onWallet={openWallet}
                  onTrace={traceId}
                />
              </section>
            ) : displayTrace ? (
              <Suspense
                fallback={
                  <div className="overlay">
                    <div className="spinner" />
                  </div>
                }
              >
                <FlightView
                  key={trace.signature}
                  trace={trace}
                  spatial={spatial}
                  rpcUrl={rpcParam}
                  onFallback={fallback}
                  onExit={home}
                  onTrace={traceId}
                  onWallet={openWallet}
                  onMint={openMint}
                />
              </Suspense>
            ) : display3d ? (
              <Suspense
                fallback={
                  <div className="overlay">
                    <div className="spinner" />
                  </div>
                }
              >
                <FlightView
                  key={mode === 'explore' ? center + ':' + generation : pathResult.path.join(':')}
                  center={center}
                  flow={flow}
                  branches={branches}
                  setBranches={setBranches}
                  graph={mode === 'path' ? graph : null}
                  path={mode === 'path' ? pathResult.path : null}
                  onTrace={traceId}
                  profiles={profiles}
                  setProfiles={setProfiles}
                  rpcUrl={rpcParam}
                  onFallback={fallback}
                  openedPath={openedPath}
                  onExpandPath={expand}
                  onCollapsePath={collapsePath}
                  onRestorePath={restorePath}
                  loading={loading || (mode === 'path' && !!expandingPath)}
                  market={market}
                  pathScans={mode === 'path' ? pathScans : null}
                />
              </Suspense>
            ) : mode === 'explore' ? (
              <FlowView
                center={center}
                centerName={flatFlow?.centerName}
                data={flatFlow}
                market={market}
                loading={loading}
                pending={pending}
                onRecenter={recenter}
              />
            ) : (
              <>
                <GraphCanvas
                  graph={graph}
                  root={root}
                  pathNodes={pathNodes}
                  pathLinks={pathLinks}
                  onNodeClick={(node) => setSelected(node.id)}
                />
                <div className="legend">
                  <span className="legend-item">
                    <span className="swatch sw-circle" /> wallet
                  </span>
                  <span className="legend-item">
                    <span className="swatch sw-diamond" /> pool / program
                  </span>
                </div>
              </>
            )}
            {loading && mode === 'explore' && target?.kind === 'transaction' && (
              <div className="overlay" role="status">
                <div className="spinner" />
                <div className="overlay-text">Reading transaction…</div>
              </div>
            )}
            {loading && mode === 'path' && (
              <div className="overlay">
                <div className="spinner" />
                <div className="overlay-text">
                  {progress?.walletsExplored != null
                    ? `Exploring ${progress.walletsExplored} wallets · ${progress.nodes || 0} nodes`
                    : 'Searching for a link…'}
                </div>
              </div>
            )}
          </div>

          {!display3d && !displayTrace && mode !== 'mint' && !replayMode && (
            <footer className="statusbar">
              {mode === 'explore' && flow ? (
                <span>
                  {flow.inflows.length} in · {flow.outflows.length} out
                </span>
              ) : mode === 'path' && graph ? (
                <span>
                  {graph.nodes.length} nodes · {graph.links.length} edges
                  {pathResult?.found ? ` · path of ${pathResult.hops} hops` : ''}
                </span>
              ) : (
                <span>ready</span>
              )}
              {!import.meta.env.PROD && <span className="muted">
                {effRpc ? hostOf(effRpc) : 'public RPC'}
                {isPublic ? ' · slow — ⚙ add a key' : ''}
              </span>}
              {mode === 'explore' && (
                <button className="btn ghost" onClick={home} disabled={loading}>
                  New search
                </button>
              )}
            </footer>
          )}

          {!spatial && mode === 'path' && (
            <Inspector
              node={selected}
              neighbors={neighbors}
              onClose={() => setSelected(null)}
              onCrawlHere={crawlFrom}
              onPathTo={pathTo}
              onExpand={expand}
              onCollapse={collapsePath}
              expanded={openedPath.includes(selectedId)}
              expanding={expandingPath}
              rpcUrl={rpcParam}
              market={market}
            />
          )}
        </>
      )}
    </div>
  );
}

// Keep scans pristine. ForceGraph2D mutates the rendered links and node coordinates.
function buildPathGraph(result, scans = [], previous) {
  if (!result?.found || !result.path) return { nodes: [], links: [] };
  const known = new Map(previous?.nodes.map((n) => [n.id, n]));
  const nodes = new Map();
  const edges = new Map();
  const addNode = (n, depth) => {
    if (nodes.has(n.id)) return;
    nodes.set(n.id, { ...n, ...known.get(n.id), depth, degree: 0 });
  };
  const addEdge = (link) => {
    const { source, target } = link;
    const key = canon(source, target);
    if (edges.has(key)) return;
    nodes.get(source).degree++;
    nodes.get(target).degree++;
    edges.set(key, { ...link });
  };
  result.path.forEach((id, i) => {
    addNode({ id }, i);
    if (i) addEdge({ source: result.path[i - 1], target: id, count: 1, sol: 0, token: 0 });
  });
  for (const scan of scans) {
    const depth = nodes.get(scan.address).depth + 1;
    for (const n of scan.nodes) addNode(n, depth);
    for (const link of scan.links) addEdge(link);
  }
  return {
    mode: 'path', root: result.path[0],
    nodes: [...nodes.values()].map((n) => withName(n)), links: [...edges.values()],
  };
}

function rugLabel(value) {
  return typeof value === 'string' && !/[<>\p{Cc}\p{Bidi_Control}]/u.test(value)
    ? value.trim().slice(0, 90)
    : '';
}

function rugDate(seconds) {
  const date = new Date(seconds * 1000);
  return seconds > 0 && Number.isFinite(date.getTime())
    ? date.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        timeZone: 'UTC',
      })
    : '';
}

function RugReport({ result, onVerify, onWallet, onTrace, rpcUrl }) {
  const { mint, creator, signature, platformCreator, indexedDev, mintEvidence, platform } = result;
  const verified = result.signed === true && !!creator && !!signature;
  const accounts = mintEvidence?.accounts || [];
  const source = platform || mintEvidence?.tokenProgram;
  const [proof, setProof] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  const [shareStatus, setShareStatus] = useState('');
  const [profile, setProfile] = useState(result.profile || null);
  const address = useRef(null);
  const name = rugLabel(result.name);
  const symbol = rugLabel(result.symbol);
  const date = rugDate(result.createdAt);
  const icon =
    typeof result.icon === 'string' &&
    /^https:\/\/(?:static\.datapi\.jup\.ag\/token-icons|cdn\.dexscreener\.com\/cms\/images|ipfs\.io\/ipfs)\/[A-Za-z0-9_-]+(?:\.(?:jpg|png|webp))?(?:\?[\w=&-]+)?$/.test(
      result.icon,
    )
      ? result.icon
      : '';
  const hints = [...new Set([indexedDev, platformCreator, creator])].filter(
    (id) =>
      typeof id === 'string' &&
      /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(id) &&
      !accounts.some(account => account.address === id) &&
      (!verified || id !== creator),
  );
  // Addresses with a known role in this launch, for the holder cross-match.
  const rugRoles = {};
  if (creator) rugRoles[creator] = 'creator';
  if (indexedDev && indexedDev !== creator && !rugRoles[indexedDev]) rugRoles[indexedDev] = 'listed dev';
  if (platformCreator && !rugRoles[platformCreator]) rugRoles[platformCreator] = 'platform';
  useEffect(() => {
    if (!verified) return;
    const controller = new AbortController();
    getCreator(creator, controller.signal)
      .then((info) => {
        if (!controller.signal.aborted)
          setProfile(info?.creator || result.profile || { unavailable: true });
      })
      .catch(() => {
        if (!controller.signal.aborted) setProfile(result.profile || { unavailable: true });
      });
    return () => controller.abort();
  }, [verified, creator, result.profile]);

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(creator);
      setCopyStatus('Copied to clipboard');
    } catch {
      const range = document.createRange();
      if (!address.current) return;
      range.selectNodeContents(address.current);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      setCopyStatus('Copy the selected address manually.');
    }
  }

  async function shareBlink() {
    try {
      await navigator.clipboard.writeText(`${location.origin}/api/actions/token/${mint}`);
      setShareStatus('Copied');
    } catch {
      setShareStatus('Copy failed');
    }
    setTimeout(() => setShareStatus(''), 2000);
  }

  const launches = (profile?.launches || []).filter(
    (launch) =>
      launch.creator === creator &&
      launch.mint !== mint &&
      /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(launch.mint),
  );
  const warnings = Array.isArray(result.warnings)
    ? result.warnings.filter((s) => typeof s === 'string')
    : [];
  return (
    <article className="rug-report">
      <header>
        <span className="rug-token" aria-hidden="true">
          {(symbol || name || '?').slice(0, 2)}
          {icon && (
            <img
              alt=""
              src={icon}
              referrerPolicy="no-referrer"
              onError={(e) => (e.currentTarget.hidden = true)}
            />
          )}
        </span>
        <div>
          <h1>
            {name || symbol || 'Unknown token'}{' '}
            {name && symbol && symbol !== name && <small>{symbol}</small>}
          </h1>
          <a
            href={'https://solscan.io/token/' + encodeURIComponent(mint)}
            target="_blank"
            rel="noreferrer"
            title={mint}
          >
            {source && source + ' · '}Mint · {short(mint)} ↗
          </a>
        </div>
        <button type="button" className="rug-share" onClick={shareBlink} title="Copy Blink link">
          {shareStatus || 'Share'}
        </button>
      </header>
      <section className={'rug-evidence' + (verified || mintEvidence ? '' : ' pending')}>
        <h2>
          {verified
            ? 'Signed creator wallet'
            : mintEvidence
              ? 'Mint creation confirmed'
              : creator ? 'Creator signature unconfirmed' : 'Launch unconfirmed'}
        </h2>
        {verified ? (
          <>
            <code ref={address}>{creator}</code>
            <div className="rug-actions">
              <button type="button" className="rug-action" onClick={copyAddress}>
                Copy for blocklist
              </button>
              <button type="button" onClick={() => onWallet(creator)}>
                Explore wallet
              </button>
              <button type="button" onClick={() => onTrace(signature)}>
                Trace launch
              </button>
            </div>
            <div className="rug-note" role="status">
              {copyStatus || 'Copying an address won’t block it automatically.'}
            </div>
            <p>
              The launch named this wallet as creator and the wallet signed. That role alone does not
              establish wrongdoing.
            </p>
          </>
        ) : mintEvidence ? (
          <p>
            The receipt shows who signed and who held authority at creation.
            Those roles alone don’t establish who launched the token.
          </p>
        ) : null}
        {signature && (
          <div className="rug-receipt">
            <a
              href={'https://solscan.io/tx/' + encodeURIComponent(signature)}
              target="_blank"
              rel="noreferrer"
              title={signature}
            >
              {mintEvidence ? 'Mint creation' : 'Launch transaction'} · {short(signature)}
              {date && ' · ' + date} ↗
            </a>
            {!verified && (
              <button type="button" onClick={() => onTrace(signature)}>Trace transaction</button>
            )}
          </div>
        )}
        {accounts.map(({ address: id, roles, signed }) => (
          <div className="rug-hint" key={id}>
            <div>
              <strong>{roles.map(role => <span key={role}>{role}</span>)}</strong>
              <span className="rug-role">
                {signed ? 'Signed' : 'Did not sign'}
                {id === indexedDev && ' · Listed by Jupiter'}
              </span>
              <a href={'https://solscan.io/account/' + id} target="_blank" rel="noreferrer" title={id}>
                {short(id)} ↗
              </a>
            </div>
            <button type="button" aria-label={'Explore ' + roles.join(', ')} onClick={() => onWallet(id)}>
              Explore
            </button>
          </div>
        ))}
        {hints.map((id) => (
          <div className="rug-hint" key={id}>
            <div>
              <strong>
                {id === platformCreator
                  ? 'Current platform profile'
                  : id === creator
                    ? 'Named creator · unsigned'
                    : 'Possible developer · indexed'}
              </strong>
              <a href={'https://solscan.io/account/' + id} target="_blank" rel="noreferrer" title={id}>
                {short(id)} ↗
              </a>
            </div>
            <button type="button" aria-label={'Explore ' + short(id)} onClick={() => onWallet(id)}>
              Explore
            </button>
          </div>
        ))}
        {warnings.map((note, i) => (
          <p key={i} className="rug-warning">
            {note}
          </p>
        ))}
        {result.partial && !warnings.length && !mintEvidence && (
          <p className="rug-warning">Only part of the launch history was available.</p>
        )}
        {!verified && !mintEvidence && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (proof.trim()) onVerify(proof.trim());
            }}
          >
            <label htmlFor="rug-proof">Have the original launch transaction?</label>
            <div className="rug-actions">
              <input
                id="rug-proof"
                placeholder="Paste the transaction signature"
                value={proof}
                onChange={(e) => setProof(e.target.value)}
                spellCheck={false}
                autoComplete="off"
                required
                maxLength={110}
              />
              <button className="rug-action" type="submit" disabled={!proof.trim()}>
                Verify
              </button>
            </div>
          </form>
        )}
      </section>
      {verified && (
        <RugMarket mint={mint} roles={rugRoles} originator={creator} onWallet={onWallet} />
      )}
      {verified && <FundingTrace result={result} rpcUrl={rpcUrl} onWallet={onWallet} onTrace={onTrace} />}
      {verified && (
        <section className="rug-history">
          <h2>Other launches {launches.length > 0 && <small>{launches.length}</small>}</h2>
          <div className="rug-note" role="status">
            {!profile
              ? 'Checking launch history…'
              : profile.unavailable && !launches.length
                ? 'Launch history unavailable.'
                : (profile.partial || profile.unavailable ? 'Partial history. ' : '') +
                  (launches.length
                    ? 'Indexed matches come from Pump and Jupiter. Only signed entries have a confirmed creator signature.'
                    : 'No other launches found in the records checked.')}
          </div>
          {launches.map((launch) => {
            const signed = launch.signed === true && !!launch.signature;
            return (
              <a
                className="rug-launch"
                href={
                  signed
                    ? 'https://solscan.io/tx/' + encodeURIComponent(launch.signature)
                    : 'https://pump.fun/coin/' + launch.mint
                }
                key={launch.mint}
                target="_blank"
                rel="noreferrer"
                title={launch.mint}
              >
                <span>
                  {rugLabel(launch.name) || rugLabel(launch.symbol) || short(launch.mint)}
                  <small>{short(launch.mint)}</small>
                </span>
                <time>{rugDate(launch.createdAt)}</time>
                <span className={signed ? 'signed' : ''}>{signed ? 'Signed' : 'Indexed'} ↗</span>
              </a>
            );
          })}
        </section>
      )}
    </article>
  );
}

function fundingTime(seconds) {
  const date = new Date(seconds * 1000);
  return seconds > 0 && Number.isFinite(date.getTime())
    ? date.toISOString().slice(0, 19).replace('T', ' ') + ' UTC' : '';
}

function fundingAmount(lamports) {
  const digits = String(lamports).padStart(10, '0');
  const fraction = digits.slice(-9).replace(/0+$/, '');
  return digits.slice(0, -9) + (fraction ? '.' + fraction : '') + ' SOL';
}

// CoinGecko market context for a verified launch: current price/mcap, supply
// concentration across the top holders, and a cross-match flagging which holder
// wallets are also the launch's creator / listed dev / platform profile. This
// is the "insider proof" — it turns a wallet graph finding into money on one
// screen.
function RugMarket({ mint, roles, originator, onWallet }) {
  const [data, setData] = useState(null);
  const addresses = Object.keys(roles);
  useEffect(() => {
    let alive = true;
    setData(null);
    enrich([mint], addresses)
      .then((r) => alive && setData(r))
      .catch(() => alive && setData({ tokens: {}, wallets: {} }));
    return () => {
      alive = false;
    };
  }, [mint, addresses.join('|')]);

  const token = data?.tokens?.[mint];
  const holders = token?.topHolders || [];
  const concentrated = holders.reduce((sum, h) => sum + (h.percentage || 0), 0);
  const creatorPnl = originator ? data?.wallets?.[originator] : null;
  const dist = token?.distribution;

  // A grounded, deterministic summary — every clause is either a launch-receipt
  // fact or a CoinGecko figure. No inference, no verdict: the numbers speak.
  const creatorHolder = holders.find((h) => roles[h.address] === 'creator');
  const flagged = holders.filter((h) => roles[h.address]);
  const lines = [];
  if (token) {
    const parts = [];
    if (token.priceUsd != null) parts.push(`trades at ${fmtUsd(token.priceUsd)}`);
    if (token.marketCapUsd != null) parts.push(`${fmtUsd(token.marketCapUsd)} market cap`);
    if (token.holdersCount != null) parts.push(`${token.holdersCount.toLocaleString()} holders`);
    if (token.gtVerified) parts.push('GT-verified');
    else if (token.isNsfw) parts.push('NSFW-flagged');
    lines.push((token.name || token.symbol || 'This token') + (parts.length ? ' ' + parts.join(', ') : '') + '.');
  }
  if (holders.length > 0) {
    lines.push(
      `The top ${holders.length} wallets hold ${concentrated.toFixed(1)}% of supply` +
        (flagged.length ? ` — ${flagged.length} are wallets already tied to this launch.` : '.'),
    );
  }
  if (creatorHolder) {
    const realized = creatorPnl?.realizedPnlUsd != null ? ` and has realized ${fmtUsd(creatorPnl.realizedPnlUsd)}` : '';
    lines.push(`The signed creator is holder #${creatorHolder.rank} at ${creatorHolder.percentage.toFixed(1)}%${realized}.`);
  } else if (creatorPnl && (creatorPnl.realizedPnlUsd != null || creatorPnl.unrealizedPnlUsd != null)) {
    const bits = [];
    if (creatorPnl.realizedPnlUsd != null) bits.push(`realized ${fmtUsd(creatorPnl.realizedPnlUsd)}`);
    if (creatorPnl.unrealizedPnlUsd != null) bits.push(`unrealized ${fmtUsd(creatorPnl.unrealizedPnlUsd)}`);
    lines.push(`The creator's on-chain PnL: ${bits.join(' and ')}.`);
  }

  if (!token && !creatorPnl && !data) return null;

  return (
    <section className="rug-market" aria-label="Market context">
      <h2>
        Market context <small>CoinGecko</small>
      </h2>
      {lines.length > 0 && (
        <div className="rug-narrative">
          {lines.map((l, i) => (
            <p key={i}>{l}</p>
          ))}
          <div className="narrative-note">Every figure is from the launch receipt or CoinGecko.</div>
        </div>
      )}
      {data && !token && !creatorPnl && (
        <div className="rug-note" role="status">This mint is not indexed on CoinGecko yet.</div>
      )}
      {token && (
        <>
          <div className="market-headline">
            <span className="market-symbol">{token.symbol}</span>
            {token.priceUsd != null && <span className="market-price">{fmtUsd(token.priceUsd)}</span>}
            {token.marketCapUsd != null && <span>mcap {fmtUsd(token.marketCapUsd)}</span>}
            {token.holdersCount != null && <span>{token.holdersCount.toLocaleString()} holders</span>}
            {token.gtVerified && <span className="badge">GT verified</span>}
            {token.isNsfw && <span className="badge warn">NSFW</span>}
          </div>
          {holders.length > 0 && (
            <div className="holder-concentration">
              <div className="conc-line">
                Top {holders.length} wallets hold <strong>{concentrated.toFixed(1)}%</strong> of supply
              </div>
              {dist && (
                <div className="dist-bar" aria-hidden="true">
                  {[['top10', dist.top10], ['11-20', dist['11_20']], ['21-40', dist['21_40']], ['rest', dist.rest]]
                    .filter(([, v]) => v != null)
                    .map(([label, v]) => (
                      <span className="dist-seg" key={label} style={{ width: v + '%' }} title={label + ' ' + v + '%'} />
                    ))}
                </div>
              )}
              <div className="holder-list">
                {holders.slice(0, 10).map((h) => {
                  const role = roles[h.address];
                  return (
                    <button
                      type="button"
                      className={'holder-row' + (role ? ' flagged' : '')}
                      key={h.address}
                      title={h.address}
                      onClick={() => onWallet(h.address)}
                    >
                      <span className="holder-rank">#{h.rank}</span>
                      <span className="holder-addr">{short(h.address)}</span>
                      {role && <span className="holder-flag">{role}</span>}
                      <span className="holder-pct">{h.percentage != null ? h.percentage.toFixed(1) + '%' : '—'}</span>
                      <span className="holder-val">{fmtUsd(h.valueUsd) || ''}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}
      {creatorPnl && (
        <div className="creator-pnl">
          <span className="stat-k">{roles[originator] || 'creator'} PnL</span>
          {creatorPnl.realizedPnlUsd != null && (
            <span className={'stat-v ' + pnlClass(creatorPnl.realizedPnlUsd)}>
              realized {fmtUsd(creatorPnl.realizedPnlUsd)}
            </span>
          )}
          {creatorPnl.unrealizedPnlUsd != null && (
            <span className={'stat-v ' + pnlClass(creatorPnl.unrealizedPnlUsd)}>
              unrealized {fmtUsd(creatorPnl.unrealizedPnlUsd)}
            </span>
          )}
        </div>
      )}
    </section>
  );
}

function FundingTrace({ result, rpcUrl, onWallet, onTrace }) {
  const [report, setReport] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [pnlMap, setPnlMap] = useState({});
  const request = useRef(null);
  const { mint, signature, creator } = result;
  useEffect(() => {
    setReport(null);
    setError('');
    setLoading(false);
    return () => request.current?.abort();
  }, [mint, signature, creator, rpcUrl]);
  // Funder + peer PnL, so the funding tree is money-aware too.
  useEffect(() => {
    if (!report) return;
    const addresses = [
      ...new Set([report.funding?.address, ...(report.peers || []).map((p) => p.address)].filter(Boolean)),
    ];
    if (!addresses.length) return;
    let alive = true;
    enrich([], addresses).then((r) => alive && setPnlMap(r.wallets || {})).catch(() => {});
    return () => {
      alive = false;
    };
  }, [report]);

  async function trace() {
    const controller = new AbortController();
    request.current = controller;
    setError('');
    setLoading(true);
    try {
      const data = await getFunding(mint, signature, rpcUrl, controller.signal);
      if (controller.signal.aborted) return;
      if (data?.creator !== creator) throw new Error('The receipt does not match this creator.');
      setReport(data);
    } catch (e) {
      if (!controller.signal.aborted) setError(e.message || 'Could not load funding history.');
    } finally {
      if (request.current === controller && !controller.signal.aborted) setLoading(false);
    }
  }

  const source = report?.funding;
  const peers = report?.peers || [];
  const limits = report?.limits || [];
  return (
    <section className="rug-funding" aria-label="Creator funding">
      <div className="fund-heading">
        <div>
          <h2>Creator funding</h2>
          <div className="rug-note" role="status">
            {loading ? 'Reading SOL transfers and checking launch signatures…'
              : !report ? 'Find who sent SOL before launch and check up to 8 other recipients for signed launches.'
              : !source ? 'No matching payment found.'
              : source.service ? 'Known service · recipient matching skipped'
              : (report.partial ? 'Sampled history · ' : '') +
                report.checked + ' of ' + report.total + ' other recipients checked · ' +
                peers.length + (peers.length === 1 ? ' creator found' : ' creators found')}
          </div>
        </div>
        {loading ? (
          <button type="button" onClick={() => { request.current?.abort(); setLoading(false); }}>
            Cancel
          </button>
        ) : (
          <button type="button" className="fund-trigger" onClick={trace}>
            {error ? 'Retry' : report ? 'Refresh' : 'Trace funding'}
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {source && (
        <>
          <div className="fund-root">
            <span>Earliest funder found · ≥ 0.001 SOL</span>
            <button type="button" title={source.address} onClick={() => onWallet(source.address)}>
              {source.service && source.service + ' · '}{short(source.address)} →
            </button>
            {pnlMap[source.address]?.totalPnlUsd != null && (
              <span className={'fund-pnl ' + pnlClass(pnlMap[source.address].totalPnlUsd)}>
                {fmtUsd(pnlMap[source.address].totalPnlUsd)}
              </span>
            )}
            {source.batchSize > 1 && <span>{source.batchSize} recipients in this payment</span>}
          </div>
          <ul className="fund-tree">
            {[{ ...source, address: creator, launch: result }, ...peers].map((payment, i) => {
              const { address, launch } = payment;
              const token = rugLabel(launch.symbol) || rugLabel(launch.name) || short(launch.mint);
              return (
                <li key={address}>
                  <div className="fund-recipient">
                    <span>{i === 0 ? 'This creator' : 'Other creator'}</span>
                    <button type="button" title={address} onClick={() => onWallet(address)}>
                      {short(address)} →
                    </button>
                    <code>{fundingAmount(payment.lamports)}</code>
                    {pnlMap[address]?.totalPnlUsd != null && (
                      <span className={'fund-pnl ' + pnlClass(pnlMap[address].totalPnlUsd)}>
                        {fmtUsd(pnlMap[address].totalPnlUsd)}
                      </span>
                    )}
                  </div>
                  <div className="fund-receipts">
                    <a href={'https://solscan.io/tx/' + payment.signature} target="_blank"
                      rel="noreferrer" title={payment.signature}>
                      Payment ↗ <time>{fundingTime(payment.blockTime)}</time>
                    </a>
                    <button type="button" onClick={() => onTrace(payment.signature)}>Trace transfer</button>
                  </div>
                  {i > 0 && (
                    <div className="fund-receipts">
                      <a href={'https://solscan.io/tx/' + launch.signature} target="_blank"
                        rel="noreferrer" title={launch.signature}>
                        Signed launch ↗ <time>{fundingTime(launch.createdAt)}</time>
                      </a>
                      <a href={'?mint=' + encodeURIComponent(launch.mint)} target="_blank"
                        rel="noreferrer" title={launch.mint}>
                        Inspect {token} ↗
                      </a>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {!source.service && (
            <p>Shared funding alone doesn’t establish shared ownership. Exchanges and payout services can fund unrelated wallets.</p>
          )}
        </>
      )}
      {report?.warnings?.map(note =>
        <p className="fund-warning" key={note}>{note}</p>)}
      {limits.length > 0 && (
        <details className="fund-limits">
          <summary>What was checked</summary>
          <ul>{limits.map(note => <li key={note}>{note}</li>)}</ul>
        </details>
      )}
    </section>
  );
}
