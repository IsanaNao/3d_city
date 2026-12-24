import assert from 'node:assert/strict';
import test from 'node:test';
import { pointInPoly, ringBBox } from '../pipeline/geom.mjs';
import { settleGround } from '../pipeline/compile.mjs';
import { mulberry32 } from '../../src/shared/rng.js';

// The implementation this replaced: every building tested at every grid
// point, then whole-grid passes. Kept as the reference for exact output.
function reference(grid, rings) {
  const { cols, rows, originX, originZ, step } = grid;
  const heights = Float32Array.from(grid.heights);
  const finite = [];
  for (let i = 0; i < heights.length; i++) if (Number.isFinite(heights[i])) finite.push(heights[i]);
  finite.sort((a, b) => a - b);
  if (!finite.length) return { ...grid, heights };
  const q25 = finite[Math.floor((finite.length - 1) * 0.25)];
  const low = q25 - 8;
  const high = q25 + 8;
  const boxed = rings.filter((ring) => ring && ring.length >= 3).map((ring) => ({ ring, box: ringBBox(ring) }));
  const known = new Uint8Array(heights.length);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const h = heights[i];
      if (!Number.isFinite(h) || h < low || h > high) continue;
      const x = originX + c * step;
      const z = originZ + r * step;
      const onBuilding = boxed.some(({ ring, box }) => x >= box.minX && x <= box.maxX
        && z >= box.minZ && z <= box.maxZ && pointInPoly(x, z, ring));
      if (!onBuilding) known[i] = 1;
    }
  }
  let trustCount = 0;
  for (let i = 0; i < known.length; i++) trustCount += known[i];
  if (trustCount < heights.length * 0.12) return { ...grid, heights };
  const out = Float32Array.from(heights);
  const limit = Math.max(cols, rows);
  for (let pass = 0; pass < limit; pass++) {
    let filled = 0;
    const next = out.slice();
    const nextKnown = known.slice();
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        if (known[i]) continue;
        let sum = 0;
        let count = 0;
        for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const cc = c + dc;
          const rr = r + dr;
          if (cc < 0 || rr < 0 || cc >= cols || rr >= rows) continue;
          const j = rr * cols + cc;
          if (!known[j]) continue;
          sum += out[j];
          count += 1;
        }
        if (!count) continue;
        next[i] = sum / count;
        nextKnown[i] = 1;
        filled += 1;
      }
    }
    out.set(next);
    known.set(nextKnown);
    if (!filled) break;
  }
  return { ...grid, heights: out };
}

function city(seed, { cols = 70, rows = 55, step = 20, buildings = 160, spikes = 0.08, holes = 0.02 } = {}) {
  const rnd = mulberry32(seed);
  const heights = new Float32Array(cols * rows);
  for (let i = 0; i < heights.length; i++) {
    heights[i] = 4 + rnd() * 2 + (rnd() < spikes ? 20 + rnd() * 60 : 0);
    if (rnd() < holes) heights[i] = NaN;
  }
  const grid = { originX: -700.3, originZ: -540.7, step, cols, rows, heights };
  const rings = [];
  for (let b = 0; b < buildings; b++) {
    const cx = -700 + rnd() * cols * step;
    const cz = -540 + rnd() * rows * step;
    const n = 3 + Math.floor(rnd() * 9);
    const radius = 8 + rnd() * 70;
    const ring = [];
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2 + rnd() * 0.4;
      const rr = radius * (0.5 + rnd() * 0.5);
      ring.push([cx + Math.cos(a) * rr, cz + Math.sin(a) * rr]);
    }
    ring.push([...ring[0]]);
    rings.push(ring);
  }
  // Footprints that start exactly on grid lines, and degenerate input.
  rings.push([[-700.3, -540.7], [-660.3, -540.7], [-660.3, -500.7], [-700.3, -500.7], [-700.3, -540.7]]);
  rings.push(null, [[0, 0], [1, 1]]);
  return { grid, rings };
}

test('ground settling gives exactly the old result, faster', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const { grid, rings } = city(seed);
    const want = reference(grid, rings).heights;
    const got = settleGround(grid, rings).heights;
    assert.deepEqual(got, want, `seed ${seed}`);
  }
  // Too little trusted ground: returned untouched, as before.
  const { grid, rings } = city(9, { spikes: 0.95 });
  assert.deepEqual(settleGround(grid, rings).heights, reference(grid, rings).heights);
  // One trusted corner: the pass limit leaves the far corner as it was.
  const corner = city(11, { cols: 40, rows: 40, buildings: 0, spikes: 0 });
  corner.grid.heights.fill(90);
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) corner.grid.heights[r * 40 + c] = 5;
  corner.grid.heights.fill(5, 0, 40 * 6);
  assert.deepEqual(settleGround(corner.grid, []).heights, reference(corner.grid, []).heights);
});

test('ground settling scales with covered area, not grid points times buildings', () => {
  const { grid, rings } = city(7, { cols: 400, rows: 300, buildings: 6000 });
  const t0 = performance.now();
  settleGround(grid, rings);
  const fast = performance.now() - t0;
  assert.ok(fast < 3000, `settled a 120k-point grid with 6000 buildings in ${fast.toFixed(0)} ms`);
});
