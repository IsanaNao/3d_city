// Run with node tools/measure/traffic.mjs. A sparse, connected circuit
// gradually visits every edge. Only the simulation step is timed.
import assert from 'node:assert/strict';
import { createSim, prepareGraph, stepSim } from '../../src/sim/traffic.js';

const size = 10000;
const graph = prepareGraph({
  nodes: Array.from({ length: size }, () => ({})),
  edges: Array.from({ length: size }, (_, i) => ({
    a: i, b: (i + 1) % size, cls: 1, speed: 14, points: [i * 20, 0, 0, i * 20 + 20, 0, 0],
  })),
});
const sim = createSim(graph, { count: 1000, seed: 5 });

function run(steps) {
  const start = performance.now();
  for (let i = 0; i < steps; i++) stepSim(sim, 0.05);
  return performance.now() - start;
}

run(2000);
const samples = Array.from({ length: 7 }, () => run(500));
for (const car of sim.cars) {
  assert.ok(car.dist >= 0 && car.dist < graph.edges[car.edge].length);
  assert.ok(Number.isFinite(car.speed));
}
const median = samples.sort((a, b) => a - b)[3];
console.log(`${size} edges, ${sim.cars.length} cars, 500 steps, median of 7 runs: ${median.toFixed(2)} ms`);
