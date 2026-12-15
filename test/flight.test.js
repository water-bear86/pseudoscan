import test from 'node:test';
import assert from 'node:assert/strict';
import { collapseFlow, combine, makeGraph, reachableBranches, tourRoute, developerTransfers } from '../src/flight/graph.js';

test('collapse detaches cycles, keeps named seed neighbors and can reopen without duplicate edges', () => {
  const scan = (address, ...ids) => ({
    address, inflows: [], outflows: ids.map(id => ({ address: id, outCount: 1, name: id + '.sol' })),
  });
  const root = scan('r', 'a', 'b');
  const rows = [scan('a', 'c'), scan('b', 'e'), scan('c', 'd'), scan('d', 'c')];
  const kept = collapseFlow(root, rows, 'a');
  assert.deepEqual(kept, [rows[1]]);
  const merge = branches => combine([root, ...branches].map(flow => makeGraph({ center: flow.address, flow })));
  const folded = merge(kept);
  assert.deepEqual(folded.nodes.map(n => n.id), ['r', 'a', 'b', 'e']);
  assert.equal(folded.nodes.find(n => n.id === 'a').degree, 1);
  const reopened = merge([...kept, rows[0]]);
  assert.deepEqual(reopened.nodes.map(n => n.id), ['r', 'a', 'b', 'e', 'c']);
  assert.equal(reopened.links.length, 4);
});

test('a shared inflow branch survives collapse even if its second parent was opened later', () => {
  const scan = (address, ...ids) => ({
    address, outflows: [], inflows: ids.map(id => ({ address: id, inCount: 1 })),
  });
  const root = scan('r', 'a', 'b');
  const branches = [scan('a', 'c'), scan('c', 'd'), scan('b', 'c')];
  const kept = collapseFlow(root, branches, 'a');
  assert.deepEqual(kept, [branches[2], branches[1]]);
  const model = combine([root, ...kept].map(flow => makeGraph({ center: flow.address, flow })));
  assert.equal(model.nodes.find(n => n.id === 'c').parent, 'b');
  assert.equal(model.nodes.find(n => n.id === 'd').layer, -3);
  assert.equal(model.links.some(l => l.source === 'c' && l.target === 'a'), false);
  assert.equal(collapseFlow(root, kept, 'b').length, 0);
});

test('a link search retains every original path stop when folding attached scans', () => {
  const rows = [
    { address: 'a', ids: ['b', 'orphan'] }, { address: 'orphan', ids: ['a'] },
    { address: 'b', ids: ['c'] }, { address: 'c', ids: ['b', 'a'] },
  ];
  const kept = reachableBranches(['a', 'b', 'c'], rows, 'a', row => row.ids);
  assert.deepEqual(kept, rows.slice(2));
});

test('two-way neighbors retain both directions and repeated transfers without double listing', () => {
  const tx = { sig: 'same', blockTime: 42, amount: 42, kind: 'sol', mint: null, dir: 'in' };
  const counterparty = {
    address: 'a',
    name: 'alex.sol',
    inCount: 3,
    outCount: 1,
    txs: [tx, { ...tx }, { ...tx, blockTime: null }, { ...tx, dir: 'out', blockTime: 20 }],
  };
  const flow = {
    centerName: 'center.sol',
    inflows: [counterparty, counterparty],
    outflows: [structuredClone(counterparty)],
  };
  const model = makeGraph({ center: 'c', flow });
  assert.deepEqual(
    model.nodes.map((n) => [n.id, n.name, n.degree]),
    [
      ['c', 'center.sol', 1],
      ['a', 'alex.sol', 1],
    ],
  );
  assert.deepEqual(model.links, [
    { source: 'a', target: 'c', count: 3, dir: 'in' },
    { source: 'c', target: 'a', count: 1, dir: 'out' },
  ]);
  assert.deepEqual(
    model.events.map((e) => [e.source, e.target, e.blockTime, e.sig]),
    [
      ['c', 'a', 20, 'same'],
      ['a', 'c', 42, 'same'],
      ['a', 'c', 42, 'same'],
    ],
  );
  assert.deepEqual(tourRoute(model), ['a', 'c']);
});

test('link searches remain undirected, independent of force simulation objects', () => {
  const b = { id: 'b', x: 123, degree: 99 };
  const graph = {
    root: 'a',
    mode: 'path',
    nodes: [b, { id: 'a' }, { id: 'c', kind: 'pda', label: 'Pool' }],
    links: [
      { source: b, target: 'a', count: 1 },
      { source: b, target: 'c', count: 7 },
      { source: 'c', target: 'b', count: 7 },
      { source: 'x', target: 'b', count: 7 },
    ],
  };
  const path = ['a', 'b'];
  const model = makeGraph({ graph, path });
  assert.equal(model.nodes[0].id, 'a');
  assert.deepEqual(model.nodes[1], {
    id: 'b',
    name: null,
    source: null,
    brand: null,
    label: null,
    kind: 'wallet',
    degree: 2,
    layer: 1,
    parent: 'a',
    side: 'link',
  });
  assert.equal(model.nodes[2].label, 'Pool');
  assert.deepEqual(model.links, [
    { source: 'b', target: 'a', count: null, dir: 'link' },
    { source: 'b', target: 'c', count: 7, dir: 'link' },
  ]);
  assert.deepEqual(model.events, []);
  assert.deepEqual(tourRoute(model), path);
  assert.equal(b.degree, 99);
});

test('guided tour starts on incoming, prefers active stops and follows existing edges', () => {
  const flow = {
    inflows: [
      { address: 'a', inCount: 1 },
      { address: 'b', inCount: 3 },
    ],
    outflows: Array.from({ length: 8 }, (_, i) => ({ address: String(i), outCount: i + 10 })),
  };
  const model = makeGraph({ center: 'c', flow });
  assert.deepEqual(tourRoute(model), ['b', 'c', '7', 'c', '6', 'c', '5', 'c', '4']);
  assert.equal(model.nodes[0].degree, 10);
  assert.deepEqual(
    tourRoute(makeGraph({ center: 'c', flow: { outflows: flow.outflows.slice(0, 1) } })),
    ['c', '0'],
  );
});

test('empty scans, isolated wallets and broken routes never create phantom hops', () => {
  assert.deepEqual(makeGraph(), { root: '', nodes: [], links: [], events: [], path: [] });
  assert.deepEqual(tourRoute(makeGraph({ center: 'a' })), []);
  assert.deepEqual(makeGraph({ graph: {}, center: 'old' }), makeGraph());
  const disconnected = makeGraph({ graph: { nodes: ['a', 'b'] }, path: ['a', 'b'] });
  assert.deepEqual(disconnected.path, []);
  assert.deepEqual(tourRoute(disconnected), []);
});

const scan = (center, incoming = [], outgoing = []) =>
  makeGraph({
    center,
    flow: {
      inflows: incoming.map((address) => ({ address, inCount: 1 })),
      outflows: outgoing.map((address) => ({ address, outCount: 1 })),
    },
  });

test('sibling expansions at the same depth keep every branch and the original center', () => {
  const seed = scan('home', ['a', 'b'], ['x', 'y']);
  const left = scan('a', ['a1', 'shared'], ['home', 'peer']);
  const sibling = scan('b', ['b1'], ['shared', 'home']);
  const right = scan('x', ['home', 'shared'], ['x1']);
  const model = combine([seed, left, sibling, right]);
  assert.equal(model.root, 'home');
  assert.deepEqual(
    model.nodes.map((n) => [n.id, n.layer, n.parent, n.side, n.degree]),
    [
      ['home', 0, null, 'root', 4],
      ['a', -1, 'home', 'in', 4],
      ['b', -1, 'home', 'in', 3],
      ['x', 1, 'home', 'out', 3],
      ['y', 1, 'home', 'out', 1],
      ['a1', -2, 'a', 'in', 1],
      ['shared', -2, 'a', 'in', 3],
      ['peer', 0, 'a', 'out', 1],
      ['b1', -2, 'b', 'in', 1],
      ['x1', 2, 'x', 'out', 1],
    ],
  );
  assert.equal(model.links.length, 11);
  assert.deepEqual(combine([seed, left, sibling, right, left]), model);
  assert.deepEqual(combine([]), makeGraph());
});

test('overlap retains first direction, largest count and largest sample multiplicity', () => {
  const tx = { sig: 's', dir: 'out', blockTime: 100, kind: 'token', amount: 2, mint: 'a' };
  const a = makeGraph({
    center: 'a',
    flow: { outflows: [{ address: 'b', outCount: 4, txs: [tx, tx, { ...tx, mint: 'b' }] }] },
  });
  const received = { ...tx, dir: 'in' };
  const b = makeGraph({
    center: 'b',
    flow: {
      inflows: [
        {
          address: 'a',
          inCount: 8,
          txs: [received, received, received, { ...received, mint: 'b' }, { ...received, amount: 7 }],
        },
      ],
      outflows: [{ address: 'a', outCount: 2, txs: [tx, { ...tx, sig: 'older', blockTime: 80 }] }],
    },
  });
  const combined = combine([a, b, a]);
  assert.deepEqual(combined.links, [
    { source: 'a', target: 'b', count: 8, dir: 'out' },
    { source: 'b', target: 'a', count: 2, dir: 'out' },
  ]);
  assert.deepEqual(
    combined.nodes.map((n) => n.degree),
    [1, 1],
  );
  assert.equal(combined.events[0].blockTime, 80);
  assert.equal(combined.events.length, 7);
  assert.deepEqual(
    combined.events.filter((e) => e.source === 'a').map((e) => e.amount),
    [2, 2, 2, 2, 7],
  );
  assert.equal(a.links[0].count, 4);
  assert.deepEqual(combine([b, a]).events.length, combined.events.length);
});

test('path layers honor the route and place secondary branches without implying flow', () => {
  const graph = {
    root: 'a',
    nodes: ['a', 'b', 'c', 'd', 'e', 'f'],
    links: [
      { source: 'e', target: 'd' },
      { source: 'c', target: 'b' },
      { source: 'd', target: 'b' },
      { source: 'a', target: 'b' },
    ],
  };
  const model = makeGraph({ graph, path: ['a', 'b', 'c'] });
  assert.deepEqual(
    model.nodes.map((n) => [n.id, n.layer, n.parent, n.side]),
    [
      ['a', 0, null, 'link'],
      ['b', 1, 'a', 'link'],
      ['c', 2, 'b', 'link'],
      ['d', 2, 'b', 'link'],
      ['e', 3, 'd', 'link'],
      ['f', 0, null, 'link'],
    ],
  );
});

import { graphPointers, layout, routeIds } from '../src/flight/scene.js';
import { createCameraRig, STEP, tourPoint, tourStop, visiblePlane } from '../src/flight/camera.js';
import { CubicBezierCurve3, PerspectiveCamera, LineCurve3, Vector3 } from 'three';

function pointerHarness() {
  const actions = [];
  const record = name => (...values) => actions.push([name, ...values]);
  const state = { orbit: false, dragging: false };
  const handlers = graphPointers({
    state, hit: e => e.targetId ? { id: e.targetId } : null, hovered: () => {},
    manual: record('manual'), select: record('select'), pan: record('pan'),
    orbit: record('orbit'), zoom: record('zoom'),
  });
  function send(type, clientX, props = {}) {
    handlers[type]({
      type, pointerId: 1, pointerType: 'mouse', clientX, clientY: 0, button: 0,
      currentTarget: { setPointerCapture() {} }, targetId: 'wallet', ...props,
    });
  }
  return { actions, state, send };
}

test('a primary tap inspects its original wallet, a background tap clears, and drags only navigate', () => {
  const { actions, send } = pointerHarness();
  send('pointerdown', 10);
  send('pointerup', 11);
  send('pointerdown', 10, { button: 2 });
  send('pointerup', 10, { button: 2 });
  send('pointerdown', 10);
  send('pointerup', 12, { targetId: 'other' });
  send('pointerdown', 10);
  send('pointermove', 80);
  send('pointerup', 80);
  send('pointerdown', 10, { targetId: null });
  send('pointerup', 10, { targetId: null });
  assert.deepEqual(actions, [['select', 'wallet'], ['manual'], ['pan', 70, 0], ['select', null]]);
});

test('a pinch continues from the surviving finger and never triggers a tap on release', () => {
  const { actions, state, send } = pointerHarness();
  const first = { pointerType: 'touch' };
  const second = { pointerType: 'touch', pointerId: 2 };
  send('pointerdown', 10, first);
  send('pointerdown', 30, second);
  send('pointermove', 50, second);
  send('pointerup', 10, first);
  send('lostpointercapture', 10, first);
  send('pointermove', 53, second);
  send('pointerup', 53, second);
  assert.equal(state.dragging, false);
  assert.deepEqual(actions, [['manual'], ['zoom', 2], ['pan', 3, 0]]);
  send('pointerdown', 10, first);
  send('pointermove', 17, first);
  send('pointerup', 17, first);
  assert.deepEqual(actions.at(-1), ['select', 'wallet']);
});

test('lost and cancelled pointers do not select or interfere with the next alternate drag', () => {
  const { actions, state, send } = pointerHarness();
  send('pointerdown', 10);
  send('pointercancel', 10);
  send('pointerdown', 10, { shiftKey: true });
  send('pointermove', 40);
  send('lostpointercapture', 40);
  send('pointerup', 40);
  assert.equal(state.dragging, false);
  state.orbit = true;
  send('pointerdown', 10, { button: 2 });
  send('pointermove', 15);
  send('pointerup', 15, { button: 2 });
  assert.deepEqual(actions, [['manual'], ['orbit', 30, 0], ['manual'], ['pan', 5, 0]]);
});

test('adding sibling layers cannot move existing accounts, including two-way links', () => {
  const scan = (center, left, right) =>
    makeGraph({
      center,
      flow: {
        inflows: left.map((address) => ({ address, inCount: 1 })),
        outflows: right.map((address) => ({ address, outCount: 1 })),
      },
    });
  const base = scan('home', ['a', 'b'], ['x', 'y']);
  const first = scan('a', ['origin'], ['home']);
  const next = scan('x', ['home'], ['destination']);
  const before = layout(combine([base, first]));
  const expanded = combine([base, first, next, scan('b', ['c', 'a'], ['a'])]);
  const after = layout(expanded);
  for (const [id, pos] of before) assert.deepEqual(after.get(id), pos);
  assert.deepEqual(after.get('home').toArray(), [0, 0, 0]);
  const route = routeIds(expanded);
  for (let i = 1; i < route.length; i++) {
    assert.ok(expanded.links.some((e) => e.source === route[i - 1] && e.target === route[i]));
  }
});

test('spread keeps transfer directions and the origin fixed, separating adjacent branches in depth', () => {
  const scan = (center, ...ids) => makeGraph({
    center, flow: { inflows: [], outflows: ids.map(address => ({ address, outCount: 1 })) },
  });
  const model = combine([scan('home', 'a', 'b'), scan('a', 'm', 'n'), scan('b', 'p', 'q')]);
  const flat = layout(model, 0);
  const full = layout(model, 1);
  assert.deepEqual(full.get('home').toArray(), [0, 0, 0]);
  for (const [id, p] of flat) {
    assert.equal(Math.abs(p.z), 0);
    assert.equal(p.x, full.get(id).x);
  }
  const yExtent = positions => Math.max(...Array.from(positions.values(), p => Math.abs(p.y)));
  assert.ok(yExtent(full) > yExtent(flat));
  assert.ok(Math.abs(full.get('m').z - full.get('n').z) <= 42);
  assert.ok(Math.abs(full.get('p').z - full.get('q').z) <= 42);
  assert.ok(Math.abs(full.get('m').z - full.get('p').z) > 42);
  assert.deepEqual(full, layout(model, 1));
});

test('adjusting spread holds the camera still in manual and overview on desktop and mobile', () => {
  for (const aspect of [0.45, 1.6, 2.3]) {
    for (const wide of [false, true]) {
      const camera = new PerspectiveCamera(46, aspect, 0.6, 25000);
      const rig = createCameraRig(camera);
      const frame = { dt: 1 / 60, pan: 0, elevation: 0, dragging: false, reduced: false,
        wide, min: -1, max: 1, route: [], tour: null };
      rig.update({ ...frame, graphScale: { y: 0.48, z: 0 } });
      const still = camera.matrixWorld.clone();
      rig.update({ ...frame, graphScale: { y: 1, z: 1 } });
      assert.ok(camera.matrixWorld.equals(still));
      for (const id of [-1, 1]) {
        const pos = new Vector3(id * (STEP + 50), id * 144, 116).project(camera);
        assert.ok(Math.abs(pos.x) < 1 && Math.abs(pos.y) < 1);
      }
    }
  }
});

test('a drag follows the user, with a finite camera throughout a one-hop flight', () => {
  const camera = new PerspectiveCamera(46, 1.6, 0.6, 25000);
  const rig = createCameraRig(camera);
  const state = {
    dt: 1 / 60,
    pan: STEP,
    elevation: 15,
    dragging: true,
    reduced: false,
    wide: false,
    min: 0,
    max: 1,
    route: [new LineCurve3(new Vector3(), new Vector3(STEP, 0, 0))],
    tour: null,
  };
  rig.update(state);
  assert.equal(camera.position.x, STEP);
  for (let i = 0; i <= 100; i++) {
    rig.update({ ...state, tour: i / 100 });
    assert.ok(camera.matrixWorld.elements.every(Number.isFinite));
  }
  rig.hold(state);
  assert.ok(Math.abs(state.pan - STEP) < 0.01);
});

function cameraTest(aspect = 1.6) {
  const camera = new PerspectiveCamera(46, aspect, 0.6, 25000);
  const rig = createCameraRig(camera);
  const left = new Vector3(-420, -135, 40);
  const mid = new Vector3(-25, 153, 70);
  const right = new Vector3(80, -100, 15);
  const route = [
    new CubicBezierCurve3(left, new Vector3(-310, -100, -70), new Vector3(-60, 150, 60), mid),
    new LineCurve3(mid, right),
  ];
  const state = {
    dt: 1 / 60,
    pan: 0,
    elevation: 0,
    dragging: false,
    wide: false,
    reduced: false,
    min: -3,
    max: 1,
    tour: null,
    route,
  };
  return { camera, rig, state };
}

test('Replay starts tilted and eases both ways with positive depth above the holder disc', () => {
  for (const aspect of [0.5, 1.6, 2.7]) {
    const { camera, rig, state } = cameraTest(aspect);
    state.graphScale = new Vector3(1, 0.48 + 0.52 * 0.84, 0.84);
    rig.replayView(false);
    const home = { pan: 0, elevation: 0, yaw: 0, pitch: -0.24, zoom: 1 };
    assert.deepEqual(rig.snapshot(), home);
    rig.update(state);
    assert.deepEqual(rig.snapshot(), home);
    const height = (y, z) => new Vector3(0, y, z).multiply(state.graphScale).project(camera).y;
    assert.ok(height(0, 72) > height(0, 40) && height(0, 0) > height(0, -16));
    for (const side of [true, false]) {
      const start = rig.snapshot().pitch;
      const target = side ? -1.47 : home.pitch;
      rig.replayView(side);
      let previous = 0;
      for (let i = 0; i < 42; i++) {
        rig.update(state);
        const progress = (rig.snapshot().pitch - start) / (target - start);
        assert.ok(progress >= previous && progress - previous < 0.08);
        previous = progress;
      }
      assert.deepEqual(rig.snapshot(), { ...home, pitch: target });
      if (side) {
        // Compare opposite edges under perspective at default and full depth.
        for (const spread of [0.84, 1]) {
          state.graphScale.set(1, 0.48 + 0.52 * spread, spread);
          rig.update(state);
          assert.ok(height(-176, 72) > height(158, 40));
          assert.ok(height(176, -88) < height(-158, 0));
          assert.ok(height(-176, 116) < 1 && height(-176, -116) > -1);
        }
      }
    }
  }
});

test('Replay presets center immediately with reduced motion and resume deep orbit after restore', () => {
  const { rig, state } = cameraTest();
  rig.replayView(false);
  rig.orbit(80, 60);
  rig.zoomBy(2);
  rig.update({ ...state, reduced: true, pan: 80, elevation: -40 });
  rig.replayView(true);
  rig.update({ ...state, reduced: true });
  const side = rig.snapshot();
  assert.deepEqual(side, { pan: 0, elevation: 0, yaw: 0, pitch: -1.47, zoom: 1 });

  const restored = cameraTest().rig;
  restored.replayView(false);
  assert.ok(restored.restore(state, side, false));
  restored.orbit(10, 0);
  restored.update({ ...state, pan: 35, dragging: true });
  assert.equal(restored.snapshot().pitch, side.pitch);
  assert.equal(restored.snapshot().pan, 35);
  assert.ok(restored.snapshot().yaw < 0);
});

test('a drag can interrupt a Replay preset without finishing its orbit or recentering', () => {
  const { rig, state } = cameraTest();
  rig.replayView(false);
  rig.zoomBy(1.7);
  rig.update({ ...state, pan: 90, elevation: -60, dragging: true });
  rig.replayView(true);
  for (let i = 0; i < 14; i++) rig.update(state);
  const before = rig.snapshot();
  rig.hold(state);
  rig.orbit(5, -2);
  rig.update({ ...state, dragging: true });
  const after = rig.snapshot();
  assert.equal(after.pitch, before.pitch - 0.01);
  assert.equal(after.pan, before.pan);
  assert.equal(after.elevation, before.elevation);
  assert.ok(Math.abs(after.zoom - before.zoom) < 1e-8);
});

test('regular graph cameras retain their orbit limits and level reset', () => {
  const { rig, state } = cameraTest();
  for (const sign of [1, -1]) {
    rig.orbit(0, sign * 1000);
    rig.update(state);
    assert.equal(rig.snapshot().pitch, sign * 1.18);
  }
  rig.reset();
  rig.update({ ...state, reduced: true });
  assert.equal(rig.snapshot().pitch, 0);
});

test('saved views resume at the visible camera pose during a pan, orbit, fit or flight', () => {
  for (const aspect of [0.5, 1.6, 2.7]) {
    for (const graphScale of [null, new Vector3(1, 0.75, 0.5)]) {
      const { camera, rig, state } = cameraTest(aspect);
      Object.assign(state, { pan: 86, elevation: 62, graphScale });
      rig.orbit(70, -35);
      rig.zoomBy(1.7);
      for (const settings of [{}, { wide: true }, { wide: false, tour: 0.43 }, { tour: null }]) {
        Object.assign(state, settings);
        for (let i = 0; i < 12; i++) rig.update(state);
        const saved = JSON.parse(JSON.stringify(rig.snapshot()));
        const restored = cameraTest(aspect);
        restored.state.graphScale = graphScale;
        assert.equal(restored.rig.restore(restored.state, saved, !!graphScale), true);
        restored.rig.update(restored.state);
        camera.matrixWorld.elements.forEach((value, i) => {
          assert.ok(Math.abs(restored.camera.matrixWorld.elements[i] - value) < 1e-8);
        });
        assert.equal(restored.state.pan, saved.pan);
        assert.equal(restored.state.elevation, saved.elevation);
      }
    }
  }
});

test('an invalid camera snapshot leaves the last valid pose intact', () => {
  const { rig, state } = cameraTest();
  rig.update(state);
  const pose = rig.snapshot();
  for (const invalid of [null, {}, { ...pose, yaw: NaN }, { ...pose, zoom: 0 }, { ...pose, pan: Infinity }]) {
    assert.equal(rig.restore(state, invalid, false), false);
    assert.deepEqual(rig.snapshot(), pose);
  }
});

test('the minimap viewport follows the actual frustum through zoom and edge-on orbit', () => {
  const { camera, rig, state } = cameraTest();
  state.dragging = true;
  state.pan = 100;
  rig.zoomBy(3);
  for (const dx of [0, Math.PI / 0.012, 50]) {
    rig.orbit(dx, 0);
    rig.update(state);
    const clip = visiblePlane(camera, -500, 500, 144);
    assert.ok(clip.length >= 3);
    assert.ok(Math.min(...clip.map(p => p[0])) < state.pan);
    assert.ok(Math.max(...clip.map(p => p[0])) > state.pan);
    for (const [x, y] of clip) {
      const p = new Vector3(x, y, 0).project(camera);
      assert.ok(Math.abs(x) <= 500 && Math.abs(y) <= 144);
      assert.ok(Math.abs(p.x) <= 1.000001 && Math.abs(p.y) <= 1.000001);
    }
  }
});

test('sustained flight has linear horizontal travel, locked framing and no banking', () => {
  for (const aspect of [0.48, 1.6, 2.7]) {
    const { camera, rig, state } = cameraTest(aspect);
    rig.orbit(50, 40);
    rig.zoomBy(2);
    rig.update(state);
    state.tour = 0;
    for (let i = 0; i < 60; i++) rig.update(state);
    const orientation = camera.quaternion.clone();
    const distance = camera.position.z;
    const tracer = new Vector3();
    for (let i = 0; i <= 100; i++) {
      state.tour = i / 100;
      rig.update(state);
      assert.equal(camera.fov, 46);
      assert.ok(camera.quaternion.equals(orientation));
      assert.equal(camera.position.y, 0);
      assert.equal(camera.position.z, distance);
      assert.ok(Math.abs(camera.position.x - (-420 + i * 5)) < 1e-8);
      assert.equal(tourPoint(state.route, state.tour, tracer), tracer);
      assert.ok(Math.abs(tracer.x - camera.position.x) < 0.0001);
      tracer.project(camera);
      assert.ok(Math.abs(tracer.y) < 0.7 && Math.abs(tracer.z) < 1);
    }
  }
});

test('interrupting a tour or overview keeps the current position and orientation', () => {
  for (const frames of [10, 60]) {
    for (const wide of [true, false]) {
      const { camera, rig, state } = cameraTest();
      rig.orbit(-80, 60);
      rig.zoomBy(1.8);
      rig.update(state);
      state.wide = wide;
      state.tour = wide ? null : 0.42;
      state.max = 32;
      for (let i = 0; i < frames; i++) rig.update(state);
      const before = camera.matrixWorld.clone();
      rig.hold(state);
      state.tour = null;
      state.wide = false;
      rig.update(state);
      camera.matrixWorld.elements.forEach((v, i) => assert.ok(Math.abs(v - before.elements[i]) < 1e-8));
    }
  }
});

test('tracer interpolates reversed, vertical, empty and returning routes without nonfinite positions', () => {
  const { state, rig, camera } = cameraTest();
  const a = new Vector3(60, 45, -5);
  const b = new Vector3(-150, -30, 3);
  const c = new Vector3(60, -100, 0);
  const line = new LineCurve3(a, b);
  const tracer = new Vector3();
  assert.deepEqual(tourPoint([], 0.5, tracer).toArray(), [0, 0, 0]);
  assert.ok(tourPoint([line], -0.1, tracer).equals(a));
  assert.ok(tourPoint([line], 1.1, tracer).equals(b));
  for (const route of [[line], [new LineCurve3(a, c)], [line, new LineCurve3(b, a)], []]) {
    let previous = Infinity;
    for (let i = 0; i <= 50; i++) {
      const tour = i / 50;
      rig.update({ ...state, route, tour });
      tourPoint(route, tour, tracer);
      assert.ok(camera.matrixWorld.elements.every(Number.isFinite));
      assert.ok(tracer.toArray().every(Number.isFinite));
      if (route[0] === line && route.length === 1) assert.ok(tracer.x < previous);
      previous = tracer.x;
    }
  }
});

test('reduced motion keeps the entire route still and visible', () => {
  const { state, camera, rig } = cameraTest(0.5);
  state.reduced = true;
  state.tour = 0;
  rig.update(state);
  const before = camera.matrixWorld.clone();
  for (let i = 0; i <= 50; i++) {
    state.tour = i / 50;
    rig.update(state);
    assert.ok(camera.matrixWorld.equals(before));
    const p = tourPoint(state.route, state.tour, new Vector3()).project(camera);
    assert.ok(Math.abs(p.x) < 1 && Math.abs(p.y) < 1);
  }
});

import { identity, lookupNames, withLabels } from '../src/flight/labels.js';
import { readFileSync } from 'node:fs';

test('only complete public keys get exchange marks, regardless of SNS or display text', () => {
  const binance = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
  const spoof = '9WzD2SQDuYGhaGjumkdhkaubU2hMx4rq9Xk5kLWwEWWM';
  assert.equal(identity(binance, { name: 'fake.sol' }).brand, 'binance');
  assert.equal(identity(spoof, { name: 'Binance 3', label: 'Binance', brand: 'binance' }).brand, null);
  assert.equal(identity(spoof, { name: 'binance.sol' }).brand, null);
  assert.equal(
    identity(spoof, { name: 'Raydium CLMM', label: 'Raydium CLMM', kind: 'wallet' }).brand,
    null,
  );
  assert.equal(identity(spoof, { kind: 'pda', label: 'Raydium CLMM' }).source, 'Program owner');
  assert.equal(identity('JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4').brand, 'jupiter');
});

test('full saved graph distinguishes exchange and program accounts and retains its origin', () => {
  const sample = JSON.parse(readFileSync(new URL('../src/flight/sample.json', import.meta.url)));
  const model = combine(
    [2, 1, 3, 0, 4].map((i) => makeGraph({ center: sample[i].address, flow: withLabels(sample[i]) })),
  );
  assert.equal(model.root, sample[2].address);
  assert.equal(model.nodes[0].name, 'Binance 3');
  assert.deepEqual(model.nodes.filter((n) => n.source === 'Solscan').map(n => n.name).sort(), [
    'Binance 3', 'Binance Cold Wallet', 'Binance Hot Wallet',
    'Coinbase Hot Wallet 4 (4NyK1)', 'Coinbase Hot Wallet 4 (DPqso)',
  ]);
  assert.equal(model.nodes.filter((n) => n.source === 'Program owner').length, 7);
  assert.equal(model.nodes.length, 128);
});

test('late primary domains retain provenance and requests include accounts beyond the first hundred', async () => {
  const ids = Array.from({ length: 125 }, (_, i) => 'address' + i);
  const batches = [];
  const names = await lookupNames(
    [...ids, ...ids],
    async (batch) => {
      batches.push(batch.length);
      if (batches.length === 2) throw Error('unavailable');
      return Object.fromEntries(batch.map((id) => [id, { name: id + '.sol', source: 'sns' }]));
    },
    () => true,
  );
  assert.deepEqual(batches, [60, 60, 5]);
  const flow = withLabels(
    { address: ids[0], inflows: [{ address: ids[124], inCount: 1 }], outflows: [] },
    names,
  );
  const g = makeGraph({ center: ids[0], flow });
  assert.equal(g.nodes[0].source, 'SNS primary domain');
  assert.equal(g.nodes[1].name, 'address124.sol');
  assert.equal(g.nodes[1].brand, null);
});

test('stop captions follow horizontal position across unequal legs', () => {
  const route = [
    new LineCurve3(new Vector3(), new Vector3(10, 20, 0)),
    new LineCurve3(new Vector3(10, 20, 0), new Vector3(100, 0, 0)),
  ];
  assert.deepEqual(
    [0, 0.05, 0.1, 0.4, 0.99, 1].map((t) => tourStop(route, t)),
    [0, 0, 1, 1, 1, 2],
  );
});

import { profileGraph, withName } from '../src/flight/labels.js';
test('developer evidence preserves aliases and cannot change the root, layout or already branded nodes', () => {
  const sample = JSON.parse(readFileSync(new URL('../src/flight/chillhouse.json', import.meta.url)));
  const id = sample.address;
  const original = combine([makeGraph({ center: id, flow: sample })]);
  const profile = { label: 'ChillHouse Dev', launches: [{ creator: id, signed: true }] };
  const alias = { source: 'Solscan profile', name: 'chillhousedev' };
  const aliases = withName({ id }, { [id]: { name: 'example.sol', source: 'sns', aliases: [alias] } });
  const data = profileGraph(original, { [id]: { creator: profile, aliases: aliases.aliases } });
  assert.equal(data.root, id);
  assert.equal(data.nodes[0].name, 'ChillHouse Dev');
  assert.equal(data.nodes[0].aliases.length, 2);
  assert.equal(data.nodes[0].source, 'Signed launch');
  assert.equal(data.links, original.links);
  assert.deepEqual(layout(data), layout(original));
  const other = original.nodes[1].id;
  assert.equal(withName({ id: other }, { [other]: { creator: profile } }).creator, undefined);
  const brand = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
  assert.equal(withName({ id: brand }, { [brand]: { aliases: [alias] } }).name, 'Binance 3');
});

test('creator transfer receipts use individual SOL events and preserve batch context from either end', () => {
  const sample = JSON.parse(readFileSync(new URL('../src/flight/chillhouse.json', import.meta.url)));
  const id = sample.address;
  const peer = '7pHgWCptaWUThDohtyAbbzejmjnUZZD5PMtvFLwjAdTW';
  const model = makeGraph({ center: id, flow: sample });
  const creator = (id) => ({ creator: { label: 'Dev', launches: [{ creator: id, signed: true }] } });
  assert.deepEqual(developerTransfers(profileGraph(model, { [id]: creator(id) }), id), []);
  const graph = profileGraph(model, { [id]: creator(id), [peer]: creator(peer) });
  const rows = developerTransfers(graph, id);
  assert.equal(rows.length, 1);
  assert.deepEqual(developerTransfers(graph, peer), rows);
  assert.equal(rows[0].source, peer);
  assert.equal(rows[0].target, id);
  assert.equal(rows[0].amount, 100);
  assert.equal(rows[0].solRecipients, 18);
  assert.match(rows[0].sig, /^5YpUZispJmhN/);
  for (const change of [{ kind: 'token' }, { mint: 'token' }, { amount: -1 }, { sig: null }]) {
    assert.deepEqual(developerTransfers({ ...graph, events: [{ ...rows[0], ...change }] }, id), []);
  }
});

import { traceGraph, unitString } from '../src/flight/graph.js';
import { searchTarget } from '../src/api.js';
test('trace accepts signatures and trusted share links, keeps names separate, never navigates a pasted URL', () => {
  const sig = '5YpUZispJmhN71Fs9uQNR1BrceM3QxQ26nEDyrpSoeFYvSJtEknfVb1bu4FpTy8sfUsMDknxW8vh7p9w22HvSiH';
  const mint = 'GkyPYa7NnCFbduLknCfBfP7p8564X1VZhwZYJ6CZpump';
  assert.deepEqual(searchTarget(' ' + sig + ' '), { kind: 'transaction', id: sig });
  assert.deepEqual(searchTarget('https://solscan.io/tx/' + sig + '?foo=bar'), searchTarget(sig));
  assert.deepEqual(searchTarget('https://pump.fun/coin/' + mint), { kind: 'mint', id: mint });
  assert.equal(searchTarget('https://fake.pump.fun/coin/' + mint), null);
  assert.equal(searchTarget('https://explorer.solana.com/tx/' + sig + '?cluster=devnet'), null);
  assert.equal(searchTarget('example.sol').kind, 'wallet');
  assert.equal(searchTarget(mint, 'mint').kind, 'mint');
  assert.equal(searchTarget(mint).kind, 'wallet');
});
test('trace keeps raw accounts distinct, and only plays a pair from the same recorded transfer', () => {
  const receipt = {
    signature: 'root',
    transfers: [{ source: 'sender1' }, { source: 'acct' }],
    recipients: [
      { account: 'acct', owner: 'owner', senders: ['sender1'] },
      { account: 'acct2', owner: 'owner', senders: ['acct'] },
    ],
  };
  const direct = traceGraph(receipt);
  const traced = traceGraph(receipt, {
    'to:1': { leads: [{ signature: 'next', account: 'acct', owner: 'owner' }] },
  });
  assert.deepEqual(routeIds(traced), ['from:sender1', 'root', 'to:0']);
  assert.equal(traced.nodes.length, 6);
  assert.equal(traced.links.filter((l) => l.possible).length, 1);
  assert.equal(traced.links.at(-1).source, 'to:1');
  for (const [key, point] of layout(direct)) assert.deepEqual(layout(traced).get(key), point);
  assert.deepEqual(traced.events, []);
});
test('token display is lossless for tiny amounts and balances larger than safe JS numbers', () => {
  assert.equal(unitString('100', 9), '0.0000001');
  assert.equal(unitString('18446744073709551615', 6), '18,446,744,073,709.551615');
  assert.equal(unitString('0', 9), '0');
  assert.equal(unitString(null, 9), '—');
});

import { flightPose, LANDING_DURATION } from '../src/flight/scene.js';
import { wordmark } from '../src/flight/wordmark.js';

test('landing clusters spell PSEUDO from left to right in the final camera view', () => {
  // With jitter centered, the camera sees horizontal -Z and vertical Y.
  const { hubs } = wordmark(() => 0.5, '#60f8eb', '#ffbc6e');
  const anchors = new Set(hubs.map(({ p }) => [Math.round(-p.z), Math.round(p.y)].join(',')));
  function check(slot, x, y, feature) {
    const center = (slot - 2.5) * 194;
    assert.ok(anchors.has([center + x, y].join(',')), feature);
  }
  check(0, -57, -87, 'P stem');
  check(1, 56, 63, 'S upper tip');
  check(2, 40, 2, 'E middle bar');
  check(3, -62, 87, 'U left tip');
  check(3, 62, 87, 'U right tip');
  check(4, -58, 88, 'D upper corner');
  check(5, 0, 90, 'O crown');
});

const landingAspects = [390 / 844, 1460 / 900, 2.5];

test('landing flies straight down the center and passes the far end before settling', () => {
  for (const aspect of landingAspects) {
    let z = Infinity;
    assert.ok(flightPose(0, aspect).z > 0);
    for (let t = 0; t <= 8; t += 0.125) {
      const pose = flightPose(t, aspect);
      assert.equal(pose.x, 0);
      assert.equal(pose.yaw, 0);
      assert.ok(pose.z < z);
      z = pose.z;
    }
    let farthest = Infinity;
    for (let t = 9; t <= 12; t += 0.0625) farthest = Math.min(farthest, flightPose(t, aspect).z);
    assert.ok(farthest < -600);
  }
});

test('landing plays once and holds the wide side view, including with reduced motion', () => {
  assert.equal(LANDING_DURATION, 16);
  for (const aspect of landingAspects) {
    const wide = flightPose(LANDING_DURATION, aspect);
    assert.equal(wide.wide, 1);
    assert.ok(wide.x > 0);
    assert.ok(Math.abs(wide.z) < 0.001);
    assert.ok(Math.abs(wide.yaw - Math.PI / 2) < 1e-6);
    assert.ok(wide.x * Math.tan(Math.PI / 6) * aspect >= 660);
    for (const t of [LANDING_DURATION + 0.02, LANDING_DURATION * 2, 36, 3600]) {
      assert.deepEqual(flightPose(t, aspect), wide);
    }
    for (const t of [0, 8, 12, LANDING_DURATION, 36]) {
      assert.deepEqual(flightPose(t, aspect, true), wide);
    }
  }
});

test('landing camera stays continuous through the turn and final frame', () => {
  for (const aspect of landingAspects) {
    const radius = flightPose(LANDING_DURATION, aspect).x;
    let previous = flightPose(0, aspect);
    for (let frame = 1; frame <= LANDING_DURATION * 50 + 1; frame++) {
      const pose = flightPose(frame / 50, aspect);
      assert.ok(Math.abs(pose.yaw - previous.yaw) <= 0.04);
      assert.ok(Math.hypot(pose.x - previous.x, pose.z - previous.z) <= radius * 0.04);
      previous = pose;
    }
  }
});
