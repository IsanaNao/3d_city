import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchRetry, overpassProblem } from '../pipeline/fetch.mjs';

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

test('elevation requests are tried again after a dropped connection or a 5xx, not after a 404', async (t) => {
  const answers = [];
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return new Response('x', { status: next });
  });
  const quick = { tries: 3, pause: 1 };
  answers.push(new Error('socket hang up'), 503, 200);
  assert.equal((await fetchRetry('https://e.test/a', {}, quick)).status, 200);
  assert.equal(calls, 3);
  calls = 0;
  answers.push(429, 200);
  assert.equal((await fetchRetry('https://e.test/b', {}, quick)).status, 200);
  assert.equal(calls, 2);
  calls = 0;
  answers.push(404, 200);
  await assert.rejects(fetchRetry('https://e.test/c', {}, quick), /404/);
  assert.equal(calls, 1, 'a missing tile is not asked for again');
  calls = 0;
  answers.length = 0;
  answers.push(500, 500, 500);
  await assert.rejects(fetchRetry('https://e.test/d?x=1', {}, quick), /e\.test\/d returned 500/);
  assert.equal(calls, 3);
});
