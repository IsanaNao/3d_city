import assert from 'node:assert/strict';
import test from 'node:test';
import { distanceField, embankmentSegments, hardBankHash } from '../../src/shared/bank.js';
import { makeProjection } from '../../src/shared/geo.js';
import { LAND, PROP } from '../../src/shared/kinds.js';
import { buildBuildingGeometry } from '../../src/shared/meshbuild.js';
import { staticPropArrays } from '../../src/shared/propgeo.js';
import { boundsOf, buildTile, indexedNormals, stripBankDrape, tileContext, tileTransferables } from '../../src/shared/tilebuild.js';
import { decodeTile, encodeTile } from '../../src/shared/tileformat.js';
import { pathFromFlat, samplePath } from '../../src/sim/path.js';
import { createTrains, prepareLines, stepTrains, trainPoses } from '../../src/sim/trains.js';
import { boatPose, createBoats, personPose, stepBoats, stepCrowd } from '../../src/sim/crowd.js';
import { compileDataset } from '../pipeline/compile.mjs';
import { BoxGeometry, BufferAttribute, BufferGeometry, CylinderGeometry } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// The linear scan samplePath used before it bisected.
function sampleLinear(path, dist) {
  const length = path.length || 1;
  let d = dist % length;
  if (d < 0) d += length;
  let i = 1;
  while (i < path.cum.length - 1 && path.cum[i] < d) i += 1;
  const i1 = Math.min(path.pts.length - 1, Math.max(1, i));
  const i0 = i1 - 1;
  const span = (path.cum[i1] - path.cum[i0]) || 1;
  const t = Math.max(0, Math.min(1, (d - path.cum[i0]) / span));
  const a = path.pts[i0];
  const b = path.pts[i1];
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t, dx: b.x - a.x, dz: b.z - a.z };
}

test('bisected path sampling matches the linear scan, wrapping and at vertices', () => {
  const flat = [];
  let x = 0;
  for (let i = 0; i < 400; i++) {
    x += 1 + (i % 7);
    flat.push(x, i % 3, Math.sin(i) * 20);
  }
  // A repeated vertex gives a zero-length span.
  flat.push(x, 0, flat.at(-1));
  const path = pathFromFlat(flat);
  const dists = [0, -5, path.length, path.length * 2.5, ...path.cum.slice(0, 50)];
  for (let k = 0; k < 500; k++) dists.push((k * 7.31) % (path.length * 1.3) - 40);
  const out = {};
  for (const d of dists) {
    assert.deepEqual(samplePath(path, d), sampleLinear(path, d), `dist ${d}`);
    assert.equal(samplePath(path, d, out), out);
  }
});

test('train poses can reuse their array and pose objects', () => {
  const path = pathFromFlat([0, 0, 0, 500, 0, 0]);
  const train = { line: { path, carriages: 4, loop: true }, dist: 200 };
  const first = trainPoses(train);
  const kept = first[0];
  const again = trainPoses(train, first);
  assert.equal(again, first);
  assert.equal(again[0], kept);
  assert.equal(again.length, 4);
  assert.ok(Math.abs(again[0].x - 191) < 1e-9);
});

test('the bank hash finds points beside a flood wall and nowhere else', () => {
  const segments = embankmentSegments([{ points: [{ x: 0, z: 0 }, { x: 200, z: 0 }], width: 10 }]);
  const onBank = hardBankHash(segments);
  assert.equal(onBank(100, 5), true);
  assert.equal(onBank(100, 30), false);
  assert.equal(onBank(100, 30, 25), true);
  assert.equal(onBank(-60, 0), false);
});

test('park faces on the promenade are trimmed from the land sheet', () => {
  const tri = (x, z) => [x, 4, z, x + 2, 4, z, x, 4, z + 2];
  const position = Float32Array.from([...tri(100, 0), ...tri(100, 80)]);
  const normal = new Float32Array(position.length).fill(0);
  const color = new Float32Array(position.length).fill(0.5);
  const onBank = hardBankHash(embankmentSegments([{ points: [{ x: 0, z: 0 }, { x: 200, z: 0 }], width: 10 }]));
  const kept = stripBankDrape({ position, normal, color }, onBank, 0);
  assert.equal(kept.position.length, 9);
  assert.equal(kept.position[2], 80);
  assert.ok(kept.position instanceof Float32Array);
});

test('a tile built for the worker carries the same building mesh as the main-thread path', () => {
  const origin = [121.5, 31.24];
  const proj = makeProjection(origin[0], origin[1]);
  const ll = (x, z) => {
    const [lon, lat] = proj.unproject(x, z);
    return { lon, lat };
  };
  const way = (id, tags, coords) => ({ type: 'way', id, tags, geometry: coords.map(([x, z]) => ll(x, z)) });
  const square = (x0, z0, x1, z1) => [[x0, z0], [x1, z0], [x1, z1], [x0, z1], [x0, z0]];
  const elements = [
    way(1, { building: 'office', name: '<b>办公楼</b>', height: '40' }, square(-40, -20, -10, 16)),
    way(2, { building: 'residential', 'building:levels': '12' }, square(20, -60, 50, -30)),
    way(3, { highway: 'primary', lanes: '4' }, [[-120, 30], [120, 30]]),
    way(5, { natural: 'water' }, square(60, -70, 110, 70)),
    way(6, { leisure: 'park' }, square(-90, -70, -50, -30)),
  ];
  const grid = { originX: -400, originZ: -400, step: 40, cols: 20, rows: 20, heights: new Float32Array(400).fill(5) };
  const area = {
    id: 'test', name: '测试', bbox: { south: 31.235, west: 121.494, north: 31.245, east: 121.506 }, origin, terrainStep: 40,
  };
  const city = compileDataset({ area, elements, grid, demSource: 'flat test' });
  const ctx = tileContext({ grid: city.terrain, waterLevel: city.manifest.waterLevel, segments: embankmentSegments(city.manifest.embankments) });
  let sawBuilding = false;
  let sawWater = false;
  for (const tile of city.tiles.values()) {
    const bytes = encodeTile(tile);
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const built = buildTile(buffer.slice(0), ctx);
    const direct = buildBuildingGeometry(decodeTile(buffer).buildings);
    assert.equal(built.info.length, decodeTile(buffer).buildings.length);
    if (direct.position.length) {
      sawBuilding = true;
      assert.deepEqual(built.building.position, direct.position);
      assert.deepEqual(built.building.aWall, direct.wall);
      assert.deepEqual(built.building.aId, direct.id);
    } else {
      assert.equal(built.building, null);
    }
    if (built.water) {
      sawWater = true;
      for (let i = 1; i < built.water.position.length; i += 3) assert.equal(built.water.position[i], city.manifest.waterLevel);
    }
    for (const name of ['trees', 'lights', 'lamps', 'signs', 'cupolas']) assert.ok(Array.isArray(built.props[name]));
    assert.ok(built.props.trees.every((p) => p.kind === PROP.TREE));
    // Every transferable is a distinct buffer, so postMessage accepts the list.
    const list = tileTransferables(built);
    assert.equal(new Set(list).size, list.length);
    assert.ok(list.every((b) => b instanceof ArrayBuffer));
  }
  assert.ok(sawBuilding);
  assert.ok(sawWater);
  assert.ok([...city.tiles.values()].some((t) => t.land.some((f) => f.kind === LAND.PARK || f.kind !== LAND.WATER)));
});

// Triangles as sorted, rounded vertex triples (position and normal), each
// rotated to start at its smallest vertex so winding still counts.
function triangleSet({ position: p, normal: n, index }) {
  const v = (k) => [p[k * 3], p[k * 3 + 1], p[k * 3 + 2], n[k * 3], n[k * 3 + 1], n[k * 3 + 2]].map((x) => x.toFixed(3)).join(',');
  const out = [];
  for (let i = 0; i < index.length; i += 3) {
    const t = [v(index[i]), v(index[i + 1]), v(index[i + 2])];
    const m = t.indexOf([...t].sort()[0]);
    out.push([t[m], t[(m + 1) % 3], t[(m + 2) % 3]].join('|'));
  }
  return out.sort();
}

test('worker-built rooftop blocks match the three.js boxes and cylinders they replace', () => {
  const props = [];
  for (const kind of [PROP.AC, PROP.TANK, PROP.PENTHOUSE, PROP.PIER]) {
    for (let k = 0; k < 3; k++) props.push({ kind, x: 10 * k, y: 30 + k, z: -5 * k, rot: 0.7 * k, scale: 2 + k, extra: k === 2 && kind === PROP.PIER ? 0 : 3 + k });
  }
  props.push({ kind: PROP.TREE, x: 0, y: 0, z: 0, scale: 1 });
  const geos = [];
  for (const prop of props) {
    let geo = null;
    const box = (w, h, d) => new BoxGeometry(w, h, d).translate(0, h / 2, 0);
    if (prop.kind === PROP.AC) geo = box(prop.scale * 1.5, prop.extra, prop.scale);
    else if (prop.kind === PROP.TANK) geo = new CylinderGeometry(prop.scale * 0.55, prop.scale * 0.55, prop.extra, 8).translate(0, prop.extra / 2, 0);
    else if (prop.kind === PROP.PENTHOUSE) geo = box(prop.scale, prop.extra, prop.scale * 0.72);
    else if (prop.kind === PROP.PIER) {
      const h = Math.max(1.2, prop.extra || 4);
      geo = new CylinderGeometry(0.45, 0.7, h, 6).translate(0, h / 2, 0);
    }
    if (!geo) continue;
    geo.rotateY(prop.rot || 0);
    geo.translate(prop.x, prop.y, prop.z);
    geos.push(geo);
  }
  const merged = mergeGeometries(geos);
  const expected = triangleSet({ position: merged.attributes.position.array, normal: merged.attributes.normal.array, index: merged.index.array });
  const built = staticPropArrays(props);
  assert.deepEqual(triangleSet(built), expected);
  assert.equal(staticPropArrays([{ kind: PROP.TREE, x: 0, y: 0, z: 0 }]), null);
});

test('worker bounds and road normals equal what three.js computes on the main thread', () => {
  // A bent, uneven strip with shared vertices, like a road ribbon.
  const position = [];
  const index = [];
  for (let i = 0; i < 40; i++) {
    const x = i * 3.7;
    const z = Math.sin(i * 0.4) * 9;
    position.push(x, 4 + (i % 5) * 0.13, z - 2.5, x + 0.4, 4.2 + (i % 3) * 0.07, z + 2.5);
    if (i) {
      const a = (i - 1) * 2;
      index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const pos = Float32Array.from(position);
  const idx = Uint32Array.from(index);
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(pos, 3));
  geo.setIndex(new BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  assert.deepEqual(indexedNormals(pos, idx), geo.getAttribute('normal').array);
  const b = boundsOf(pos);
  assert.deepEqual(b.min, geo.boundingBox.min.toArray());
  assert.deepEqual(b.max, geo.boundingBox.max.toArray());
  assert.deepEqual(b.center, geo.boundingSphere.center.toArray());
  assert.equal(b.radius, geo.boundingSphere.radius);
  assert.equal(boundsOf(new Float32Array(0)), null);
});

test('the traffic worker sends the road distance field the ground paint used to measure', async (t) => {
  const origin = [121.5, 31.24];
  const proj = makeProjection(origin[0], origin[1]);
  const ll = (x, z) => {
    const [lon, lat] = proj.unproject(x, z);
    return { lon, lat };
  };
  const way = (id, tags, coords) => ({ type: 'way', id, tags, geometry: coords.map(([x, z]) => ll(x, z)) });
  const elements = [
    way(1, { highway: 'primary', lanes: '4' }, [[-150, 30], [150, 30]]),
    way(2, { highway: 'secondary' }, [[0, -150], [10, 150]]),
    way(3, { building: 'yes', height: '20' }, [[40, 40], [70, 40], [70, 70], [40, 70], [40, 40]]),
  ];
  const grid = { originX: -400, originZ: -400, step: 40, cols: 20, rows: 20, heights: new Float32Array(400).fill(5) };
  const area = {
    id: 'test', name: '测试', bbox: { south: 31.235, west: 121.494, north: 31.245, east: 121.506 }, origin, terrainStep: 40,
  };
  const city = compileDataset({ area, elements, grid, demSource: 'flat test' });
  const terrain = city.terrain;
  // The old main-thread measure: object segments from each edge, no width.
  const segments = [];
  for (const edge of city.roads.edges) {
    const p = edge.points;
    for (let k = 0; k + 5 < p.length; k += 3) segments.push({ ax: Math.fround(p[k]), az: Math.fround(p[k + 2]), bx: Math.fround(p[k + 3]), bz: Math.fround(p[k + 5]) });
  }
  const expected = distanceField(terrain, segments, 22, new Float32Array(terrain.cols * terrain.rows).fill(40));
  assert.ok(expected.some((d) => d < 22));

  const posted = [];
  const previous = { self: globalThis.self, fetch: globalThis.fetch };
  globalThis.self = { postMessage: (data) => posted.push(data) };
  globalThis.fetch = async () => new Response(JSON.stringify(city.roads));
  t.after(() => {
    globalThis.self = previous.self;
    globalThis.fetch = previous.fetch;
  });
  await import(`../../src/sim/worker.js?field=${Date.now()}`);
  const { originX, originZ, step, cols, rows } = terrain;
  await globalThis.self.onmessage({ data: { type: 'init', url: 'roads.json', grid: { originX, originZ, step, cols, rows } } });
  const ready = posted.find((m) => m.type === 'ready');
  assert.ok(ready, JSON.stringify(posted));
  assert.deepEqual(ready.nearRoad, expected);
});

test('trains keep moving: open lines run end to end and back with their carriages together', () => {
  const open = prepareLines({ lines: [{ ref: '2', points: [0, 5, 0, 1000, 5, 0, 1000, 5, 1400] }] })[0];
  assert.equal(open.loop, false);
  assert.equal(open.carriages, 4);
  const trains = createTrains([open]);
  assert.equal(trains.length, 3);
  const seen = new Set();
  for (let step = 0; step < 6000; step++) {
    stepTrains(trains, 0.1);
    for (const train of trains) {
      const poses = trainPoses(train);
      for (const p of poses) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.z), `step ${step}`);
      // Carriages stay 18 m apart along the track (never split across the line).
      for (let i = 1; i < poses.length; i++) {
        const gap = Math.hypot(poses[i].x - poses[i - 1].x, poses[i].z - poses[i - 1].z);
        assert.ok(gap <= 18 + 1e-6 && gap > 12, `gap ${gap} at step ${step}`);
      }
      // The leading carriage faces the way the train moves.
      const lead = poses[0];
      const behind = poses[1];
      assert.ok((lead.x - behind.x) * lead.dx + (lead.z - behind.z) * lead.dz > 0);
      seen.add(train.dir);
    }
  }
  assert.deepEqual([...seen].sort(), [-1, 1], 'trains turn back at the ends');
});

test('closed lines run round', () => {
  const loop = prepareLines({ lines: [{ ref: '4', points: [0, 0, 0, 400, 0, 0, 400, 0, 400, 0, 0, 400, 0, 0, 0] }] })[0];
  assert.equal(loop.loop, true);
  const [train] = createTrains([loop]);
  stepTrains([train], 1);
  assert.equal(train.dist, train.speed);
  for (let i = 0; i < 1000; i++) stepTrains([train], 0.5);
  assert.ok(train.dist >= 0 && train.dist < loop.length);
  assert.ok(trainPoses(train).every((p) => Number.isFinite(p.x)));
});

test('people turn back at the end of the pavement instead of jumping to its start', () => {
  const path = pathFromFlat([0, 0, 0, 30, 0, 0]);
  const person = { edge: { path, length: 30 }, dist: 29, speed: 1.2, dir: 1, side: 1, offset: 0.6, phase: 0 };
  const crowd = { people: [person] };
  let last = personPose(person);
  let turned = false;
  for (let i = 0; i < 2000; i++) {
    stepCrowd(crowd, 0.05);
    const now = personPose(person);
    // At most one step's walk between frames, and the same side of the pavement.
    assert.ok(Math.hypot(now.x - last.x, now.z - last.z) <= 1.2 * 0.05 + 1e-9, `jump at ${i}`);
    assert.ok(Math.abs(now.z - 0.6) < 1e-9);
    assert.ok(now.dx * (person.dir) > 0, 'faces the way it walks');
    if (person.dir < 0) turned = true;
    last = now;
  }
  assert.ok(turned);
});

test('boats shrink away at the ends of the river instead of jumping between them', () => {
  const centre = [];
  for (let z = -1600; z <= 1600; z += 50) centre.push([300 + Math.sin(z / 400) * 40, z]);
  for (const boats of [createBoats(2, centre), createBoats(2, null)]) {
    const last = boats.map((b) => boatPose(b, {}));
    for (let step = 0; step < 6000; step++) {
      stepBoats(boats, 0.1);
      boats.forEach((boat, i) => {
        const pose = boatPose(boat, {});
        assert.ok(pose.fade >= 0 && pose.fade <= 1);
        const moved = Math.hypot(pose.x - last[i].x, pose.z - last[i].z);
        // A wrap is a jump of the whole river; the boat is invisible on both sides of it.
        if (moved > 5) assert.ok(pose.fade < 0.05 && last[i].fade < 0.05, `visible jump of ${moved.toFixed(0)} m`);
        last[i] = pose;
      });
    }
  }
});

test('without a river centreline, boats keep only lanes that lie on water', () => {
  assert.equal(createBoats(2, null).length, 9);
  assert.equal(createBoats(2, null, { overWater: () => false }).length, 0);
  // Water only west of x = -800: the lane at -900 stays, -760 and -420 go.
  const boats = createBoats(2, null, { overWater: (x) => x < -800 });
  assert.equal(boats.length, 3);
  assert.ok(boats.every((b) => b.x === -900));
});

test('people walk around the centre of an area that is not the Bund', async () => {
  const { AREAS } = await import('../pipeline/config.mjs');
  const { BUND_ORIGIN, CENTRED_CROWD, createCrowd, inBundFrame } = await import('../../src/sim/crowd.js');
  assert.deepEqual(BUND_ORIGIN, AREAS.bund.origin);
  assert.ok(inBundFrame({ lon: AREAS.bund.origin[0], lat: AREAS.bund.origin[1] }));
  assert.ok(!inBundFrame({ lon: 121.47, lat: 31.23 }));
  // One pavement 1 km east of the centre: outside the Bund crowd window, inside a centred one.
  const nodes = [{ x: 1000, y: 4, z: 0 }, { x: 1000, y: 4, z: 200 }];
  const walks = [{ a: 0, b: 1, cls: 2, sidewalk: 3, points: [1000, 4, 0, 1000, 4, 200] }];
  const { prepareGraph } = await import('../../src/sim/traffic.js');
  const prepared = prepareGraph({ nodes, edges: [], walks });
  assert.equal(createCrowd(prepared).people.length, 0);
  assert.ok(createCrowd(prepared, { box: CENTRED_CROWD }).people.length > 0);
});

test('the tile worker meshes ponds at their own level, apart from the river, and keeps neon signs', () => {
  // Counter-clockwise with north up, as the tile format expects.
  const ring = (x0, z0, x1, z1) => [[x0, z0], [x0, z1], [x1, z1], [x1, z0]];
  const tile = {
    tx: 0,
    tz: 0,
    buildings: [],
    land: [
      { kind: LAND.WATER, rings: [ring(0, 0, 40, 40)] },
      { kind: LAND.WATER, rings: [ring(100, 100, 130, 120)], level: 3.4 },
    ],
    roads: { verts: new Float32Array(0), indices: new Uint32Array(0) },
    props: [{ kind: PROP.NEON, variant: 3, x: 5, y: 8, z: 5, rot: 0, scale: 1.7, extra: 8 }],
  };
  const bytes = encodeTile(tile);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const grid = { originX: -400, originZ: -400, step: 40, cols: 20, rows: 20, heights: new Float32Array(400).fill(5) };
  const built = buildTile(buffer, tileContext({ grid, waterLevel: 0.5, segments: [] }));
  assert.equal(built.ponds.length, 1);
  const [pond] = built.ponds;
  for (let i = 1; i < pond.position.length; i += 3) assert.ok(Math.abs(pond.position[i] - 3.4) < 0.02);
  assert.ok(Math.abs(pond.x - 115) < 1 && Math.abs(pond.z - 110) < 1);
  for (let i = 1; i < built.water.position.length; i += 3) assert.equal(built.water.position[i], 0.5);
  assert.ok(built.water.position.every((v, i) => i % 3 === 1 || v <= 40), 'the pond is not in the river mesh');
  assert.equal(built.props.neons.length, 1);
  assert.ok(tileTransferables(built).includes(pond.position.buffer));
});
