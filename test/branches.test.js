import test from 'node:test';
import assert from 'node:assert/strict';
import { hiddenByCollapse, scansAtOrBeyond } from '../src/flight/graph.js';

const scan = (address, peers) => ({ address, inflows: peers.map((a) => ({ address: a })), outflows: [] });

test('hiddenByCollapse counts accounts only reachable through that scan', () => {
  const scans = [scan('A', ['B', 'C', 'S']), scan('B', ['D', 'S'])];
  // Collapsing A removes A? A is a seed neighbour and stays; C goes, B stays via... B is a scan reached from A.
  assert.equal(hiddenByCollapse(['ROOT', 'A', 'X'], scans, 'B'), 1);
  assert.equal(hiddenByCollapse(['ROOT', 'A', 'X'], scans, 'A'), 4);
});

test('a child kept open through a second parent is not counted as hidden', () => {
  const scans = [scan('A', ['B']), scan('X', ['B']), scan('B', ['D'])];
  assert.equal(hiddenByCollapse(['ROOT', 'A', 'X'], scans, 'A'), 0);
});

test('scansAtOrBeyond returns opened scans from that layer outward, deepest first', () => {
  const layers = { A: 1, B: 2, C: -2, D: 3 };
  const scans = ['A', 'B', 'C', 'D'].map((a) => ({ address: a }));
  assert.deepEqual(scansAtOrBeyond(scans, (id) => layers[id], 2), ['D', 'B', 'C']);
});
