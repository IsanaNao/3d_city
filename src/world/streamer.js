import * as THREE from 'three';
import {
  distanceField, embankmentSegments, hardBankHash, roadNearField, segmentsFromFlat,
} from '../shared/bank.js';
import { TILE, tileKey, tileOf } from '../shared/geo.js';
import { KIND, KIND_NAME, PROP } from '../shared/kinds.js';
import { decodeTerrain, sampleGrid } from '../shared/terrain.js';
import { VERSION as TILE_VERSION } from '../shared/tileformat.js';
import { buildTile, tileContext } from '../shared/tilebuild.js';
import { createBuildingMaterial, createGroundMaterial, createRoadMaterial, createWaterMaterial, pondMirrorUniforms } from './materials.js';
import { lampPools, lampScene } from './lamplight.js';
import { DETAIL_LAYER, WATER_LAYER } from './mirror.js';
import { createBridges } from './bridges.js';
import { createEmbankments } from './embankment.js';
import { LOCAL_AXIS_MATERIALS, createLandmarks } from './landmarks.js';
import { mergeAcross, mergeChildren } from './merge.js';
import { createCollisionIndex } from './collision.js';
import { createClusters } from './clusters.js';
import { createSkyline } from './outskirts.js';
import { buildTerrainChunks, repaintTerrain, updateTerrainLod } from './terrainlod.js';
import {
  cupolaMesh, instanceProps, lampGeometries, lampHeadMaterial, neonMesh, signMesh, signalGeometry, staticPropMesh, treeGeometry, treeGeometryFar,
} from './props.js';

// Beyond these distances (metres from the eye to the tile centre) the small
// props and the simple tree crowns are hidden.
const PROP_RANGE = 1100;
const TREE_RANGE = 2200;

// Tiles in flight at once. More only queues bytes behind each other and
// makes the far ones arrive before the near ones.
const MAX_INFLIGHT = 6;

function setAttr(geo, name, array, size) {
  geo.setAttribute(name, new THREE.BufferAttribute(array, size));
}

// Bounds measured in the tile worker; three.js would otherwise walk every
// vertex on the main thread for culling, picking and collision.
function setBounds(geo, b) {
  if (!b) return;
  geo.boundingBox = new THREE.Box3(new THREE.Vector3().fromArray(b.min), new THREE.Vector3().fromArray(b.max));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3().fromArray(b.center), b.radius);
}

function blockHash(ix, iz) {
  let n = Math.imul(ix, 374761393) + Math.imul(iz, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

// Each skyline box as a segment down its long axis, as wide as half its
// short side: enough to tell a courtyard from open ground.
function buildingSegments(skyline) {
  const out = [];
  const b = skyline?.boxes;
  const stride = skyline?.stride || 8;
  if (!b) return out;
  for (let k = 0; k + stride <= b.length; k += stride) {
    const [x, z, len, wid, ang] = [b[k], b[k + 1], b[k + 2], b[k + 3], b[k + 4]];
    const long = len >= wid;
    const half = (long ? len : wid) / 2 - (long ? wid : len) / 2;
    const ux = long ? Math.cos(ang) : -Math.sin(ang);
    const uz = long ? -Math.sin(ang) : -Math.cos(ang);
    out.push({ ax: x - ux * half, az: z - uz * half, bx: x + ux * half, bz: z + uz * half, width: Math.min(len, wid) / 2 });
  }
  return out;
}

function roadSegments(roads) {
  const out = [];
  // From the traffic worker: a flat ax az bx bz buffer.
  if (roads?.segments) return segmentsFromFlat(roads.segments);
  for (const edge of roads?.edges || []) {
    const p = edge.points;
    if (!p || p.length < 6) continue;
    for (let k = 0; k + 5 < p.length; k += 3) out.push({ ax: p[k], az: p[k + 2], bx: p[k + 3], bz: p[k + 5] });
  }
  return out;
}

// The terrain sheet: positions now, colours painted by paintTerrain. The
// first paint runs before roads.json has arrived; a second one adds the
// pavement beside the carriageways once it has.
function terrainSheet(grid, waterLevel, embankments, skyline) {
  const { originX, originZ, step, cols, rows, heights } = grid;
  const segments = embankmentSegments(embankments);
  const onPromenade = hardBankHash(segments);
  const bank = distanceField(grid, segments, 4, new Float32Array(cols * rows).fill(1e9));
  const nearBuilding = distanceField(grid, buildingSegments(skyline), 40, new Float32Array(cols * rows).fill(60));
  const pos = new Float32Array(cols * rows * 3);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      pos[i * 3] = originX + c * step;
      pos[i * 3 + 1] = heights[i];
      pos[i * 3 + 2] = originZ + r * step;
    }
  }
  const yOf = (i) => pos[i * 3 + 1];
  const keepCell = (a, b, d, e) => {
    const drop = Math.max(yOf(a), yOf(b), yOf(d), yOf(e)) - Math.min(yOf(a), yOf(b), yOf(d), yOf(e));
    if (drop <= 4.5) return true;
    const mx = (pos[a * 3] + pos[b * 3] + pos[d * 3] + pos[e * 3]) / 4;
    const mz = (pos[a * 3 + 2] + pos[b * 3 + 2] + pos[d * 3 + 2] + pos[e * 3 + 2]) / 4;
    // The flood wall closes this gap. A park bank is not in the hash, so its slope stays.
    return !onPromenade(mx, mz, 10);
  };
  return {
    grid, pos, col: new Float32Array(cols * rows * 3), bank, nearBuilding, cols, rows, step, keepCell, skyline,
    wet: Number.isFinite(waterLevel) ? waterLevel : -1e9,
  };
}

// One cover for each street block, chosen from the buildings that stand in
// it: an estate of homes gets lawns between its slabs with paths around
// them, offices, shops and the densely built old city stand in paved yards, and a block with no
// buildings is a green, scrub or the odd car park. A hash per block picks
// the shade, so neighbouring blocks still differ.
const OPEN = 0;
const ESTATE = 1;
const YARD = 2;
function plotCovers(sheet, plots) {
  const { grid, skyline } = sheet;
  let count = 0;
  for (let i = 0; i < plots.length; i++) if (plots[i] >= count) count = plots[i] + 1;
  const homes = new Uint16Array(count);
  const others = new Uint16Array(count);
  const built = new Float32Array(count);
  const size = new Uint32Array(count);
  for (let i = 0; i < plots.length; i++) if (plots[i] >= 0) size[plots[i]]++;
  const b = skyline?.boxes;
  const stride = skyline?.stride || 8;
  for (let k = 0; b && k + stride <= b.length; k += stride) {
    const c = Math.round((b[k] - grid.originX) / grid.step);
    const r = Math.round((b[k + 1] - grid.originZ) / grid.step);
    if (c < 0 || r < 0 || c >= grid.cols || r >= grid.rows) continue;
    const id = plots[r * grid.cols + c];
    if (id < 0) continue;
    // Most blocks of flats are tagged only building=yes.
    const kind = b[k + 7];
    built[id] += b[k + 2] * b[k + 3];
    if (kind === KIND.RESIDENTIAL || kind === KIND.OTHER) homes[id]++;
    else others[id]++;
  }
  const cover = new Uint8Array(count);
  for (let id = 0; id < count; id++) {
    if (!homes[id] && !others[id]) cover[id] = OPEN;
    // A block more than a third built over is the old dense city: lanes and
    // yards, not lawns.
    else if (built[id] > 0.35 * size[id] * grid.step * grid.step) cover[id] = YARD;
    else cover[id] = homes[id] >= others[id] ? ESTATE : YARD;
  }
  return cover;
}

// Bare terrain used to be one grey. Paint pavement beside carriageways and a
// patchwork of turf and yards in the blocks; parks and plazas still overlay it.
function paintTerrain(sheet, roads) {
  const { grid, pos, col, bank, nearBuilding, wet } = sheet;
  // The traffic worker sends this field with its first reply. Measuring it
  // here took a large share of a frame on a city-sized grid.
  const nearRoad = roads?.nearRoad?.length === grid.cols * grid.rows ? roads.nearRoad : roadNearField(grid, roadSegments(roads));
  const n = grid.cols * grid.rows;
  const plots = roads?.plots?.length === n ? roads.plots : null;
  const cover = plots ? plotCovers(sheet, plots) : null;
  for (let i = 0; i < n; i++) {
    const x = pos[i * 3];
    const y = pos[i * 3 + 1];
    const z = pos[i * 3 + 2];
    const shade = 0.94 + 0.08 * blockHash(Math.floor(x / 18), Math.floor(z / 18));
    let cr;
    let cg;
    let cb;
    if (y < wet + 0.35) {
      cr = 0.1; cg = 0.18; cb = 0.2;
    } else if (bank[i] < 2) {
      cr = 0.62; cg = 0.58; cb = 0.52;
    } else if (nearRoad[i] < 16) {
      const t = Math.min(1, nearRoad[i] / 16);
      cr = 0.5 + 0.08 * t;
      cg = 0.48 + 0.08 * t;
      cb = 0.45 + 0.06 * t;
    } else if (plots && plots[i] >= 0) {
      const id = plots[i];
      const h = blockHash(id, 17);
      const kind = cover[id];
      if (kind === OPEN) {
        if (h < 0.5) { cr = 0.4; cg = 0.5; cb = 0.31; }
        else if (h < 0.75) { cr = 0.44; cg = 0.52; cb = 0.33; }
        else if (h < 0.88) { cr = 0.52; cg = 0.45; cb = 0.33; }
        else { cr = 0.56; cg = 0.55; cb = 0.51; }
      } else if (kind === ESTATE && nearBuilding[i] > 4) {
        // the lawns between the slabs
        if (h < 0.6) { cr = 0.39; cg = 0.5; cb = 0.3; }
        else { cr = 0.44; cg = 0.52; cb = 0.33; }
      } else if (kind === ESTATE) {
        cr = 0.6; cg = 0.58; cb = 0.53;
      } else if (h < 0.45) { cr = 0.6; cg = 0.58; cb = 0.53; }
      else if (h < 0.8) { cr = 0.54; cg = 0.53; cb = 0.5; }
      else { cr = 0.65; cg = 0.61; cb = 0.55; }
    } else if (nearBuilding[i] > 26) {
      // Open ground away from any building: the lawns between estate slabs,
      // verges and vacant lots. Mostly scrubby turf, some bare earth, and
      // only the odd car park, rather than acres of paving.
      const h = blockHash(Math.floor(x / 40) + 7, Math.floor(z / 40) - 3);
      if (h < 0.45) { cr = 0.4; cg = 0.5; cb = 0.31; }
      else if (h < 0.7) { cr = 0.47; cg = 0.53; cb = 0.36; }
      else if (h < 0.85) { cr = 0.52; cg = 0.45; cb = 0.33; }
      else { cr = 0.56; cg = 0.55; cb = 0.51; }
    } else {
      // Inner Shanghai is mostly paved: courtyards, car parks and lanes, with
      // some turf. Real parks and greens come from OSM polygons on top.
      const h = blockHash(Math.floor(x / 32), Math.floor(z / 32));
      if (h < 0.2) { cr = 0.38; cg = 0.5; cb = 0.3; }
      else if (h < 0.3) { cr = 0.46; cg = 0.52; cb = 0.36; }
      else if (h < 0.7) { cr = 0.6; cg = 0.58; cb = 0.53; }
      else if (h < 0.9) { cr = 0.52; cg = 0.51; cb = 0.48; }
      else { cr = 0.66; cg = 0.62; cb = 0.55; }
    }
    col[i * 3] = cr * shade;
    col[i * 3 + 1] = cg * shade;
    col[i * 3 + 2] = cb * shade;
  }
  return sheet;
}

// Tiles compiled by older code cannot be read. Every tile used to fail and
// retry for ever behind a "loading failed, retrying" status; say once what
// to do instead. Manifests from before the field was added hold version 3.
export function checkTileVersion(manifest) {
  const version = manifest.tileVersion ?? 3;
  if (version === TILE_VERSION) return;
  const error = new Error(`tile version ${version}, expected ${TILE_VERSION}`);
  const command = manifest.id && manifest.id !== 'bund' ? `npm run compile -- --area=${manifest.id}` : 'npm run compile';
  error.problem = [
    '城市数据需要重新编译',
    `这份数据是旧版代码编译的（瓦片格式 ${version}，现在的代码读取格式 ${TILE_VERSION}）。在项目目录运行 ${command}，然后刷新页面。`,
  ];
  throw error;
}

export async function loadCity(area, base) {
  const root = `${base}tiles/${area}/`;
  const manifest = await fetch(`${root}manifest.json`).then((r) => {
    if (!r.ok) throw new Error(`没有找到 ${area} 的 manifest`);
    return r.json();
  });
  checkTileVersion(manifest);
  // The ~15 MB road graph is fetched and parsed by the traffic worker.
  const get = (name) => fetch(`${root}${name}`).then((r) => {
    if (!r.ok) throw new Error(`${name} 返回 ${r.status}`);
    return r;
  });
  const [terrainBuf, rails] = await Promise.all([
    get('terrain.tile').then((r) => r.arrayBuffer()),
    // The city stands without its railways.
    get('rails.json').then((r) => r.json()).catch((error) => {
      console.warn('No railways:', error);
      return { lines: [] };
    }),
  ]);
  // The stand-in skyline is optional; an older compile has none.
  const skyline = await fetch(`${root}skyline.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return { manifest, terrain: decodeTerrain(terrainBuf), rails, skyline, root };
}

// Tiles are fetched and meshed by a small pool of workers. If workers are
// unavailable the same code runs here, one tile per task.
function createTileLoader(onTile, onFailed) {
  const pool = [];
  const owner = new Map();
  let contextData = null;
  let ctx = null;
  let next = 0;

  function retire(worker, event) {
    const index = pool.indexOf(worker);
    if (index < 0) return;
    pool.splice(index, 1);
    worker.terminate();
    console.warn('Tile worker stopped:', event.message || event.type);
    // Release only this worker's slots. The next view update reschedules
    // still-wanted tiles on surviving workers or the main thread.
    for (const [key, active] of owner) {
      if (active !== worker) continue;
      owner.delete(key);
      onFailed(key, true, '');
    }
  }

  try {
    // Each worker holds a copy of the terrain grid for draping land.
    const count = Math.max(1, Math.min(2, (globalThis.navigator?.hardwareConcurrency || 2) - 1));
    for (let i = 0; i < count; i++) {
      const worker = new Worker(new URL('./tileworker.js', import.meta.url), { type: 'module' });
      worker.onmessage = (event) => {
        const msg = event.data;
        if (owner.get(msg.key) !== worker) return;
        owner.delete(msg.key);
        if (msg.type === 'tile') onTile(msg.key, msg.result);
        else onFailed(msg.key, msg.cancelled, msg.message);
      };
      worker.onerror = worker.onmessageerror = (event) => retire(worker, event);
      pool.push(worker);
    }
  } catch (error) {
    console.warn('Tile workers unavailable, meshing on the main thread:', error);
    for (const worker of pool) worker.terminate();
    pool.length = 0;
  }
  const local = new Map();
  return {
    init(city) {
      contextData = city;
      // Structured cloning already copies the terrain, leaving the original
      // available for a late fallback if a worker fails to load.
      for (const worker of pool) worker.postMessage({ type: 'init', ...city });
    },
    request(key, url) {
      if (pool.length) {
        const worker = pool[next++ % pool.length];
        owner.set(key, worker);
        worker.postMessage({ type: 'tile', key, url });
        return;
      }
      ctx ??= tileContext(contextData);
      const abort = new AbortController();
      local.set(key, abort);
      fetch(url, { signal: abort.signal })
        .then((res) => {
          if (!res.ok) throw new Error(`tile ${key} ${res.status}`);
          return res.arrayBuffer();
        })
        .then((buffer) => {
          local.delete(key);
          if (abort.signal.aborted) onFailed(key, true, '');
          else onTile(key, buildTile(buffer, ctx));
        })
        .catch((error) => {
          local.delete(key);
          onFailed(key, error?.name === 'AbortError', String(error));
        });
    },
    cancel(key) {
      owner.get(key)?.postMessage({ type: 'cancel', key });
      local.get(key)?.abort();
    },
  };
}

export function createStreamer({ scene, getView }) {
  const buildingMat = createBuildingMaterial();
  const roadMat = createRoadMaterial();
  const waterMat = createWaterMaterial();
  const pondMat = createWaterMaterial(pondMirrorUniforms);
  const groundMat = createGroundMaterial();
  const carpetMat = createGroundMaterial({ carpet: true });
  const treeMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86 });
  const signalMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.25 });
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x3c4148, roughness: 0.5, metalness: 0.5 });
  const headMat = lampHeadMaterial();
  let waterCount = 0;
  let skyline = null;
  let wetBelow = null;
  const loaded = new Map();
  const loading = new Set();
  const retries = new Map();
  // Wanted tiles not yet requested, nearest first.
  let queue = [];
  let wanted = new Set();
  const pickables = [];
  const clusters = createClusters(scene);
  const collision = createCollisionIndex();
  let tileRevision = 0;
  let known = new Set();
  let root = '';
  let grid = null;
  let terrainMesh = null;
  let sheet = null;
  const signAtlas = { current: null };

  function meshTile(tile) {
    const group = new THREE.Group();
    group.userData.buildings = tile.info.map((b) => ({
      name: b.name,
      kind: KIND_NAME[b.kind] || '建筑',
      storeys: b.storeys,
      height: b.height,
    }));
    // The meshes a distant block of tiles merges into one draw each.
    const parts = {
      building: null, land: null, road: null, water: null,
    };
    group.userData.parts = parts;
    if (tile.building) {
      const b = tile.building;
      const geo = new THREE.BufferGeometry();
      setAttr(geo, 'position', b.position, 3);
      setAttr(geo, 'normal', b.normal, 3);
      setAttr(geo, 'color', b.color, 3);
      setAttr(geo, 'aSeed', b.aSeed, 1);
      setAttr(geo, 'aBase', b.aBase, 1);
      setAttr(geo, 'aTop', b.aTop, 1);
      setAttr(geo, 'aKind', b.aKind, 1);
      setAttr(geo, 'aId', b.aId, 1);
      setAttr(geo, 'aWall', b.aWall, 3);
      setBounds(geo, tile.bounds.building);
      const mesh = new THREE.Mesh(geo, buildingMat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.buildings = group.userData.buildings;
      group.add(mesh);
      parts.building = mesh;
    }
    if (tile.land) {
      const geo = new THREE.BufferGeometry();
      setAttr(geo, 'position', tile.land.position, 3);
      setAttr(geo, 'normal', tile.land.normal, 3);
      setAttr(geo, 'color', tile.land.color, 3);
      setBounds(geo, tile.bounds.land);
      const mesh = new THREE.Mesh(geo, groundMat);
      mesh.receiveShadow = true;
      mesh.layers.set(DETAIL_LAYER);
      group.add(mesh);
      parts.land = mesh;
    }
    // Ponds stand at their own level and reflect in their own mirror.
    const pondList = [];
    for (const pond of tile.ponds || []) {
      const geo = new THREE.BufferGeometry();
      setAttr(geo, 'position', pond.position, 3);
      setAttr(geo, 'normal', pond.normal, 3);
      const mesh = new THREE.Mesh(geo, pondMat);
      mesh.layers.set(WATER_LAYER);
      group.add(mesh);
      pondList.push({ x: pond.x, z: pond.z, level: pond.level });
    }
    group.userData.ponds = pondList;
    if (tile.water) {
      const geo = new THREE.BufferGeometry();
      setAttr(geo, 'position', tile.water.position, 3);
      setAttr(geo, 'normal', tile.water.normal, 3);
      setBounds(geo, tile.bounds.water);
      const mesh = new THREE.Mesh(geo, waterMat);
      mesh.layers.set(WATER_LAYER);
      group.add(mesh);
      parts.water = mesh;
      group.userData.water = true;
    }
    if (tile.road) {
      const r = tile.road;
      const geo = new THREE.BufferGeometry();
      setAttr(geo, 'position', r.position, 3);
      setAttr(geo, 'aRoad', r.road, 2);
      setAttr(geo, 'aCls', r.cls, 1);
      setAttr(geo, 'aFlags', r.flags, 1);
      setAttr(geo, 'normal', r.normal, 3);
      geo.setIndex(new THREE.BufferAttribute(r.index, 1));
      setBounds(geo, tile.bounds.road);
      const mesh = new THREE.Mesh(geo, roadMat);
      mesh.receiveShadow = true;
      mesh.layers.set(DETAIL_LAYER);
      group.add(mesh);
      parts.road = mesh;
    }
    const {
      trees, lights, lamps, signs, neons = [], cupolas,
    } = tile.props;
    const tree = instanceProps(PROP.TREE, trees, treeGeometry(), treeMat);
    const treeFar = instanceProps(PROP.TREE, trees, treeGeometryFar(), treeMat);
    if (tree) group.add(tree);
    if (treeFar) {
      treeFar.castShadow = false;
      treeFar.visible = false;
      group.add(treeFar);
    }
    if (tree) {
      group.userData.treeLod = {
        near: tree,
        far: treeFar,
        cx: (tile.tx + 0.5) * TILE,
        cz: (tile.tz + 0.5) * TILE,
      };
    }
    const signalGeo = signalGeometry();
    const signals = signalGeo ? instanceProps(PROP.LIGHT, lights, signalGeo, signalMat) : null;
    if (signals) group.add(signals);
    const lampsGeo = lampGeometries();
    const poles = instanceProps(PROP.LAMP, lamps, lampsGeo.pole, poleMat);
    const heads = instanceProps(PROP.LAMP, lamps, lampsGeo.head, headMat);
    if (poles) group.add(poles);
    if (heads) group.add(heads);
    group.userData.pools = lampPools(lamps);
    const sign = signMesh(signs, signAtlas.current);
    if (sign) group.add(sign);
    const neon = neonMesh(neons);
    if (neon) group.add(neon);
    const blocksMesh = staticPropMesh(tile.blocks);
    if (blocksMesh) setBounds(blocksMesh.geometry, tile.bounds.blocks);
    if (blocksMesh) group.add(blocksMesh);
    const roofs = cupolaMesh(cupolas);
    if (roofs) group.add(roofs);
    // Street furniture is a few pixels past a kilometre and never reads in
    // the river; it stays out of the mirror and drops out with distance.
    const props = [tree, treeFar, signals, poles, heads, sign, neon, blocksMesh, roofs].filter(Boolean);
    for (const mesh of props) mesh.layers.set(DETAIL_LAYER);
    group.userData.props = [signals, poles, heads, sign, neon, blocksMesh, roofs].filter(Boolean);
    group.userData.cx = (tile.tx + 0.5) * TILE;
    group.userData.cz = (tile.tz + 0.5) * TILE;
    group.userData.near = true;
    return group;
  }

  function attach(key, tile) {
    retries.delete(key);
    loading.delete(key);
    // The camera may have moved on while the tile was in flight.
    if (!wanted.has(key) || loaded.has(key)) {
      pump();
      return;
    }
    const group = meshTile(tile);
    group.userData.key = key;
    applyDistance(group, getView().camera.position);
    scene.add(group);
    const building = group.userData.parts.building;
    if (building) {
      pickables.push(building);
      collision.add(building);
    }
    clusters.add(group, tile.tx, tile.tz);
    skyline?.hide(key);
    if (group.userData.pools) lampScene.add(group.userData.pools);
    if (group.userData.water) waterCount += 1;
    loaded.set(key, group);
    tileRevision++;
    pump();
  }

  function failed(key, cancelled, message) {
    loading.delete(key);
    if (!cancelled && wanted.has(key)) {
      // Retry from update(), without occupying a slot or keeping timers
      // alive for tiles that have scrolled out of view.
      const previous = retries.get(key);
      const delay = previous ? Math.min(60000, previous.delay * 2) : 1000;
      retries.set(key, { delay, at: performance.now() + delay });
      // Once per tile: a broken server would otherwise log every retry.
      if (!previous) console.warn(message);
    }
    pump();
  }

  const loader = createTileLoader(attach, failed);

  function pump() {
    while (loading.size < MAX_INFLIGHT && queue.length) {
      const key = queue.shift();
      if (loaded.has(key) || loading.has(key) || !wanted.has(key)) continue;
      loading.add(key);
      loader.request(key, new URL(`${root}t_${key}.tile`, location.href).href);
    }
  }

  function unload(key) {
    const group = loaded.get(key);
    if (!group) return;
    scene.remove(group);
    clusters.remove(group);
    skyline?.show(key);
    if (group.userData.pools) {
      lampScene.remove(group.userData.pools);
      group.userData.pools.dispose();
    }
    if (group.userData.water) waterCount -= 1;
    const building = group.userData.parts.building;
    if (building) {
      collision.remove(building);
      const i = pickables.indexOf(building);
      if (i >= 0) pickables.splice(i, 1);
    }
    group.traverse((obj) => {
      // Instanced meshes own their per-instance buffers even when the
      // geometry is shared; without this every streamed tile leaks them.
      if (obj.isInstancedMesh) obj.dispose();
      if (obj.geometry && !obj.userData.sharedGeo && !obj.geometry.userData?.sharedGeo) obj.geometry.dispose();
    });
    loaded.delete(key);
    tileRevision++;
  }

  // Props and tree crowns by distance from the eye.
  function applyDistance(group, eye) {
    const { cx, cz } = group.userData;
    const flat = Math.hypot(eye.x - cx, eye.z - cz);
    const dist = Math.hypot(flat, Math.max(0, eye.y));
    // Each switch has 8% of slack, so a camera resting at a limit does not
    // make props or detailed trees blink in and out.
    const near = group.userData.near ? dist < PROP_RANGE * 1.08 : dist < PROP_RANGE;
    if (near !== group.userData.near) {
      group.userData.near = near;
      for (const mesh of group.userData.props) mesh.visible = near;
    }
    const lod = group.userData.treeLod;
    if (!lod?.near) return;
    const far = lod.near.visible ? flat > 170 * 1.08 : flat > 170;
    lod.near.visible = !far;
    if (lod.far) lod.far.visible = far && dist < TREE_RANGE;
  }

  return {
    buildingMat,
    carpetMat,
    roadMat,
    waterMat,
    headMat,
    get hasWater() { return waterCount > 0; },
    collision,
    get tileRevision() { return tileRevision; },
    get loadedCount() { return loaded.size; },
    get loadingCount() { return loading.size + queue.length; },
    get total() { return known.size; },
    // Tiles in view whose last load failed and that wait to retry.
    get failingCount() { return retries.size; },
    pickables,
    async start(city, atlas) {
      root = city.root;
      grid = city.terrain;
      const waterLevel = city.manifest.waterLevel ?? sampleGrid(grid, 0, 0);
      known = new Set(city.manifest.tiles);
      signAtlas.current = atlas;
      skyline = createSkyline(city.skyline, (x, z) => tileKey(...tileOf(x, z)));
      if (skyline) scene.add(skyline.mesh);
      // Cells carved into the channel are painted as river. That follows the
      // bed: the water surface rides metres above it, over low dry land too.
      wetBelow = city.manifest.riverBed != null ? city.manifest.riverBed + 1.75 : waterLevel;
      loader.init({ grid, waterLevel, wetBelow, segments: embankmentSegments(city.manifest.embankments) });
      sheet = paintTerrain(terrainSheet(grid, wetBelow, city.manifest.embankments, city.skyline), null);
      terrainMesh = buildTerrainChunks(sheet, carpetMat);
      scene.add(terrainMesh);
      this.update();
      if (city.manifest.landmarks?.length) {
        const models = mergeAcross(mergeChildren(createLandmarks(city.manifest.landmarks)), LOCAL_AXIS_MATERIALS);
        scene.add(models);
        this.landmarks = models;
        for (const model of models.children) collision.add(model, { accelerate: true });
      }
      if (city.manifest.bridges?.length) {
        this.bridges = mergeChildren(createBridges(city.manifest.bridges));
        scene.add(this.bridges);
      }
      if (city.manifest.embankments?.length) {
        scene.add(createEmbankments(city.manifest.embankments, grid, waterLevel));
      }
    },
    // roads.json arrives after the first frame; the pavement beside each
    // carriageway is painted into the terrain then.
    paintRoads(roads) {
      if (!sheet || !terrainMesh) return;
      repaintTerrain(terrainMesh, paintTerrain(sheet, roads).col);
    },
    update() {
      const { target, camera } = getView();
      const dist = camera.position.distanceTo(target);
      const altitude = Math.max(0, camera.position.y - 40);
      // Street level stays inside a neighbourhood. From a high overview the
      // cap grows so the river section in frame is actually loaded.
      const cap = altitude > 400 ? Math.min(3600, 900 + altitude) : 1500;
      // The Bund row is nearly a kilometre. A camera parked mid-river used to
      // drop the north and south ends once they left a 420 m disc.
      const reach = Math.min(cap, Math.max(780, dist * 0.85, altitude > 400 ? altitude * 0.9 : 0));
      const want = new Set();
      // Loaded tiles stay until they are a tile beyond what is wanted. With
      // one edge for both, panning a little back and forth over a tile
      // boundary dropped and re-meshed a whole row each time.
      const keep = new Set();
      const cover = (set, x, z, radius) => {
        const [tx, tz] = tileOf(x, z);
        const r = Math.ceil(radius / TILE);
        for (let i = tx - r; i <= tx + r; i++) {
          for (let j = tz - r; j <= tz + r; j++) {
            const key = tileKey(i, j);
            if (known.has(key)) set.add(key);
          }
        }
      };
      cover(want, target.x, target.z, reach);
      cover(want, camera.position.x, camera.position.z, reach * 0.65);
      cover(keep, target.x, target.z, reach + TILE);
      cover(keep, camera.position.x, camera.position.z, reach * 0.65 + TILE);
      wanted = want;
      if (terrainMesh) updateTerrainLod(terrainMesh, camera);
      for (const group of loaded.values()) applyDistance(group, camera.position);
      for (const key of [...loaded.keys()]) if (!keep.has(key)) unload(key);
      for (const key of loading) if (!want.has(key)) loader.cancel(key);
      for (const key of retries.keys()) if (!want.has(key)) retries.delete(key);
      const now = performance.now();
      // Nearest to what the camera looks at first, so the view fills in from the middle.
      const order = [];
      for (const key of want) {
        if (loaded.has(key) || loading.has(key) || retries.get(key)?.at > now) continue;
        const [tx, tz] = key.split('_').map(Number);
        const dx = (tx + 0.5) * TILE - target.x;
        const dz = (tz + 0.5) * TILE - target.z;
        order.push([dx * dx + dz * dz, key]);
      }
      order.sort((a, b) => a[0] - b[0]);
      queue = order.map((item) => item[1]);
      pump();
      clusters.update(camera.position);
    },
    // The level of the nearest pond within `range` of (x, z), or null.
    nearestPond(x, z, range = 600) {
      let best = null;
      let bestD = range;
      for (const group of loaded.values()) {
        for (const pond of group.userData.ponds || []) {
          const d = Math.hypot(pond.x - x, pond.z - z);
          if (d < bestD) { bestD = d; best = pond.level; }
        }
      }
      return best;
    },
    heightAt(x, z) {
      return grid ? sampleGrid(grid, x, z) : 0;
    },
  };
}
