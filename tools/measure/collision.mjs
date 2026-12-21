// Run with node tools/measure/collision.mjs. CPU queries only, no rendering.
// Alternate wall hits and passes above rooftops in two synthetic views.
import assert from 'node:assert/strict';
import { BoxGeometry, Mesh, Raycaster, Vector3 } from 'three';
import { TILE } from '../../src/shared/geo.js';
import { createCollisionIndex } from '../../src/world/collision.js';

for (const side of [9, 29]) {
  const index = createCollisionIndex();
  const meshes = [];
  for (let i = 0; i < side * side; i++) {
    const mesh = new Mesh(new BoxGeometry(200, 80, 200));
    mesh.position.set((i % side) * TILE, 40, Math.floor(i / side) * TILE);
    mesh.updateMatrixWorld();
    mesh.geometry.computeBoundingSphere();
    meshes.push(mesh);
  }
  const start = performance.now();
  for (const mesh of meshes) index.add(mesh);
  const setup = performance.now() - start;
  const ray = new Raycaster();
  const from = new Vector3();
  const to = new Vector3();
  function full() {
    ray.ray.origin.copy(from);
    ray.ray.direction.subVectors(to, from).normalize();
    ray.far = from.distanceTo(to);
    return ray.intersectObjects(meshes, true)[0]?.distance ?? Infinity;
  }
  function indexed() { return index.distance(from, to); }
  function run(query) {
    const t = performance.now();
    let hits = 0;
    for (let i = 0; i < 2000; i++) {
      const center = meshes[i % meshes.length].position;
      from.set(center.x - 102, i % 2 ? 40 : 140, center.z);
      to.copy(from);
      to.x += 6;
      if (query() < Infinity) hits++;
    }
    assert.equal(hits, 1000);
    return performance.now() - t;
  }
  function median(query) {
    run(query);
    const times = Array.from({ length: 7 }, () => run(query));
    return times.sort((a, b) => a - b)[3].toFixed(2);
  }
  console.log(`${meshes.length} meshes, setup ${setup.toFixed(2)} ms, 2000 queries (median ms): full ${median(full)}, indexed ${median(indexed)}`);
}
