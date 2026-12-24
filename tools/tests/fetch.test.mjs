import assert from 'node:assert/strict';
import test from 'node:test';
import { overpassProblem } from '../pipeline/fetch.mjs';

test('an Overpass answer that timed out or ran out of memory is not taken as complete', () => {
  assert.equal(overpassProblem({ version: 0.6, elements: [] }), null);
  assert.equal(overpassProblem({ elements: [{ type: 'way', id: 1 }], remark: 'note: some info' }), null);
  const timeout = 'runtime error: Query timed out in "query" at line 1 after 181 seconds.';
  assert.equal(overpassProblem({ elements: [{ type: 'way', id: 1 }], remark: timeout }), timeout);
  assert.match(overpassProblem({ elements: [], remark: 'runtime error: Query run out of memory using about 2048 MB of RAM.' }), /memory/);
  assert.ok(overpassProblem({}));
  assert.ok(overpassProblem(null));
  assert.ok(overpassProblem({ elements: 'x' }));
});
