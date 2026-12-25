import assert from 'node:assert/strict';
import test from 'node:test';
import { makeProjection } from '../../src/shared/geo.js';
import { compileDataset } from '../pipeline/compile.mjs';

const origin = [121.5, 31.24];
const proj = makeProjection(...origin);

function street(id, vertices, tags = {}) {
  const geometry = vertices.map(([x, z]) => {
    const [lon, lat] = proj.unproject(x, z);
    return { lon, lat };
  });
  return {
    type: 'way', id, tags: { highway: 'residential', oneway: 'yes', ...tags },
    nodes: vertices.map((p) => p[2]), geometry,
  };
}

function compile(elements) {
  const area = {
    id: 'test', name: 'test', origin, terrainStep: 40,
    bbox: { south: 31.237, west: 121.497, north: 31.243, east: 121.503 },
  };
  const grid = { originX: -400, originZ: -400, step: 40, cols: 21, rows: 21, heights: new Float32Array(441).fill(5) };
  return compileDataset({ area, elements, grid }).roads;
}

test('a side street joins the middle of a clipped, reversed one-way road', () => {
  const { nodes, edges } = compile([
    street(1, [[400, 0, 3], [7, 0, 2], [-80, 0, 1]], { oneway: '-1' }),
    street(2, [[7, 0, 2], [7, 40, 4]]),
  ]);
  const j = nodes.findIndex((n) => Math.abs(n.x - 7) < 1e-5 && Math.abs(n.z) < 1e-5);
  assert.equal(edges.length, 3);
  assert.equal(edges.filter((e) => e.b === j && nodes[e.a].x < 0).length, 1);
  assert.equal(edges.filter((e) => e.a === j).length, 2);
});

test('both ends of a three-metre connector survive, even just past a sample', () => {
  const { nodes, edges } = compile([
    street(1, [[-16.2, 0, 1], [0, 0, 2]]),
    street(2, [[0, 0, 2], [3, 0, 3]]),
    street(3, [[3, 0, 3], [43, 0, 4]]),
  ]);
  assert.equal(edges.length, 3);
  assert.equal(nodes.length, 4);
  assert.equal(edges[0].b, edges[1].a);
  assert.equal(edges[1].b, edges[2].a);
  assert.ok(Math.abs(nodes[edges[0].b].x) < 1e-5);
});

test('coincident samples and separate OSM nodes on a viaduct are not turns', () => {
  const { edges, nodes } = compile([
    street(1, [[-32, 0, 1], [0, 0, 2], [32, 0, 3]]),
    street(2, [[0, -32, 4], [0, 0, 5], [0, 32, 6]], { bridge: 'yes' }),
    street(3, [[0, 0, 2], [36, 36, 7]]),
  ]);
  assert.equal(edges.length, 4);
  const bridge = edges.find((e) => nodes[e.a].z < -30);
  assert.ok(nodes[bridge.b].z > 30);
});

test('geometry-only input preserves a shared intersection between two interiors', () => {
  const { edges, nodes } = compile([
    street(1, [[-40, 0], [0, 0], [40, 0]]),
    street(2, [[0, -50], [0, 0], [0, 50]]),
  ].map(({ nodes, ...way }) => way));
  assert.equal(edges.length, 4);
  assert.equal(nodes.length, 5);
});

test('a sub-metre way with distinct node IDs is not a closed ring', () => {
  const { edges } = compile([street(1, [[0, 0, 1], [0.6, 0, 2]])]);
  assert.equal(edges.length, 1);
  assert.notEqual(edges[0].a, edges[0].b);
});
