import assert from 'node:assert/strict';
import test from 'node:test';
import { outskirtsLayout, traceRiverExit } from '../../src/world/outskirts.js';
import { skylineBoxes } from '../pipeline/compile.mjs';

const bounds = { minX: -1000, maxX: 1000, minZ: -1000, maxZ: 1000 };

test('the outskirts stand outside the area and off the river', () => {
  const river = { x: 0, z: 1000, dx: 0, dz: 1 };
  const blocks = outskirtsLayout(bounds, [river], { reach: 2000 });
  assert.ok(blocks.length > 300, `blocks: ${blocks.length}`);
  for (const b of blocks) {
    const inside = b.x > bounds.minX && b.x < bounds.maxX && b.z > bounds.minZ && b.z < bounds.maxZ;
    assert.ok(!inside, `block inside the area at ${b.x},${b.z}`);
    if (b.z > 1000) assert.ok(Math.abs(b.x) > 230, `block in the river at ${b.x},${b.z}`);
  }
  // Thinner far out than next to the area.
  const near = blocks.filter((b) => Math.max(Math.abs(b.x), Math.abs(b.z)) < 1700).length;
  const far = blocks.filter((b) => Math.max(Math.abs(b.x), Math.abs(b.z)) > 2300).length;
  assert.ok(near / (3400 ** 2 - 2000 ** 2) > far / (6000 ** 2 - 4600 ** 2));
});

test('the river is followed to the edge of the area', () => {
  // A river bending east: wet where |z - 0.5 x| < 150.
  const isWet = (x, z) => Math.abs(z - 0.5 * x) < 150;
  const exit = traceRiverExit([0, 0], [-40, -20], isWet, bounds);
  assert.ok(exit.x >= 990, `exit x ${exit.x}`);
  assert.ok(Math.abs(exit.z - 0.5 * exit.x) < 60, `exit off the river at ${exit.z}`);
  assert.ok(exit.dx > 0.8 && exit.dz > 0.3);
});

test('a skyline box matches a rotated footprint', () => {
  const a = 0.5;
  const rot = ([x, z]) => [300 + x * Math.cos(a) - z * Math.sin(a), 200 + x * Math.sin(a) + z * Math.cos(a)];
  const ring = [[-20, -8], [20, -8], [20, 8], [-20, 8]].map(rot);
  const boxes = skylineBoxes([{ rings: [ring], baseY: 2, topY: 62, area: 640, kind: 1 }]);
  const [x, z, w, d, , y, h] = boxes;
  assert.ok(Math.abs(x - 300) < 0.2 && Math.abs(z - 200) < 0.2);
  assert.deepEqual([Math.min(w, d), Math.max(w, d)], [16, 40]);
  assert.equal(y, 2);
  assert.equal(h, 60);
});
