import assert from 'node:assert/strict';
import test from 'node:test';
import { KIND, ROOF } from '../../src/shared/kinds.js';
import { buildBuildingGeometry } from '../../src/shared/meshbuild.js';
import { carveWater, splitPonds } from '../pipeline/compile.mjs';

const hall = (extra = {}) => ({
  kind: KIND.CLASSICAL,
  storeys: 2,
  baseY: 10,
  topY: 21,
  roofShape: ROOF.CHINESE,
  roofHeight: 4,
  color: 0xd9d3c6,
  rings: [[[0, 0], [20, 0], [20, 10], [0, 10]]],
  ...extra,
});

test('a classical hall gets a flared tile roof, a skirt eave and night lights', () => {
  const geo = buildBuildingGeometry([hall()]);
  let maxY = -Infinity;
  let minX = Infinity;
  let maxX = -Infinity;
  let lights = 0;
  let downward = 0;
  for (let i = 0; i < geo.position.length / 3; i++) {
    const x = geo.position[i * 3];
    const y = geo.position[i * 3 + 1];
    if (y > maxY) maxY = y;
    if (y > 16.5) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); }
    if (geo.wall[i * 3 + 1] < -1.5) lights += 1;
    if (geo.normal[i * 3 + 1] < -0.9) downward += 1;
  }
  // The roof rises from the 17 m wall top to the ridge, and the eaves
  // overhang the 20 m footprint.
  assert.ok(maxY > 21 && maxY < 23, `ridge at ${maxY}`);
  assert.ok(minX < -0.5 && maxX > 20.5, `eaves ${minX}..${maxX}`);
  assert.ok(lights > 50, `light vertices: ${lights}`);
  assert.ok(downward > 0, 'eave soffits face down');
  // Two storeys: a skirt roof sticks out at mid height as well.
  let skirt = false;
  for (let i = 0; i < geo.position.length / 3; i++) {
    const y = geo.position[i * 3 + 1];
    if (y > 12 && y < 14.5 && geo.position[i * 3] < -0.3) skirt = true;
  }
  assert.ok(skirt, 'a skirt eave at the floor line');
});

test('a big block is roofed as several halls', () => {
  const one = buildBuildingGeometry([hall()]);
  const big = buildBuildingGeometry([hall({ storeys: 1, baseY: 10, topY: 18, rings: [[[0, 0], [60, 0], [60, 30], [0, 30]]] })]);
  const ridges = (geo) => {
    let n = 0;
    for (let i = 0; i < geo.position.length / 3; i++) if (geo.wall[i * 3 + 1] < -1.5 && geo.normal[i * 3 + 1] > 0.9) n += 1;
    return n;
  };
  assert.ok(ridges(big) > ridges(one) * 4, `${ridges(big)} vs ${ridges(one)}`);
});

test('a garden pond keeps its own level above the river bed', () => {
  const cols = 40;
  const rows = 40;
  const step = 10;
  const heights = new Float32Array(cols * rows).fill(12);
  // The river: a broad low band; the pond: a small hollow in the DEM.
  for (let r = 0; r < rows; r++) for (let c = 0; c < 8; c++) heights[r * cols + c] = 1;
  for (let r = 18; r < 22; r++) for (let c = 25; c < 29; c++) heights[r * cols + c] = 7;
  const grid = { originX: 0, originZ: 0, step, cols, rows, heights };
  const river = { rings: [[[0, 0], [75, 0], [75, 390], [0, 390]]] };
  const pond = { rings: [[[250, 180], [285, 180], [285, 215], [250, 215]]] };
  assert.deepEqual(splitPonds([river, pond]).ponds, [pond]);
  const hydro = carveWater(grid, [river, pond]);
  assert.equal(hydro.ponds.length, 1);
  const level = hydro.ponds[0].level;
  // Just under the paving round it, not down at the river.
  assert.ok(level > 10.5 && level < 12, `pond level ${level}`);
  assert.ok(level > hydro.waterLevel + 3);
  // Its floor is carved a metre down, and its banks stand above the water.
  assert.ok(heights[19 * cols + 26] < level);
  assert.ok(heights[19 * cols + 23] > level);
});
