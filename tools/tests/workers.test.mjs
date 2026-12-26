import assert from 'node:assert/strict';
import test from 'node:test';
import { PerspectiveCamera, Scene, Vector3 } from 'three';
import { createStreets } from '../../src/app/streets.js';
import { VERSION as TILE_VERSION, encodeTile } from '../../src/shared/tileformat.js';
import { checkTileVersion, createStreamer } from '../../src/world/streamer.js';

function replaceGlobal(t, name, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { value, configurable: true });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, name, previous);
    else delete globalThis[name];
  });
}

function fakeWorkers(t) {
  const workers = [];
  replaceGlobal(t, 'Worker', class {
    messages = [];
    constructor() { workers.push(this); }
    postMessage(msg) { this.messages.push(msg); }
    reply(data) { this.onmessage({ data }); }
    terminate() { this.terminated = true; }
  });
  return workers;
}

test('frames during roads.json loading cannot stall the first traffic step', (t) => {
  const workers = fakeWorkers(t);
  const scene = new Scene();
  const streets = createStreets({ scene });
  streets.start('roads.json');
  const [worker] = workers;
  for (let i = 0; i < 30; i++) streets.request(0.016);
  assert.deepEqual(worker.messages.map((m) => m.type), ['init']);
  worker.reply({ type: 'ready', cars: 1, people: 1 });
  streets.request(0.016);
  assert.deepEqual(worker.messages.map((m) => m.type), ['init', 'step']);
  assert.equal(worker.messages[1].dt, 0);
  assert.ok(scene.children.every((mesh) => mesh.count === 0));
  worker.reply({
    type: 'poses',
    cars: Float32Array.of(10, 0, 0, 1, 0),
    people: Float32Array.of(20, 0, 0, 1, 0, 0),
  });
  streets.pack(new Vector3());
  assert.deepEqual(scene.children.map((mesh) => mesh.instanceMatrix.array[12]), [10, 10, 10, 20, 20, 20]);
  assert.equal(new Set(scene.children.map((mesh) => mesh.instanceMatrix)).size, 2);
  // A paused simulation still needs to cull from the current viewpoint.
  streets.pack(new Vector3(3000, 0, 0));
  assert.ok(scene.children.every((mesh) => mesh.count === 0));
  streets.pack(new Vector3());
  assert.ok(scene.children.every((mesh) => mesh.count === 1));
  streets.request(0.016);
  assert.equal(worker.messages[2].dt, 0.016);
});

async function streaming(t, tiles = ['0_0'], cores = 4) {
  replaceGlobal(t, 'navigator', { hardwareConcurrency: cores });
  const workers = fakeWorkers(t);
  replaceGlobal(t, 'location', { href: 'https://example.test/' });
  t.mock.method(console, 'warn', () => {});
  const camera = new PerspectiveCamera();
  const stream = createStreamer({ scene: new Scene(), getView: () => ({ camera, target: camera.position }) });
  await stream.start({
    root: 'tiles/',
    manifest: { tiles },
    terrain: { originX: 0, originZ: 0, step: 40, cols: 4, rows: 4, heights: new Float32Array(16) },
  });
  const requests = () => workers.flatMap((w) => w.messages.filter((m) => m.type === 'tile'));
  return { stream, camera, workers, requests };
}

test('failed tiles back off, release their slot and reset on leaving the view', async (t) => {
  let now = 0;
  replaceGlobal(t, 'performance', { now: () => now });
  const { stream, workers, camera, requests } = await streaming(t, ['0_0'], 2);
  for (const delay of [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000]) {
    const n = requests().length;
    workers[0].reply({ type: 'failed', key: '0_0', message: '503' });
    assert.equal(stream.loadingCount, 0);
    now += delay - 1;
    stream.update();
    assert.equal(requests().length, n);
    now++;
    stream.update();
    assert.equal(requests().length, n + 1);
  }
  workers[0].reply({ type: 'failed', key: '0_0', message: '503' });
  assert.equal(stream.failingCount, 1);
  assert.equal(console.warn.mock.calls.length, 1, 'one warning per tile, not per retry');
  camera.position.x = 5000;
  stream.update();
  assert.equal(stream.failingCount, 0, 'tiles out of view stop counting as failing');
  camera.position.x = 0;
  stream.update();
  assert.equal(stream.loadingCount, 1);
});

test('a crashed tile pool releases all slots and rebuilds on the main thread', async (t) => {
  const keys = ['0_0', '1_0', '2_0', '3_0', '0_1', '1_1', '2_1'];
  const { stream, workers, requests } = await streaming(t, keys);
  assert.equal(requests().length, 6);
  replaceGlobal(t, 'fetch', async (url) => {
    const [, tx, tz] = url.match(/t_(\d+)_(\d+)\.tile/);
    return new Response(encodeTile({ tx: Number(tx), tz: Number(tz) }));
  });
  for (const worker of workers) worker.onerror({ message: 'module failed' });
  assert.ok(workers.every((w) => w.terminated));
  stream.update();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(stream.loadedCount, keys.length);
  assert.equal(stream.loadingCount, 0);
});

test('surviving worker keeps its tiles and takes over only the lost work', async (t) => {
  const { stream, workers, requests } = await streaming(t, ['0_0', '1_0']);
  const [lost, active] = workers;
  lost.onmessageerror({ type: 'messageerror' });
  assert.equal(stream.loadingCount, 1);
  stream.update();
  assert.equal(stream.loadingCount, 2);
  assert.deepEqual(requests().map((m) => m.key), ['0_0', '1_0', '0_0']);
  lost.reply({ type: 'failed', key: '0_0', message: 'late error' });
  assert.equal(stream.loadingCount, 2);
  active.reply({ type: 'failed', key: '0_0', cancelled: true });
  stream.update();
  assert.equal(requests().length, 4, 'cancelled requests should not back off');
  assert.equal(stream.loadingCount, 2);
});

test('shader warm-up compiles each view for a render target and restores it before yielding', async (t) => {
  const { warmShaders } = await import('../../src/app/warmup.js');
  t.mock.method(console, 'warn', () => {});
  const calls = [];
  let release;
  const done = new Promise((resolve) => { release = resolve; });
  const renderer = {
    target: null,
    getRenderTarget() { return this.target; },
    setRenderTarget(target) { this.target = target; },
    compileAsync(scene, camera) {
      calls.push({ camera, target: this.target });
      return done;
    },
  };
  const scene = new Scene();
  const main = new PerspectiveCamera();
  const lamps = new Scene();
  const lampCamera = new PerspectiveCamera();
  const scenes = [];
  const compile = renderer.compileAsync;
  renderer.compileAsync = function (s, camera) { scenes.push(s); return compile.call(this, s, camera); };
  const warming = warmShaders(renderer, scene, [{ camera: main }, { scene: lamps, camera: lampCamera }]);
  assert.deepEqual(scenes, [scene, lamps]);
  // Restored synchronously, while the compiles are still running.
  assert.equal(renderer.target, null);
  assert.deepEqual(calls.map((c) => c.camera), [main, lampCamera]);
  assert.ok(calls.every((c) => c.target?.isRenderTarget), 'scene passes compile for a linear render target');
  release();
  await warming;

  // A renderer that throws mid-way still gets its state back.
  renderer.compileAsync = () => { throw new Error('lost context'); };
  await warmShaders(renderer, scene, [{ camera: main }]);
  assert.equal(renderer.target, null);
});

test('the view and the water mirror draw with as many clipping planes, and the view clips nothing', async () => {
  const { VIEW_CLIP, WaterMirror } = await import('../../src/world/mirror.js');
  const { Vector3: V3 } = await import('three');
  const seen = [];
  const renderer = {
    clippingPlanes: VIEW_CLIP,
    shadowMap: { autoUpdate: true },
    target: null,
    getDrawingBufferSize: (v) => v.set(64, 32),
    getRenderTarget() { return this.target; },
    setRenderTarget(t) { this.target = t; },
    getClearColor: (c) => c,
    getClearAlpha: () => 1,
    setClearColor() {},
    clear() {},
    render() { seen.push(this.clippingPlanes.length); },
  };
  const mirror = new WaterMirror(renderer);
  const camera = new PerspectiveCamera();
  camera.position.set(0, 50, 100);
  camera.updateMatrixWorld();
  mirror.update(new Scene(), camera, 2);
  assert.deepEqual(seen, [VIEW_CLIP.length]);
  assert.equal(renderer.clippingPlanes, VIEW_CLIP);
  for (const y of [-1e6, -500, 0, 600, 1e6]) assert.ok(VIEW_CLIP[0].distanceToPoint(new V3(3e5, y, -3e5)) > 0);
});

test('tiles compiled by older code stop the start-up with a clear notice', () => {
  assert.doesNotThrow(() => checkTileVersion({ tileVersion: TILE_VERSION }));
  let caught = null;
  try { checkTileVersion({ tileVersion: TILE_VERSION - 1 }); } catch (error) { caught = error; }
  assert.ok(caught, 'an old version throws');
  assert.equal(caught.problem.length, 2);
  assert.match(caught.problem[1], /npm run compile，/);
  try { checkTileVersion({ id: 'custom', tileVersion: 1 }); } catch (error) { caught = error; }
  assert.match(caught.problem[1], /npm run compile -- --area=custom/);
  // Manifests written before the field existed hold format 3.
  if (TILE_VERSION === 3) assert.doesNotThrow(() => checkTileVersion({}));
  else assert.throws(() => checkTileVersion({}));
});

test('panning back and forth over a tile edge does not reload the edge row', async (t) => {
  const keys = Array.from({ length: 20 }, (_, i) => `${i}_0`);
  const { stream, workers, camera } = await streaming(t, keys);
  let fetched = 0;
  replaceGlobal(t, 'fetch', async (url) => {
    fetched++;
    const [, tx, tz] = url.match(/t_(\d+)_(\d+)\.tile/);
    return new Response(encodeTile({ tx: Number(tx), tz: Number(tz) }));
  });
  // Load on the main thread, which the test can drive to completion.
  for (const worker of workers) worker.onerror({ message: 'gone' });
  const settle = async () => {
    for (let i = 0; i < 20; i++) { stream.update(); await new Promise((resolve) => setImmediate(resolve)); }
  };
  camera.position.set(10.5 * 256, 0, 128);
  await settle();
  const first = fetched;
  const loaded = stream.loadedCount;
  assert.ok(loaded >= 9);
  // Over the edge into the next tile and back.
  for (const x of [11.2, 10.5, 11.2, 10.5]) {
    camera.position.x = x * 256;
    await settle();
  }
  assert.ok(fetched - first <= 1, `reloaded ${fetched - first} tiles`);
  // Far away, the old tiles do go.
  camera.position.x = 1.5 * 256;
  await settle();
  camera.position.x = 18.5 * 256;
  await settle();
  assert.ok(stream.loadedCount <= loaded + 2, `${stream.loadedCount} tiles kept`);
});
