import fs from 'node:fs';
import path from 'node:path';
import { TILE, boundsFromBbox, makeProjection, tileKey, tileRect } from '../../src/shared/geo.js';
import { KIND, LAND, PROP, ROAD, ROOF } from '../../src/shared/kinds.js';
import { findLandmarks, hiddenByLandmark } from '../../src/shared/landmarks.js';
import { collectBridges, projectWay, wayLength } from './bridges.mjs';
import { mulberry32 } from '../../src/shared/rng.js';
import { decodeTerrain, encodeTerrain, sampleGrid } from '../../src/shared/terrain.js';
import { VERSION as TILE_VERSION, encodeTile } from '../../src/shared/tileformat.js';
import { AREAS, rawRecord, resolveArea, sameBbox } from './config.mjs';
import { buildRoadGraph, roadJunctions } from './graph.mjs';
import {
  centroid, clipPolygon, clipPolyline, ensureWinding, finalizeRing, offsetSides,
  pointInPoly, pointProximity, polygonArea, polylineLength, resamplePolyline, ringBBox,
} from './geom.mjs';
import { liftAlong, parseCity } from './osm.mjs';

function tilesOverlapping(bbox, tile = TILE) {
  if (!Number.isFinite(bbox.minX)) return [];
  const tx0 = Math.floor(bbox.minX / tile);
  const tx1 = Math.floor((Math.max(bbox.minX, bbox.maxX) - 1e-4) / tile);
  const tz0 = Math.floor(bbox.minZ / tile);
  const tz1 = Math.floor((Math.max(bbox.minZ, bbox.maxZ) - 1e-4) / tile);
  const out = [];
  for (let tx = tx0; tx <= tx1; tx++) {
    for (let tz = tz0; tz <= tz1; tz++) out.push([tx, tz]);
  }
  return out;
}

function intersectRect(a, b) {
  return {
    minX: Math.max(a.minX, b.minX),
    maxX: Math.min(a.maxX, b.maxX),
    minZ: Math.max(a.minZ, b.minZ),
    maxZ: Math.min(a.maxZ, b.maxZ),
  };
}

function createBuckets() {
  const map = new Map();
  const get = (tx, tz) => {
    const key = tileKey(tx, tz);
    if (!map.has(key)) {
      map.set(key, {
        tx, tz, buildings: [], land: [], props: [],
        roads: { verts: [], indices: [] },
      });
    }
    return map.get(key);
  };
  return { map, get };
}

function ny(a, b, c) {
  return (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z);
}

function addTri(mesh, a, b, c) {
  if (ny(a, b, c) < 0) [b, c] = [c, b];
  const base = mesh.verts.length / 7;
  for (const v of [a, b, c]) {
    mesh.verts.push(v.x, v.y, v.z, v.across, v.along, v.cls, v.flags);
  }
  mesh.indices.push(base, base + 1, base + 2);
}

function roadAttrs(p, a, b, y0, y1, half, along0, segLen, cls, flags) {
  const abx = b[0] - a[0];
  const abz = b[1] - a[1];
  const len2 = abx * abx + abz * abz || 1;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * abx + (p[1] - a[1]) * abz) / len2));
  const cx = a[0] + abx * t;
  const cz = a[1] + abz * t;
  const rlen = Math.hypot(abx, abz) || 1;
  const rx = -abz / rlen;
  const rz = abx / rlen;
  return {
    x: p[0],
    y: y0 + (y1 - y0) * t,
    z: p[1],
    across: ((p[0] - cx) * rx + (p[1] - cz) * rz) / (half || 1),
    along: along0 + segLen * t,
    cls,
    flags,
  };
}

function appendStrip(buckets, points, ys, half, cls, flags, areaRect) {
  if (!points || points.length < 2 || half < 0.2) return;
  const { left, right } = offsetSides(points, half);
  let along = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const segLen = Math.hypot(points[i + 1][0] - points[i][0], points[i + 1][1] - points[i][1]) || 0.01;
    const quad = [left[i], right[i], right[i + 1], left[i + 1]];
    for (const [tx, tz] of tilesOverlapping(ringBBox(quad))) {
      const rect = intersectRect(tileRect(tx, tz), areaRect);
      if (rect.maxX <= rect.minX || rect.maxZ <= rect.minZ) continue;
      const clipped = clipPolygon(quad, rect);
      if (clipped.length < 3) continue;
      const mesh = buckets.get(tx, tz).roads;
      const attrs = clipped.map((p) => roadAttrs(p, points[i], points[i + 1], ys[i], ys[i + 1], half, along, segLen, cls, flags));
      for (let k = 1; k < attrs.length - 1; k++) addTri(mesh, attrs[0], attrs[k], attrs[k + 1]);
    }
    along += segLen;
  }
}

function appendSkirt(buckets, points, ys, half, drop, areaRect, cls = ROAD.MOTORWAY, flags = 1) {
  const { left, right } = offsetSides(points, half);
  const sides = [left, right];
  for (const side of sides) {
    let along = 0;
    for (let i = 0; i < side.length - 1; i++) {
      const segLen = Math.hypot(side[i + 1][0] - side[i][0], side[i + 1][1] - side[i][1]) || 0.01;
      const y0 = ys[Math.min(i, ys.length - 1)];
      const y1 = ys[Math.min(i + 1, ys.length - 1)];
      const quad3 = [
        { x: side[i][0], y: y0, z: side[i][1], across: 1, along, cls, flags },
        { x: side[i + 1][0], y: y1, z: side[i + 1][1], across: 1, along: along + segLen, cls, flags },
        { x: side[i + 1][0], y: y1 - drop, z: side[i + 1][1], across: 1, along: along + segLen, cls, flags },
        { x: side[i][0], y: y0 - drop, z: side[i][1], across: 1, along, cls, flags },
      ];
      const flat = quad3.map((p) => [p.x, p.z]);
      for (const [tx, tz] of tilesOverlapping(ringBBox(flat))) {
        const rect = intersectRect(tileRect(tx, tz), areaRect);
        const clipped = clipPolygon(flat, rect);
        if (clipped.length < 3) continue;
        const mesh = buckets.get(tx, tz).roads;
        const attrs = clipped.map((p) => {
          const abx = side[i + 1][0] - side[i][0];
          const abz = side[i + 1][1] - side[i][1];
          const len2 = abx * abx + abz * abz || 1;
          const t = Math.max(0, Math.min(1, ((p[0] - side[i][0]) * abx + (p[1] - side[i][1]) * abz) / len2));
          return {
            x: p[0], y: y0 + (y1 - y0) * t - drop * 0.5, z: p[1],
            across: 1, along: along + segLen * t, cls: ROAD.MOTORWAY, flags: 1,
          };
        });
        // The clip loses the vertical extent. Emit an unclipped vertical quad when the
        // segment sits fully inside one tile; otherwise skip the skirt rather than flatten it.
        const midX = (side[i][0] + side[i + 1][0]) / 2;
        const midZ = (side[i][1] + side[i + 1][1]) / 2;
        if (midX < rect.minX || midX > rect.maxX || midZ < rect.minZ || midZ > rect.maxZ) continue;
        if (clipped.length < 3) continue;
        addTri(mesh, quad3[0], quad3[1], quad3[2]);
        addTri(mesh, quad3[0], quad3[2], quad3[3]);
        void attrs;
      }
      along += segLen;
    }
  }
}

// A flat convex patch (a junction box), fanned from its centre. It goes to
// the tile its centre is in; a few metres over the tile edge do no harm.
function appendPatch(buckets, ring, ys, top, cls, flags, areaRect) {
  if (ring.length < 3) return;
  let cx = 0;
  let cz = 0;
  for (const [x, z] of ring) {
    cx += x;
    cz += z;
  }
  cx /= ring.length;
  cz /= ring.length;
  if (cx < areaRect.minX || cx > areaRect.maxX || cz < areaRect.minZ || cz > areaRect.maxZ) return;
  const mesh = buckets.get(Math.floor(cx / TILE), Math.floor(cz / TILE)).roads;
  const v = (x, y, z) => ({ x, y, z, across: 0, along: 0, cls, flags });
  const centre = v(cx, top, cz);
  for (let i = 0; i < ring.length; i++) {
    const j = (i + 1) % ring.length;
    addTri(mesh, centre, v(ring[i][0], ys[i], ring[i][1]), v(ring[j][0], ys[j], ring[j][1]));
  }
}

// A band between two edge lines sampled side by side (a median), with kerb
// faces dropping from both edges. Each quad goes to the tile of its centre.
function appendBand(buckets, band, cls, areaRect) {
  const { a, b, y, width } = band;
  let along = 0;
  for (let i = 0; i + 1 < a.length; i++) {
    const cx = (a[i][0] + b[i][0] + a[i + 1][0] + b[i + 1][0]) / 4;
    const cz = (a[i][1] + b[i][1] + a[i + 1][1] + b[i + 1][1]) / 4;
    const step = Math.hypot(a[i + 1][0] - a[i][0], a[i + 1][1] - a[i][1]);
    if (cx < areaRect.minX || cx > areaRect.maxX || cz < areaRect.minZ || cz > areaRect.maxZ) {
      along += step;
      continue;
    }
    const mesh = buckets.get(Math.floor(cx / TILE), Math.floor(cz / TILE)).roads;
    const v = (p, yy, across, s, flags) => ({ x: p[0], y: yy, z: p[1], across, along: s, cls, flags });
    const a0 = v(a[i], y[i], -1, along, 10 + width[i]);
    const b0 = v(b[i], y[i], 1, along, 10 + width[i]);
    const a1 = v(a[i + 1], y[i + 1], -1, along + step, 10 + width[i + 1]);
    const b1 = v(b[i + 1], y[i + 1], 1, along + step, 10 + width[i + 1]);
    addTri(mesh, a0, b0, b1);
    addTri(mesh, a0, b1, a1);
    for (const side of [a, b]) {
      const k = (p, yy) => ({ x: p[0], y: yy, z: p[1], across: 1, along, cls: ROAD.SIDEWALK, flags: 3 });
      const t0 = k(side[i], y[i]);
      const t1 = k(side[i + 1], y[i + 1]);
      const d1 = k(side[i + 1], y[i + 1] - 0.3);
      const d0 = k(side[i], y[i] - 0.3);
      addTri(mesh, t0, t1, d1);
      addTri(mesh, t0, d1, d0);
    }
    along += step;
  }
}

function clipRings(rings, rect, areaRect) {
  if (!rings.length) return null;
  const outer = clipPolygon(rings[0], rect);
  const fin = finalizeRing(outer, rect, areaRect, true);
  if (!fin || polygonArea(fin.points) < 4) return null;
  const out = [fin];
  for (let i = 1; i < rings.length; i++) {
    const hole = finalizeRing(clipPolygon(rings[i], rect), rect, areaRect, false);
    if (hole && polygonArea(hole.points) > 1) out.push(hole);
  }
  return out;
}

// SRTM draws the Huangpu as a ramp hundreds of metres wide. The water mesh only
// shows where that ramp is already below the water line, so the channel looks
// like a grey beach. Flatten every wet cell to one bed and lift the smeared
// bank back up to the street, leaving a flood wall instead of a slope.
//
// Garden ponds (Yuyuan's lake round the teahouse) are not the river: each
// keeps its own surface just below the paving round it, carved a metre
// deeper, instead of sinking to the Huangpu's bed as a pit. A water is the
// river if it is the largest, at least 3 ha, or within 40 m of one that is.
const POND_MAX = 30000;

function nearRing(ring, other, dist) {
  const d2 = dist * dist;
  for (const [x, z] of ring) {
    for (let i = 0; i < other.length; i++) {
      const a = other[i];
      const b = other[(i + 1) % other.length];
      const dx = b[0] - a[0];
      const dz = b[1] - a[1];
      const len = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / len));
      if ((x - a[0] - dx * t) ** 2 + (z - a[1] - dz * t) ** 2 < d2) return true;
    }
  }
  return false;
}

export function splitPonds(waters) {
  const items = waters
    .map((w) => ({ w, ring: w.rings?.[0] }))
    .filter((item) => item.ring && item.ring.length >= 3)
    .map((item) => ({ ...item, area: polygonArea(item.ring), box: ringBBox(item.ring) }));
  if (!items.length) return { river: [], ponds: [] };
  const largest = items.reduce((a, b) => (b.area > a.area ? b : a));
  const river = items.filter((item) => item === largest || item.area >= POND_MAX);
  const rest = items.filter((item) => !river.includes(item));
  const ponds = [];
  for (const item of rest) {
    const close = river.some((r) => item.box.maxX > r.box.minX - 40 && item.box.minX < r.box.maxX + 40
      && item.box.maxZ > r.box.minZ - 40 && item.box.minZ < r.box.maxZ + 40 && nearRing(item.ring, r.ring, 40));
    (close ? river : ponds).push(item);
  }
  return { river: river.map((item) => item.w), ponds: ponds.map((item) => item.w) };
}

function pondRimLevel(grid, ring) {
  // The rim: ground 10 to 30 m outside each vertex, away from the pond's
  // centre. The 30 m DEM already dips over the pond, so nearer samples sit
  // in its hollow; the upper quartile is the paving round it.
  const [cx, cz] = centroid(ring);
  const rim = [];
  for (const [x, z] of ring) {
    const dx = x - cx;
    const dz = z - cz;
    const len = Math.hypot(dx, dz) || 1;
    for (const out of [10, 20, 30]) {
      const h = sampleGrid(grid, x + (dx / len) * out, z + (dz / len) * out);
      if (Number.isFinite(h)) rim.push(h);
    }
  }
  if (!rim.length) return null;
  rim.sort((a, b) => a - b);
  return rim[Math.floor(rim.length * 0.75)] - 0.6;
}

function carvePonds(grid, ponds, wet = null) {
  const { cols, rows, originX, originZ, step } = grid;
  const out = [];
  // OSM often draws one lake as several touching polygons; they share one
  // surface or the water steps between them. The highest rim wins: a lower
  // one is the DEM's hollow, and the banks are raised to it below.
  const levels = ponds.map((pond) => pondRimLevel(grid, pond.rings[0]));
  const group = ponds.map((_, i) => i);
  const find = (i) => (group[i] === i ? i : (group[i] = find(group[i])));
  for (let i = 0; i < ponds.length; i++) {
    for (let j = i + 1; j < ponds.length; j++) {
      if (nearRing(ponds[i].rings[0], ponds[j].rings[0], 15)) group[find(i)] = find(j);
    }
  }
  const shared = new Map();
  ponds.forEach((_, i) => {
    if (levels[i] == null) return;
    const g = find(i);
    shared.set(g, Math.max(shared.get(g) ?? -Infinity, levels[i]));
  });
  for (let pi = 0; pi < ponds.length; pi++) {
    const pond = ponds[pi];
    const ring = pond.rings[0];
    if (levels[pi] == null) continue;
    const [cx, cz] = centroid(ring);
    const level = shared.get(find(pi));
    // Within 25 m outside, the DEM's hollow is filled back up to the
    // paving, so the water has banks; the inside is carved below.
    const box = ringBBox(ring);
    const pad = 25;
    for (let r = Math.max(0, Math.floor((box.minZ - pad - originZ) / step)); r < rows && originZ + r * step <= box.maxZ + pad; r++) {
      for (let c = Math.max(0, Math.floor((box.minX - pad - originX) / step)); c < cols && originX + c * step <= box.maxX + pad; c++) {
        const x = originX + c * step;
        const z = originZ + r * step;
        const i = r * cols + c;
        if (!pointInPoly(x, z, ring) && nearRing([[x, z]], ring, pad)) grid.heights[i] = Math.max(grid.heights[i], level + 0.6);
      }
    }
    pond.level = level;
    out.push({ cx, cz, level, ring });
  }
  // Carve after every bank is raised, so a neighbour's bank never fills a pond.
  for (const { ring, level } of out) {
    const box = ringBBox(ring);
    for (let r = Math.max(0, Math.floor((box.minZ - originZ) / step)); r < rows && originZ + r * step <= box.maxZ; r++) {
      for (let c = Math.max(0, Math.floor((box.minX - originX) / step)); c < cols && originX + c * step <= box.maxX; c++) {
        if (!pointInPoly(originX + c * step, originZ + r * step, ring)) continue;
        const i = r * cols + c;
        grid.heights[i] = Math.min(grid.heights[i], level - 1.0);
        if (wet) wet[i] = 1;
      }
    }
  }
  return out.map(({ cx, cz, level }) => ({ cx, cz, level }));
}

export function carveWater(grid, allWaters) {
  const { river: waters, ponds } = splitPonds(allWaters);
  // Every cell carved under water, river or pond, so later passes (the road
  // flattening) leave the channel alone.
  const underWater = new Uint8Array(grid.cols * grid.rows);
  const pondLevels = carvePonds(grid, ponds, underWater);
  const boxed = [];
  for (const w of waters) {
    const ring = w.rings?.[0];
    if (!ring || ring.length < 3) continue;
    const box = ringBBox(ring);
    boxed.push({ ring, ...box });
  }
  if (!boxed.length) return null;
  const { cols, rows, originX, originZ, step } = grid;
  const n = cols * rows;
  const inside = new Uint8Array(n);
  const insideIdx = [];
  for (let r = 0; r < rows; r++) {
    const z = originZ + r * step;
    for (let c = 0; c < cols; c++) {
      const x = originX + c * step;
      let hit = false;
      for (const b of boxed) {
        if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) continue;
        if (pointInPoly(x, z, b.ring)) { hit = true; break; }
      }
      if (!hit) continue;
      const i = r * cols + c;
      inside[i] = 1;
      insideIdx.push(i);
    }
  }
  if (insideIdx.length < 3) return null;

  const wet = insideIdx.map((i) => grid.heights[i]).filter((h) => Number.isFinite(h)).sort((a, b) => a - b);
  if (wet.length < 3) return null;
  const low = wet[Math.floor(wet.length * 0.2)];
  const bed = low - 1.5;

  const REACH = 12;
  const dist = new Int16Array(n);
  dist.fill(-1);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  for (const i of insideIdx) {
    dist[i] = 0;
    queue[tail++] = i;
  }
  while (head < tail) {
    const i = queue[head++];
    const d = dist[i];
    if (d >= REACH) continue;
    const c = i % cols;
    const r = (i - c) / cols;
    if (c > 0 && dist[i - 1] < 0) { dist[i - 1] = d + 1; queue[tail++] = i - 1; }
    if (c + 1 < cols && dist[i + 1] < 0) { dist[i + 1] = d + 1; queue[tail++] = i + 1; }
    if (r > 0 && dist[i - cols] < 0) { dist[i - cols] = d + 1; queue[tail++] = i - cols; }
    if (r + 1 < rows && dist[i + cols] < 0) { dist[i + cols] = d + 1; queue[tail++] = i + cols; }
  }

  const ringH = [];
  for (let i = 0; i < n; i++) {
    if (dist[i] <= 0 || dist[i] > 8) continue;
    const h = grid.heights[i];
    if (Number.isFinite(h)) ringH.push(h);
  }
  ringH.sort((a, b) => a - b);
  const p80 = ringH.length ? ringH[Math.min(ringH.length - 1, Math.floor(ringH.length * 0.82))] : 11;
  const bank = Math.max(8, Math.min(16, p80));

  for (const i of insideIdx) {
    grid.heights[i] = bed;
    underWater[i] = 1;
  }
  for (let i = 0; i < n; i++) {
    if (dist[i] <= 0 || dist[i] > REACH) continue;
    if (grid.heights[i] < Math.min(bank - 2.2, 8.5)) grid.heights[i] = bank;
  }
  // The DEM reads the city about ten metres above the river; on the Bund the
  // promenade is only four to five metres above the water. The surface rides
  // up to that freeboard, and the channel stays carved below it.
  return { waterLevel: Math.max(bed + 1.75, bank - 5.5), bank, bed, ponds: pondLevels, underWater };
}

// Bund west bank and the Lujiazui shore get a hard wall. Other edges stay as they are.
// The east bank bends west toward the Suzhou Creek mouth, so the x window reaches past -980.
function frontageKind(mx, mz, ox) {
  if (ox < -0.22 && mz > -1100 && mz < 1000 && mx < -500) return 'bund';
  if (ox > 0.18 && mz > -1550 && mz < 1150 && mx > -1200 && mx < 700) return 'lujiazui';
  return null;
}

// A one-vertex jog out and back reads as a notch in the wall. Drop that point.
function despike(pts) {
  if (pts.length < 3) return pts;
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out[out.length - 1];
    const b = pts[i];
    const c = pts[i + 1];
    const abx = b.x - a.x;
    const abz = b.z - a.z;
    const bcx = c.x - b.x;
    const bcz = c.z - b.z;
    const lab = Math.hypot(abx, abz) || 1;
    const lbc = Math.hypot(bcx, bcz) || 1;
    const dot = abx * bcx + abz * bcz;
    if (dot < -0.2 * lab * lbc && Math.min(lab, lbc) < 45) continue;
    out.push(b);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

function stitchBank(segments) {
  const pool = segments.map((seg) => ({ ...seg, used: false }));
  const lines = [];
  // A dropped corner step leaves a gap of about one sample. Bridge that, not a dock mouth.
  const near = (p, q) => Math.hypot(p.x - q.x, p.z - q.z) < 36;
  for (const seed of pool) {
    if (seed.used) continue;
    seed.used = true;
    const line = [
      { x: seed.a[0], z: seed.a[1], ox: seed.ox, oz: seed.oz },
      { x: seed.b[0], z: seed.b[1], ox: seed.ox, oz: seed.oz },
    ];
    let grew = true;
    while (grew) {
      grew = false;
      const head = line[0];
      const tail = line[line.length - 1];
      for (const seg of pool) {
        if (seg.used || seg.id !== seed.id) continue;
        const a = { x: seg.a[0], z: seg.a[1], ox: seg.ox, oz: seg.oz };
        const b = { x: seg.b[0], z: seg.b[1], ox: seg.ox, oz: seg.oz };
        if (near(a, tail)) { line.push(b); seg.used = true; grew = true; }
        else if (near(b, tail)) { line.push(a); seg.used = true; grew = true; }
        else if (near(b, head)) { line.unshift(a); seg.used = true; grew = true; }
        else if (near(a, head)) { line.unshift(b); seg.used = true; grew = true; }
      }
    }
    const slim = [line[0]];
    for (let i = 1; i < line.length; i++) {
      const prev = slim[slim.length - 1];
      if (Math.hypot(line[i].x - prev.x, line[i].z - prev.z) >= 10 || i === line.length - 1) slim.push(line[i]);
    }
    const shore = despike(slim);
    if (shore.length >= 2) {
      let length = 0;
      for (let i = 1; i < shore.length; i++) length += Math.hypot(shore[i].x - shore[i - 1].x, shore[i].z - shore[i - 1].z);
      if (length >= 40) lines.push({ id: seed.id, width: seed.id === 'bund' ? 46 : 22, points: shore });
    }
  }
  return lines;
}

// Water polygons extend past the downloaded area. Keep the wall on the map.
function trimEmbankments(lines, rect) {
  const pad = 40;
  const inside = (p) => p.x >= rect.minX - pad && p.x <= rect.maxX + pad
    && p.z >= rect.minZ - pad && p.z <= rect.maxZ + pad;
  const out = [];
  for (const line of lines) {
    let run = [];
    const flush = () => {
      if (run.length < 2) { run = []; return; }
      let length = 0;
      for (let i = 1; i < run.length; i++) length += Math.hypot(run[i].x - run[i - 1].x, run[i].z - run[i - 1].z);
      if (length >= 40) out.push({ ...line, points: run });
      run = [];
    };
    for (const p of line.points) {
      if (inside(p)) run.push(p);
      else flush();
    }
    flush();
  }
  return out;
}

// Vertical flood wall and a raised walk along the Bund and the Lujiazui shore.
// Riverside greens (滨江公园, 陆家嘴绿地) are tagged as parks down to the water,
// but the real edge there is still the flood wall. The lawn stays behind the walk.
// The frontage windows are in the Bund area's coordinates. An area with
// another origin has no Bund wall: there they turned whatever water edge
// fell inside the windows into the Bund's flood wall.
export function inBundFrame(origin) {
  const bund = AREAS.bund.origin;
  return !!origin && Math.abs(origin[0] - bund[0]) < 1e-7 && Math.abs(origin[1] - bund[1]) < 1e-7;
}

export function collectEmbankments(land, { bundFrame = true } = {}) {
  if (!bundFrame) return [];
  const segments = [];
  const waters = land.filter((f) => f.kind === LAND.WATER && f.rings?.[0] && polygonArea(f.rings[0]) > 80000);
  for (const water of waters) {
    const ring = water.rings[0];
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      const dx = b[0] - a[0];
      const dz = b[1] - a[1];
      const len = Math.hypot(dx, dz);
      if (len < 4) continue;
      const steps = Math.max(1, Math.ceil(len / 28));
      for (let s = 0; s < steps; s++) {
        const p0 = [a[0] + dx * (s / steps), a[1] + dz * (s / steps)];
        const p1 = [a[0] + dx * ((s + 1) / steps), a[1] + dz * ((s + 1) / steps)];
        const mx = (p0[0] + p1[0]) / 2;
        const mz = (p0[1] + p1[1]) / 2;
        const slen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1;
        let ox = -(p1[1] - p0[1]) / slen;
        let oz = (p1[0] - p0[0]) / slen;
        if (pointInPoly(mx + ox * 5, mz + oz * 5, ring)) { ox = -ox; oz = -oz; }
        if (pointInPoly(mx + ox * 5, mz + oz * 5, ring)) continue;
        const id = frontageKind(mx, mz, ox);
        if (!id) continue;
        segments.push({ id, a: p0, b: p1, ox, oz });
      }
    }
  }
  return stitchBank(segments);
}

// A paved strip along the outside of a wide channel, so the bank meets the
// water. The Bund and Lujiazui frontages are walls instead, built separately.
export function bankQuays(land, { bundFrame = true } = {}) {
  const waters = land.filter((f) => f.kind === LAND.WATER && f.rings?.[0] && polygonArea(f.rings[0]) > 80000);
  const quays = [];
  for (const water of waters) {
    const ring = water.rings[0];
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      const dx = b[0] - a[0];
      const dz = b[1] - a[1];
      const len = Math.hypot(dx, dz);
      if (len < 3) continue;
      const steps = Math.max(1, Math.ceil(len / 36));
      for (let s = 0; s < steps; s++) {
        const t0 = s / steps;
        const t1 = (s + 1) / steps;
        const p0 = [a[0] + dx * t0, a[1] + dz * t0];
        const p1 = [a[0] + dx * t1, a[1] + dz * t1];
        const mx = (p0[0] + p1[0]) / 2;
        const mz = (p0[1] + p1[1]) / 2;
        const slen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1;
        let ox = -(p1[1] - p0[1]) / slen;
        let oz = (p1[0] - p0[0]) / slen;
        if (pointInPoly(mx + ox * 5, mz + oz * 5, ring)) { ox = -ox; oz = -oz; }
        if (pointInPoly(mx + ox * 5, mz + oz * 5, ring)) continue;
        if (bundFrame && frontageKind(mx, mz, ox)) continue;
        const bund = bundFrame && ox < -0.35 && mz > -1200 && mz < 1100;
        const depth = bund ? 48 : 16;
        const near = 1.2;
        const q0 = [p0[0] + ox * near, p0[1] + oz * near];
        const q1 = [p1[0] + ox * near, p1[1] + oz * near];
        const q2 = [p1[0] + ox * (near + depth), p1[1] + oz * (near + depth)];
        const q3 = [p0[0] + ox * (near + depth), p0[1] + oz * (near + depth)];
        const farX = mx + ox * (near + depth);
        const farZ = mz + oz * (near + depth);
        if (pointInPoly(farX, farZ, ring)) continue;
        quays.push({ kind: LAND.PLAZA, rings: [ensureWinding([q0, q1, q2, q3], true)] });
      }
    }
  }
  land.push(...quays);
  return quays.length;
}

function eastEdge(building) {
  let edge = -Infinity;
  for (const p of building.rings[0]) if (p[0] > edge) edge = p[0];
  return edge;
}

function westEdge(building) {
  let edge = Infinity;
  for (const p of building.rings[0]) if (p[0] < edge) edge = p[0];
  return edge;
}

function bundBuff(id) {
  const factor = 0.92 + ((Math.abs(id) * 13) % 11) / 100;
  const channel = (value) => Math.max(0, Math.min(255, Math.round(value * factor)));
  return ((channel(0xd2) << 16) | (channel(0xbe) << 8) | channel(0xa0)) >>> 0;
}

// The facade steps west as it goes north. A straight guide keeps an inland
// block from joining just because it is the easternmost thing on its block.
function bundGuide(z) {
  return -1168 + (z + 500) * 0.155;
}

function riverYaw(ring) {
  let best = 0;
  let yaw = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    if (len > best) {
      best = len;
      yaw = Math.atan2(-dz, dx);
    }
  }
  return { yaw, len: best };
}

// Yuyuan, its bazaar and the City God Temple: every low building in the
// block between Renmin Road and Fangbang Road is Ming-Qing style, with
// white plaster, timber and a grey tile roof whose eaves turn up. The
// 25-storey hotel on the corner is left as it is.
const YUYUAN = { minX: -1290, maxX: -860, minZ: 920, maxZ: 1320 };

export function markClassical(buildings) {
  let n = 0;
  for (const b of buildings) {
    const c = b.centroid || centroid(b.rings[0]);
    if (c[0] < YUYUAN.minX || c[0] > YUYUAN.maxX || c[1] < YUYUAN.minZ || c[1] > YUYUAN.maxZ) continue;
    const wall = b.topY - b.baseY;
    if (wall > 40 || b.kind === KIND.LANDMARK) continue;
    const teahouse = /湖心亭/.test(b.name || '');
    if (teahouse) {
      // Two storeys under two tiers of flying eaves.
      b.storeys = 2;
      b.topY = b.baseY + 7.2;
    } else {
      b.storeys = Math.max(1, Math.min(6, b.storeys || Math.round(wall / 3.6)));
    }
    const rise = teahouse ? 4.6 : Math.min(6, Math.max(2.2, Math.sqrt(b.area || 100) * 0.16));
    b.kind = KIND.CLASSICAL;
    b.roofShape = ROOF.CHINESE;
    b.roofHeight = rise;
    b.topY += rise;
    if (!b.realColour) b.color = 0xd9d3c6;
    b.roofColor = 0x33363a;
    n += 1;
  }
  return n;
}

export function markBundRow(buildings) {
  const pool = [];
  for (const building of buildings) {
    const c = building.centroid;
    if (!c || building.kind === KIND.LANDMARK) continue;
    const height = building.topY - building.baseY;
    if (height < 15 || height > 55) continue;
    if (c[1] < -540 || c[1] > 430) continue;
    if (c[0] < -1320 || c[0] > -1000) continue;
    if (building.area < 280 || building.area > 8000) continue;
    const depth = eastEdge(building) - westEdge(building);
    if (depth < 16 || depth > 90) continue;
    const edge = eastEdge(building);
    const guide = bundGuide(building.centroid[1]);
    if (edge < guide - 88 || edge > guide + 26) continue;
    pool.push(building);
  }
  const frontAt = (z) => {
    let face = null;
    for (const building of pool) {
      if (Math.abs(building.centroid[1] - z) >= 55) continue;
      const edge = eastEdge(building);
      if (face == null || edge > face) face = edge;
    }
    return face;
  };
  const front = [];
  for (const building of pool) {
    const face = frontAt(building.centroid[1]);
    if (face == null) continue;
    const edge = eastEdge(building);
    if (edge < face - 30) continue;
    building.kind = KIND.HISTORIC;
    building.color = bundBuff(building.id);
    front.push(building);
  }
  front.sort((a, b) => a.centroid[1] - b.centroid[1]);
  front.forEach((building, index) => {
    const name = building.name || '';
    if (/轮船招商局|盘谷/.test(name)) building.cupola = 1;
    else if (/友邦|外滩六号|外滩6号/.test(name)) building.cupola = 0;
    else if (/农业银行/.test(name)) building.cupola = 0;
    else if (/清算所/.test(name)) building.cupola = 2;
    else if (/浦东发展|公共服务/.test(name)) building.cupola = -1;
    else building.cupola = index % 4 === 3 ? -1 : index % 4;
  });
  return front;
}

function stitchLines(items) {
  const groups = new Map();
  for (const item of items) {
    const key = `${item.ref || item.name || item.id}|${item.tunnel ? 1 : 0}|${item.bridge ? 1 : 0}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({
      points: item.points.map((p) => p.slice()),
      y: item.y.slice(),
      ref: item.ref, name: item.name, tunnel: item.tunnel, bridge: item.bridge,
    });
  }
  const lines = [];
  const near = (a, ia, b, ib) => Math.hypot(a.points[ia][0] - b.points[ib][0], a.points[ia][1] - b.points[ib][1]) < 1.2;
  for (const group of groups.values()) {
    const pool = group;
    while (pool.length) {
      let cur = pool.pop();
      let moved = true;
      while (moved) {
        moved = false;
        for (let i = 0; i < pool.length; i++) {
          const other = pool[i];
          const n = cur.points.length - 1;
          const m = other.points.length - 1;
          if (near(cur, n, other, 0)) {
            cur.points.push(...other.points.slice(1));
            cur.y.push(...other.y.slice(1));
          } else if (near(cur, n, other, m)) {
            cur.points.push(...other.points.slice(0, -1).reverse());
            cur.y.push(...other.y.slice(0, -1).reverse());
          } else if (near(cur, 0, other, m)) {
            cur.points = other.points.concat(cur.points.slice(1));
            cur.y = other.y.concat(cur.y.slice(1));
          } else if (near(cur, 0, other, 0)) {
            cur.points = other.points.slice().reverse().concat(cur.points.slice(1));
            cur.y = other.y.slice().reverse().concat(cur.y.slice(1));
          } else continue;
          pool.splice(i, 1);
          moved = true;
          break;
        }
      }
      if (polylineLength(cur.points) > 40) lines.push(cur);
    }
  }
  return lines;
}

// Ends that meet, and every vertex two roads share. OSM often runs a street
// on through a T-junction, so the side road's end is the only end there; the
// shared node still marks the crossing.
function junctionPoints(roads, isJunction = null) {
  const count = new Map();
  const at = new Map();
  const shared = [];
  for (const road of roads) {
    if (!road.drive) continue;
    for (const end of [road.points[0], road.points.at(-1)]) {
      const key = `${Math.round(end[0] / 3)}|${Math.round(end[1] / 3)}`;
      count.set(key, (count.get(key) || 0) + 1);
      at.set(key, end);
    }
    if (isJunction) for (const p of road.points) if (isJunction(p)) shared.push(p);
  }
  return [...count.entries()].filter(([, n]) => n >= 2).map(([key]) => at.get(key)).concat(shared);
}

// The surface carriageways, for asking whether a pavement would lie on one.
// Shanghai's OSM draws each direction of a boulevard, and its service roads,
// as separate ways a few metres apart; a pavement laid beside one of them
// would otherwise cover the next.
export function carriagewayIndex(roads) {
  const size = 24;
  const cell = (v) => Math.floor(v / size);
  const buckets = new Map();
  let reach = 0;
  for (const road of roads) {
    if (!road.drive || road.bridge) continue;
    const half = road.width / 2;
    reach = Math.max(reach, half);
    for (let i = 1; i < road.points.length; i++) {
      const a = road.points[i - 1];
      const b = road.points[i];
      const seg = { road, a, b, half, ya: road.y[i - 1], yb: road.y[i] };
      for (let x = cell(Math.min(a[0], b[0])); x <= cell(Math.max(a[0], b[0])); x++) {
        for (let z = cell(Math.min(a[1], b[1])); z <= cell(Math.max(a[1], b[1])); z++) {
          const key = `${x},${z}`;
          let list = buckets.get(key);
          if (!list) buckets.set(key, list = []);
          list.push(seg);
        }
      }
    }
  }
  // True when x,z lies within pad metres of the edge of a carriageway other
  // than self, at about height y.
  return (x, z, y, self, pad) => {
    const r = reach + pad;
    for (let i = cell(x - r); i <= cell(x + r); i++) {
      for (let j = cell(z - r); j <= cell(z + r); j++) {
        for (const s of buckets.get(`${i},${j}`) || []) {
          if (s.road === self) continue;
          const dx = s.b[0] - s.a[0];
          const dz = s.b[1] - s.a[1];
          const t = Math.max(0, Math.min(1, ((x - s.a[0]) * dx + (z - s.a[1]) * dz) / (dx * dx + dz * dz || 1)));
          if (Math.abs(s.ya + (s.yb - s.ya) * t - y) > 3) continue;
          if (Math.hypot(x - s.a[0] - dx * t, z - s.a[1] - dz * t) < s.half + pad) return true;
        }
      }
    }
    return false;
  };
}

// Raised medians. OSM draws each direction of a boulevard, and a parallel
// service road, as its own one-way line a few metres from the next; the
// strip between them was left as bare ground painted like a yard. Wherever a
// one-way carriageway runs alongside another, 0.6 to 12 m away, the gap is
// filled with a kerbed median. It stops short of junctions, where the
// junction box takes over. Each pair is laid once, from the lower-numbered
// line.
export function medianStrips(roads, nearJunction = () => false) {
  const ways = roads.filter((road) => road.drive && road.oneway && !road.bridge && !road.ribbon
    && road.points.length >= 2 && road.cls !== ROAD.LINK);
  const size = 24;
  const cell = (v) => Math.floor(v / size);
  const grid = new Map();
  ways.forEach((road, id) => {
    for (let i = 1; i < road.points.length; i++) {
      const a = road.points[i - 1];
      const b = road.points[i];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 0.1) continue;
      const seg = { id, road, a, b, ux: (b[0] - a[0]) / len, uz: (b[1] - a[1]) / len, ya: road.y[i - 1], yb: road.y[i] };
      for (let x = cell(Math.min(a[0], b[0])); x <= cell(Math.max(a[0], b[0])); x++) {
        for (let z = cell(Math.min(a[1], b[1])); z <= cell(Math.max(a[1], b[1])); z++) {
          const key = `${x},${z}`;
          let list = grid.get(key);
          if (!list) grid.set(key, list = []);
          list.push(seg);
        }
      }
    }
  });
  const reachMax = 12 + 30;
  const out = [];
  ways.forEach((road, id) => {
    const half = road.width / 2;
    const { points, ys } = densify(road.points, road.y, 4);
    let run = null;
    const flush = () => {
      if (run && run.a.length >= 3 && polylineLength(run.a) >= 8) out.push(run);
      run = null;
    };
    for (let i = 0; i < points.length; i++) {
      const [x, z] = points[i];
      const j = Math.min(i + 1, points.length - 1);
      const k = Math.max(i - 1, 0);
      const tx = points[j][0] - points[k][0];
      const tz = points[j][1] - points[k][1];
      const tl = Math.hypot(tx, tz) || 1;
      const ux = tx / tl;
      const uz = tz / tl;
      let best = null;
      for (let gx = cell(x - reachMax); gx <= cell(x + reachMax); gx++) {
        for (let gz = cell(z - reachMax); gz <= cell(z + reachMax); gz++) {
          for (const s of grid.get(`${gx},${gz}`) || []) {
            if (s.road === road) continue;
            if (Math.abs(s.ux * ux + s.uz * uz) < 0.94) continue;
            const dx = s.b[0] - s.a[0];
            const dz = s.b[1] - s.a[1];
            const t = Math.max(0, Math.min(1, ((x - s.a[0]) * dx + (z - s.a[1]) * dz) / (dx * dx + dz * dz)));
            const qx = s.a[0] + dx * t;
            const qz = s.a[1] + dz * t;
            const d = Math.hypot(qx - x, qz - z);
            const gap = d - half - s.road.width / 2;
            if (gap < 0.6 || gap > 12) continue;
            // Side by side, not one ahead of the other.
            if (Math.abs((qx - x) * ux + (qz - z) * uz) > 0.3 * d) continue;
            const qy = s.ya + (s.yb - s.ya) * t;
            if (Math.abs(qy - ys[i]) > 1) continue;
            if (!best || d < best.d) best = { s, d, gap, qx, qz, qy };
          }
        }
      }
      if (!best || best.s.id < id) {
        flush();
        continue;
      }
      const nx = (best.qx - x) / best.d;
      const nz = (best.qz - z) / best.d;
      const mx = x + nx * (half + best.gap / 2);
      const mz = z + nz * (half + best.gap / 2);
      if (nearJunction(mx, mz, 12 + best.gap / 2)) {
        flush();
        continue;
      }
      if (run && (run.partner !== best.s.road || Math.abs(run.width.at(-1) - best.gap) > 1.5)) flush();
      if (!run) run = { partner: best.s.road, a: [], b: [], y: [], width: [], centre: [] };
      const otherHalf = best.s.road.width / 2;
      run.a.push([x + nx * half, z + nz * half]);
      run.b.push([best.qx - nx * otherHalf, best.qz - nz * otherHalf]);
      run.y.push((ys[i] + best.qy) / 2 + 0.18);
      run.width.push(best.gap);
      run.centre.push([mx, mz]);
    }
    flush();
  });
  return out.map(({ a, b, y, width, centre }) => ({ a, b, y, width, centre }));
}

// Even samples along a line, with heights carried along. Samples that are
// not original vertices are marked, so a straight run can drop them again.
function densify(points, ys, step) {
  const outP = [points[0]];
  const outY = [ys[0]];
  const extra = [false];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      outP.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      outY.push(ys[i - 1] + (ys[i] - ys[i - 1]) * t);
      extra.push(k < n);
    }
  }
  return { points: outP, ys: outY, extra };
}

// The shopping streets among the named pedestrian ways (Nanjing Road, the
// old town by Yuyuan): neon signs hang along them and the evening crowd
// walks them. Quiet heritage lanes and the riverside belt are left alone.
const SHOP_STREET = /南京|步行街|城隍庙|豫园|方浜|福佑|七浦/;

export function collectShopStreets(elements, proj) {
  const out = [];
  for (const el of elements) {
    if (el.type !== 'way' || el.tags?.highway !== 'pedestrian' || !SHOP_STREET.test(el.tags.name || '')) continue;
    if (el.tags.area === 'yes' || el.tags.bridge || el.tags.tunnel) continue;
    const points = projectWay(el, proj);
    if (points.length < 2 || wayLength(points) < 60) continue;
    out.push({ name: el.tags.name, points });
  }
  return out;
}

function placeProps(buildings, roads, land, sampleHeight, nearJunction, signals = [], rails = [], shopStreets = []) {
  const props = [];
  let trees = 0;
  let lamps = 0;
  const waters = land.filter((f) => f.kind === LAND.WATER).map((f) => f.rings[0]);
  const blocked = (x, z) => waters.some((ring) => pointInPoly(x, z, ring));
  const shells = [];
  for (const building of buildings) {
    const ring = building.rings?.[0];
    if (!ring || ring.length < 3 || !Array.isArray(ring[0])) continue;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const p of ring) {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minZ) minZ = p[1];
      if (p[1] > maxZ) maxZ = p[1];
    }
    shells.push({ ring, minX, maxX, minZ, maxZ, building });
  }
  const buildingAt = (px, pz) => {
    for (const shell of shells) {
      if (px < shell.minX || px > shell.maxX || pz < shell.minZ || pz > shell.maxZ) continue;
      if (pointInPoly(px, pz, shell.ring)) return shell.building;
    }
    return null;
  };
  const insideBuilding = (px, pz) => buildingAt(px, pz) !== null;

  const treeRoads = [
    ...roads.filter((road) => /中山东/.test(road.name || '')),
    ...roads.filter((road) => !/中山东/.test(road.name || '')),
  ];
  for (const road of treeRoads) {
    if (!road.drive) continue;
    const treeStep = /中山东/.test(road.name || '') ? 10
      : road.cls === ROAD.RESIDENTIAL || road.cls === ROAD.SERVICE ? 8 : 12;
    let walked = 0;
    let nextTree = treeStep * 0.45;
    let nextLamp = 8;
    let nextPier = 12;
    for (let i = 1; i < road.points.length; i++) {
      const a = road.points[i - 1];
      const b = road.points[i];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 0.5) continue;
      const dx = (b[0] - a[0]) / len;
      const dz = (b[1] - a[1]) / len;
      const rx = -dz;
      const rz = dx;
      const at = (dist) => {
        const t = dist - walked;
        return [a[0] + dx * t, a[1] + dz * t];
      };
      if (!road.bridge && road.cls !== ROAD.MOTORWAY) {
        const bundBoulevard = /中山东/.test(road.name || '');
        while (nextTree < walked + len && trees < 5200) {
          const [x, z] = at(nextTree);
          const y = road.y ? road.y[i - 1] : sampleHeight(x, z) + (road.lift || 0);
          const side = bundBoulevard
            ? road.width * 0.5 + 1.5
            : road.width * 0.5 + Math.max(road.sidewalk || 2.8, 2.2) - 0.7;
          if (!nearJunction(x, z, bundBoulevard ? 3.5 : 9)) {
            // Plane trees stand on the building side of the Bund boulevard, west of the curb.
            const sides = bundBoulevard ? [rx >= 0 ? -1 : 1] : [-1, 1];
            for (const s of sides) {
              let tx = x + rx * side * s;
              let tz = z + rz * side * s;
              if (bundBoulevard) {
                for (let n = 0; n < 5 && insideBuilding(tx, tz); n++) {
                  tx -= rx * s * 1.3;
                  tz -= rz * s * 1.3;
                }
                if (insideBuilding(tx, tz)) continue;
              }
              if (!blocked(tx, tz)) {
                props.push({
                  kind: PROP.TREE, variant: trees % 3, x: tx, y, z: tz,
                  rot: (trees * 0.7) % 6.28,
                  scale: bundBoulevard ? 1.55 + (trees % 4) * 0.1 : 0.82 + (trees % 5) * 0.07,
                  extra: 1,
                });
                trees += 1;
              }
            }
          }
          nextTree += treeStep;
        }
        while (nextLamp < walked + len && lamps < 2200 && road.cls !== ROAD.SERVICE) {
          const [x, z] = at(nextLamp);
          const y = road.y ? road.y[i - 1] : sampleHeight(x, z);
          const side = road.width * 0.5 + Math.max(road.sidewalk || 0, 0.6) - 0.35;
          if (!nearJunction(x, z, 7)) {
            for (const s of [-1, 1]) {
              props.push({
                kind: PROP.LAMP, variant: 0,
                x: x + rx * side * s, y, z: z + rz * side * s,
                rot: Math.atan2(dx, dz), scale: 1, extra: 8,
              });
              lamps += 1;
            }
          }
          nextLamp += 30;
        }
      }
      if (road.bridge && road.drive) {
        while (nextPier < walked + len) {
          const t = (nextPier - walked) / len;
          const [x, z] = at(nextPier);
          const deck = road.y[i - 1] + (road.y[i] - road.y[i - 1]) * t;
          const ground = sampleHeight(x, z);
          const clearance = deck - ground;
          // No piers in the river: the long crossings span it (Nanpu and
          // Yangpu are cable-stayed, Waibaidu's one pier is modelled).
          if (clearance > 2.4 && !blocked(x, z)) {
            props.push({
              kind: PROP.PIER, variant: 0, x, y: ground, z,
              rot: Math.atan2(dx, dz), scale: 0.85, extra: clearance,
            });
          }
          nextPier += 22;
        }
      }
      walked += len;
    }
  }

  for (const road of roads) {
    if (!road.ribbon || !road.bridge || !road.y) continue;
    let walked = 0;
    let nextPier = road.ring ? 6 : 10;
    const spacing = road.ring ? 20 : 26;
    for (let i = 1; i < road.points.length; i++) {
      const a = road.points[i - 1];
      const b = road.points[i];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 0.5) continue;
      while (nextPier < walked + len) {
        const t = (nextPier - walked) / len;
        const x = a[0] + (b[0] - a[0]) * t;
        const z = a[1] + (b[1] - a[1]) * t;
        const deck = road.y[i - 1] + (road.y[i] - road.y[i - 1]) * t;
        const ground = sampleHeight(x, z);
        const clearance = deck - ground;
        if (clearance > 2.2 && !blocked(x, z)) {
          props.push({
            kind: PROP.PIER, variant: 0, x, y: ground, z,
            rot: Math.atan2(b[0] - a[0], b[1] - a[1]),
            scale: road.ring ? 0.7 : 0.55,
            extra: clearance,
          });
        }
        nextPier += spacing;
      }
      walked += len;
    }
  }

  // Blade signs: every few metres along a shopping street, find the facade
  // on each side and hang a tall sign off it, edge-on to the street so the
  // lettering faces people walking along it.
  let neon = 0;
  for (const street of shopStreets) {
    const pts = street.points;
    let walked = 0;
    let next = 6;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 0.5) continue;
      const dx = (b[0] - a[0]) / len;
      const dz = (b[1] - a[1]) / len;
      while (next < walked + len) {
        const t = next - walked;
        const x = a[0] + dx * t;
        const z = a[1] + dz * t;
        for (const s of [-1, 1]) {
          const rng = mulberry32(Math.round(x * 7 + z * 13 + s * 5));
          if (rng() < 0.3) continue;
          let hit = null;
          let d = 2;
          for (; d < 32; d += 0.5) {
            hit = buildingAt(x - dz * s * d, z + dx * s * d);
            if (hit) break;
          }
          if (!hit) continue;
          const tall = hit.topY - hit.baseY;
          if (tall < 9) continue;
          const h = Math.min(16, Math.max(5, tall - 7)) * (0.7 + rng() * 0.3);
          const out = d - 1.05;
          props.push({
            kind: PROP.NEON,
            variant: Math.floor(rng() * 16),
            x: x - dz * s * out,
            y: hit.baseY + 4.5 + h / 2,
            z: z + dx * s * out,
            rot: Math.atan2(dx, dz),
            scale: 1.7,
            extra: h,
          });
          neon += 1;
        }
        next += 9 + (neon % 3) * 2;
      }
      walked += len;
    }
  }

  // Elevated metro (lines 3/4, 16, the maglev) stands on a row of columns.
  for (const rail of rails) {
    if (!rail.bridge) continue;
    let walked = 0;
    let nextPier = 12;
    for (let i = 1; i < rail.points.length; i++) {
      const a = rail.points[i - 1];
      const b = rail.points[i];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 0.5) continue;
      while (nextPier < walked + len) {
        const t = (nextPier - walked) / len;
        const x = a[0] + (b[0] - a[0]) * t;
        const z = a[1] + (b[1] - a[1]) * t;
        const deck = rail.y[i - 1] + (rail.y[i] - rail.y[i - 1]) * t - 1.1;
        const clearance = deck - sampleHeight(x, z);
        if (clearance > 2.2 && !blocked(x, z)) {
          props.push({
            kind: PROP.PIER, variant: 0, x, y: sampleHeight(x, z), z,
            rot: Math.atan2(b[0] - a[0], b[1] - a[1]), scale: 0.6, extra: clearance,
          });
        }
        nextPier += 30;
      }
      walked += len;
    }
  }

  for (const signal of signals) {
    let rot = 0;
    let best = 36 * 36;
    for (const road of roads) {
      if (!road.drive) continue;
      for (let i = 1; i < road.points.length; i++) {
        const a = road.points[i - 1];
        const b = road.points[i];
        const mx = (a[0] + b[0]) / 2;
        const mz = (a[1] + b[1]) / 2;
        const d = (mx - signal.x) ** 2 + (mz - signal.z) ** 2;
        if (d < best) {
          best = d;
          rot = Math.atan2(b[0] - a[0], b[1] - a[1]);
        }
      }
    }
    const rx = -Math.cos(rot);
    const rz = Math.sin(rot);
    props.push({
      kind: PROP.LIGHT, variant: 0,
      x: signal.x + rx * 7, y: sampleHeight(signal.x, signal.z), z: signal.z + rz * 7,
      rot, scale: 1, extra: 0,
    });
  }

  for (const feature of land) {
    if (feature.kind !== LAND.PARK && feature.kind !== LAND.WOOD) continue;
    const ring = feature.rings[0];
    const area = polygonArea(ring);
    if (area < 80 || area > 250000) continue;
    const box = ringBBox(ring);
    // Small walled gardens (Yu Garden) are thick with trees; big parks are open.
    const spacing = area > 80000 ? 18 : area < 25000 ? 9 : 14;
    const rng = mulberry32(Math.round(box.minX * 10 + box.minZ));
    // The street trees used to take most of a 5600 cap, so the parks met
    // last, Yu Garden among them, got none.
    for (let x = box.minX; x <= box.maxX && trees < 12000; x += spacing) {
      for (let z = box.minZ; z <= box.maxZ && trees < 12000; z += spacing) {
        const jx = x + (rng() - 0.5) * spacing * 0.8;
        const jz = z + (rng() - 0.5) * spacing * 0.8;
        if (!pointInPoly(jx, jz, ring) || blocked(jx, jz) || insideBuilding(jx, jz)) continue;
        props.push({
          kind: PROP.TREE, variant: Math.floor(rng() * 3), x: jx, y: sampleHeight(jx, jz), z: jz,
          rot: rng() * 6.28, scale: 1.05 + rng() * 0.7, extra: 1,
        });
        trees += 1;
      }
    }
  }

  for (const building of buildings) {
    const height = building.topY - building.baseY;
    const outer = building.rings[0];
    const rng = mulberry32(building.id * 97 + 3);
    const c = building.centroid || centroid(outer);
    if (building.kind === KIND.HISTORIC && building.cupola >= 0 && !building.roofShape) {
      const { yaw, len } = riverYaw(outer);
      let variant = building.cupola;
      if (variant === 2 && len < 28) variant = 0;
      const span = Math.min(12, Math.max(6.2, len * 0.2));
      props.push({
        kind: PROP.CUPOLA,
        variant,
        x: c[0],
        y: building.topY,
        z: c[1],
        rot: yaw,
        scale: span,
        extra: variant === 1 ? span * 1.05 : span * 0.78,
      });
    }
    // The centroid of an L, a ring or a courtyard block can fall outside the
    // roof, which left plant rooms hanging in the air beside the tower.
    const onRoof = (x, z, r = 0) => [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r]].every(([dx, dz]) =>
      pointInPoly(x + dx, z + dz, outer) && !building.rings.slice(1).some((hole) => pointInPoly(x + dx, z + dz, hole)));
    if (building.kind !== KIND.HISTORIC && height > 14 && building.area > 50 && !building.roofShape && onRoof(c[0], c[1], 3)) {
      if (height > 220) {
        props.push({ kind: PROP.PENTHOUSE, variant: 1, x: c[0], y: building.topY, z: c[1], rot: 0, scale: 7, extra: 14 });
      } else {
        props.push({
          kind: PROP.PENTHOUSE, variant: 0, x: c[0], y: building.topY, z: c[1],
          rot: rng() * Math.PI, scale: 2.4 + rng() * 2.4, extra: 2 + rng() * 1.4,
        });
      }
      const n = 1 + Math.floor(rng() * 3);
      for (let i = 0; i < n; i++) {
        const ang = rng() * Math.PI * 2;
        const rad = 1.5 + rng() * 4;
        if (!onRoof(c[0] + Math.cos(ang) * rad, c[1] + Math.sin(ang) * rad, 1.5)) continue;
        props.push({
          kind: rng() > 0.5 ? PROP.AC : PROP.TANK,
          variant: 0,
          x: c[0] + Math.cos(ang) * rad,
          y: building.topY,
          z: c[1] + Math.sin(ang) * rad,
          rot: rng() * 6.28,
          scale: 0.7 + rng() * 0.6,
          extra: 0.6 + rng() * 0.5,
        });
      }
    }
    if ((building.kind === 3 || building.kind === 6) && height > 6 && height < 80) {
      let best = 0;
      let bestLen = 0;
      for (let i = 0; i < outer.length; i++) {
        const a = outer[i];
        const b = outer[(i + 1) % outer.length];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len > bestLen) { bestLen = len; best = i; }
      }
      if (bestLen > 8) {
        const a = outer[best];
        const b = outer[(best + 1) % outer.length];
        const dx = b[0] - a[0];
        const dz = b[1] - a[1];
        const len = Math.hypot(dx, dz) || 1;
        const nx = -dz / len;
        const nz = dx / len;
        props.push({
          kind: PROP.SIGN,
          variant: building.id % 8,
          x: (a[0] + b[0]) / 2 + nx * 0.35,
          y: building.baseY + 3.15,
          z: (a[1] + b[1]) / 2 + nz * 0.35,
          rot: Math.atan2(nx, nz),
          scale: Math.min(8, bestLen * 0.62),
          extra: 1.45,
        });
      }
    }
  }
  return props;
}

// SRTM and Terrarium treat towers as terrain. On Shanghai's flat delta that
// lifts whole blocks onto mounds, so untrusted cells (building footprints and
// heights far from the lower quartile) are filled from neighbouring ground.
export function settleGround(grid, rings) {
  const { cols, rows, originX, originZ, step } = grid;
  const heights = Float32Array.from(grid.heights);
  const finite = [];
  for (let i = 0; i < heights.length; i++) {
    if (Number.isFinite(heights[i])) finite.push(heights[i]);
  }
  finite.sort((a, b) => a - b);
  if (!finite.length) return { ...grid, heights };
  const q25 = finite[Math.floor((finite.length - 1) * 0.25)];
  const low = q25 - 8;
  const high = q25 + 8;
  // Footprints are marked from each building's bounding box, not by testing
  // every building at every grid point: the cost follows the area the
  // buildings cover instead of grid points times buildings, which ran to
  // minutes on a whole district. The test per point is the same.
  const onBuilding = new Uint8Array(heights.length);
  for (const ring of rings) {
    if (!ring || ring.length < 3) continue;
    const box = ringBBox(ring);
    const c0 = Math.max(0, Math.floor((box.minX - originX) / step) - 1);
    const c1 = Math.min(cols - 1, Math.ceil((box.maxX - originX) / step) + 1);
    const r0 = Math.max(0, Math.floor((box.minZ - originZ) / step) - 1);
    const r1 = Math.min(rows - 1, Math.ceil((box.maxZ - originZ) / step) + 1);
    for (let r = r0; r <= r1; r++) {
      const z = originZ + r * step;
      if (z < box.minZ || z > box.maxZ) continue;
      for (let c = c0; c <= c1; c++) {
        const i = r * cols + c;
        if (onBuilding[i]) continue;
        const x = originX + c * step;
        if (x >= box.minX && x <= box.maxX && pointInPoly(x, z, ring)) onBuilding[i] = 1;
      }
    }
  }
  const known = new Uint8Array(heights.length);
  let trustCount = 0;
  for (let i = 0; i < heights.length; i++) {
    const h = heights[i];
    if (!Number.isFinite(h) || h < low || h > high || onBuilding[i]) continue;
    known[i] = 1;
    trustCount += 1;
  }
  if (trustCount < heights.length * 0.12) return { ...grid, heights };

  // Untrusted cells take the mean of their trusted neighbours, one ring of
  // cells per pass, so each pass reads only what earlier passes settled.
  // Only the cells next to settled ground are visited.
  const out = Float32Array.from(heights);
  const NEIGHBOURS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const queued = new Uint8Array(heights.length);
  let frontier = [];
  const enqueueAround = (i, list) => {
    const c = i % cols;
    const r = (i - c) / cols;
    for (const [dc, dr] of NEIGHBOURS) {
      const cc = c + dc;
      const rr = r + dr;
      if (cc < 0 || rr < 0 || cc >= cols || rr >= rows) continue;
      const j = rr * cols + cc;
      if (known[j] || queued[j]) continue;
      queued[j] = 1;
      list.push(j);
    }
  };
  for (let i = 0; i < known.length; i++) if (known[i]) enqueueAround(i, frontier);
  const values = [];
  // As many passes as before: a far corner may stay as it was.
  for (let pass = Math.max(cols, rows); pass > 0 && frontier.length; pass--) {
    values.length = 0;
    for (const i of frontier) {
      const c = i % cols;
      const r = (i - c) / cols;
      let sum = 0;
      let count = 0;
      for (const [dc, dr] of NEIGHBOURS) {
        const cc = c + dc;
        const rr = r + dr;
        if (cc < 0 || rr < 0 || cc >= cols || rr >= rows) continue;
        const j = rr * cols + cc;
        if (!known[j]) continue;
        sum += out[j];
        count += 1;
      }
      values.push(sum / count);
    }
    // Commit the whole ring at once, then queue the next one.
    for (let k = 0; k < frontier.length; k++) {
      out[frontier[k]] = values[k];
      known[frontier[k]] = 1;
    }
    const next = [];
    for (const i of frontier) enqueueAround(i, next);
    frontier = next;
  }
  return { ...grid, heights: out };
}

const BUND = [121.4905, 31.2400];
const LUJIAZUI = [121.5015, 31.2370];
const holds = (bbox, [lon, lat]) => !!bbox && lon > bbox.west && lon < bbox.east && lat > bbox.south && lat < bbox.north;

// The two close views frame the tallest building from the west and from
// the south-east. They are named after the Bund and Lujiazui only when the
// area holds them; a box elsewhere in the city got buttons with those names.
export function cameraPresets(buildings, bounds, bbox = null, landmarks = []) {
  let focus = null;
  for (const building of buildings) {
    const h = building.topY - building.baseY;
    if (!focus || h > focus.h) focus = { x: building.centroid[0], z: building.centroid[1], h };
  }
  if (!focus) {
    focus = {
      x: (bounds.minX + bounds.maxX) / 2,
      z: (bounds.minZ + bounds.maxZ) / 2,
      h: 48,
    };
  }
  const span = Math.max(bounds.maxX - bounds.minX, 480);
  // 外滩 is the view from the Bund across to Lujiazui. Placed off the
  // tallest tower alone it stood 460 m west of it, still in Pudong.
  const at = (id) => landmarks.find((item) => item.id === id);
  const customs = at('customs');
  const pearl = at('pearl');
  const tower = at('shanghai');
  const bundFromLandmarks = !!(customs && pearl && tower);
  const bund = bundFromLandmarks
    ? {
      position: [customs.x + 80, 40, customs.z - 40],
      target: [(pearl.x + tower.x) / 2 - 60, 150, (pearl.z + tower.z) / 2 - 60],
    }
    : {
      position: [focus.x - 460, 130, focus.z + 150],
      target: [focus.x, Math.min(120, focus.h * 0.18), focus.z],
    };
  return [
    {
      id: 'overview',
      name: '俯瞰',
      position: [focus.x - span * 0.04, Math.max(460, span * 0.4), focus.z + span * 0.26],
      target: [focus.x, Math.min(70, focus.h * 0.1), focus.z - span * 0.04],
    },
    {
      // From the Bund's own landmarks when the area has them; otherwise off
      // the tallest building, named after the Bund only inside it.
      ...(bundFromLandmarks || holds(bbox, BUND) ? { id: 'bund', name: '外滩' } : { id: 'west', name: '西侧近景' }),
      ...bund,
    },
    {
      ...(holds(bbox, LUJIAZUI) ? { id: 'lujiazui', name: '陆家嘴' } : { id: 'southeast', name: '东南近景' }),
      position: [focus.x + 220, 165, focus.z + 260],
      target: [focus.x, Math.min(150, focus.h * 0.22), focus.z],
    },
  ];
}

export function refineGrid(grid, step) {
  if (!step || step >= grid.step) return grid;
  const width = (grid.cols - 1) * grid.step;
  const depth = (grid.rows - 1) * grid.step;
  const cols = Math.floor(width / step) + 1;
  const rows = Math.floor(depth / step) + 1;
  const heights = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      heights[r * cols + c] = sampleGrid(grid, grid.originX + c * step, grid.originZ + r * step);
    }
  }
  return { ...grid, step, cols, rows, heights };
}

export function compileDataset({ area, elements, grid: rawGrid, demSource = '' }) {
  const grid = refineGrid(rawGrid, area.terrainStep);
  const proj = makeProjection(area.origin[0], area.origin[1]);
  const bounds = boundsFromBbox(proj, area.bbox);
  const areaRect = { minX: bounds.minX, maxX: bounds.maxX, minZ: bounds.minZ, maxZ: bounds.maxZ };
  const rough = parseCity(elements, proj, (x, z) => sampleGrid(grid, x, z));
  const settled = settleGround(grid, rough.buildings.map((building) => building.rings[0]));
  const carved = {
    ...settled,
    heights: Float32Array.from(settled.heights),
  };
  const hydro = carveWater(carved, rough.land.filter((f) => f.kind === LAND.WATER));
  const waterLevel = hydro ? hydro.waterLevel : null;
  const sampleHeight = (x, z) => sampleGrid(carved, x, z);
  // Bridge decks are lifted off the ground. Sampling the carved bed would sag
  // every span into the channel, so a point in the bed keeps the bank grade.
  const sampleDeck = (x, z) => {
    const y = sampleHeight(x, z);
    if (hydro && y < hydro.waterLevel + 0.4) return hydro.bank;
    return y;
  };
  const parsed = parseCity(elements, proj, sampleHeight);
  const bundFrame = inBundFrame(area.origin);
  bankQuays(parsed.land, { bundFrame });
  // The second parse makes new features; a pond finds its level by centre.
  for (const feature of parsed.land) {
    if (feature.kind !== LAND.WATER || !feature.rings?.[0]) continue;
    const [cx, cz] = centroid(feature.rings[0]);
    const pond = hydro?.ponds.find((p) => Math.hypot(p.cx - cx, p.cz - cz) < 2);
    if (pond) feature.level = pond.level;
  }
  const embankments = trimEmbankments(collectEmbankments(parsed.land, { bundFrame }), areaRect);
  markBundRow(parsed.buildings);
  markClassical(parsed.buildings);
  const tagged = parsed.buildings.filter((b) => b.realColour).length;
  const roofs = parsed.buildings.filter((b) => b.roofColor != null).length;
  console.log(`OSM colour or material on ${tagged} of ${parsed.buildings.length} buildings, roof:colour on ${roofs}`);

  const isJunction = roadJunctions(parsed.roads);
  const draped = [];
  for (const road of parsed.roads) {
    for (const part of clipPolyline(road.points, areaRect)) {
      if (road.zigzag && hydro?.ponds.length) {
        // Keep every turn, and sit the deck 0.75 m over the pond it crosses.
        const mid = part[part.length >> 1];
        const pond = hydro.ponds.reduce((a, b) => (Math.hypot(b.cx - mid[0], b.cz - mid[1]) < Math.hypot(a.cx - mid[0], a.cz - mid[1]) ? b : a));
        if (Math.hypot(pond.cx - mid[0], pond.cz - mid[1]) < 120) {
          draped.push({ ...road, points: part, y: part.map(() => pond.level + 0.75) });
          continue;
        }
      }
      const points = resamplePolyline(part, 16, road.drive ? isJunction : null);
      if (points.length < 2 || polylineLength(points) < (road.drive ? 0.5 : 4)) continue;
      const lifts = liftAlong(road, points);
      const sampled = points.map(([x, z], i) => sampleDeck(x, z) + 0.22 + lifts[i]);
      const y = road.bridge || road.ribbon ? sampled : relaxStreetGrade(points, sampled);
      draped.push({ ...road, points, y });
    }
  }
  flattenTerrainUnderRoads(carved, draped, hydro?.underWater);

  const onCarriageway = carriagewayIndex(draped);
  const graph = buildRoadGraph(draped, parsed.signals, isJunction, (x, z, y, road) => onCarriageway(x, z, y, road, 0));
  const railPieces = [];
  // The metro in the core runs underground. Drawing its tunnels on the
  // surface laid black track (blue-lit at night) across streets and roofs and
  // ran trains down the middle of roads, so only surface and elevated track
  // is kept.
  for (const rail of parsed.rails) {
    if (rail.tunnel) continue;
    for (const part of clipPolyline(rail.points, areaRect)) {
      const points = resamplePolyline(part, 18);
      if (polylineLength(points) < 30) continue;
      const y = points.map(([x, z]) => {
        const ground = sampleDeck(x, z);
        if (rail.bridge) return ground + 7;
        return ground + 0.35;
      });
      railPieces.push({ ...rail, points, y });
    }
  }
  const rails = stitchLines(railPieces);

  const landmarks = findLandmarks(parsed.footprints || parsed.buildings);
  // Fallback only. The Bund 12 frontage is named 上海浦东发展银行 and is picked
  // up by findLandmarks; this site is used when that name is missing.
  if (!landmarks.some((lm) => lm.id === 'hsbc')) {
    const [x, z] = proj.project(121.48495, 31.23835);
    if (x >= areaRect.minX && x <= areaRect.maxX && z >= areaRect.minZ && z <= areaRect.maxZ) {
      landmarks.push({
        id: 'hsbc',
        name: '汇丰银行大楼',
        x, z,
        y: sampleDeck(x, z),
        h: 52,
        yaw: Math.PI / 2,
        radius: 46,
      });
    }
  }
  const keptBuildings = parsed.buildings.filter((building) => !hiddenByLandmark(building, landmarks));
  const bridges = collectBridges(elements, proj, sampleDeck);
  const shopStreets = collectShopStreets(elements, proj);
  const nearJunction = pointProximity(junctionPoints(draped, isJunction));
  const medians = medianStrips(draped, nearJunction);
  // A pavement tagged on the inner side of a boulevard would lie on its median.
  const onMedian = carriagewayIndex(medians.map((m) => ({
    drive: true, points: m.centre, y: m.y, width: Math.max(...m.width),
  })));
  const props = placeProps(keptBuildings, draped, parsed.land, sampleHeight, nearJunction, parsed.signals, rails, shopStreets);

  const buckets = createBuckets();
  for (const building of keptBuildings) {
    const clipped = clipPolygon(building.rings[0], areaRect);
    if (clipped.length < 3) continue;
    const rings = [ensureWinding(clipped, true), ...building.rings.slice(1)];
    for (const [tx, tz] of tilesOverlapping(ringBBox(rings[0]))) {
      const rect = tileRect(tx, tz);
      const piece = clipRings(rings, rect, areaRect);
      if (!piece) continue;
      buckets.get(tx, tz).buildings.push({ ...building, rings: piece });
    }
  }
  for (const feature of parsed.land) {
    const outer = clipPolygon(feature.rings[0], areaRect);
    if (outer.length < 3 || polygonArea(outer) < 8) continue;
    for (const [tx, tz] of tilesOverlapping(ringBBox(outer))) {
      const rect = tileRect(tx, tz);
      const clipped = clipPolygon(outer, rect);
      if (clipped.length < 3 || polygonArea(clipped) < 4) continue;
      const rings = [ensureWinding(clipped, true)];
      for (const hole of feature.rings.slice(1)) {
        const h = ensureWinding(clipPolygon(hole, rect), false);
        if (h.length >= 3 && polygonArea(h) > 2) rings.push(h);
      }
      buckets.get(tx, tz).land.push({ kind: feature.kind, rings, level: feature.level });
    }
  }
  // A pavement stops short of junctions and of any other carriageway: the
  // other direction of a split boulevard, a service road or a side street.
  const clearPavement = (road, sw) => ({ points, ys, extra }) => {
    const parts = [];
    let cp = [];
    let cy = [];
    const flush = () => {
      if (cp.length >= 2 && polylineLength(cp) >= 3) parts.push({ points: cp, y: cy });
      cp = [];
      cy = [];
    };
    for (let i = 0; i < points.length; i++) {
      const [x, z] = points[i];
      if (nearJunction(x, z, 12) || onCarriageway(x, z, ys[i], road, sw / 2 - 0.3) || onMedian(x, z, ys[i], null, sw / 2 - 0.3)) {
        flush();
        continue;
      }
      // Keep the run's first and last samples and the original vertices.
      const last = i + 1 >= points.length || nearJunction(points[i + 1][0], points[i + 1][1], 12)
        || onCarriageway(points[i + 1][0], points[i + 1][1], ys[i + 1], road, sw / 2 - 0.3)
        || onMedian(points[i + 1][0], points[i + 1][1], ys[i + 1], null, sw / 2 - 0.3);
      if (cp.length && extra[i] && !last) continue;
      cp.push(points[i]);
      cy.push(ys[i]);
    }
    flush();
    return parts;
  };
  for (const road of draped) {
    if (road.ribbon) {
      const deck = road.y.map((y) => y + 0.08);
      appendStrip(buckets, road.points, deck, road.width / 2, ROAD.SIDEWALK, road.bridge ? 10 + (road.lanes || 1) : 0, areaRect);
      if (road.bridge) {
        appendSkirt(buckets, road.points, deck, road.width / 2, -0.9, areaRect, ROAD.SIDEWALK, 3);
        appendSkirt(buckets, road.points, road.y, road.width / 2, 0.85, areaRect);
      }
      continue;
    }
    const lanes = road.lanes || 2;
    // A quarter is exact in float32 and rounds away in older viewers.
    const flags = 10 + lanes + (road.oneWayMarkings ? 0.25 : 0);
    appendStrip(buckets, road.points, road.y, road.width / 2, road.cls, flags, areaRect);
    if (/中山东/.test(road.name || '') && !road.bridge) addBoulevardCrossings(buckets, road, areaRect);
    if (road.sidewalk) {
      const sw = road.sidewalk;
      const offset = road.width / 2 + sw / 2;
      const raised = road.y.map((y) => y + 0.16);
      const { left, right } = offsetSides(road.points, offset);
      const clear = clearPavement(road, sw);
      for (const center of [left, right]) {
        for (const part of clear(densify(center, raised, 3))) {
          appendStrip(buckets, part.points, part.y, sw / 2, ROAD.SIDEWALK, 0, areaRect);
        }
      }
      appendSkirt(buckets, road.points, road.y, road.width / 2, -0.16, areaRect, ROAD.SIDEWALK, 3);
    }
    if (road.bridge) {
      appendStrip(buckets, road.points, road.y.map((y) => y - 1.05), road.width / 2, road.cls, 1, areaRect);
      appendSkirt(buckets, road.points, road.y, road.width / 2, 1.05, areaRect);
      appendSkirt(buckets, road.points, road.y, road.width / 2, -0.9, areaRect, ROAD.SIDEWALK, 3);
    }
  }
  // Laid 3 cm over the arms, so their lane lines stop at the box edge.
  for (const pad of graph.pads) {
    appendPatch(buckets, pad.ring, pad.y.map((y) => y + 0.03), pad.top + 0.03, pad.cls, 4, areaRect);
  }
  for (const median of medians) appendBand(buckets, median, ROAD.MEDIAN, areaRect);
  for (const mark of graph.crosswalks) {
    appendStrip(buckets, mark.points, mark.y, mark.width / 2, ROAD.CROSSWALK, 10 + mark.width, areaRect);
  }
  for (const line of rails) {
    appendStrip(buckets, line.points, line.y, 1.7, ROAD.RAIL, 0, areaRect);
    if (line.bridge) {
      // A concrete trough under the track, so the viaduct is not a sheet.
      const deck = line.y.map((y) => y - 1.1);
      appendStrip(buckets, line.points, deck, 2.1, ROAD.MOTORWAY, 1, areaRect);
      appendSkirt(buckets, line.points, line.y.map((y) => y + 0.4), 2.1, 1.5, areaRect);
    }
  }
  for (const prop of props) {
    if (prop.x < areaRect.minX || prop.x > areaRect.maxX || prop.z < areaRect.minZ || prop.z > areaRect.maxZ) continue;
    const [tx, tz] = [Math.floor(prop.x / TILE), Math.floor(prop.z / TILE)];
    buckets.get(tx, tz).props.push(prop);
  }

  const tiles = new Map();
  for (const [key, bucket] of buckets.map) {
    const empty = !bucket.buildings.length && !bucket.land.length && !bucket.props.length && bucket.roads.indices.length === 0;
    if (empty) continue;
    tiles.set(key, {
      tx: bucket.tx,
      tz: bucket.tz,
      buildings: bucket.buildings,
      land: bucket.land,
      roads: bucket.roads,
      props: bucket.props,
    });
  }

  const presets = cameraPresets(parsed.buildings, bounds, area.bbox, landmarks);
  const manifest = {
    id: area.id,
    name: area.name,
    description: area.description || '',
    tileVersion: TILE_VERSION,
    tileSize: TILE,
    origin: { lon: area.origin[0], lat: area.origin[1] },
    bbox: area.bbox,
    bounds,
    waterLevel,
    // The carved channel floor; the terrain is painted as river below it + 2 m.
    riverBed: hydro ? hydro.bed : null,
    terrain: {
      file: 'terrain.bin',
      originX: carved.originX,
      originZ: carved.originZ,
      step: carved.step,
      cols: carved.cols,
      rows: carved.rows,
    },
    tiles: [...tiles.keys()].sort((a, b) => {
      const [ax, az] = a.split('_').map(Number);
      const [bx, bz] = b.split('_').map(Number);
      return az - bz || ax - bx;
    }),
    files: { roads: 'roads.json', rails: 'rails.json', skyline: 'skyline.json' },
    counts: {
      buildings: keptBuildings.length,
      landmarks: landmarks.length,
      roads: graph.edges.length,
      rails: rails.length,
      tiles: tiles.size,
    },
    view: area.view || { position: presets[0].position, target: presets[0].target },
    presets,
    // The outline lets a model that is more than a tower (the Peace Hotel's
    // wing, the Bank of China's block) fill the footprint it replaces.
    landmarks: landmarks.map(({ id, name, x, z, y, h, yaw, ring }) => ({
      id, name, x, z, y, h, yaw,
      ring: ring?.map(([px, pz]) => [Math.round(px * 10) / 10, Math.round(pz * 10) / 10]),
    })),
    bridges: bridges.map(({ id, name, kind, style, towerH, mainSpan, points }) => ({
      id, name, kind, style, towerH, mainSpan, points,
    })),
    embankments,
    shopStreets: shopStreets.map((street) => ({ name: street.name, points: street.points.map(([x, z]) => [Math.round(x * 10) / 10, Math.round(z * 10) / 10]) })),
    riverCenter: riverCenterline(parsed.land),
    generatedAt: new Date().toISOString(),
    attribution: {
      osm: '© OpenStreetMap contributors (ODbL)',
      dem: demSource,
      code: 'Original implementation of the approach used by jeantimex/tokyo (MIT)',
    },
  };

  const railJson = {
    lines: rails.map((line) => ({
      ref: line.ref || '',
      name: line.name || '',
      tunnel: Boolean(line.tunnel),
      bridge: Boolean(line.bridge),
      points: line.points.flatMap((p, i) => [p[0], line.y[i], p[1]]),
    })),
  };
  return {
    manifest, tiles, terrain: carved,
    roads: { nodes: graph.nodes, edges: graph.edges, walks: sidewalkWalks(draped) },
    rails: railJson,
    skyline: skylineBoxes(keptBuildings),
  };
}

// Street roads in this delta stay nearly level. A DEM spike or a viaduct
// sample must not hump the carriageway; bridges and ribbons keep their deck.
function relaxStreetGrade(points, y) {
  if (y.length < 3) return y.slice();
  const sorted = [...y].sort((a, b) => a - b);
  const mid = sorted[sorted.length >> 1];
  const near = [];
  for (let i = 0; i < y.length; i++) if (Math.abs(y[i] - mid) < 2.2) near.push(i);
  const a = near.length ? near[0] : 0;
  const b = near.length ? near[near.length - 1] : y.length - 1;
  const cum = [0];
  for (let i = 1; i < points.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  }
  const span = Math.max(1, cum[b] - cum[a]);
  const grade = Math.max(-0.015, Math.min(0.015, (y[b] - y[a]) / span));
  return y.map((_, i) => y[a] + grade * (cum[i] - cum[a]));
}

// A street's grade spreads 20 m either side; it stops at the water's edge, or
// the Bund's approach to the Waibaidu Bridge fills the Suzhou Creek mouth.
function flattenTerrainUnderRoads(grid, roads, wet = null) {
  const { cols, rows, originX, originZ, step } = grid;
  const original = Float32Array.from(grid.heights);
  const best = new Float32Array(grid.heights.length);
  const weight = new Float32Array(grid.heights.length);
  for (const road of roads) {
    if (road.bridge || road.ribbon || !road.y) continue;
    const half = road.width * 0.5 + Math.max(road.sidewalk || 0, 0) + 1.5;
    const apron = 20;
    for (let i = 1; i < road.points.length; i++) {
      const a = road.points[i - 1];
      const b = road.points[i];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const steps = Math.max(1, Math.ceil(len / Math.max(4, step * 0.5)));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const x = a[0] + (b[0] - a[0]) * t;
        const z = a[1] + (b[1] - a[1]) * t;
        const y = (road.y[i - 1] + (road.y[i] - road.y[i - 1]) * t) - 0.22;
        const reach = half + apron;
        const c0 = Math.max(0, Math.floor((x - reach - originX) / step));
        const c1 = Math.min(cols - 1, Math.ceil((x + reach - originX) / step));
        const r0 = Math.max(0, Math.floor((z - reach - originZ) / step));
        const r1 = Math.min(rows - 1, Math.ceil((z + reach - originZ) / step));
        for (let r = r0; r <= r1; r++) {
          const gz = originZ + r * step;
          for (let c = c0; c <= c1; c++) {
            const dx = originX + c * step - x;
            const dz = gz - z;
            const dist = Math.hypot(dx, dz);
            if (dist > reach) continue;
            const influence = dist <= half ? 1 : 1 - (dist - half) / apron;
            const idx = r * cols + c;
            if (wet && wet[idx]) continue;
            if (influence > weight[idx]) {
              weight[idx] = influence;
              best[idx] = y;
            }
          }
        }
      }
    }
  }
  for (let i = 0; i < grid.heights.length; i++) {
    if (weight[i] > 0) grid.heights[i] = original[i] * (1 - weight[i]) + best[i] * weight[i];
  }
}

function addBoulevardCrossings(buckets, road, areaRect) {
  let walked = 0;
  let next = 48;
  for (let i = 1; i < road.points.length; i++) {
    const a = road.points[i - 1];
    const b = road.points[i];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 0.5) { walked += len; continue; }
    while (next < walked + len) {
      const t = (next - walked) / len;
      const x = a[0] + (b[0] - a[0]) * t;
      const z = a[1] + (b[1] - a[1]) * t;
      const y = road.y[i - 1] + (road.y[i] - road.y[i - 1]) * t + 0.05;
      const dx = (b[0] - a[0]) / len;
      const dz = (b[1] - a[1]) / len;
      const depth = 5;
      appendStrip(buckets, [
        [x - dx * depth * 0.5, z - dz * depth * 0.5],
        [x + dx * depth * 0.5, z + dz * depth * 0.5],
      ], [y, y], road.width / 2, ROAD.CROSSWALK, 10 + road.width, areaRect);
      next += 120;
    }
    walked += len;
  }
}

function riverCenterline(land) {
  const waters = [];
  for (const feature of land) {
    if (feature.kind !== LAND.WATER || !feature.rings?.[0]) continue;
    const area = polygonArea(feature.rings[0]);
    if (area < 12000) continue;
    waters.push({ ring: feature.rings[0], area });
  }
  if (!waters.length) return [];
  const probes = [[-720, 40], [-640, -180], [-560, 280], [-820, -480], [-480, 520]];
  let best = null;
  for (const water of waters) {
    if (!probes.some(([x, z]) => pointInPoly(x, z, water.ring))) continue;
    if (!best || water.area > best.area) best = water;
  }
  if (!best) best = waters.sort((a, b) => b.area - a.area)[0];
  const box = ringBBox(best.ring);
  best = best.ring;
  const samples = [];
  for (let z = box.minZ; z <= box.maxZ; z += 48) {
    let run = null;
    let widest = null;
    const consider = (span) => {
      if (!widest || span[1] - span[0] > widest[1] - widest[0]) widest = span;
    };
    for (let x = box.minX; x <= box.maxX; x += 14) {
      const inside = pointInPoly(x, z, best);
      if (inside && run == null) run = x;
      if (!inside && run != null) {
        consider([run, x]);
        run = null;
      }
    }
    if (run != null) consider([run, box.maxX]);
    if (!widest) continue;
    const width = widest[1] - widest[0];
    if (width < 140 || width > 1800) continue;
    samples.push([(widest[0] + widest[1]) * 0.5, z]);
  }
  if (samples.length < 6) return [];
  return samples.map((p, i) => {
    const a = samples[Math.max(0, i - 1)];
    const c = samples[Math.min(samples.length - 1, i + 1)];
    return [Math.round((a[0] + p[0] + c[0]) / 3), Math.round(p[1])];
  });
}

function sidewalkWalks(roads) {
  const walks = [];
  for (const road of roads) {
    if (!road.drive || road.bridge || !road.sidewalk || road.sidewalk < 1.5) continue;
    if (!road.points || road.points.length < 2 || !road.y) continue;
    const offset = road.width / 2 + road.sidewalk / 2;
    const { left, right } = offsetSides(road.points, offset);
    for (const center of [left, right]) {
      if (!center || center.length < 2) continue;
      const flat = [];
      for (let i = 0; i < center.length; i++) {
        const y = road.y[Math.min(i, road.y.length - 1)] + 0.16;
        flat.push(center[i][0], y, center[i][1]);
      }
      walks.push({ cls: road.cls, sidewalk: road.sidewalk, points: flat });
    }
  }
  return walks;
}

// One oriented box per building across the whole area, for the stand-in
// skyline drawn where a tile is not streamed in. The box takes the edge
// direction that gives the smallest footprint rectangle.
export function skylineBoxes(buildings) {
  const out = [];
  for (const building of buildings) {
    const ring = building.rings?.[0];
    const h = building.topY - building.baseY;
    if (!ring || ring.length < 3 || h < 4 || (building.area || 0) < 60) continue;
    let best = null;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1) continue;
      const ux = (b[0] - a[0]) / len;
      const uz = (b[1] - a[1]) / len;
      let u0 = Infinity; let u1 = -Infinity; let v0 = Infinity; let v1 = -Infinity;
      for (const p of ring) {
        const u = p[0] * ux + p[1] * uz;
        const v = -p[0] * uz + p[1] * ux;
        if (u < u0) u0 = u; if (u > u1) u1 = u;
        if (v < v0) v0 = v; if (v > v1) v1 = v;
      }
      const area = (u1 - u0) * (v1 - v0);
      if (!best || area < best.area) best = { area, ux, uz, u0, u1, v0, v1 };
    }
    if (!best) continue;
    const cu = (best.u0 + best.u1) / 2;
    const cv = (best.v0 + best.v1) / 2;
    const x = cu * best.ux - cv * best.uz;
    const z = cu * best.uz + cv * best.ux;
    const r1 = (v) => Math.round(v * 10) / 10;
    out.push(r1(x), r1(z), r1(best.u1 - best.u0), r1(best.v1 - best.v0),
      Math.round(Math.atan2(-best.uz, best.ux) * 1000) / 1000, r1(building.baseY), r1(h), building.kind);
  }
  return out;
}

export function writeCity(result, area) {
  fs.mkdirSync(area.outDir, { recursive: true });
  fs.writeFileSync(path.join(area.outDir, 'manifest.json'), JSON.stringify(result.manifest, null, 2));
  fs.writeFileSync(path.join(area.outDir, 'terrain.bin'), encodeTerrain(result.terrain));
  fs.writeFileSync(path.join(area.outDir, 'roads.json'), JSON.stringify(result.roads));
  fs.writeFileSync(path.join(area.outDir, 'rails.json'), JSON.stringify(result.rails));
  fs.writeFileSync(path.join(area.outDir, 'skyline.json'), JSON.stringify({ stride: 8, boxes: result.skyline }));
  for (const [key, tile] of result.tiles) {
    fs.writeFileSync(path.join(area.outDir, `t_${key}.bin`), encodeTile(tile));
  }
  const indexPath = path.join(area.tilesRoot, 'index.json');
  let index = { areas: [] };
  if (fs.existsSync(indexPath)) {
    try { index = JSON.parse(fs.readFileSync(indexPath, 'utf8')); } catch { index = { areas: [] }; }
  }
  index.areas = (index.areas || []).filter((item) => item.id !== area.id);
  index.areas.push({ id: area.id, name: area.name, description: area.description || '' });
  fs.mkdirSync(area.tilesRoot, { recursive: true });
  fs.writeFileSync(indexPath, JSON.stringify(index, null, 2));
}

export async function compileArea(area) {
  const osmPath = path.join(area.rawDir, 'osm.json');
  const demPath = path.join(area.rawDir, 'dem.bin');
  const metaPath = path.join(area.rawDir, 'dem.json');
  if (!fs.existsSync(osmPath) || !fs.existsSync(demPath)) {
    throw new Error(`missing raw data in ${area.rawDir}. Run npm run pipeline with the same --area or --bbox first.`);
  }
  // Raw data for another box would be clipped to this one and leave holes.
  const record = rawRecord(area.rawDir);
  if (record?.pending) {
    throw new Error(`the download in ${area.rawDir} did not finish. Run npm run pipeline with the same --area or --bbox again.`);
  }
  const stored = record?.bbox;
  if (stored && !sameBbox(stored, area.bbox)) {
    throw new Error(`the raw data in ${area.rawDir} was downloaded for another box. Run npm run pipeline with the same --area or --bbox to fetch it again.`);
  }
  console.log(`compile ${area.id}`);
  const osm = JSON.parse(fs.readFileSync(osmPath, 'utf8'));
  const grid = decodeTerrain(fs.readFileSync(demPath));
  const meta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : { source: '' };
  const result = compileDataset({ area, elements: osm.elements, grid, demSource: meta.source || '' });
  if (result.manifest.counts.buildings < 1) throw new Error('compiler produced no buildings');
  writeCity(result, area);
  const { counts } = result.manifest;
  console.log(`buildings ${counts.buildings}, road edges ${counts.roads}, rail lines ${counts.rails}, tiles ${counts.tiles}`);
  console.log(`water level ${result.manifest.waterLevel ?? 'none'}`);
  console.log(`wrote ${area.outDir}`);
}

if (process.argv[1]?.endsWith('compile.mjs')) {
  compileArea(resolveArea(process.argv.slice(2), { preferRaw: true })).catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
