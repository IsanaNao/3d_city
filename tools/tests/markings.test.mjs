import assert from 'node:assert/strict';
import test from 'node:test';
import { makeProjection } from '../../src/shared/geo.js';
import { ROAD } from '../../src/shared/kinds.js';
import { roadArrays } from '../../src/shared/tilebuild.js';
import { plotLabels } from '../../src/shared/bank.js';
import { decodeTile, encodeTile } from '../../src/shared/tileformat.js';
import { compileDataset, medianStrips } from '../pipeline/compile.mjs';
import { buildRoadGraph } from '../pipeline/graph.mjs';
import { parseCity } from '../pipeline/osm.mjs';

const origin = [121.5, 31.24];
const proj = makeProjection(...origin);
function way(id, tags, z = 0) {
  const geometry = [-140, 140].map((x) => {
    const [lon, lat] = proj.unproject(x, z);
    return { lon, lat };
  });
  return { type: 'way', id, tags: { highway: 'primary', ...tags }, geometry };
}

test('lane tags take precedence over wide shoulders, with a width fallback', () => {
  const { roads } = parseCity([
    way(1, { name: '世纪大道', lanes: '4', oneway: 'yes' }),
    way(2, { highway: 'motorway', bridge: 'yes', lanes: '2' }, 40),
    way(3, { width: '14', lanes: 'unknown' }, 80),
    way(4, { name: '中山东一路', lanes: '3', oneway: 'yes' }, 120),
  ], proj, () => 0);
  assert.deepEqual(roads.map((r) => r.lanes), [4, 2, 4, 10]);
  assert.deepEqual(roads.map((r) => r.oneWayMarkings), [true, true, false, false]);
  assert.equal(roads[3].oneway, true, 'the Bund paint exception must not change routing');
});

test('one-way, two-way and Bund markings survive tile clipping and decoding', () => {
  const elements = [
    way(1, { lanes: '4', oneway: '-1' }, -90),
    way(2, { highway: 'secondary', lanes: '4' }, -45),
    way(3, { name: '中山东一路', lanes: '3', oneway: 'yes' }, 50),
  ];
  // A signalled crossing on the secondary road gets zebras on its arms.
  const at = (x, z) => {
    const [lon, lat] = proj.unproject(x, z);
    return { lon, lat };
  };
  elements[1].geometry = [at(-140, -45), at(60, -45), at(140, -45)];
  elements.push({ type: 'way', id: 5, tags: { highway: 'secondary', lanes: '4' }, geometry: [at(60, -75), at(60, -45), at(60, -15)] });
  elements.push({ type: 'node', id: 4, ...at(60, -45), tags: { highway: 'traffic_signals' } });
  const area = {
    id: 'test', name: 'test', origin, terrainStep: 40,
    bbox: { south: 31.235, west: 121.494, north: 31.245, east: 121.506 },
  };
  const grid = { originX: -400, originZ: -400, step: 40, cols: 21, rows: 21, heights: new Float32Array(441).fill(5) };
  const { tiles } = compileDataset({ area, elements, grid });
  const marks = new Map();
  for (const tile of tiles.values()) {
    const roads = roadArrays(decodeTile(encodeTile(tile)).roads);
    if (!roads) continue;
    for (let i = 0; i < roads.flags.length; i++) {
      const cls = roads.cls[i];
      if (!marks.has(cls)) marks.set(cls, new Set());
      marks.get(cls).add(roads.flags[i]);
    }
  }
  assert.deepEqual(marks.get(ROAD.PRIMARY), new Set([14.25, 20]));
  // 4: the plain junction box at the signalled crossing.
  assert.deepEqual(marks.get(ROAD.SECONDARY), new Set([14, 4]));
  assert.deepEqual(marks.get(ROAD.CROSSWALK), new Set([45, Math.fround(10 + 4 * 3.35 + 0.5)]));
  assert.equal(Math.round(14.25) - 10, 4, 'older viewers still recover the lane count');
});

test('traffic follows lane centres and separates opposing streams on narrow roads', () => {
  const positions = (lanes, oneway) => buildRoadGraph([{
    points: [[0, 0], [100, 0]], y: [0, 0], width: 4 * lanes, drive: true, lanes, oneway,
  }], []).edges.map((e) => e.points[2]);
  assert.deepEqual(positions(1, true), [0]);
  assert.deepEqual(positions(1, false), [1, -1]);
  assert.deepEqual(positions(4, false), [6, -6]);
  assert.deepEqual(positions(2, true), [2]);
});

test('legacy flags still reach road attributes unchanged', () => {
  for (const [cls, flag] of [[ROAD.PRIMARY, 14], [ROAD.CROSSWALK, 0]]) {
    const verts = [0, 0, 0, -1, 0, cls, flag, 0, 0, 1, 1, 0, cls, flag, 1, 0, 1, 1, 1, cls, flag];
    const tile = encodeTile({ tx: 0, tz: 0, roads: { verts, indices: [0, 1, 2] } });
    assert.deepEqual([...roadArrays(decodeTile(tile).roads).flags], [flag, flag, flag]);
  }
});

test('zebras sit outside the road they cross, and driveways get none', () => {
  const road = (points, cls, width, extra = {}) => ({
    points, y: points.map(() => 0), width, cls, drive: true, oneway: false, lanes: 2, speed: 10, ...extra,
  });
  // A 30 m wide primary, crossed by a secondary at a signal, joined by a
  // residential street and a service driveway without one.
  const graph = buildRoadGraph([
    road([[-200, 0], [0, 0], [100, 0], [150, 0], [200, 0]], ROAD.PRIMARY, 30),
    road([[0, -100], [0, 0], [0, 100]], ROAD.SECONDARY, 12),
    road([[100, 0], [100, 80]], ROAD.RESIDENTIAL, 7),
    road([[150, 0], [150, 60]], ROAD.SERVICE, 5),
  ], [{ x: 0, z: 0 }]);
  const near = graph.crosswalks.map((m) => m.points[1]);
  // Four arms at the signal, one across the side street, none at the driveway.
  assert.equal(graph.crosswalks.length, 5);
  for (const [x, z] of near.filter(([x]) => Math.abs(x) < 50)) {
    const d = Math.hypot(x, z);
    assert.ok(Math.abs(z) > 15 || Math.abs(x) > 5, 'a zebra on the secondary clears the primary');
    assert.ok(d < 31, 'and stays near the junction');
  }
  assert.ok(near.some(([x, z]) => x === 100 && z > 4), 'the side street is crossed at its mouth');
  assert.ok(!near.some(([x]) => x === 150), 'no zebra across a driveway');
});

test('two major roads crossing get zebras without a signal node', () => {
  const road = (points, cls) => ({ points, y: points.map(() => 0), width: 12, cls, drive: true, oneway: false, lanes: 2, speed: 10 });
  const graph = buildRoadGraph([
    road([[-100, 0], [0, 0], [100, 0]], ROAD.PRIMARY),
    road([[0, -100], [0, 0], [0, 100]], ROAD.SECONDARY),
  ], []);
  assert.equal(graph.crosswalks.length, 4);
});

test('a junction gets one box that reaches past the crossing roads', () => {
  const road = (points, cls, width) => ({ points, y: points.map(() => 0), width, cls, drive: true, oneway: false, lanes: 2, speed: 10 });
  const graph = buildRoadGraph([
    road([[-100, 0], [0, 0], [100, 0]], ROAD.PRIMARY, 20),
    road([[0, -100], [0, 0], [0, 100]], ROAD.SECONDARY, 10),
    road([[300, -100], [300, 0], [300, 100]], ROAD.SECONDARY, 10),
  ], []);
  assert.equal(graph.pads.length, 1, 'a street with nothing crossing it gets no box');
  const [pad] = graph.pads;
  const xs = pad.ring.map(([x]) => x);
  const zs = pad.ring.map(([, z]) => z);
  // The primary arms run 5 + 3 m out, the secondary arms 10 + 3 m.
  assert.ok(Math.abs(Math.max(...xs) - 8) < 0.01 && Math.abs(Math.min(...xs) + 8) < 0.01);
  assert.ok(Math.abs(Math.max(...zs) - 13) < 0.01 && Math.abs(Math.min(...zs) + 13) < 0.01);
  assert.equal(pad.cls, ROAD.PRIMARY);
  // The corner between two arms is chamfered, not left as a notch.
  assert.ok(pad.ring.some(([x, z]) => Math.abs(x - 8) < 0.01 && Math.abs(z - 10) < 0.01));
  assert.ok(pad.ring.some(([x, z]) => Math.abs(x - 5) < 0.01 && Math.abs(z - 13) < 0.01));
});

test('the gap between the two halves of a boulevard becomes a median, once', () => {
  const way = (points, width, extra = {}) => ({
    points, y: points.map(() => 0), width, cls: ROAD.PRIMARY, drive: true, oneway: true, lanes: 3, speed: 14, ...extra,
  });
  const medians = medianStrips([
    way([[-100, 0], [100, 0]], 10),
    way([[100, 14], [-100, 14]], 10),
    // too far off to share a median
    way([[-100, 60], [100, 60]], 10),
  ], (x, z, r) => Math.hypot(x - 100, z - 7) < r);
  assert.equal(medians.length, 1);
  const [m] = medians;
  assert.ok(m.width.every((w) => Math.abs(w - 4) < 1e-6), 'fills the 4 m between the kerbs');
  assert.ok(m.a.every(([, z]) => Math.abs(z - 5) < 1e-6) && m.b.every(([, z]) => Math.abs(z - 9) < 1e-6));
  assert.ok(Math.max(...m.a.map(([x]) => x)) < 100 - 12, 'and stops short of the junction');
});

test('street blocks are numbered between the roads around them', () => {
  // A 5 x 5 grid cut by a road down its middle column.
  const near = new Float32Array(25).fill(40);
  for (let r = 0; r < 5; r++) near[r * 5 + 2] = 2;
  const label = plotLabels(near, 5, 5);
  assert.equal(label[2], -1);
  assert.equal(new Set([0, 1, 5, 6, 20, 21].map((i) => label[i])).size, 1);
  assert.notEqual(label[0], label[4]);
});
