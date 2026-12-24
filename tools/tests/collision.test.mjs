import assert from 'node:assert/strict';
import test from 'node:test';
import { BoxGeometry, Group, Mesh, PerspectiveCamera, Raycaster, Scene, SphereGeometry, TorusKnotGeometry, Vector3 } from 'three';
import { createCollisionIndex } from '../../src/world/collision.js';
import { createStreamer } from '../../src/world/streamer.js';
import { encodeTile } from '../../src/shared/tileformat.js';
import { TILE } from '../../src/shared/geo.js';

function building(x, z, width = 20) {
  const mesh = new Mesh(new BoxGeometry(width, 40, 20));
  mesh.position.set(x, 20, z);
  mesh.updateMatrixWorld();
  return mesh;
}

test('camera sweep keeps the nearest wall across negative cells, LOD changes and unloads', () => {
  const index = createCollisionIndex();
  const a = building(-TILE, 0);
  const b = building(0, 0);
  const from = new Vector3(-2 * TILE, 10, 0);
  const to = new Vector3(TILE, 10, 0);
  index.add(b);
  index.add(a);
  a.visible = false; // drawn by a cluster
  assert.equal(index.distance(from, to), TILE - 10);
  index.remove(a);
  assert.equal(index.distance(from, to), 2 * TILE - 10);
  index.remove(b);
  assert.equal(index.distance(from, to), Infinity);
});

test('only overlapping objects are raycast, once per sweep even across cells', () => {
  const index = createCollisionIndex();
  const wall = building(0, 0, 3 * TILE);
  let calls = 0;
  const raycast = wall.raycast;
  wall.raycast = function (...args) { calls++; raycast.apply(this, args); };
  index.add(wall);
  for (let i = 1; i <= 30; i++) {
    const other = building(0, 100 * i);
    other.raycast = () => assert.fail('unrelated building was raycast');
    index.add(other);
  }
  const from = new Vector3(-2 * TILE, 10, 0);
  const to = new Vector3(2 * TILE, 10, 0);
  assert.equal(index.distance(from, to), TILE / 2);
  assert.equal(calls, 1);
  from.y = to.y = 80;
  assert.equal(index.distance(from, to), Infinity);
  assert.equal(calls, 1);
});

test('rotated landmarks and long moves agree with a full scene raycast', () => {
  const index = createCollisionIndex();
  const model = new Group();
  model.add(building(15, 0, 65), building(-50, 5));
  model.rotation.y = Math.PI / 3;
  model.position.set(TILE, 5, -TILE);
  index.add(model);
  const objects = [model, building(350, -220), building(150, -270)];
  for (const mesh of objects.slice(1)) index.add(mesh);
  const ray = new Raycaster();
  for (const length of [0.2, 60, 300, 6000]) {
    for (let i = 0; i < 64; i++) {
      const dir = new Vector3(Math.cos(i), 0, Math.sin(i));
      const from = new Vector3(TILE, 15, -TILE).addScaledVector(dir, -length / 2);
      const to = from.clone().addScaledVector(dir, length);
      ray.set(from, dir);
      ray.far = length;
      const expected = ray.intersectObjects(objects)[0]?.distance ?? Infinity;
      const actual = index.distance(from, to);
      assert.ok(actual === expected || Math.abs(actual - expected) < 1e-6, 'sweep ' + i + ' length ' + length);
    }
  }
});

test('swapping tiles at equal count refreshes collision, picking and shadow state', async (t) => {
  const priorWorker = globalThis.Worker;
  const priorLocation = globalThis.location;
  t.after(() => {
    if (priorWorker) globalThis.Worker = priorWorker;
    else delete globalThis.Worker;
    if (priorLocation) globalThis.location = priorLocation;
    else delete globalThis.location;
  });
  // Exercise the real decode and mesh path with the main-thread fallback.
  globalThis.Worker = undefined;
  globalThis.location = { href: 'https://example.test/' };
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async (url) => {
    const tx = url.endsWith('t_0_0.tile') ? 0 : 10;
    const x = tx * TILE + 10;
    const rings = [[[x, 20], [x + 20, 20], [x + 20, 0], [x, 0]]];
    return new Response(encodeTile({ tx, tz: 0, buildings: [{ topY: 40, rings }] }));
  });
  const camera = new PerspectiveCamera();
  const stream = createStreamer({ scene: new Scene(), getView: () => ({ camera, target: camera.position }) });
  await stream.start({
    root: 'tiles/',
    manifest: { tiles: ['0_0', '10_0'] },
    terrain: { originX: 0, originZ: 0, step: 40, cols: 4, rows: 4, heights: new Float32Array(16) },
  });
  await new Promise((resolve) => setImmediate(resolve));
  const sweep = (x) => stream.collision.distance(new Vector3(x, 10, 10), new Vector3(x + 40, 10, 10));
  const revision = stream.tileRevision;
  const original = stream.pickables[0];
  assert.equal(stream.loadedCount, 1);
  assert.ok(Number.isFinite(sweep(0)));
  camera.position.x = 10 * TILE;
  stream.update();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(stream.loadedCount, 1);
  assert.ok(stream.tileRevision > revision);
  assert.equal(stream.pickables.length, 1);
  assert.notEqual(stream.pickables[0], original);
  assert.equal(sweep(0), Infinity);
  assert.ok(Number.isFinite(sweep(camera.position.x)));
});

test('landmark meshes get a BVH in idle time and hit exactly where a plain raycast does', async () => {
  const index = createCollisionIndex();
  const model = new Group();
  const knot = new Mesh(new TorusKnotGeometry(40, 9, 200, 24));
  const ball = new Mesh(new SphereGeometry(25, 48, 32));
  ball.position.set(0, 120, 0);
  model.add(knot, ball);
  model.position.set(300, 60, -200);
  model.rotation.y = 0.7;
  model.updateMatrixWorld(true);
  const ref = new Raycaster();
  const plain = (from, to) => {
    ref.ray.origin.copy(from);
    ref.ray.direction.subVectors(to, from).normalize();
    ref.far = from.distanceTo(to);
    return ref.intersectObject(model, true)[0]?.distance ?? Infinity;
  };
  const sweeps = [];
  for (let i = 0; i < 60; i++) {
    const a = (i / 60) * Math.PI * 2;
    const from = new Vector3(300 + Math.cos(a) * 150, 20 + (i % 9) * 20, -200 + Math.sin(a) * 150);
    const to = new Vector3(300 - Math.cos(a * 1.3) * 30, 60 + (i % 5) * 25, -200 - Math.sin(a) * 30);
    sweeps.push([from, to, plain(from, to)]);
  }
  assert.ok(sweeps.filter(([, , d]) => d < Infinity).length > 20);
  const indexBefore = knot.geometry.index.array.slice();
  index.add(model, { accelerate: true });
  assert.equal(index.pendingTrees, 2);
  // Before the trees exist the ordinary raycast answers.
  for (const [from, to, d] of sweeps) assert.equal(index.distance(from, to), d);
  while (index.pendingTrees || !knot.geometry.boundsTree || !ball.geometry.boundsTree) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  for (const [from, to, d] of sweeps) {
    const got = index.distance(from, to);
    if (d === Infinity) assert.equal(got, Infinity);
    else assert.ok(Math.abs(got - d) < 1e-6, `${got} vs ${d}`);
  }
  // Indirect trees leave the drawn index buffer as it was.
  assert.deepEqual(knot.geometry.index.array, indexBefore);
  index.remove(model);
  assert.equal(knot.geometry.boundsTree, undefined);
});
