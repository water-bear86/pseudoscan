import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
  findLink,
  runJob,
  getNames,
  resolveName,
  getNeighborsOf,
  enrich,
} from './api.js';
import { short, canon, idOf, fmtUsd, pnlClass } from './util.js';

import { withLabels, lookupNames, flowIds, withName } from './flight/labels.js';
import { inspectHolders, marketTargets, percent } from './market.js';
import { reachableBranches } from './flight/graph.js';
import { replayPath, replayOptions } from './replay/model.js';

const ReplayView = lazy(() => import('./ReplayView.jsx'));
const FlightView = lazy(() => import('./FlightView.jsx'));
const isName = (s) => /\.(sol|sns)$/i.test(s.trim());
const loadingMessages = {
  wallet: 'Reading wallet transfers…',
  transaction: 'Reading transaction…',
  mint: 'Checking the token launch…',
  replay: 'Reading pool trades from CoinGecko…',
};

function pathCoverage(result) {
  const count = result.walletsExplored ?? result.explored ?? 0;
  return `${count} wallet${count === 1 ? '' : 's'} checked${result.partial ? ' · partial coverage' : ''}`;
}

function pathOutcome(result) {
  const reasons = {
    budget: 'Reached the 300-wallet limit.',
    timeout: 'Reached the 90-second limit.',
    exhausted: 'No more sampled routes to check.',
    stopped: 'Search stopped early.',
    depth: 'Reached the search depth limit.',
  };
  return `No link found in sampled transfers. ${reasons[result.reason] || ''} ${pathCoverage(result)}.`;
}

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
  const [trail, setTrail] = useState([]);
  const receipt = trail.at(-1);
  const trace = receipt?.trace;
  const previous = trail.at(-2);
  const [mintQuery, setMintQuery] = useState('');
  const [launchResult, setLaunchResult] = useState(null);
  const [funding, setFunding] = useState(null);
  const reportView = useRef(null);
  const reportScroll = useRef(0);
  useLayoutEffect(() => {
    if (mode === 'mint' && reportView.current) {
      reportView.current.scrollTop = reportScroll.current;
      reportScroll.current = 0;
    }
  }, [mode, launchResult]);
  const displayTrace = mode === 'explore' && !!trace;
  const [addr, setAddr] = useState('');
  const [addrA, setAddrA] = useState('');
  const inputValue = replayMode ? replayQuery : mode === 'mint' ? mintQuery : mode === 'path' ? addrA : addr;
  const target = searchTarget(inputValue, replayMode ? 'mint' : mode);
  const [addrB, setAddrB] = useState('');
  const [graph, setGraph] = useState(null);
  const [pathResult, setPathResult] = useState(null);
  const [pathScans, setPathScans] = useState([]);
  const openedPath = useMemo(() => pathScans.map((scan) => scan.address), [pathScans]);
  const [expandingPath, setExpandingPath] = useState(null);
  const pathRequest = useRef(null);
  const pathSearch = useRef(null);
  const [pathNotice, setPathNotice] = useState('');
  const [selectedId, setSelected] = useState(null);
  const selected = selectedId && graph?.nodes.find((n) => n.id === selectedId);
  const [task, setTask] = useState(null);
  const loading = !!task;
  const [progress, setProgress] = useState(null);
  const findingLink = task === 'path';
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
  // Scope camera and selection to a search, independent of branch or label updates.
  const [walletMemory, setWalletMemory] = useState({});
  const [pathMemory, setPathMemory] = useState({});
  const pathVersion = useRef(0);
  const search = useRef(null);
  const landingMotion = useRef({ seen: false, paused: false });
  const version = useRef(0);
  useEffect(() => {
    const focus = (e) => {
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey &&
          !e.target.isContentEditable && !e.target.closest?.('input, textarea, select')) {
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
  function stopPathSearch() {
    const request = pathSearch.current;
    if (!request) return;
    pathSearch.current = null;
    request.abort();
    setTask(null);
    setProgress(null);
  }
  useEffect(() => {
    window.addEventListener('pagehide', stopPathSearch);
    return () => {
      window.removeEventListener('pagehide', stopPathSearch);
      pathSearch.current?.abort();
      pathSearch.current = null;
    };
  }, []);
  // A view switch keeps the same search. Leaving it invalidates any outstanding crawl.
  useEffect(() => {
    setExpandingPath(null);
    return () => { pathRequest.current = null; };
  }, [mode, rpcParam, pathResult]);
  const effRpc = rpcParam || defaultRpc;
  const isPublic = !effRpc || effRpc.includes('api.mainnet-beta.solana.com');
  const updateRpc = (url) => {
    const v = (url || '').trim();
    stopPathSearch();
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

  // Use a stable query. Label updates must not trigger another market request.
  const [focusedWallet, setFocusedWallet] = useState(null);
  const [profitView, setProfitView] = useState(false);
  const marketKey = useMemo(() => {
    if (landing || displayTrace || (mode !== 'path' && mode !== 'explore')) return '';
    const input = mode === 'path' ? graph : null;
    const focus = !spatial && mode === 'path' ? selectedId : focusedWallet;
    return JSON.stringify(marketTargets(mode === 'path' ? null : flow, branches, input, focus,
      spatial && profitView ? 20 : 6));
  }, [landing, displayTrace, mode, graph, flow, branches, selectedId, focusedWallet, spatial, profitView, generation]);
  useEffect(() => {
    if (!marketKey) return;
    const { mints, wallets } = JSON.parse(marketKey);
    if (!mints.length && !wallets.length) return;
    const controller = new AbortController();
    setMarket(old => ({ ...old, pending: true }));
    enrich(mints, wallets, cgParam, { quotesOnly: true, signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setMarket(result);
    });
    return () => controller.abort();
  }, [marketKey, cgParam, generation]);
  function clearMarket() {
    setFocusedWallet(null);
    setProfitView(false);
    setMarket({ tokens: {}, wallets: {} });
  }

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
    setPathNotice('');
    setPathMemory({});
    setGraph(null);
    setSelected(null);
  }

  function home() {
    if (loading && !findingLink) return;
    stopPathSearch();
    ++version.current;
    clearPath();
    setMode('explore');
    setAddr('');
    setAddrA('');
    setAddrB('');
    setMintQuery('');
    setReplay(null);
    setReplayQuery('');
    replayMemory.current = {};
    setLaunchResult(null);
    setFunding(null);
    setTrail([]);
    setFlow(null);
    setWalletMemory({});
    setBranches([]);
    setProfiles({});
    setMarket({ tokens: {}, wallets: {} });
    setHistory([]);
    setError(null);
    setShowSettings(false);
    setCenter('');
    window.history.replaceState(null, '', '/');
  }

  function switchTab(next) {
    if (next !== mode) {
      stopPathSearch();
      setPathNotice('');
    }
    const path = next === 'mint' && launchResult ? '/token/' + launchResult.mint
      : next === 'replay' && replay ? replayPath(replay.mint, replayMemory.current)
      : next === 'explore' && trace ? '/?tx=' + trace.signature : '/';
    window.history.replaceState(null, '', path);
    setMode(next);
    setError(null);
  }

  // Receipt jumps stay local to this investigation. Keep the starting view
  // and at most eight receipts, without adding wallet data to browser storage.
  function receiptParents() {
    if (landing) return [];
    if (displayTrace) {
      return trail[0].trace ? trail.slice(-7) : [trail[0], ...trail.slice(1).slice(-7)];
    }
    const origin = { mode, addr: mode === 'explore' || trace ? center : addr };
    if (replayMode) return [{
      ...origin, label: 'Replay', replay, memory: { ...replayMemory.current },
    }];
    if (mode === 'mint') return [{
      ...origin, label: 'Token report', launchResult, funding, scroll: reportView.current?.scrollTop || 0,
    }];
    if (mode === 'path') return [{
      ...origin, label: 'Find a link', pathResult, pathScans, pathMemory, graph, addrA, addrB, selectedId,
    }];
    return [{ ...origin, label: 'Wallet graph' }];
  }

  function leaveReceipt() {
    if (loading) return;
    if (!previous) return home();
    let path = '/';
    setTrail(previous.trace ? trail.slice(0, -1) : []);
    setAddr(previous.trace?.signature || previous.addr);
    if (previous.trace) {
      path = '/?tx=' + previous.trace.signature;
    } else if (previous.mode === 'replay') {
      replayMemory.current = previous.memory;
      setReplay(previous.replay);
      setReplayQuery(previous.replay.mint);
      path = replayPath(previous.replay.mint, previous.memory);
    } else if (previous.mode === 'mint') {
      setLaunchResult(previous.launchResult);
      setMintQuery(previous.launchResult.mint);
      setFunding(previous.funding);
      reportScroll.current = previous.scroll;
      path = '/token/' + previous.launchResult.mint;
    } else if (previous.mode === 'path') {
      clearPath();
      setPathResult(previous.pathResult);
      setPathMemory(previous.pathMemory);
      setPathScans(previous.pathScans);
      setGraph(previous.graph);
      setAddrA(previous.addrA);
      setAddrB(previous.addrB);
      setSelected(previous.selectedId);
    }
    window.history.replaceState(null, '', path);
    setMode(previous.mode);
    setError(null);
  }

  const loadFlow = async (address) => {
    const id = ++version.current;
    setTask('wallet');
    setError(null);
    try {
      const n = await getNeighborsOf(address, rpcParam);
      if (id !== version.current) return null;
      const labeled = withLabels(n);
      window.history.replaceState(null, '', '/');
      setTrail([]);
      setMode('explore');
      setAddr(address);
      clearMarket();
      setGeneration(id);
      setWalletMemory({});
      setCenter(address);
      setBranches([]);
      setFlow(labeled);
      // Render local labels immediately, then add optional primary domains.
      lookupNames(flowIds(n), getNames, () => id === version.current).then((names) => {
        if (id === version.current) setFlow(withLabels(labeled, names));
      });

      return { address, name: labeled.centerName || null };
    } catch (e) {
      if (id === version.current) setError(e.message);
      return null;
    } finally {
      if (id === version.current) setTask(null);
    }
  };

  const recenter = async (address) => {
    if (loading) return;
    setPending({ address });
    const item = await loadFlow(address);
    setPending(null);
    if (!item) return;
    setHistory((h) => {
      const last = h[h.length - 1];
      if (last && last.address === address) return h;
      return [...h, item];
    });
  };

  const jumpTo = async (idx) => {
    const target = history[idx];
    if (!target || loading) return;
    setPending({ address: target.address });
    if (await loadFlow(target.address)) setHistory((h) => h.slice(0, idx + 1));
    setPending(null);
  };

  const lookup = async (kind, id, proof) => {
    if (loading) return;
    if (!id) return setError('Enter a Solana token mint.');
    const seq = ++version.current;
    const launch = kind === 'mint';
    setError(null);
    setTask(kind);
    try {
      const response = launch ? await getLaunch(id, rpcParam, proof) : await getTrace(id, rpcParam);
      if (version.current !== seq) return;
      const route = launch ? '/token/' : '/?tx=';
      window.history.replaceState(null, '', route + encodeURIComponent(id));
      if (launch) {
        setMode('mint');
        setMintQuery(id);
        setLaunchResult(response);
        setFunding(null);
      } else {
        setMode('explore');
        setAddr(id);
        if (displayTrace && id === trace.signature) {
          setTrail([...trail.slice(0, -1), { ...receipt, trace: response }]);
        } else {
          setTrail([...receiptParents(), {
            label: 'Previous transaction', trace: response, mode: 'explore', memory: { current: {} },
          }]);
        }
      }
    } catch (e) {
      if (version.current === seq) setError(e.message);
    } finally {
      if (version.current === seq) setTask(null);
    }
  };
  async function loadReplay(mint, params) {
    if (loading) return;
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint || '')) {
      setError('Paste a Solana token mint or Pump.fun coin link.');
      return;
    }
    const controller = new AbortController();
    replayRequest.current?.abort();
    replayRequest.current = controller;
    setError(null);
    setTask('replay');
    try {
      const data = await getReplay(mint, 1, controller.signal);
      if (controller.signal.aborted) return;
      replayMemory.current = { ...replayOptions(params, data.trades), camera: {} };
      if (!params) window.history.replaceState(null, '', '/?replay=' + encodeURIComponent(mint));
      setMode('replay');
      setReplayQuery(mint);
      setReplayVersion(v => v + 1);
      setReplay(data);
    } catch (e) {
      if (!controller.signal.aborted) setError(e.message);
    } finally {
      if (replayRequest.current === controller) {
        replayRequest.current = null;
        setTask(null);
      }
    }
  }

  const traceId = (id) => lookup('transaction', id);
  const openMint = (id) => lookup('mint', id);
  const openWallet = async (id) => {
    if (loading) return;
    const item = await loadFlow(id);
    if (item) setHistory([item]);
  };
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const tx = params.get('tx');
    const mint = params.get('mint') || location.pathname.match(/^\/token\/([1-9A-HJ-NP-Za-km-z]{32,44})\/?$/)?.[1];
    if (params.has('replay')) {
      setMode('replay');
      setReplayQuery(params.get('replay'));
      loadReplay(params.get('replay'), params);
    } else if (tx) {
      setAddr(tx);
      traceId(tx);
    } else if (mint) {
      setMode('mint');
      setMintQuery(mint);
      openMint(mint);
    }
  }, []);

  async function searchPath(a, b) {
    if (pathSearch.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    pathSearch.current = controller;
    pathRequest.current = null;
    setExpandingPath(null);
    setPathNotice('');
    setProgress(null);
    setTask('path');
    try {
      const [from, to] = await Promise.all([a, b].map(async input => {
        if (!isName(input)) return input;
        const address = await resolveName(input, signal);
        if (!address) throw new Error(`Could not resolve "${input}"`);
        return address;
      }));
      if (signal.aborted) return;
      if (from === to) return setPathNotice('Both entries point to the same wallet.');
      const result = await findLink(from, to, rpcParam, setProgress, signal);
      if (signal.aborted) return;
      if (!result.found) return setPathNotice(pathOutcome(result));
      const next = buildPathGraph(result);
      clearPath();
      clearMarket();
      setPathResult(result);
      setGraph(next);
      resolveGraphNames(next);
    } catch (e) {
      if (!signal.aborted) setError(e.message);
    } finally {
      if (pathSearch.current === controller) {
        pathSearch.current = null;
        setTask(null);
        setProgress(null);
      }
    }
  }

  const run = async () => {
    if (replayMode) return loadReplay(target?.kind === 'mint' ? target.id : null);
    const a = target?.id;
    let b;
    if (mode === 'path') {
      const destination = searchTarget(addrB);
      if (target?.kind !== 'wallet' || destination?.kind !== 'wallet')
        return setError('Use wallet addresses, .sol names or mainnet wallet links.');
      b = destination.id;
      if (!a || !b) return setError('Enter both wallet addresses.');
    } else {
      if (!target) return setError('Use a mainnet Solscan, Solana Explorer or Pump.fun link.');
      if (mode === 'mint' && target.kind !== 'mint')
        return setError('Paste the token mint first. You can verify a transaction in the report.');
      if (target.kind !== 'wallet') return lookup(target.kind, target.id);
      if (!a) return setError('Enter a Solana wallet address, .sol name or transaction ID.');
    }
    if (
      [a, ...(mode === 'path' ? [b] : [])].some(
        (key) => !isName(key) && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(key),
      )
    )
      return setError('Check the Solana address, transaction ID or .sol name.');

    setError(null);
    if (mode === 'path') return searchPath(a, b);
    try {
      let r = a;
      if (isName(a)) {
        setTask('wallet');
        r = await resolveName(a);
        if (!r) throw new Error(`Could not resolve "${a}"`);
      }
      await openWallet(r);
    } catch (e) {
      setError(e.message);
    } finally {
      setTask(null);
    }
  };

  const resolveGraphNames = async (g, id = pathVersion.current) => {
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
      resolveGraphNames({ nodes: add.nodes.filter((n) => !known.has(n.id)) });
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
    if (loading) return;
    setPathNotice('');
    setAddrB(id);
    switchTab('path');
  };

  const root = graph?.root || addrA;
  const display3d = spatial && (mode === 'explore' || (mode === 'path' && !!pathResult?.found));
  const flatFlow = useMemo(
    () => (!display3d && flow ? withLabels(flow, profiles) : flow),
    [display3d, flow, profiles],
  );
  const fallback = () => {
    setSpatial(false);
    setError('3D needs WebGL 2. Showing the 2D view.');
  };
  const status = loading && (
    <div className={landing ? 'search-loading' : 'overlay search-pending'} role={findingLink ? undefined : 'status'}>
      {!landing && <div className="spinner" />}
      {findingLink ? (
        <div className="path-progress">
          <span role="status">
            {progress?.depth ? `Searching layer ${progress.depth}` : 'Checking both wallets…'}
            {' · 90s limit'}
            {progress?.partial && ' · partial coverage'}
          </span>
          <span>
            {progress?.walletsExplored ?? progress?.explored ?? 0}/300 wallets checked
            {progress?.nodes != null && ` · ${progress.nodes.toLocaleString()} addresses seen`}
          </span>
        </div>
      ) : <span>{loadingMessages[task]}</span>}
      {task === 'replay' && (
        <button type="button" onClick={() => replayRequest.current?.abort()}>Cancel</button>
      )}
    </div>
  );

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
          disabled={loading && !findingLink}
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
                  ? 'Filter buyers by trade size and replay Solana swaps in 3D.'
                  : mode === 'mint'
                    ? 'Check the launch signer against today’s top holders and trace the funding.'
                    : mode === 'path'
                      ? 'Search sampled Solana transfers for a link between two wallets.'
                      : 'Trace Solana transfers and discover the wallets behind them.'}
              </p>
            </div>
          )}
          <nav className="ps-tabs" aria-label="Search type">
            {[
              ['explore', 'Explore'],
              ['path', 'Find a link'],
              ['mint', 'FindMyRugger'],
              ['replay', 'Replay'],
            ].map(([id, label]) => (
              <button
                key={id}
                aria-pressed={mode === id}
                disabled={loading && !findingLink}
                onClick={() => switchTab(id)}
              >
                {label}
              </button>
            ))}
          </nav>
          <form
            className="ps-search"
            onChange={() => { setError(null); setPathNotice(''); }}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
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
                readOnly={loading}
                onChange={(e) => {
                  const change = replayMode ? setReplayQuery : mode === 'mint' ? setMintQuery
                    : mode === 'path' ? setAddrA : setAddr;
                  change(e.target.value);
                }}
                placeholder={
                  mode === 'mint'
                    ? 'Token mint, Pump.fun or Solscan link'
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
                readOnly={loading}
                onChange={(e) => setAddrB(e.target.value)}
                placeholder="To wallet"
                spellCheck="false"
              />
            )}
            {findingLink ? (
              <button className="ps-scan ps-stop" type="button"
                onClick={e => { e.preventDefault(); stopPathSearch(); }}>Stop</button>
            ) : (
              <button className="ps-scan" type="submit" disabled={loading}>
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
            )}
          </form>
          {landing && status}
          {landing && pathNotice && (
            <div role="status" className="path-notice">{pathNotice}</div>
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

          {mode === 'path' && pathResult?.found && (
            <div className="path-banner">
              {pathNotice && <div role="status" className="path-notice">{pathNotice} Showing the previous link.</div>}
              <div className="path-summary" role="status">
                <span className="path-hops">{pathResult.hops} hop{pathResult.hops === 1 ? '' : 's'}</span>
                {spatial && <span className="mono">{short(pathResult.path[0])} ↔ {short(pathResult.path.at(-1))}</span>}
                <span>{pathCoverage(pathResult)}</span>
                <span>Sampled transfers don’t prove shared ownership.</span>
              </div>
              {!spatial && (
                <div className="path-chain">
                  {pathResult.path.map((p, i) => (
                    <span key={i} className="path-step">
                      <span className="mono">{short(p)}</span>
                      {i < pathResult.path.length - 1 && <span className="path-arrow">↔</span>}
                    </span>
                  ))}
                  {openedPath.length > 0 && (
                    <button className="btn ghost" disabled={!!expandingPath || loading}
                      onClick={() => collapsePath(null)}>Collapse all</button>
                  )}
                </div>
              )}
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
                  blocked={loading}
                  onData={setReplay}
                  onTrace={traceId}
                  onWallet={openWallet}
                />
              </Suspense>
            ) : mode === 'mint' ? (
              <section className="rug-view" aria-label="Token creator lookup" ref={reportView}>
                <RugReport
                  key={launchResult.mint + ':' + (launchResult.signature || '')}
                  result={launchResult}
                  funding={funding?.result === launchResult && funding.rpcUrl === rpcParam ? funding.report : null}
                  onFunding={(report) => setFunding({ report, result: launchResult, rpcUrl: rpcParam })}
                  onReplay={loadReplay}
                  cgKey={cgParam}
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
                  onExit={leaveReceipt}
                  exitLabel={previous?.label}
                  traceMemory={receipt.memory}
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
                  market={market}
                  graphMemory={mode === 'path' ? pathMemory : walletMemory}
                  onFocusWallet={setFocusedWallet}
                  onProfitView={setProfitView}
                  onWallet={openWallet}
                  onMint={openMint}
                  cgKey={cgParam}
                  key={mode === 'explore' ? center + ':' + generation : 'link:' + pathVersion.current}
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
                  loading={loading || (mode === 'path' && !!expandingPath)}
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
                onFocusWallet={setFocusedWallet}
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
            {!pending && status}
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
              <GeckoCredit />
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
              onCrawlHere={openWallet}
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

function GeckoCredit() {
  return <a className="gecko-credit" href="https://www.coingecko.com/en/api" target="_blank"
    rel="noreferrer">Data by CoinGecko API ↗</a>;
}

function RugReport({ result, funding, onFunding, onVerify, onWallet, onTrace, onReplay, rpcUrl, cgKey }) {
  const { mint, creator, signature, platformCreator, indexedDev, mintEvidence, platform } = result;
  const verified = result.signed === true && !!creator && !!signature;
  const accounts = mintEvidence?.accounts || [];
  const source = platform || mintEvidence?.tokenProgram;
  const [proof, setProof] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  const [shareStatus, setShareStatus] = useState('');
  const reportUrl = location.origin + '/token/' + encodeURIComponent(mint);
  const [holderMap, setHolderMap] = useState(null);
  const holderMemory = useRef({});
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
      await navigator.clipboard.writeText(reportUrl);
      setShareStatus('Link copied');
    } catch {
      setShareStatus('Copy link');
      return;
    }
    setTimeout(() => setShareStatus(''), 2000);
  }

  const launches = (profile?.launches || []).filter(
    (launch) =>
      launch.creator === creator &&
      launch.mint !== mint &&
      /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(launch.mint),
  );
  const historyKey = launches.filter(l => l.signed && l.signature).slice(0, 4).map(l => l.mint).join(',');
  const [past, setPast] = useState({});
  useEffect(() => {
    if (!historyKey) return;
    const controller = new AbortController();
    enrich(historyKey.split(','), [], cgKey, { quotesOnly: true, signal: controller.signal })
      .then(r => { if (!controller.signal.aborted) setPast(r.tokens); });
    return () => controller.abort();
  }, [historyKey, cgKey]);
  const warnings = Array.isArray(result.warnings)
    ? result.warnings.filter((s) => typeof s === 'string')
    : [];
  return <>
    {holderMap && <Suspense fallback={<div role="status">Opening 3D map…</div>}>
      <FlightView holders={{ mint, token: holderMap, signer: verified ? creator : null }} graphMemory={holderMemory.current}
        onClose={() => setHolderMap(null)} onWallet={onWallet} />
    </Suspense>}
    <article className="rug-report" hidden={!!holderMap}>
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
        <button type="button" className="rug-share" onClick={shareBlink} title="Copy live report link for browsers and Blink clients">
          {shareStatus || 'Share'}
        </button>
      </header>
      {shareStatus === 'Copy link' && <input readOnly aria-label="Live report link" value={reportUrl}
        onFocus={e => e.target.select()} className="report-link" />}
      <RugMarket mint={mint} roles={rugRoles} originator={verified ? creator : null}
        onWallet={onWallet} onMap={setHolderMap} onReplay={onReplay} cgKey={cgKey} />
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
              <button type="button" className="rug-action" onClick={() => onWallet(creator)}>
                Explore wallet
              </button>
              <button type="button" onClick={() => onTrace(signature)}>
                Trace launch
              </button>
              <button type="button" onClick={copyAddress}>Copy for blocklist</button>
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

      {verified && <FundingTrace cgKey={cgKey} result={result} rpcUrl={rpcUrl} onWallet={onWallet}
        onTrace={onTrace} report={funding} onReport={onFunding} />}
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
          {Object.keys(past).length > 0 && <div className="past-markets">
            <strong>Earlier signed launches · current market data</strong>
            {launches.filter(l => l.signed && past[l.mint]).map(l => {
              const t = past[l.mint];
              return <a key={l.mint} href={'/token/' + l.mint}>
                <span>{rugLabel(l.symbol) || short(l.mint)} ↗</span>
                <span>Cap {fmtUsd(t.marketCapUsd) || '—'}</span>
                <span>Reserves {fmtUsd(t.reserveUsd) || '—'}</span>
              </a>;
            })}
            <GeckoCredit />
          </div>}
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
  </>;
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

// Report exact address matches separately from platform attribution and control.
function RugMarket({ mint, roles, originator, onWallet, onMap, onReplay, cgKey }) {
  const [data, setData] = useState(null);
  const [refresh, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    enrich([mint], originator ? [originator] : [], cgKey, { signal: controller.signal })
      .then(r => { if (!controller.signal.aborted) setData(r); });
    return () => controller.abort();
  }, [mint, originator, cgKey, refresh]);

  const token = data?.tokens?.[mint];
  const pnl = data?.wallets?.[originator];
  const { rows, match, total, services } = inspectHolders(token, originator);
  const primary = rows[0];
  const positive = match?.percentage != null;
  const first = primary?.infrastructure;
  const observed = token?.fetchedAt ? new Date(token.fetchedAt).toISOString().slice(0,16).replace('T',' ') : null;
  const largest = primary && (primary.rank === 1 ? 'Largest holder' : 'Holder #' + primary.rank);
  const name = h => h.infrastructure?.name || (h.address === originator ? 'Signed creator' :
    roles[h.address] === 'creator' ? 'Unsigned creator' : roles[h.address]);
  return (
    <section className="rug-market" aria-label="Market context">
      <div className="report-byline"><span>Supply check</span>
        <GeckoCredit />
      </div>
      {!data ? <p role="status">Checking current holders…</p> : rows.length ? (
        <>
          <div className="report-lead">
            <strong>{percent(primary.percentage)}</strong>
            <div>
              <h2>{name(primary) || largest}</h2>
              <button type="button" className="report-address" title={primary.address}
                onClick={() => onWallet(primary.address)}>#{primary.rank} · {short(primary.address)} ↗</button>
              {first && <a className="proof-source" href={first.url} rel="noreferrer" target="_blank">Source ↗</a>}
            </div>
          </div>
          <div className="supply-strip" aria-hidden="true">
            {rows.map(h => h.percentage != null && <span key={h.address}
              className={h.infrastructure ? 'service' : h.address === originator ? 'signer' : ''}
              style={{width:h.percentage + '%'}} />)}
          </div>
          <p className="report-finding">
            {match ? <>The signed creator ranks #{match.rank}{positive && <> with <b>{percent(match.percentage)}</b> of supply</>}.</>
              : originator ? <>The signed creator is <b>absent</b> from the {rows.length} addresses checked.</>
                : 'No verified launch signer to compare yet.'}
            {' '}{total != null ? <>Together these addresses hold <b>{percent(total)}</b> of supply.</> :
              'The reported percentages are missing or inconsistent, so a total is unavailable.'}
          </p>
          {services.length > 0 && <p className="report-caveat">
            {services.some(h => h.infrastructure.brand === 'raydium')
              ? 'Raydium’s pool authority does not identify liquidity owners or show whether liquidity is locked.'
              : 'A service address can hold funds for many users.'}
          </p>}
          <details className="holder-concentration">
            <summary>Inspect {rows.length} holder addresses</summary>
            <div className="holder-list">
              {rows.map(h => <button type="button" className="holder-row" key={h.address} title={h.address}
                onClick={() => onWallet(h.address)}>
                <span className="holder-rank">#{h.rank}</span>
                <span className="holder-addr">{short(h.address)}</span>
                {name(h) && <span className="holder-flag">{name(h)}</span>}
                <span className="holder-pct">{percent(h.percentage)}</span>
                <span className="holder-val">{fmtUsd(h.valueUsd) || ''}</span>
              </button>)}
            </div>
            <p className="report-caveat">Only exact address matches count. Smaller positions and control through other accounts remain unknown.</p>
          </details>
        </>
      ) : <p role="status">{data.unavailable ? 'Holder data is temporarily unavailable.' :
          'CoinGecko returned no ranked holders for this mint.'}</p>}
      {token && <div className="report-prices">
        {token.priceUsd != null && <span>Price {fmtUsd(token.priceUsd)}</span>}
        {token.marketCapUsd != null && <span>Cap {fmtUsd(token.marketCapUsd)}</span>}
        {token.holdersCount != null && <span>{token.holdersCount.toLocaleString()} holders</span>}
        {token.gtVerified && <span>GT verified</span>}
        {token.isNsfw && <span>NSFW flag</span>}
        {observed && <time>Fetched {observed} UTC</time>}
      </div>}
      {data?.unavailable && <div className="report-caveat">Some market data is unavailable. <button type="button"
        onClick={() => retry(n => n + 1)}>Retry</button></div>}
      <div className="report-actions">
        {rows.length > 0 && <button type="button" className="rug-action" onClick={() => onMap(token)}>3D holders</button>}
        <button type="button" onClick={() => onReplay(mint)}>Replay in 3D</button>
      </div>
      {pnl && (pnl.realizedPnlUsd != null || pnl.unrealizedPnlUsd != null) && (
        <div className="report-pnl">
          <span>Creator wallet · Solana PnL across tokens</span>
          {pnl.realizedPnlUsd != null && <span className={'stat-v ' + pnlClass(pnl.realizedPnlUsd)}>Realized {fmtUsd(pnl.realizedPnlUsd)}</span>}
          {pnl.unrealizedPnlUsd != null && <span className={'stat-v ' + pnlClass(pnl.unrealizedPnlUsd)}>Unrealized {fmtUsd(pnl.unrealizedPnlUsd)}</span>}
        </div>
      )}
    </section>
  );
}

function FundingTrace({ result, cgKey, rpcUrl, onWallet, onTrace, report, onReport }) {
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [pnlMap, setPnlMap] = useState({});
  const request = useRef(null);
  const { mint, signature, creator } = result;
  useEffect(() => {
    setPnlMap({});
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
    enrich([], addresses, cgKey).then((r) => alive && setPnlMap(r.wallets || {})).catch(() => {});
    return () => {
      alive = false;
    };
  }, [report, cgKey]);

  async function trace() {
    const controller = new AbortController();
    request.current = controller;
    setError('');
    setLoading(true);
    try {
      const data = await getFunding(mint, signature, rpcUrl, controller.signal);
      if (controller.signal.aborted) return;
      if (data?.creator !== creator) throw new Error('The receipt does not match this creator.');
      onReport(data);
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
                Solana wallet PnL {fmtUsd(pnlMap[source.address].totalPnlUsd)}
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
                        Solana wallet PnL {fmtUsd(pnlMap[address].totalPnlUsd)}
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
                      <a href={'/token/' + encodeURIComponent(launch.mint)} target="_blank"
                        rel="noreferrer" title={launch.mint}>
                        Inspect {token} ↗
                      </a>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {Object.keys(pnlMap).length > 0 && <GeckoCredit />}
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
