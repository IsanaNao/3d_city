import assert from 'node:assert/strict';
import test from 'node:test';
import { makeProjection } from '../../src/shared/geo.js';
import { approachIsGreen, carPose, createSim, prepareGraph, stepSim } from '../../src/sim/traffic.js';
import { decodeTile, encodeTile } from '../../src/shared/tileformat.js';
import { LAND, PROP } from '../../src/shared/kinds.js';
import { shopStreetLanes } from '../../src/sim/crowd.js';
import { bankQuays, cameraPresets, carveWater, collectEmbankments, compileDataset, inBundFrame, settleGround } from '../pipeline/compile.mjs';
import { liftAlong, parseCity } from '../pipeline/osm.mjs';
import { clipPolygon, finalizeRing, offsetPolyline, polygonArea, resamplePolyline } from '../pipeline/geom.mjs';
import { buildRoadGraph } from '../pipeline/graph.mjs';

test('the Lujiazui ring stays a low deck and a viaduct ramp slopes down', () => {
  const proj = makeProjection(121.5, 31.24);
  const ring = [];
  for (let i = 0; i <= 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    ring.push({ lat: 31.24 + Math.sin(a) * 0.00045, lon: 121.5 + Math.cos(a) * 0.0005 });
  }
  const parsed = parseCity([
    { type: 'way', id: 1, tags: { highway: 'footway', bridge: 'yes', layer: '3' }, geometry: ring },
    {
      type: 'way', id: 2,
      tags: { highway: 'trunk', bridge: 'yes', layer: '2', lanes: '2', name: '延安高架路' },
      geometry: [{ lat: 31.2336, lon: 121.47 }, { lat: 31.2336, lon: 121.484 }],
    },
    {
      type: 'way', id: 3,
      tags: { highway: 'trunk_link', bridge: 'yes', layer: '2', lanes: '1' },
      geometry: [{ lat: 31.2336, lon: 121.484 }, { lat: 31.2332, lon: 121.487 }],
    },
  ], proj, () => 4);
  const foot = parsed.roads.find((road) => road.ring);
  assert.ok(foot);
  assert.ok(foot.width >= 8);
  assert.ok(foot.lift > 5 && foot.lift < 8);
  const ramp = parsed.roads.find((road) => road.link);
  assert.equal(ramp.ramp, true);
  const lifts = liftAlong(ramp, ramp.points);
  assert.ok(lifts[0] > lifts.at(-1) + 4);
  assert.ok(lifts.at(-1) < 1);
});

test('resample keeps endpoints and inserts samples', () => {
  const pts = resamplePolyline([[0, 0], [25, 0]], 10);
  assert.equal(pts[0][0], 0);
  assert.equal(pts.at(-1)[0], 25);
  assert.ok(pts.length >= 3);
});

test('China drives on the right: eastbound traffic sits south of the centreline', () => {
  const lane = offsetPolyline([[0, 0], [80, 0]], 2.5);
  assert.ok(lane[0][1] > 2);
  assert.ok(lane[1][1] > 2);
  const northbound = offsetPolyline([[0, 0], [0, -80]], 2.5);
  assert.ok(northbound[0][0] > 2, 'northbound right-hand lane is to the east');
});

test('shared tile edges do not grow an interior wall', () => {
  const tile = { minX: 256, maxX: 512, minZ: -256, maxZ: 256 };
  const area = { minX: -1000, maxX: 1000, minZ: -1000, maxZ: 1000 };
  const clipped = clipPolygon([[250, -8], [270, -8], [270, 8], [250, 8]], tile);
  const ring = finalizeRing(clipped, tile, area, true);
  assert.ok(ring.flags.includes(1));
  assert.ok(ring.points.some((p) => Math.abs(p[0] - 256) < 0.05));
});

test('a one-way road has a single direction and a signal holds eastbound traffic', () => {
  const graph = buildRoadGraph([
    {
      points: [[0, 0], [100, 0]],
      y: [4, 4],
      width: 12,
      speed: 10,
      cls: 1,
      oneway: true,
      drive: true,
      bridge: false,
    },
    {
      points: [[100, 0], [100, -40]],
      y: [4, 4],
      width: 12,
      speed: 10,
      cls: 1,
      oneway: false,
      drive: true,
      bridge: false,
    },
  ], [{ x: 100, z: 0 }]);
  const east = graph.edges.filter((edge) => edge.a !== undefined);
  const fromOrigin = graph.edges.filter((edge) => {
    const x0 = edge.points[0];
    const z0 = edge.points[2];
    return Math.hypot(x0, z0) < 5;
  });
  assert.equal(fromOrigin.length, 1);
  assert.ok(fromOrigin[0].points[2] > 1);
  void east;

  const simGraph = prepareGraph({ nodes: graph.nodes, edges: graph.edges });
  const sim = createSim(simGraph, { count: 1, seed: 2 });
  const edge = simGraph.edges.findIndex((item) => item.b === fromOrigin[0].b && item.length > 50);
  sim.cars[0].edge = edge;
  sim.cars[0].dist = 88;
  sim.cars[0].speed = 8;
  sim.time = 0;
  assert.equal(approachIsGreen(simGraph.edges[edge].head1, 0), false);
  // Stay inside the first 7s red phase for east-west traffic.
  for (let i = 0; i < 40; i++) stepSim(sim, 0.1);
  assert.equal(sim.cars[0].edge, edge);
  assert.ok(sim.cars[0].dist < 96);

  sim.time = 7;
  sim.cars[0].dist = 70;
  sim.cars[0].speed = 10;
  for (let i = 0; i < 40; i++) stepSim(sim, 0.1);
  assert.ok(sim.cars[0].edge !== edge || sim.cars[0].dist > 90);
});

test('at a red light cars stop on the line or clear the junction, and never move backwards', () => {
  const graph = buildRoadGraph([
    { points: [[0, 0], [100, 0]], y: [4, 4], width: 12, speed: 10, cls: 1, oneway: true, drive: true, bridge: false },
    { points: [[100, 0], [100, -40]], y: [4, 4], width: 12, speed: 10, cls: 1, oneway: false, drive: true, bridge: false },
  ], [{ x: 100, z: 0 }]);
  const simGraph = prepareGraph({ nodes: graph.nodes, edges: graph.edges });
  const edge = simGraph.edges.findIndex((item) => item.length > 50 && Math.hypot(item.path.pts[0].x, item.path.pts[0].z) < 5);
  const length = simGraph.edges[edge].length;
  const line = length - 6.5;
  // Start positions from far back to just short of the node, at several speeds.
  for (const dist of [40, 70, 80, line - 6, line - 3, line - 1, line + 1, line + 4]) {
    for (const speed of [0, 4, 8, 11]) {
      const sim = createSim(simGraph, { count: 1, seed: 2 });
      const car = sim.cars[0];
      Object.assign(car, { edge, dist, speed, stopping: false });
      sim.time = 0.2; // red for east-west traffic until 7 s
      let last = dist;
      let stopped = false;
      for (let i = 0; i < 60 && sim.time < 6.9; i++) {
        stepSim(sim, 1 / 30);
        if (car.edge !== edge) break;
        assert.ok(car.dist >= last - 1e-9, `moved back from ${last} to ${car.dist} (start ${dist}, ${speed} m/s)`);
        if (car.stopping) stopped = true;
        if (stopped) assert.ok(car.dist <= line + 1e-6, `passed the line while stopping (start ${dist}, ${speed} m/s)`);
        last = car.dist;
      }
      // Past the line there is no stopping any more: the car clears the junction.
      if (dist > line && speed > 0) assert.equal(stopped, false, `start ${dist}`);
    }
  }
});

test('a car at a dead end comes back in at an entry to the area, not mid-street', () => {
  // A one-way street into the area that ends inside it, and a two-way street elsewhere.
  const graph = buildRoadGraph([
    { points: [[0, 0], [100, 0]], y: [4, 4], width: 10, speed: 10, cls: 2, oneway: true, drive: true, bridge: false },
    { points: [[0, 200], [300, 200]], y: [4, 4], width: 10, speed: 10, cls: 2, oneway: false, drive: true, bridge: false },
  ], []);
  const simGraph = prepareGraph({ nodes: graph.nodes, edges: graph.edges });
  assert.equal(simGraph.entries.length, 1, 'only the one-way street enters the area');
  const entry = simGraph.entries[0];
  const sim = createSim(simGraph, { count: 1, seed: 3 });
  const car = sim.cars[0];
  Object.assign(car, { edge: entry, dist: simGraph.edges[entry].length - 0.5, speed: 10 });
  stepSim(sim, 0.1);
  assert.equal(car.edge, entry);
  assert.ok(car.dist < 1, `re-entered at ${car.dist}`);
  // A blocked car waits off the map until the entrance clears.
  const two = createSim(simGraph, { count: 2, seed: 3 });
  Object.assign(two.cars[0], { edge: entry, dist: 2, speed: 0 });
  Object.assign(two.cars[1], { edge: entry, dist: simGraph.edges[entry].length - 0.5, speed: 10 });
  stepSim(two, 0.1);
  assert.equal(carPose(two, two.cars[1]), null);
  two.cars[0].dist = 15;
  stepSim(two, 0.1);
  assert.equal(two.cars[1].edge, entry);
  assert.equal(two.cars[1].dist, 0);
  // Two cars reaching the dead end in the same step do not both come in at the entry.
  const pair = createSim(simGraph, { count: 2, seed: 3 });
  for (const car of pair.cars) Object.assign(car, { edge: entry, dist: simGraph.edges[entry].length - 0.5, speed: 10 });
  stepSim(pair, 0.1);
  assert.equal(pair.cars.filter((c) => c.edge === entry && c.dist < 12).length, 1);
  assert.equal(pair.cars.filter((c) => carPose(pair, c) === null).length, 1);
});

test('a few metres of street between two others keep the network joined', () => {
  // Two-way street, then a 3 m one-way connector, then a one-way street.
  const graph = buildRoadGraph([
    { points: [[-200, 0], [0, 0]], y: [4, 4], width: 10, speed: 10, cls: 2, oneway: false, drive: true, bridge: false },
    { points: [[0, 0], [3, 0]], y: [4, 4], width: 10, speed: 10, cls: 2, oneway: true, drive: true, bridge: false },
    { points: [[3, 0], [200, 0]], y: [4, 4], width: 10, speed: 10, cls: 2, oneway: true, drive: true, bridge: false },
  ], []);
  const simGraph = prepareGraph({ nodes: graph.nodes, edges: graph.edges });
  // The connector used to be dropped, which made the last street an entry in
  // the middle of the city and the first one's end a dead end.
  assert.ok(simGraph.edges.some((e) => e.length < 4));
  assert.deepEqual(simGraph.entries, []);
  // A car drives from the first street over the connector onto the last.
  const sim = createSim(simGraph, { count: 1, seed: 1 });
  const first = simGraph.edges.findIndex((e) => e.oneway !== true && simGraph.nodes[e.a].x < -100);
  const last = simGraph.edges.findIndex((e) => simGraph.nodes[e.a].x > 1 && simGraph.nodes[e.a].x < 5);
  Object.assign(sim.cars[0], { edge: first, dist: simGraph.edges[first].length - 1, speed: 10 });
  const seen = new Set();
  for (let i = 0; i < 30; i++) { stepSim(sim, 0.05); seen.add(sim.cars[0].edge); }
  assert.ok(seen.has(last), `edges seen: ${[...seen]}`);
  assert.ok(Number.isFinite(carPose(sim, sim.cars[0]).x));
});

test('followers do not pass the car ahead', () => {
  const prepared = prepareGraph({
    nodes: [
      { x: 0, y: 0, z: 0, signal: 0 },
      { x: 200, y: 0, z: 0, signal: 0 },
    ],
    edges: [{ a: 0, b: 1, speed: 12, cls: 1, points: [0, 0, 0, 200, 0, 0] }],
  });
  const sim = createSim(prepared, { count: 2, seed: 1 });
  sim.cars[0].edge = 0;
  sim.cars[0].dist = 40;
  sim.cars[0].speed = 10;
  sim.cars[0].rate = 1;
  sim.cars[1].edge = 0;
  sim.cars[1].dist = 48;
  sim.cars[1].speed = 0;
  sim.cars[1].rate = 0;
  for (let i = 0; i < 40; i++) stepSim(sim, 0.1);
  const follower = sim.cars.find((car) => car.rate === 1);
  const leader = sim.cars.find((car) => car.rate === 0);
  assert.ok(follower.dist + 3 < leader.dist);
});

test('a tiny city compiles into decodable chunks', () => {
  const origin = [121.5, 31.24];
  const proj = makeProjection(origin[0], origin[1]);
  const ll = (x, z) => {
    const [lon, lat] = proj.unproject(x, z);
    return { lon, lat };
  };
  const way = (id, tags, coords) => ({
    type: 'way',
    id,
    tags,
    geometry: coords.map(([x, z]) => ll(x, z)),
  });
  const square = (x0, z0, x1, z1) => [[x0, z0], [x1, z0], [x1, z1], [x0, z1], [x0, z0]];
  const elements = [
    way(1, { building: 'office', name: '沿江办公楼', height: '40' }, square(-40, -20, -10, 16)),
    way(2, { building: 'yes', name: '上海中心大厦' }, square(80, -25, 110, 10)),
    way(3, { highway: 'primary', lanes: '4', oneway: 'yes' }, [[-120, 30], [120, 30]]),
    way(4, { highway: 'secondary', oneway: 'no' }, [[0, -80], [0, 90]]),
    { type: 'node', id: 9, lon: ll(0, 30).lon, lat: ll(0, 30).lat, tags: { highway: 'traffic_signals' } },
    way(5, { natural: 'water', name: '黄浦江' }, square(20, -70, 70, 70)),
    way(6, { leisure: 'park', name: '外滩公园' }, square(-90, -70, -50, -30)),
    way(7, { railway: 'subway', ref: '2', tunnel: 'yes' }, [[-15, -120], [-15, 120]]),
    way(8, { railway: 'subway', ref: '4', bridge: 'yes' }, [[-150, -100], [-150, 120]]),
    way(10, { railway: 'station', name: '陆家嘴' }, square(-140, -10, -130, 20)),
    // A U-shaped block: its centroid is in the open courtyard.
    // A shopping street with a shop row along its south side.
    way(12, { highway: 'pedestrian', name: '南京东路' }, [[-120, -160], [-40, -160]]),
    way(13, { building: 'retail', height: '24' }, square(-120, -175, -40, -166)),
    way(11, { building: 'office', height: '30' }, [[-120, 60], [-60, 60], [-60, 110], [-70, 110], [-70, 70], [-110, 70], [-110, 110], [-120, 110], [-120, 60]]),
  ];
  const grid = {
    originX: -400, originZ: -400, step: 40, cols: 20, rows: 20,
    heights: new Float32Array(400).fill(5),
  };
  const area = {
    id: 'test',
    name: '测试',
    description: '',
    bbox: { south: 31.235, west: 121.494, north: 31.245, east: 121.506 },
    origin,
    terrainStep: 40,
  };
  const city = compileDataset({ area, elements, grid, demSource: 'flat test' });
  assert.ok(city.manifest.counts.buildings >= 1);
  assert.ok(city.manifest.landmarks.some((item) => item.id === 'shanghai' && item.h >= 600));
  assert.ok(city.manifest.counts.tiles >= 1);
  assert.ok(city.roads.edges.some((edge) => edge.points.length >= 6));
  const east = city.roads.edges.find((edge) => edge.points[0] < -50 && edge.points[3] > edge.points[0]);
  assert.ok(east, 'eastbound edge exists');
  assert.ok(east.points[2] > 30, 'eastbound lane is south of z=30');
  // Underground metro and station outlines are not drawn; the viaduct is, on columns.
  assert.equal(city.rails.lines.length, 1);
  assert.equal(city.rails.lines[0].bridge, true);
  const piers = [...city.tiles.values()].flatMap((t) => t.props).filter((p) => Math.abs(p.x + 150) < 1);
  assert.ok(piers.length >= 4, `viaduct piers: ${piers.length}`);
  // Neon blade signs hang off the shop row, between it and the street.
  const neon = [...city.tiles.values()].flatMap((t) => t.props).filter((p) => p.kind === PROP.NEON);
  assert.ok(neon.length >= 4, `neon signs: ${neon.length}`);
  for (const sign of neon) {
    assert.ok(sign.z < -160 && sign.z > -166, `sign off the facade at z=${sign.z}`);
    assert.ok(sign.y - sign.extra / 2 > 4, 'sign clears the shopfronts');
  }
  assert.deepEqual(city.manifest.shopStreets.map((st) => st.name), ['南京东路']);
  const lanes = shopStreetLanes(city.manifest.shopStreets, () => 3);
  assert.equal(lanes.length, 4);
  assert.ok(lanes.every((lane) => lane.points[1] === 3.05 && lane.weight > 1));
  // No plant room or tank stands in the U's open courtyard.
  const floating = [...city.tiles.values()].flatMap((t) => t.props)
    .filter((p) => p.y > 20 && p.x > -110 && p.x < -70 && p.z > 72 && p.z < 110);
  assert.equal(floating.length, 0);
  assert.ok(city.manifest.waterLevel != null);
  // The primary road runs across the water at z=30; its grade does not
  // spread over the channel and fill it back in.
  const t = city.terrain;
  const under = t.heights[Math.round((40 - t.originZ) / t.step) * t.cols + Math.round((40 - t.originX) / t.step)];
  assert.ok(under < city.manifest.waterLevel, `bed under the road at ${under}`);
  assert.equal(typeof city.manifest.tileVersion, 'number');
  assert.ok(Array.isArray(city.manifest.bridges));
  const tile = city.tiles.values().next().value;
  const bytes = encodeTileSafe(tile);
  assert.ok(bytes.length > 32);
});

test('odd OSM input compiles to finite geometry instead of throwing', () => {
  const origin = [121.5, 31.24];
  const proj = makeProjection(origin[0], origin[1]);
  const ll = (p) => {
    if (!p) return p;
    const [lon, lat] = proj.unproject(p[0], p[1]);
    return { lon, lat };
  };
  let id = 1;
  const way = (tags, coords) => ({ type: 'way', id: id++, tags, geometry: coords && coords.map(ll) });
  const square = (x0, z0, x1, z1) => [[x0, z0], [x1, z0], [x1, z1], [x0, z1], [x0, z0]];
  const elements = [
    way({ highway: 'primary' }, [[-150, 30], [150, 30]]),
    way({ building: 'yes', height: '20' }, square(-60, -20, -30, 10)),
    // Overpass gives null for a node it could not place; a hole in the ring
    // used to throw and stop the whole compile.
    way({ building: 'yes', height: '20' }, [[0, 40], null, [30, 70], [0, 70], [0, 40]]),
    way({ highway: 'secondary' }, [[-100, -60], null, [100, -60]]),
    { type: 'way', id: id++, tags: { building: 'yes' } },
    way({ building: 'yes' }, []),
    way({ building: 'yes' }, [[0, 0], [10, 0]]),
    way({ building: 'yes' }, [[0, 0], [0, 0], [0, 0], [0, 0]]),
    way({ building: 'yes' }, [[-90, -90], [-70, -70], [-90, -70], [-70, -90], [-90, -90]]),
    ...['5;7', '10 m', '-3', 'NaN', '1e9', '', 'abc', '30 ft', 'Infinity'].map((h, i) => way({ building: 'yes', height: h }, square(-150 + i * 30, 100, -130 + i * 30, 120))),
    ...['-2', '0', '3.5', 'x', '1e6'].map((l, i) => way({ building: 'yes', 'building:levels': l }, square(-150 + i * 30, 140, -130 + i * 30, 160))),
    way({ building: 'yes', height: '10', min_height: '30' }, square(60, 100, 90, 130)),
    way({ highway: 'primary', lanes: '99', layer: 'x', bridge: 'yes' }, [[-150, -100], [150, -100]]),
    way({ highway: 'primary' }, [[-150, -110]]),
    way({ railway: 'subway', ref: '2' }, [[0, 0], [0, 0]]),
    { type: 'node', id: id++, lat: Number.NaN, lon: 121.5, tags: { highway: 'traffic_signals' } },
    { type: 'node', id: id++, tags: { highway: 'traffic_signals' } },
    { type: 'relation', id: id++, tags: { type: 'multipolygon', building: 'yes' }, members: [{ type: 'way', role: 'outer' }, { type: 'way', role: 'outer', geometry: [] }] },
  ];
  const grid = { originX: -400, originZ: -400, step: 40, cols: 20, rows: 20, heights: new Float32Array(400).fill(5) };
  const area = { id: 'odd', name: '测试', description: '', bbox: { south: 31.235, west: 121.494, north: 31.245, east: 121.506 }, origin, terrainStep: 40 };
  const city = compileDataset({ area, elements, grid, demSource: 'flat test' });
  assert.ok(city.manifest.counts.buildings >= 15);
  let numbers = 0;
  const finite = (value, where) => {
    if (typeof value === 'number') { numbers++; assert.ok(Number.isFinite(value), where); return; }
    if (ArrayBuffer.isView(value)) { for (const v of value) { numbers++; assert.ok(Number.isFinite(v), where); } return; }
    if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) finite(v, `${where}.${k}`);
  };
  for (const tile of city.tiles.values()) finite(decodeTile(encodeTileSafe(tile)), 'tile');
  finite(city.roads, 'roads');
  assert.ok(numbers > 1000);
});

test('building spikes in the elevation grid settle back to street level', () => {
  const cols = 8;
  const rows = 8;
  const heights = new Float32Array(cols * rows).fill(4);
  heights[3 * cols + 3] = 90;
  heights[3 * cols + 4] = 80;
  const grid = { originX: 0, originZ: 0, step: 10, cols, rows, heights };
  const ring = [[25, 25], [45, 25], [45, 45], [25, 45]];
  const settled = settleGround(grid, [ring]);
  assert.ok(settled.heights[3 * cols + 3] < 12);
  assert.equal(settled.heights[0], 4);
});

test('a sloped river is cut to one bed and the smeared bank is raised', () => {
  const cols = 24;
  const rows = 16;
  const step = 8;
  const heights = new Float32Array(cols * rows);
  heights.fill(12);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = c * step;
      const z = r * step;
      if (x > 60 && x < 120 && z > 12 && z < 100) heights[r * cols + c] = 7 - (x - 64) * 0.12;
    }
  }
  heights[1] = 14;
  heights[2 * cols + 6] = 3;
  const grid = { originX: 0, originZ: 0, step, cols, rows, heights };
  const hydro = carveWater(grid, [{ rings: [[[64, 16], [112, 16], [112, 96], [64, 96]]] }]);
  // The surface sits a promenade's height under the bank, not at the DEM's river reading.
  assert.ok(Math.abs(hydro.bank - hydro.waterLevel - 5.5) < 0.01, `freeboard ${hydro.bank - hydro.waterLevel}`);
  const bed = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = c * step;
      const z = r * step;
      if (x > 70 && x < 104 && z > 24 && z < 88) bed.push(heights[r * cols + c]);
    }
  }
  assert.ok(bed.length > 8);
  assert.ok(bed.every((h) => Math.abs(h - bed[0]) < 0.001));
  assert.ok(bed[0] < hydro.waterLevel);
  assert.equal(heights[1], 14);
  assert.ok(heights[2 * cols + 6] > 8);
});

test('Suzhou Creek is buffered into water and the Huangpu centreline is not', () => {
  const proj = makeProjection(0, 0);
  const line = (id, name, lon1) => ({
    type: 'way',
    id,
    tags: { waterway: 'river', name },
    geometry: [
      { lon: 0, lat: 0 },
      { lon: lon1 * 0.5, lat: 0.0001 },
      { lon: lon1, lat: 0 },
    ],
  });
  const creek = parseCity([line(1, '苏州河', 0.008)], proj, () => 4);
  const water = creek.land.filter((f) => f.kind === LAND.WATER);
  assert.equal(water.length, 1);
  assert.ok(polygonArea(water[0].rings[0]) > 4000);
  const huangpu = parseCity([line(2, '黄浦江', 0.01)], proj, () => 4);
  assert.equal(huangpu.land.length, 0);
});

test('the Bund and Lujiazui shores keep a hard embankment where a park meets the water', () => {
  const water = {
    kind: LAND.WATER,
    rings: [[[-1300, -200], [-700, -200], [-700, 200], [-1300, 200]]],
  };
  const lines = collectEmbankments([water]);
  assert.ok(lines.some((line) => line.id === 'bund' && line.width >= 40 && line.points.length >= 2));
  assert.ok(lines.some((line) => line.id === 'lujiazui' && line.points.length >= 2));
  const park = {
    kind: LAND.PARK,
    rings: [[[-1450, -260], [-1120, -260], [-1120, 260], [-1450, 260]]],
  };
  const kept = collectEmbankments([water, park]);
  assert.ok(kept.some((line) => line.id === 'bund' && line.width >= 40));
  assert.ok(kept.some((line) => line.id === 'lujiazui'));
  // The same water in an area centred elsewhere is no Bund.
  assert.deepEqual(collectEmbankments([water], { bundFrame: false }), []);
  assert.ok(inBundFrame([121.4978, 31.239]));
  assert.ok(!inBundFrame([121.47, 31.23]));
  // Its whole outline is then a paved bank, with no frontage gaps.
  const elsewhere = [{ ...water, rings: [water.rings[0].map((p) => [...p])] }];
  const inFrame = [{ ...water, rings: [water.rings[0].map((p) => [...p])] }];
  assert.ok(bankQuays(elsewhere, { bundFrame: false }) > bankQuays(inFrame));
});

test('a wide channel grows a paved bank on the land side', () => {
  const land = [{ kind: LAND.WATER, rings: [[[0, 0], [500, 0], [500, 500], [0, 500]]] }];
  const n = bankQuays(land);
  assert.ok(n > 8);
  assert.ok(land.some((f) => f.kind === LAND.PLAZA));
  const plaza = land.find((f) => f.kind === LAND.PLAZA);
  assert.ok(polygonArea(plaza.rings[0]) > 20);
});

function encodeTileSafe(tile) {
  const bytes = encodeTile(tile);
  const back = decodeTile(bytes);
  assert.equal(back.tx, tile.tx);
  assert.equal(back.buildings.length, tile.buildings.length);
  return bytes;
}

test('worker pose buffers match the simulation and segments cover every edge', async () => {
  const { CAR_STRIDE, PERSON_STRIDE, createStreets, roadSegmentBuffer, stepStreets, writeCarPoses, writePersonPoses } = await import('../../src/sim/poses.js');
  const { carPose } = await import('../../src/sim/traffic.js');
  const line = (a, b, x0, x1) => ({ a, b, cls: 3, speed: 12, points: [x0, 0, 0, (x0 + x1) / 2, 0, 0, x1, 0, 0] });
  const roads = {
    nodes: [{ x: 0, y: 0, z: 0, signal: 0 }, { x: 600, y: 0, z: 0, signal: 0 }],
    edges: [line(0, 1, 0, 600), line(1, 0, 600, 0)],
    walks: [{ points: [0, 0, 5, 600, 0, 5] }],
  };
  const streets = createStreets(roads);
  assert.ok(streets.sim.cars.length >= 12);
  stepStreets(streets, 0.5);
  const cars = writeCarPoses(streets.sim, new Float32Array(streets.sim.cars.length * CAR_STRIDE));
  const p = carPose(streets.sim, streets.sim.cars[3]);
  assert.ok(Math.abs(cars[3 * CAR_STRIDE] - p.x) < 1e-3);
  assert.ok(Math.abs(cars[3 * CAR_STRIDE + 2] - p.z) < 1e-3);
  if (streets.crowd.people.length) {
    const people = writePersonPoses(streets.crowd, new Float32Array(streets.crowd.people.length * PERSON_STRIDE));
    assert.ok(Number.isFinite(people[0]));
  }
  assert.equal(roadSegmentBuffer(roads).length, 2 * 2 * 4);
});

test('the river carries big lit cruise boats as well as launches', async () => {
  const { createBoats, boatPose } = await import('../../src/sim/crowd.js');
  const line = Array.from({ length: 40 }, (_, i) => [-880, -1200 + i * 60]);
  const boats = createBoats(0.45, line);
  const cruise = boats.filter((b) => b.cruise);
  assert.ok(cruise.length >= 6, `${cruise.length} cruise boats`);
  assert.ok(boats.length - cruise.length >= 6, 'launches stay on the river too');
  // Every boat sits on the water, inside the channel.
  for (const b of boats) {
    const p = boatPose(b);
    assert.ok(Math.abs(p.y - 0.6) < 0.5);
    assert.ok(Math.abs(p.x + 880) < 120, `boat at x ${p.x}`);
  }
});

test('promenade strollers walk both ways and favour the Bund', async () => {
  const { createPromenade, personPose, stepCrowd } = await import('../../src/sim/crowd.js');
  const lane = (x, bund) => ({ bund, points: [x, 8, -600, x, 8, 0, x, 8, 600] });
  const crowd = createPromenade([lane(-1100, true), lane(-700, false)], { count: 500 });
  const onBund = crowd.people.filter((p) => personPose(p).x < -900).length;
  assert.ok(onBund > crowd.people.length * 0.7, `${onBund} of ${crowd.people.length} on the Bund`);
  const before = crowd.people.map((p) => personPose(p).z);
  stepCrowd(crowd, 2);
  const moves = crowd.people.map((p, i) => personPose(p).z - before[i]).filter((d) => Math.abs(d) < 10);
  assert.ok(moves.some((d) => d > 0.5) && moves.some((d) => d < -0.5), 'people walk both ways');
  assert.ok(crowd.people.every((p) => Math.abs(personPose(p).y - 8) < 0.2), 'on the deck');
});

test('close views are named after the Bund and Lujiazui only when the area holds them', () => {
  const bounds = { minX: -500, maxX: 500, minZ: -500, maxZ: 500 };
  const tower = [{ topY: 200, baseY: 0, centroid: [10, 20] }];
  const names = (bbox) => cameraPresets(tower, bounds, bbox).map((p) => `${p.id}:${p.name}`);
  assert.deepEqual(names({ south: 31.1985, west: 121.4685, north: 31.2665, east: 121.5565 }), ['overview:俯瞰', 'bund:外滩', 'lujiazui:陆家嘴']);
  // People's Square: neither.
  assert.deepEqual(names({ south: 31.225, west: 121.465, north: 31.240, east: 121.482 }), ['overview:俯瞰', 'west:西侧近景', 'southeast:东南近景']);
  // Pudong only.
  assert.deepEqual(names({ south: 31.225, west: 121.495, north: 31.245, east: 121.515 }).slice(1), ['west:西侧近景', 'lujiazui:陆家嘴']);
});

test('a single simulation step preserves distance over multiple short connectors', () => {
  const xs = [0, 20, 20.5, 21.25, 22, 100];
  const graph = prepareGraph({
    nodes: xs.map((x) => ({ x, y: 0, z: 0 })),
    edges: xs.slice(1).map((x, i) => ({
      a: i, b: i + 1, speed: 30, cls: 1, points: [xs[i], 0, 0, x, 0, 0],
    })),
  });
  assert.equal(graph.edges.length, 5);
  const sim = createSim(graph, { count: 1 });
  const [car] = sim.cars;
  Object.assign(car, { edge: 0, dist: 19.5, speed: 30, rate: 1 });
  stepSim(sim, 0.1);
  assert.equal(car.edge, 4);
  assert.equal(car.dist, 0.5);
  assert.equal(carPose(sim, car).x, 22.5);
});

test('a busy entrance cannot hide a free entrance even with repeated random picks', () => {
  const graph = prepareGraph({
    nodes: [{}, {}, {}, {}],
    edges: [0, 1].map((i) => ({
      a: i * 2, b: i * 2 + 1, speed: 10, cls: 2, points: [0, 0, 10 * i, 50, 0, 10 * i],
    })),
  });
  const sim = createSim(graph, { count: 2 });
  sim.rng = () => 0;
  Object.assign(sim.cars[0], { edge: 0, dist: 1, speed: 0 });
  Object.assign(sim.cars[1], { edge: 1, dist: 49.8, speed: 10 });
  stepSim(sim, 0.1);
  assert.equal(sim.cars[1].edge, 1);
  assert.equal(sim.cars[1].dist, 0);
});

test('queued cars eventually return in order without sharing an entrance', () => {
  const graph = prepareGraph({
    nodes: [{}, {}],
    edges: [{ a: 0, b: 1, speed: 14, cls: 2, points: [0, 0, 0, 60, 0, 0] }],
  });
  const sim = createSim(graph, { count: 60, seed: 9 });
  for (const car of sim.cars) Object.assign(car, { dist: 59.95, speed: 12 });
  const arrivals = [];
  for (let i = 0; i < 6000; i++) {
    stepSim(sim, 0.05);
    const entering = sim.cars.filter((car) => car.edge === 0 && car.dist === 0);
    assert.ok(entering.length <= 1);
    if (entering.length) arrivals.push(entering[0]);
  }
  assert.ok(arrivals.length > sim.cars.length);
  assert.deepEqual(arrivals.slice(0, sim.cars.length), sim.cars);
});
