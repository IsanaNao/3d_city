import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchRetry, overpass, overpassProblem } from '../pipeline/fetch.mjs';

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

test('when every Overpass server is busy, the list is tried again after a pause', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    if (calls <= 3) return new Response('busy', { status: 429 });
    return Response.json({ elements: [{ type: 'node', id: 1 }] });
  });
  const json = await overpass('[out:json];node(1);out;', { pause: 1 });
  assert.equal(json.elements.length, 1);
  assert.equal(calls, 4, 'three servers, then the first again');
  calls = -100;
  await assert.rejects(overpass('x', { rounds: 2, pause: 1 }), /429/);
  assert.equal(calls, -94);
});

test('elevation retries include reading and validating the HTTP 200 response body', async (t) => {
  const replies = ['{"elevation":[1', '{"elevation":[1]}', '{"elevation":[1,2]}'];
  t.mock.method(globalThis, 'fetch', async () => new Response(replies.shift()));
  const values = await fetchRetry('https://e.test', {}, {
    pause: 0,
    read: async (res) => {
      const { elevation } = await res.json();
      if (elevation.length !== 2) throw new Error('incomplete batch');
      return elevation;
    },
  });
  assert.deepEqual(values, [1, 2]);
  assert.equal(replies.length, 0);
});
