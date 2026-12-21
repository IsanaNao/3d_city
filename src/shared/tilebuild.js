// Everything a tile needs before three.js sees it: decode, building and land
// meshes, road attributes. Pure typed arrays, so the tile worker can run it
// off the main thread and transfer the results; the main thread only wraps
// them in BufferGeometry.
import { hardBankHash } from './bank.js';
import { LAND, PROP } from './kinds.js';
import { buildBuildingGeometry, buildLandGeometry } from './meshbuild.js';
import { sampleGrid } from './terrain.js';
import { decodeTile } from './tileformat.js';

// Context shared by every tile of a city: the terrain grid, the river level
// and the flood-wall segments.
export function tileContext({ grid, waterLevel, segments }) {
  const wet = Number.isFinite(waterLevel) ? waterLevel : -1e9;
  const yAt = (x, z, kind) => {
    if (kind === LAND.WATER) return waterLevel;
    if (kind === LAND.PIER) return waterLevel + 1.35;
    return sampleGrid(grid, x, z) + (kind === LAND.PLAZA ? 0.16 : 0.12);
  };
  return { yAt, onBank: hardBankHash(segments || []), wet };
}

// Road vertices arrive interleaved (x y z u v cls flags); split them into the
// attributes the road material reads.
export function roadArrays(roads) {
  const verts = roads.verts;
  const count = verts.length / 7;
  if (!count || !roads.indices.length) return null;
  const position = new Float32Array(count * 3);
  const road = new Float32Array(count * 2);
  const cls = new Float32Array(count);
  const flags = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const o = i * 7;
    position[i * 3] = verts[o];
    position[i * 3 + 1] = verts[o + 1];
    position[i * 3 + 2] = verts[o + 2];
    road[i * 2] = verts[o + 3];
    road[i * 2 + 1] = verts[o + 4];
    cls[i] = verts[o + 5];
    flags[i] = verts[o + 6];
  }
  return { position, road, cls, flags, index: roads.indices };
}

// A riverside park is meshed as one sheet. Triangles that fall onto the flood
// wall or the promenade would drape grass over the stone, so those faces go.
export function stripBankDrape(geo, onBank, wet) {
  const srcP = geo.position;
  const srcN = geo.normal;
  const srcC = geo.color;
  const n = srcP.length;
  const position = new Float32Array(n);
  const normal = new Float32Array(n);
  const color = new Float32Array(n);
  let out = 0;
  for (let i = 0; i < n; i += 9) {
    const y0 = srcP[i + 1];
    const y1 = srcP[i + 4];
    const y2 = srcP[i + 7];
    const drop = Math.max(y0, y1, y2) - Math.min(y0, y1, y2);
    const mx = (srcP[i] + srcP[i + 3] + srcP[i + 6]) / 3;
    const mz = (srcP[i + 2] + srcP[i + 5] + srcP[i + 8]) / 3;
    const low = Math.min(y0, y1, y2);
    if (drop > 3.2 && low < wet + 4 && onBank(mx, mz, 16)) continue;
    if (onBank(mx, mz, -4)) continue;
    for (let k = 0; k < 9; k++) {
      position[out + k] = srcP[i + k];
      normal[out + k] = srcN[i + k];
      color[out + k] = srcC[i + k];
    }
    out += 9;
  }
  return {
    position: position.slice(0, out),
    normal: normal.slice(0, out),
    color: color.slice(0, out),
  };
}

function float32(list) {
  return list instanceof Float32Array ? list : Float32Array.from(list);
}

const PROP_GROUPS = {
  trees: [PROP.TREE],
  lights: [PROP.LIGHT],
  lamps: [PROP.LAMP],
  signs: [PROP.SIGN],
  blocks: [PROP.AC, PROP.TANK, PROP.PENTHOUSE, PROP.PIER],
  cupolas: [PROP.CUPOLA],
};

// Decode one tile and mesh it. The result holds only plain objects and typed
// arrays; `transferables` lists the buffers a worker can hand over for free.
export function buildTile(buffer, ctx) {
  const tile = decodeTile(buffer);
  const info = tile.buildings.map((b) => ({
    name: b.name,
    kind: b.kind,
    storeys: b.storeys,
    height: Math.max(0, b.topY - b.baseY),
  }));
  const out = {
    tx: tile.tx, tz: tile.tz, info, building: null, land: null, water: null, road: null, props: {},
  };
  const built = buildBuildingGeometry(tile.buildings);
  if (built.position.length) {
    out.building = {
      position: float32(built.position),
      normal: float32(built.normal),
      color: float32(built.color),
      aSeed: float32(built.seed),
      aBase: float32(built.base),
      aTop: float32(built.top),
      aKind: float32(built.kind),
      aId: float32(built.id),
      aWall: float32(built.wall),
    };
  }
  const opaque = tile.land.filter((f) => f.kind !== LAND.WATER);
  const water = tile.land.filter((f) => f.kind === LAND.WATER);
  const land = stripBankDrape(buildLandGeometry(opaque, ctx.yAt), ctx.onBank, ctx.wet);
  if (land.position.length) out.land = land;
  const wet = buildLandGeometry(water, ctx.yAt);
  if (wet.position.length) out.water = { position: float32(wet.position), normal: float32(wet.normal) };
  out.road = roadArrays(tile.roads);
  for (const [name, kinds] of Object.entries(PROP_GROUPS)) {
    out.props[name] = tile.props.filter((p) => kinds.includes(p.kind));
  }
  return out;
}

export function tileTransferables(result) {
  const list = [];
  for (const part of [result.building, result.land, result.water, result.road]) {
    if (!part) continue;
    for (const array of Object.values(part)) {
      if (ArrayBuffer.isView(array) && !list.includes(array.buffer)) list.push(array.buffer);
    }
  }
  return list;
}
