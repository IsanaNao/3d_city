import assert from 'node:assert/strict';
import test from 'node:test';
import { LEVELS, createQualityGovernor } from '../../src/app/quality.js';

function run(governor, seconds, frameMs, still = true) {
  const dt = frameMs / 1000;
  for (let t = 0; t < seconds; t += dt) governor.sample(dt, still);
}

test('slow still frames step quality down one level at a time, with time to settle', () => {
  const changes = [];
  const g = createQualityGovernor({ onChange: (s, level) => changes.push(level) });
  run(g, 4.9, 60); // start-up: compiles, not the GPU's pace
  assert.equal(g.level, 0);
  run(g, 2, 60);
  assert.equal(g.level, 1);
  run(g, 1.5, 60); // still settling (3 s after the change)
  assert.equal(g.level, 1);
  run(g, 20, 60);
  assert.deepEqual(changes, [1, 2, 3]);
  assert.equal(g.settings, LEVELS[LEVELS.length - 1]);
  assert.equal(g.settings.ao, false);
});

test('a very slow GPU (a few frames a second) still steps down', () => {
  const g = createQualityGovernor();
  run(g, 30, 350);
  assert.equal(g.level, LEVELS.length - 1);
});

test('quality comes back only after several fast windows in a row', () => {
  const g = createQualityGovernor();
  run(g, 12, 60);
  const low = g.level;
  assert.ok(low >= 2);
  run(g, 2.9, 12); // at most two fast windows
  assert.equal(g.level, low, 'one or two fast windows are not enough');
  run(g, 40, 12);
  assert.equal(g.level, 0);
});

test('moving frames, hitches and hidden tabs do not count', () => {
  const g = createQualityGovernor();
  run(g, 6, 16);
  run(g, 30, 90, false); // the camera is moving: frames drop to motion resolution anyway
  assert.equal(g.level, 0);
  for (let i = 0; i < 40; i++) g.sample(1.2, true); // a background tab wakes up
  assert.equal(g.level, 0);
  // A compile hitch now and then does not move a window's median.
  for (let i = 0; i < 600; i++) g.sample(i % 20 === 0 ? 0.6 : 0.016, true);
  assert.equal(g.level, 0);
  // Slow frames interleaved with movement never fill a window.
  for (let i = 0; i < 400; i++) g.sample(0.06, i % 10 !== 0);
  assert.equal(g.level, 0);
});
