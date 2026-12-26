import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as THREE from 'three';
import { advanceShow, CROWN_RGB, PEARL_SCHEMES, SHOW_SECONDS } from '../../src/shared/show.js';
import { createLandmarks, syncPearlShow } from '../../src/world/landmarks.js';
import { shanghaiCrownMat } from '../../src/world/landmarks/towers.js';
import { cityUniforms } from '../../src/world/materials.js';

test('a pinned scene hour does not stop or reset the independent light cycle', () => {
  for (const fps of [15, 30, 60, 120]) {
    let cycle = 0.125;
    for (let frame = 0; frame < SHOW_SECONDS * fps; frame++) {
      cycle = advanceShow(cycle, 1 / fps);
      assert.ok(cycle >= 0 && cycle < 1);
      if (frame + 1 === SHOW_SECONDS * fps / 2) assert.ok(Math.abs(cycle - 0.625) < 1e-10);
    }
    assert.ok(Math.abs(cycle - 0.125) < 1e-10);
  }
  cityUniforms.uShowCycle.value = 0.625;
  syncPearlShow(21, 'wave');
  syncPearlShow(21, 'spin');
  assert.equal(cityUniforms.uShowCycle.value, 0.625);
  assert.equal(cityUniforms.uShowScheme.value, PEARL_SCHEMES.indexOf('spin'));
});

test('a stalled or invalid frame does not fast-forward the lights', () => {
  for (const dt of [0, -1, NaN, Infinity]) assert.equal(advanceShow(0.5, dt), 0.5);
  assert.equal(advanceShow(0.5, 600), advanceShow(0.5, 0.25));
  assert.ok(advanceShow(0.999, 0.25) < 0.01);
});

test('the Shanghai crown fades into the next palette with the Pearl', () => {
  // 55 complete slots and half way through the final 15% crossfade.
  syncPearlShow((55 + 0.925) / 3);
  const mid = shanghaiCrownMat.emissive.toArray();
  mid.forEach((v, i) => assert.ok(Math.abs(v - (CROWN_RGB[0][i] + CROWN_RGB[1][i]) / 2) < 1e-9));
  syncPearlShow((55 + 0.925) / 3, 'red');
  assert.deepEqual(shanghaiCrownMat.emissive.toArray(), CROWN_RGB[0]);
});

test('the curtain, Pearl glass, legs and shafts sample the same animation uniform', () => {
  const towers = createLandmarks([
    { id: 'pearl', x: 0, y: 0, z: 0, h: 468 },
    { id: 'shanghai', x: 300, y: 0, z: 0, h: 632 },
  ]);
  const parts = new Set(['curtain', 'upper-sphere', 'lower-sphere', 'shaft', 'leg']);
  towers.traverse((mesh) => {
    if (!parts.delete(mesh.userData.part)) return;
    const shader = { ...THREE.ShaderLib.standard, uniforms: {} };
    mesh.material.onBeforeCompile(shader);
    assert.equal(shader.uniforms.uShowCycle, cityUniforms.uShowCycle);
    assert.match(shader.fragmentShader, /uniform float uShowCycle;/);
    assert.ok(shader.fragmentShader.split('uShowCycle').length > 2);
  });
  assert.equal(parts.size, 0);
});

test('the light selector exposes auto and all URL schemes once', () => {
  const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
  const menu = html.match(/<select id="show-scheme"[^>]*>([\s\S]*?)<\/select>/)[1];
  const options = [...menu.matchAll(/<option value="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(options.sort(), ['', ...PEARL_SCHEMES].sort());
});
