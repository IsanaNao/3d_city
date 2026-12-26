import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { cityUniforms } from '../materials.js';
import { photoUniforms } from '../textures.js';
import { WALL_LAYERS } from '../../shared/textures.js';
import { add, clockMat, dark, tag } from './common.js';

// The Bund row: Customs House, HSBC, Peace Hotel, Bank of China and their neighbours.

const STONE_I = WALL_LAYERS.findIndex((l) => l.key === 'stone');
// Sandstone Blocks 08 (Poly Haven, CC0), divided by its mean so the warm buff
// tint stays ours. UVs are metres, repeated 1.5× so the courses are finer than
// the 3 m photo tile. Joint contrast holds at mid distance and fades toward
// the far bank. Night flood is calibrated to sRGB luma about 0.45 on the wall,
// 0.85 on columns and cornices, 0.12 in soffits. uFlood marks that projecting
// stone. Shared by every Bund stone material.
const STONE_SHADE = /* glsl */`
uniform float uNight;
uniform float uPhotoOn;
uniform float uFlood;
uniform sampler2DArray uWallAlb;
uniform sampler2DArray uWallNor;
uniform vec3 uWallMean[${WALL_LAYERS.length}];
uniform vec2 uWallScale[${WALL_LAYERS.length}];
varying vec3 vCpos;
varying vec3 vCnorm;
const int STONE_I = ${STONE_I};
const float STONE_REPEAT = 1.5;
vec3 stoneTbn(vec3 n, vec3 eye, vec2 uv, vec3 m) {
  vec3 q0 = dFdx(eye), q1 = dFdy(eye);
  vec2 st0 = dFdx(uv), st1 = dFdy(uv);
  vec3 q1p = cross(q1, n), q0p = cross(n, q0);
  vec3 T = q1p * st0.x + q0p * st1.x;
  vec3 B = q1p * st0.y + q0p * st1.y;
  float det = max(dot(T, T), dot(B, B));
  float s = det == 0.0 ? 0.0 : inversesqrt(det);
  return normalize(T * (m.x * s) + B * (m.y * s) + n * m.z);
}
`;
const STONE_VERT = /* glsl */`#include <begin_vertex>
#ifdef USE_INSTANCING
  vCpos = (instanceMatrix * vec4(position, 1.0)).xyz;
  vCnorm = normalize(mat3(instanceMatrix) * normal);
#else
  vCpos = position;
  vCnorm = normal;
#endif`;
// All stone materials share one program (uFlood and the colours are
// per-material uniforms); a key per material compiled the same source three
// times.
const BUND_STONE_KEY = 'lm-bund-stone-12';
function shadeBundStone(mat, flood) {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = cityUniforms.uNight;
    shader.uniforms.uPhotoOn = photoUniforms.uPhotoOn;
    shader.uniforms.uFlood = { value: flood };
    shader.uniforms.uWallAlb = photoUniforms.uWallAlb;
    shader.uniforms.uWallNor = photoUniforms.uWallNor;
    shader.uniforms.uWallMean = photoUniforms.uWallMean;
    shader.uniforms.uWallScale = photoUniforms.uWallScale;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCpos;\nvarying vec3 vCnorm;')
      .replace('#include <begin_vertex>', STONE_VERT);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${STONE_SHADE}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 sn = normalize(vCnorm);
        vec2 suv = abs(sn.y) > 0.65 ? vCpos.xz : (abs(sn.x) > abs(sn.z) ? vec2(vCpos.z, vCpos.y) : vec2(vCpos.x, vCpos.y));
        float dist = length(vViewPosition);
        float fade = smoothstep(70.0, 240.0, dist);
        float keep = mix(1.0, 0.14, fade);
        vec3 stoneCol = diffuseColor.rgb;
        if (uPhotoOn > 0.5) {
          vec2 mapUv = suv * uWallScale[STONE_I] * STONE_REPEAT;
          vec3 tex = texture(uWallAlb, vec3(mapUv, float(STONE_I))).rgb / max(uWallMean[STONE_I], vec3(0.02));
          float luma = dot(tex, vec3(0.3, 0.59, 0.11));
          tex = mix(vec3(luma), tex, mix(0.8, 0.12, fade));
          stoneCol = tex * vec3(1.18, 0.98, 0.68);
        }
        float vary = fract(sin(dot(floor(suv / vec2(0.85, 0.34)), vec2(19.1, 7.7))) * 43758.5);
        stoneCol *= mix(1.0, 0.93 + 0.1 * vary, keep);
        float base = 1.0 - smoothstep(6.4, 9.0, vCpos.y);
        float course = smoothstep(0.72, 0.94, fract(vCpos.y / 0.32));
        float vj = smoothstep(0.88, 0.98, fract(suv.x / 0.9));
        stoneCol *= mix(1.0, 0.58, base * max(course, vj * 0.8) * mix(1.0, 0.2, fade));
        float soffit = smoothstep(0.08, 0.72, -sn.y);
        stoneCol *= mix(1.0, 0.4, soffit);
        float axis = max(abs(sn.x), max(abs(sn.y), abs(sn.z)));
        float curved = (1.0 - smoothstep(0.9, 0.995, axis)) * (1.0 - smoothstep(0.2, 0.55, abs(sn.y)));
        float flute = smoothstep(0.12, 0.62, abs(sin(atan(sn.z, sn.x) * 7.0)));
        stoneCol *= mix(1.0, mix(0.58, 1.0, flute), curved * keep);
        stoneCol *= 1.0 - (1.0 - smoothstep(0.0, 0.65, vCpos.y)) * 0.16;
        diffuseColor.rgb = stoneCol;
      `)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        if (uPhotoOn > 0.5) {
          vec3 nn = normalize(vCnorm);
          vec2 suvN = abs(nn.y) > 0.65 ? vCpos.xz : (abs(nn.x) > abs(nn.z) ? vec2(vCpos.z, vCpos.y) : vec2(vCpos.x, vCpos.y));
          vec2 mapUv = suvN * uWallScale[STONE_I] * STONE_REPEAT;
          vec3 tm = texture(uWallNor, vec3(mapUv, float(STONE_I))).xyz * 2.0 - 1.0;
          tm.y = -tm.y;
          float keepN = mix(0.85, 0.12, smoothstep(70.0, 240.0, length(vViewPosition)));
          normal = stoneTbn(normal, -vViewPosition, mapUv, normalize(mix(vec3(0.0, 0.0, 1.0), tm, keepN)));
        }
      `)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        // Pre-exposure magnitudes, tuned for night exposure ~1.30 through Neutral
        // tone mapping and the Picture grade. Displayed sRGB luma targets:
        // wall 0.45, cornice/column highlight 0.85, soffit/recess 0.12.
        float uplight = pow(1.0 - smoothstep(1.5, 34.0, max(vCpos.y, 0.0)), 1.15);
        float band = smoothstep(0.80, 0.98, fract(max(vCpos.y, 0.0) / 4.2));
        float top = smoothstep(0.50, 0.88, sn.y);
        float soff = smoothstep(0.22, 0.80, -sn.y);
        float tower = smoothstep(32.0, 48.0, vCpos.y);
        float wallM = mix(0.18, 0.32, uplight) + band * 0.045 + tower * 0.06;
        float featM = mix(0.54, 0.64, max(uplight, top));
        float mag = uFlood > 0.5 ? featM : wallM;
        mag = max(mag, top * 0.60);
        mag *= mix(1.0, 0.032, soff);
        float fluteKeep = mix(1.0, 0.12, smoothstep(40.0, 170.0, length(vViewPosition)));
        mag *= mix(1.0, mix(0.62, 1.0, flute), curved * fluteKeep);
        vec3 amber = vec3(1.15, 0.52, 0.10);
        vec3 pale = vec3(1.20, 0.92, 0.42);
        vec3 lamp = mix(amber, pale, smoothstep(0.42, 0.58, mag));
        float texL = dot(max(diffuseColor.rgb, vec3(0.0)), vec3(0.2126, 0.7152, 0.0722));
        float texN = clamp(texL / 0.95, 0.82, 1.12);
        totalEmissiveRadiance += lamp * texN * uNight * mag;
      `);
  };
  mat.customProgramCacheKey = () => BUND_STONE_KEY;
}
export const bundStone = new THREE.MeshStandardMaterial({
  color: 0xe4d2b4, roughness: 0.78, metalness: 0.03,
  emissive: new THREE.Color(0xffb15a), emissiveIntensity: 0,
});
shadeBundStone(bundStone, 0);
export const bundPlain = new THREE.MeshStandardMaterial({
  color: 0xeadcc4, roughness: 0.64, metalness: 0.04,
  emissive: new THREE.Color(0xffb15a), emissiveIntensity: 0,
});
shadeBundStone(bundPlain, 1);
export const customsWall = new THREE.MeshStandardMaterial({
  color: 0xe6d4b6, roughness: 0.76, metalness: 0.03,
  emissive: new THREE.Color(0xffb15a), emissiveIntensity: 0,
});
shadeBundStone(customsWall, 0);
const jointMat = new THREE.MeshStandardMaterial({ color: 0x6e6558, roughness: 0.84, metalness: 0.02 });
const mullionMat = new THREE.MeshStandardMaterial({ color: 0x2a3136, roughness: 0.4, metalness: 0.4 });
const bundGlass = new THREE.MeshStandardMaterial({
  color: 0xc5d2dc, roughness: 0.14, metalness: 0.46,
  emissive: new THREE.Color(0xffc07a), emissiveIntensity: 0,
});
bundGlass.onBeforeCompile = (shader) => {
  shader.uniforms.uNight = cityUniforms.uNight;
  shader.uniforms.uHorizon = cityUniforms.uHorizon;
  shader.uniforms.uSky = cityUniforms.uSky;
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vGpos;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGpos = position;');
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>
      uniform float uNight;
      uniform vec3 uHorizon;
      uniform vec3 uSky;
      varying vec3 vGpos;`)
    .replace('#include <color_fragment>', `#include <color_fragment>
      diffuseColor.rgb = mix(diffuseColor.rgb, uHorizon * 0.72 + uSky * 0.28, 0.34 * (1.0 - uNight));
      diffuseColor.rgb *= mix(1.0, 0.16, uNight);
    `)
    .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      float gid = floor(vGpos.x * 0.28) + floor(vGpos.y * 0.32) * 19.0 + floor(vGpos.z * 0.28) * 7.0;
      float gh = fract(sin(gid * 17.13) * 43758.5);
      float tier = step(0.38, gh) + step(0.74, gh);
      totalEmissiveRadiance += vec3(1.15, 0.62, 0.18) * tier * uNight * 0.10;
    `);
};
bundGlass.customProgramCacheKey = () => 'lm-bund-glass-3';
const marbleBase = new THREE.MeshStandardMaterial({ color: 0x2c3136, roughness: 0.38, metalness: 0.22 });
const soffitMat = new THREE.MeshStandardMaterial({ color: 0x6f685c, roughness: 0.9, metalness: 0.02 });
const flagMat = new THREE.MeshStandardMaterial({
  color: 0xc4372f, roughness: 0.62, metalness: 0.04, side: THREE.DoubleSide,
});
export const copperRoof = new THREE.MeshStandardMaterial({
  color: 0x2f8f62, roughness: 0.42, metalness: 0.38,
  emissive: new THREE.Color(0x146b40), emissiveIntensity: 0,
});
export const glazeRoof = new THREE.MeshStandardMaterial({
  color: 0x1c6e68, roughness: 0.36, metalness: 0.34,
  emissive: new THREE.Color(0x145e58), emissiveIntensity: 0,
});

function putBox(g, w, hgt, d, x, y, z, mat) {
  const geo = new THREE.BoxGeometry(w, hgt, d);
  geo.translate(x, y + hgt / 2, z);
  return add(g, geo, mat);
}

// Framed opening. (x, y, z) is the bottom centre of the hole on the wall face.
// ax 'z' runs the width along X; ax 'x' runs it along Z. sign is the exterior direction.
function putWindow(g, w, h, x, y, z, opt = {}) {
  const ax = opt.ax || 'z';
  const sign = opt.sign ?? 1;
  const reveal = opt.reveal ?? 0.34;
  const arch = !!opt.arch && ax === 'z';
  const ped = !!opt.pediment && !arch;
  const frame = Math.min(0.16, Math.max(0.07, w * 0.07));
  const face = ax === 'z' ? z : x;
  const glassAt = face + sign * 0.045;
  const midAt = face + sign * (reveal * 0.5);
  const ft = Math.max(reveal, 0.12);
  const gw = Math.max(0.2, w - frame * 2.2);
  const bodyH = arch ? Math.max(0.35, h - w * 0.46) : h * 0.8;
  const gy = y + (arch ? frame * 0.4 : (h - bodyH) * 0.45);
  if (arch) {
    const shape = new THREE.Shape();
    const hw = gw * 0.5;
    shape.moveTo(-hw, 0);
    shape.lineTo(-hw, bodyH);
    shape.absarc(0, bodyH, hw, Math.PI, 0, false);
    shape.lineTo(hw, 0);
    shape.lineTo(-hw, 0);
    const geo = new THREE.ShapeGeometry(shape);
    geo.translate(x, gy, glassAt);
    const glass = add(g, geo, bundGlass);
    glass.userData.part = 'bund-glass';
    const torus = new THREE.TorusGeometry(hw + frame * 0.15, frame * 0.55, 6, 16, Math.PI);
    torus.translate(x, gy + bodyH, midAt);
    add(g, torus, bundPlain);
    putBox(g, frame, bodyH, ft, x - w / 2 + frame / 2, y, midAt, bundPlain);
    putBox(g, frame, bodyH, ft, x + w / 2 - frame / 2, y, midAt, bundPlain);
    putBox(g, w, frame, ft, x, y, midAt, bundPlain);
    putBox(g, 0.055, bodyH * 0.85, 0.05, x, y + frame, glassAt + sign * 0.03, mullionMat);
  } else if (ax === 'z') {
    const glass = putBox(g, gw, bodyH, 0.045, x, gy, glassAt, bundGlass);
    glass.userData.part = 'bund-glass';
    putBox(g, frame, h, ft, x - w / 2 + frame / 2, y, midAt, bundPlain);
    putBox(g, frame, h, ft, x + w / 2 - frame / 2, y, midAt, bundPlain);
    putBox(g, w, frame, ft, x, y, midAt, bundPlain);
    putBox(g, w, frame, ft, x, y + h - frame, midAt, bundPlain);
    putBox(g, 0.05, bodyH * 0.92, 0.04, x - gw * 0.22, gy, glassAt + sign * 0.03, mullionMat);
    putBox(g, 0.05, bodyH * 0.92, 0.04, x + gw * 0.22, gy, glassAt + sign * 0.03, mullionMat);
    putBox(g, gw * 0.7, 0.045, 0.04, x, gy + bodyH * 0.55, glassAt + sign * 0.03, mullionMat);
    putBox(g, 0.05, bodyH, ft * 0.85, x - w / 2 + frame + 0.03, y + frame, midAt, jointMat);
    putBox(g, 0.05, bodyH, ft * 0.85, x + w / 2 - frame - 0.03, y + frame, midAt, jointMat);
  } else {
    const glass = putBox(g, 0.045, bodyH, gw, glassAt, gy, z, bundGlass);
    glass.userData.part = 'bund-glass';
    putBox(g, ft, h, frame, midAt, y, z - w / 2 + frame / 2, bundPlain);
    putBox(g, ft, h, frame, midAt, y, z + w / 2 - frame / 2, bundPlain);
    putBox(g, ft, frame, w, midAt, y, z, bundPlain);
    putBox(g, ft, frame, w, midAt, y + h - frame, z, bundPlain);
    putBox(g, 0.04, bodyH * 0.92, 0.05, glassAt + sign * 0.03, gy, z - gw * 0.22, mullionMat);
    putBox(g, 0.04, bodyH * 0.92, 0.05, glassAt + sign * 0.03, gy, z + gw * 0.22, mullionMat);
    putBox(g, 0.04, 0.045, gw * 0.7, glassAt + sign * 0.03, gy + bodyH * 0.55, z, mullionMat);
  }
  if (ped && ax === 'z') {
    const tri = new THREE.Shape();
    tri.moveTo(-w * 0.62, 0);
    tri.lineTo(w * 0.62, 0);
    tri.lineTo(0, Math.min(0.85, w * 0.32));
    const geo = new THREE.ExtrudeGeometry(tri, { depth: 0.22, bevelEnabled: false });
    geo.translate(x, y + h + 0.02, midAt - 0.05);
    add(g, geo, bundPlain);
  }
}

function putCorniceRun(g, width, y, z, s = 1) {
  putBox(g, width, 0.14 * s, 0.42 * s, 0, y - 0.12 * s, z, bundPlain);
  const pitch = 0.48 * s;
  const n = Math.max(8, Math.floor(width / pitch));
  const geo = new THREE.BoxGeometry(0.2 * s, 0.28 * s, 0.26 * s);
  const mesh = new THREE.InstancedMesh(geo, bundPlain, n);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  const dummy = new THREE.Object3D();
  const span = width * 0.97;
  for (let i = 0; i < n; i++) {
    dummy.position.set(-span / 2 + (i + 0.5) * (span / n), y + 0.1 * s, z + 0.04 * s);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  }
  mesh.instanceMatrix.needsUpdate = true;
  g.add(mesh);
  putBox(g, width + 0.3 * s, 0.18 * s, 0.62 * s, 0, y + 0.32 * s, z + 0.06 * s, bundPlain);
}

// Four round faces. `half` is the tower half-width; `oz` shifts the tower toward the river.
function placeClocks(g, y, half, r, oz = 0) {
  const spots = [
    { x: 0, z: oz + half, ry: 0, nx: 0, nz: 1 },
    { x: 0, z: oz - half, ry: Math.PI, nx: 0, nz: -1 },
    { x: half, z: oz, ry: Math.PI / 2, nx: 1, nz: 0 },
    { x: -half, z: oz, ry: -Math.PI / 2, nx: -1, nz: 0 },
  ];
  for (const s of spots) {
    const nudge = 0.2;
    const face = new THREE.CircleGeometry(r, 40);
    face.rotateY(s.ry);
    face.translate(s.x + s.nx * nudge, y, s.z + s.nz * nudge);
    const faceMesh = add(g, face, clockMat);
    faceMesh.userData.part = 'customs-face';
    const rim = new THREE.RingGeometry(r * 0.84, r * 0.98, 40);
    rim.rotateY(s.ry);
    rim.translate(s.x + s.nx * (nudge + 0.02), y, s.z + s.nz * (nudge + 0.02));
    add(g, rim, dark);
    const bezel = new THREE.TorusGeometry(r * 1.16, Math.max(0.12, r * 0.075), 8, 36);
    bezel.rotateY(s.ry);
    bezel.translate(s.x + s.nx * 0.08, y, s.z + s.nz * 0.08);
    add(g, bezel, bundPlain);
    const frame = r * 1.38;
    const bar = Math.max(0.16, r * 0.055);
    for (const vertical of [false, true]) {
      for (const side of [-1, 1]) {
        const w = vertical ? bar : frame * 2;
        const hgt = vertical ? frame * 2 : bar;
        const box = new THREE.BoxGeometry(w, hgt, bar);
        box.translate(vertical ? side * frame : 0, vertical ? 0 : side * frame, nudge * 0.45);
        box.rotateY(s.ry);
        box.translate(s.x, y, s.z);
        add(g, box, bundPlain);
      }
    }
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      const tick = new THREE.BoxGeometry(0.12, r * 0.18, 0.04);
      tick.translate(Math.sin(a) * r * 0.76, Math.cos(a) * r * 0.76, nudge + 0.04);
      tick.rotateZ(-a);
      tick.rotateY(s.ry);
      tick.translate(s.x, y, s.z);
      add(g, tick, dark);
    }
    for (const ang of [-0.55, 2.05]) {
      const len = ang < 0 ? 0.42 : 0.68;
      const hand = new THREE.BoxGeometry(0.08, r * len, 0.045);
      hand.translate(0, r * len * 0.42, nudge + 0.06);
      hand.rotateZ(ang);
      hand.rotateY(s.ry);
      hand.translate(s.x, y, s.z);
      add(g, hand, dark);
    }
  }
}

// Palmer & Turner, finished 19 Dec 1927. Survey used when h = 90 (flagpole tip);
// the same ratios scale for any passed height. Masonry is the published
// 79.2 m (main block 120 ft / 36.2 m, clock tower 140 ft / 43 m) and the
// flagpole makes up the rest to 90 m.
// East block depth about 30 m. Frontage 46 m, five equal bays, narrower than
// the HSBC front (90 m). Both cornices top out at 33.9 m when each model is
// built at its design height (customs 90 m, HSBC 52 m).
// Tower plan 16.8 m, 0.37 of the frontage, set just behind the river parapet.
// Clock diameter 5.4 m on every face. Above the clock the plan steps in
// (0.74, 0.52, 0.36) — a square Art Deco crown, not a pyramid.
// Four Greek Doric columns, no bases, spacing 4.5 m, centred under the tower.
export function customs(h) {
  const g = new THREE.Group();
  const s = h / 90;
  const W = 46 * s;
  const D = 30 * s;
  const TW = 16.8 * s;
  const podiumH = 11 * s;
  const beltH = 1.15 * s;
  const orderH = 19.2 * s;
  const corniceH = 2.55 * s;
  const parapetH = 2.3 * s;
  const block = podiumH + beltH + orderH + corniceH + parapetH;
  const orderY = podiumH + beltH;
  const corniceY = orderY + orderH;
  const wallFront = (D - 1.5 * s) / 2;
  const wallSide = (W - 1.5 * s) / 2;

  const podium = putBox(g, W, podiumH, D, 0, 0, 0, customsWall);
  podium.userData.part = 'customs-block';
  putBox(g, W - 1.5 * s, orderH, D - 1.5 * s, 0, orderY, 0, customsWall);
  putBox(g, W + 0.55 * s, beltH, D + 0.45 * s, 0, podiumH, 0, bundPlain);
  const cornice = putBox(g, W + 2.3 * s, corniceH, D + 2.1 * s, 0, corniceY, 0, bundPlain);
  cornice.userData.part = 'customs-cornice';
  putCorniceRun(g, W + 1.4 * s, corniceY, (D + 1.6 * s) / 2, s);
  putBox(g, W + 0.2 * s, 0.7 * s, D + 0.15 * s, 0, corniceY - 0.55 * s, 0, soffitMat);
  putBox(g, W + 0.35 * s, parapetH, D + 0.3 * s, 0, corniceY + corniceH, 0, customsWall);

  const bayCenters = [-2, -1, 0, 1, 2].map((i) => i * (W * 0.184));
  const pierXs = [-2.5, -1.5, -0.5, 0.5, 1.5, 2.5].map((i) => i * (W * 0.184));
  for (const x of pierXs) {
    putBox(g, 1.35 * s, orderH, 0.85 * s, x, orderY, wallFront + 0.15 * s, bundPlain);
  }
  for (const x of bayCenters) {
    for (let row = 0; row < 4; row++) {
      const rowH = orderH / 4;
      const winH = rowH * 0.62;
      const y = orderY + row * rowH + rowH * 0.2;
      putWindow(g, 3.15 * s, winH, x, y, wallFront, { reveal: 0.42 * s, pediment: row === 2 });
    }
    if (Math.abs(x) > 4 * s) {
      putWindow(g, 2.2 * s, 2.5 * s, x, podiumH * 0.28, D / 2, { reveal: 0.36 * s });
    }
  }
  const sideZs = [-1.5, -0.5, 0.5, 1.5].map((i) => i * (D * 0.2));
  for (const sign of [-1, 1]) {
    for (let i = 0; i <= sideZs.length; i++) {
      const z = -D * 0.4 + i * (D * 0.2);
      putBox(g, 0.8 * s, orderH, 1.15 * s, sign * (wallSide + 0.12 * s), orderY, z, bundPlain);
    }
    for (const z of sideZs) {
      for (let row = 0; row < 4; row++) {
        const rowH = orderH / 4;
        const y = orderY + row * rowH + rowH * 0.2;
        putWindow(g, 2.15 * s, rowH * 0.58, sign * wallSide, y, z, { ax: 'x', sign, reveal: 0.36 * s });
      }
    }
  }

  // Greek Doric portico: four columns, square abaci, entablature, under the tower.
  const colH = 8.7 * s;
  const colR = 0.78 * s;
  const colY = 0.9 * s;
  const colZ = D / 2 + 1.65 * s;
  const colXs = [-1.5, -0.5, 0.5, 1.5].map((i) => i * 4.5 * s);
  for (const x of colXs) {
    const cap = colR * 0.82;
    const shaftH = colH - cap;
    const shaft = new THREE.CylinderGeometry(colR * 0.9, colR, shaftH, 18);
    shaft.translate(x, colY + shaftH / 2, colZ);
    const shaftMesh = add(g, shaft, bundPlain);
    shaftMesh.userData.part = 'customs-portico';
    const neck = new THREE.TorusGeometry(colR * 0.98, colR * 0.07, 6, 14);
    neck.rotateX(Math.PI / 2);
    neck.translate(x, colY + shaftH - colR * 0.05, colZ);
    add(g, neck, bundPlain);
    const ech = new THREE.CylinderGeometry(colR * 1.2, colR * 0.92, colR * 0.46, 16);
    ech.translate(x, colY + shaftH + colR * 0.23, colZ);
    add(g, ech, bundPlain);
    putBox(g, colR * 2.4, colR * 0.36, colR * 2.4, x, colY + shaftH + colR * 0.46, colZ, bundPlain);
  }
  const entY = colY + colH;
  const entW = colXs[3] - colXs[0] + 3.4 * s;
  putBox(g, entW, 0.7 * s, 2.5 * s, 0, entY, colZ, bundPlain);
  putBox(g, entW + 0.8 * s, 0.55 * s, 3.1 * s, 0, entY + 0.7 * s, colZ, bundPlain);
  putBox(g, entW + 1.5 * s, 0.38 * s, 3.6 * s, 0, entY + 1.25 * s, colZ, customsWall);
  for (let i = 0; i < 3; i++) {
    const x = (colXs[i] + colXs[i + 1]) / 2;
    putWindow(g, 1.35 * s, 5.2 * s, x - 0.55 * s, 1.25 * s, D / 2, { reveal: 0.4 * s });
    putWindow(g, 1.35 * s, 5.2 * s, x + 0.55 * s, 1.25 * s, D / 2, { reveal: 0.4 * s });
  }
  for (let step = 0; step < 3; step++) {
    const grow = (3 - step) * 0.7 * s;
    putBox(g, entW + grow, 0.28 * s, 2.2 * s + grow, 0, step * 0.28 * s, colZ - 0.15 * s, customsWall);
  }
  for (const x of [-1, 1]) {
    putBox(g, 2.2 * s, 3.4 * s, 1.6 * s, x * (entW / 2 + 0.4 * s), 0.4 * s, colZ - 0.2 * s, customsWall);
  }

  // Square tower on the river side of the roof. Stages step in above the clock.
  const tz = wallFront - 0.35 * s - TW / 2;
  const stages = [
    { hgt: 20 * s, w: TW, part: 'customs-shaft' },
    { hgt: 11 * s, w: TW, part: 'customs-clock' },
    { hgt: 6.4 * s, w: TW * 0.74, part: 'customs-belfry' },
    { hgt: 3.6 * s, w: TW * 0.52, part: 'customs-attic' },
    { hgt: 2 * s, w: TW * 0.36, part: 'customs-roof' },
  ];
  let yT = block;
  const placed = {};
  for (const stage of stages) {
    const mesh = putBox(g, stage.w, stage.hgt, stage.w, 0, yT, tz, customsWall);
    mesh.userData.part = stage.part;
    placed[stage.part] = { y: yT, h: stage.hgt, w: stage.w };
    if (stage.part === 'customs-clock' || stage.part === 'customs-belfry' || stage.part === 'customs-shaft') {
      putBox(g, stage.w + 0.9 * s, 0.7 * s, stage.w + 0.9 * s, 0, yT + stage.hgt - 0.7 * s, tz, bundPlain);
    }
    yT += stage.hgt;
  }
  const shaft = placed['customs-shaft'];
  const pierInset = TW / 2 - 0.85 * s;
  for (const face of [
    { x: 0, z: tz + TW / 2 + 0.12 * s, ax: 'x' },
    { x: 0, z: tz - TW / 2 - 0.12 * s, ax: 'x' },
    { x: TW / 2 + 0.12 * s, z: tz, ax: 'z' },
    { x: -TW / 2 - 0.12 * s, z: tz, ax: 'z' },
  ]) {
    for (const side of [-1, 1]) {
      const px = face.ax === 'x' ? side * pierInset : face.x;
      const pz = face.ax === 'z' ? side * pierInset : face.z;
      const pw = face.ax === 'x' ? 1.45 * s : 1.15 * s;
      const pd = face.ax === 'x' ? 1.15 * s : 1.45 * s;
      putBox(g, pw, shaft.h * 0.92, pd, px, shaft.y + shaft.h * 0.04, pz, bundPlain);
    }
    const depthAx = face.ax === 'x' ? 'z' : 'x';
    const sign = depthAx === 'z' ? Math.sign(face.z - tz) || 1 : Math.sign(face.x) || 1;
    for (const slot of [-1, 0, 1]) {
      for (const band of [0.22, 0.55]) {
        const wx = depthAx === 'z' ? slot * 2.7 * s : face.x;
        const wz = depthAx === 'x' ? slot * 2.7 * s : face.z;
        putWindow(g, 1.15 * s, 4.3 * s, wx, shaft.y + shaft.h * band, wz, {
          ax: depthAx, sign, reveal: 0.72 * s,
        });
      }
    }
  }
  const clock = placed['customs-clock'];
  placeClocks(g, clock.y + clock.h * 0.46, TW / 2, 2.7 * s, tz);
  const belfry = placed['customs-belfry'];
  for (const face of [
    { x: 0, z: tz + belfry.w / 2 + 0.05 * s, ax: 'x' },
    { x: 0, z: tz - belfry.w / 2 - 0.05 * s, ax: 'x' },
    { x: belfry.w / 2 + 0.05 * s, z: tz, ax: 'z' },
    { x: -belfry.w / 2 - 0.05 * s, z: tz, ax: 'z' },
  ]) {
    const depthAx = face.ax === 'x' ? 'z' : 'x';
    const sign = depthAx === 'z' ? Math.sign(face.z - tz) || 1 : Math.sign(face.x) || 1;
    for (const slot of [-1, 0, 1]) {
      const wx = depthAx === 'z' ? slot * 1.7 * s : face.x;
      const wz = depthAx === 'x' ? slot * 1.7 * s : face.z;
      putWindow(g, 0.85 * s, belfry.h * 0.5, wx, belfry.y + belfry.h * 0.24, wz, {
        ax: depthAx, sign, reveal: 0.4 * s,
      });
    }
  }

  // Corner urns on the stepped crown. They have to be large enough to break
  // the skyline from the river, the way the stone finials do in photographs.
  const urnAt = (x, y, z) => {
    putBox(g, 1.25 * s, 0.48 * s, 1.25 * s, x, y, z, bundPlain);
    const bowl = new THREE.SphereGeometry(0.72 * s, 12, 8);
    bowl.scale(1, 1.15, 1);
    bowl.translate(x, y + 1.25 * s, z);
    add(g, bowl, bundPlain);
    const neck = new THREE.CylinderGeometry(0.1 * s, 0.2 * s, 0.85 * s, 8);
    neck.translate(x, y + 2.25 * s, z);
    add(g, neck, bundPlain);
  };
  for (const stage of [placed['customs-clock'], placed['customs-belfry'], placed['customs-attic']]) {
    const o = stage.w / 2 - 0.15 * s;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) urnAt(sx * o, stage.y + stage.h, tz + sz * o);
    }
  }

  // Roof pavilions at the four corners, lower than the shaft.
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const px = sx * (W / 2 - 2.6 * s);
      const pz = sz * (D / 2 - 2.3 * s);
      putBox(g, 4.8 * s, 5.4 * s, 4.2 * s, px, block - 0.4 * s, pz, customsWall);
      putBox(g, 5.5 * s, 0.55 * s, 4.9 * s, px, block + 4.6 * s, pz, bundPlain);
    }
  }

  const poleH = Math.max(1.2 * s, h - yT);
  const pole = new THREE.CylinderGeometry(0.07 * s, 0.1 * s, poleH, 8);
  pole.translate(0, yT + poleH / 2, tz);
  add(g, pole, dark);
  const flag = new THREE.PlaneGeometry(2.3 * s, 1.45 * s);
  flag.translate(1.25 * s, yT + poleH * 0.82, tz);
  add(g, flag, flagMat);
  return g;
}

// 1923 HSBC, Bund 12 (now 上海浦东发展银行). Palmer & Turner.
// The river front is about 90 m, the widest on the Bund. Five storeys plus an
// attic; the wing cornice sits on the customs parapet line (33.9 m at h = 52,
// matching customs at 90 m). A central bay projects, with three pairs of giant
// Corinthian columns, a pediment, and the ribbed dome on a drum over that bay
// — shifted east of the footprint centroid so it reads from the river.
export function hsbc(h) {
  const g = new THREE.Group();
  const s = h / 52;
  const W = 90;
  const D = 34;
  const front = 30;
  const zc = front - D / 2;
  // Ground, three floors inside the giant order, a fifth floor, then the
  // cornice. The cornice top is 33.9 m at h = 52, the customs cornice at h = 90.
  const baseH = 7.6 * s;
  const orderH = 21.2 * s;
  const fifthH = 3.5 * s;
  const corniceH = 1.6 * s;
  const corniceY = baseH + orderH + fifthH;
  const parapetTop = 36.2 * s;

  const block = putBox(g, W, baseH + orderH + fifthH, D, 0, 0, zc, customsWall);
  block.userData.part = 'hsbc-block';
  const cornice = putBox(g, W + 2.4, corniceH, D + 2.2, 0, corniceY, zc + 0.4, bundPlain);
  cornice.userData.part = 'hsbc-cornice';
  putCorniceRun(g, W * 0.98, corniceY, front + 0.15, s);
  putBox(g, W + 0.4, Math.max(0.8 * s, parapetTop - (corniceY + corniceH)), D + 0.4, 0, corniceY + corniceH, zc, customsWall);

  const bayW = 32;
  const bayD = 16;
  const bayFront = front + 3.2;
  const bayZ = bayFront - bayD / 2;
  putBox(g, bayW, baseH + orderH + fifthH, bayD, 0, 0, bayZ, customsWall);
  putBox(g, bayW + 1.6, corniceH, bayD + 1.4, 0, corniceY, bayZ + 0.3, bundPlain);

  // Channelled rustication on the ground floor, broken around doors and windows.
  const course = (x0, x1, z) => {
    if (x1 - x0 < 0.7) return;
    for (let i = 0; i < 4; i++) {
      putBox(g, x1 - x0, 0.22 * s, 0.4, (x0 + x1) / 2, 0.5 * s + i * 1.65 * s, z, bundPlain);
    }
  };
  const wingStops = [-44, -37.4, -34.6, -29.9, -27.1, -22.4, -19.6, -16.5];
  for (let i = 0; i < wingStops.length; i += 2) {
    course(wingStops[i], wingStops[i + 1], front + 0.28);
    course(-wingStops[i + 1], -wingStops[i], front + 0.28);
  }
  for (const [a, b] of [[-15.2, -10.2], [-6.2, -2.0], [2.0, 6.2], [10.2, 15.2]]) {
    course(a, b, bayFront + 0.22);
  }

  const wingBays = [-36, -28.5, -21, 21, 28.5, 36];
  for (const x of wingBays) {
    putBox(g, 1.15, orderH, 1.05, x, baseH, front + 0.15, bundPlain);
    for (let row = 0; row < 3; row++) {
      const rowH = orderH / 3;
      putWindow(g, 2.7, rowH * 0.62, x, baseH + row * rowH + rowH * 0.2, front, { reveal: 0.4, pediment: row === 0 });
    }
    putWindow(g, 2.15, 2.4 * s, x, baseH * 0.22, front, { reveal: 0.32 });
    putWindow(g, 2.2, fifthH * 0.62, x, baseH + orderH + fifthH * 0.18, front, { reveal: 0.28 });
    putWindow(g, 1.9, 1.35 * s, x, corniceY + corniceH + 0.25 * s, front, { reveal: 0.22 });
  }
  for (let side = 0; side < 4; side++) {
    const zz = zc - D * 0.32 + side * (D * 0.2);
    putWindow(g, 2.2, 3.4 * s, W / 2, baseH + 1.2 * s, zz, { ax: 'x', sign: 1, reveal: 0.3 });
    putWindow(g, 2.2, 3.4 * s, -W / 2, baseH + 1.2 * s, zz, { ax: 'x', sign: -1, reveal: 0.3 });
  }
  for (const x of [-10.5, -3.5, 3.5, 10.5]) {
    for (let row = 0; row < 3; row++) {
      const rowH = orderH / 3;
      putWindow(g, 2.15, rowH * 0.58, x, baseH + row * rowH + rowH * 0.2, bayFront, { reveal: 0.4, arch: row === 0 });
    }
    putWindow(g, 1.9, fifthH * 0.55, x, baseH + orderH + fifthH * 0.22, bayFront, { reveal: 0.28 });
  }
  for (const x of [-8.2, 0, 8.2]) {
    putWindow(g, 3.2, 5.4 * s, x, 0.7 * s, bayFront, { reveal: 0.45, arch: true });
  }

  // Three pairs of Corinthian columns, second to fourth storey.
  const colH = orderH - 0.8 * s;
  const colR = 0.72;
  const colY = baseH + 0.25 * s;
  const colZ = bayFront + 1.35;
  for (const cx of [-7.4, 0, 7.4]) {
    for (const side of [-0.72, 0.72]) {
      const x = cx + side;
      const cap = 1.7 * s;
      const shaftH = colH - cap;
      const shaft = new THREE.CylinderGeometry(colR * 0.92, colR, shaftH, 16);
      shaft.translate(x, colY + shaftH / 2, colZ);
      const mesh = add(g, shaft, bundPlain);
      mesh.userData.part = 'hsbc-column';
      const bell = new THREE.CylinderGeometry(colR * 1.7, colR * 0.95, 1.15 * s, 12);
      bell.translate(x, colY + shaftH + 0.5 * s, colZ);
      add(g, bell, bundPlain);
      putBox(g, 2.15, 0.38 * s, 2.15, x, colY + shaftH + 1.05 * s, colZ, bundPlain);
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          add(g, new THREE.SphereGeometry(0.22, 8, 6).translate(x + sx * 0.82, colY + shaftH + 0.85 * s, colZ + sz * 0.82), bundPlain);
        }
      }
    }
  }
  const entY = colY + colH;
  putBox(g, bayW + 1.2, 1.15 * s, 3.2, 0, entY, colZ, bundPlain);
  putBox(g, bayW + 2.4, 0.7 * s, 4.1, 0, entY + 1.15 * s, colZ, bundPlain);
  const pedY = entY + 1.85 * s;
  const ped = new THREE.Shape();
  ped.moveTo(-16.2, 0);
  ped.lineTo(16.2, 0);
  ped.lineTo(0, 5.6 * s);
  const pedGeo = new THREE.ExtrudeGeometry(ped, { depth: 2.4, bevelEnabled: false });
  pedGeo.translate(0, pedY, colZ - 0.4);
  add(g, pedGeo, bundPlain);

  // Drum and ribbed dome sit on the central bay, in front of the roof.
  const drumR = 8.6;
  const drumH = 6.8 * s;
  const drumY = parapetTop + 0.4 * s;
  // Centred on the projecting bay, just behind the column line, so the drum
  // reads as rising out of the portico rather than sitting inland of the roof.
  const domeZ = bayZ + 0.4;
  add(g, new THREE.CylinderGeometry(drumR * 0.94, drumR, drumH, 24).translate(0, drumY + drumH / 2, domeZ), bundPlain);
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    const colH = drumH * 0.82;
    add(g, new THREE.BoxGeometry(0.42, colH, 0.55).translate(Math.sin(a) * (drumR + 0.18), drumY + 0.45 * s + colH / 2, Math.cos(a) * (drumR + 0.18) + domeZ), bundPlain);
  }
  const ringH = 0.7 * s;
  const ringY = drumY + drumH;
  add(g, new THREE.CylinderGeometry(drumR * 1.08, drumR * 0.98, ringH, 28).translate(0, ringY + ringH / 2, domeZ), bundPlain);
  const domeR = drumR * 0.96;
  const domeY = ringY + ringH;
  const dome = new THREE.SphereGeometry(domeR, 32, 18, 0, Math.PI * 2, 0, Math.PI / 2);
  dome.translate(0, domeY, domeZ);
  const domeMesh = add(g, dome, bundPlain);
  domeMesh.userData.part = 'hsbc-dome';
  const ribUp = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    for (let k = 0; k < 4; k++) {
      const u0 = 0.06 + (k / 4) * 0.78;
      const u1 = 0.06 + ((k + 1) / 4) * 0.78;
      const at = (u) => new THREE.Vector3(Math.cos(u) * Math.sin(a), Math.sin(u), Math.cos(u) * Math.cos(a)).multiplyScalar(domeR * 1.015);
      const p0 = at(u0);
      const p1 = at(u1);
      const mid = p0.clone().add(p1).multiplyScalar(0.5);
      const dir = p1.clone().sub(p0);
      const len = dir.length();
      const rib = new THREE.BoxGeometry(0.28, len, 0.2);
      rib.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(ribUp, dir.normalize()));
      rib.translate(mid.x, domeY + mid.y, domeZ + mid.z);
      add(g, rib, bundPlain);
    }
  }
  const lanY = domeY + domeR * 0.96;
  const lanR = 1.55;
  add(g, new THREE.CylinderGeometry(lanR * 1.15, lanR * 1.35, 0.4 * s, 14).translate(0, lanY, domeZ), bundPlain);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    putBox(g, 0.16, 1.85 * s, 0.18, Math.sin(a) * lanR, lanY + 0.15 * s, Math.cos(a) * lanR + domeZ, bundPlain);
  }
  const lantern = add(g, new THREE.CylinderGeometry(lanR * 0.82, lanR * 0.82, 1.55 * s, 12).translate(0, lanY + 0.95 * s, domeZ), bundGlass);
  lantern.userData.part = 'bund-glass';
  add(g, new THREE.CylinderGeometry(lanR * 1.3, lanR * 0.95, 0.42 * s, 14).translate(0, lanY + 1.9 * s, domeZ), bundPlain);
  add(g, new THREE.SphereGeometry(0.48, 10, 8).translate(0, lanY + 2.4 * s, domeZ), bundPlain);
  const finial = new THREE.ConeGeometry(0.14, 1.05 * s, 8);
  finial.translate(0, lanY + 3.15 * s, domeZ);
  const finialMesh = add(g, finial, bundPlain);
  finialMesh.userData.part = 'hsbc-finial';
  return g;
}

// 1929 Sassoon House: a narrow stone tower under a steep green copper pyramid.
// A stone block extruded over an OSM outline, in bands: base, string course,
// body, cornice. Windows run along every edge, so a long wing that is not
// modelled by hand still reads as the same masonry building.
function stoneBlock(g, ring, height, { floorH = 3.7, pitch = 3.5, base = 6.4 } = {}) {
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x0, z0] = ring[i];
    const [x1, z1] = ring[(i + 1) % ring.length];
    area += x0 * z1 - x1 * z0;
  }
  const shape = new THREE.Shape(ring.map(([x, z]) => new THREE.Vector2(x, -z)));
  const band = (y0, y1, mat) => {
    const geo = new THREE.ExtrudeGeometry(shape, { depth: y1 - y0, bevelEnabled: false, curveSegments: 1 });
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, y0, 0);
    add(g, geo, mat);
  };
  band(0, base, bundStone);
  band(base, base + 0.6, bundPlain);
  band(base + 0.6, height - 1.3, bundStone);
  band(height - 1.3, height, bundPlain);
  // Window panes stand just proud of the wall, along each edge's outward normal.
  const out = area > 0 ? 1 : -1;
  const panes = [];
  for (let i = 0; i < ring.length; i++) {
    const [x0, z0] = ring[i];
    const [x1, z1] = ring[(i + 1) % ring.length];
    const len = Math.hypot(x1 - x0, z1 - z0);
    const cols = Math.floor((len - 3) / pitch);
    if (cols < 1) continue;
    const ux = (x1 - x0) / len;
    const uz = (z1 - z0) / len;
    const nx = uz * out;
    const nz = -ux * out;
    const angle = Math.atan2(nx, nz);
    const span = cols * pitch;
    for (let c = 0; c < cols; c++) {
      const along = (len - span) / 2 + (c + 0.5) * pitch;
      const px = x0 + ux * along + nx * 0.06;
      const pz = z0 + uz * along + nz * 0.06;
      for (let y = base + 1.6; y + 2.3 < height - 2; y += floorH) {
        const pane = new THREE.PlaneGeometry(1.55, 2.15);
        pane.rotateY(angle);
        pane.translate(px, y + 1.07, pz);
        panes.push(pane);
      }
    }
  }
  if (panes.length) tag(add(g, mergeGeometries(panes), bundGlass), 'block-windows');
}

// Sassoon House (1929): a granite wedge along Nanjing Road, narrowing to the
// Bund, where a taller tower carries the 19 m green-copper pyramid.
export function peace(h, { ring } = {}) {
  const g = new THREE.Group();
  const roofH = Math.max(19, h * 0.25);
  const wall = h - roofH;
  // Without an outline the tower stands alone at the origin.
  let tx = 0;
  let tz = 0;
  if (ring) {
    stoneBlock(g, ring, Math.min(wall - 12, 42));
    // The tower stands on the narrow river end (+Z) of the wedge.
    const east = Math.max(...ring.map((p) => p[1]));
    const front = ring.filter((p) => p[1] > east - 8);
    tx = front.reduce((sum, p) => sum + p[0], 0) / front.length;
    tz = east - 11.6;
  }
  const t = new THREE.Group();
  t.position.set(tx, 0, tz);
  t.userData.part = 'peace-tower';
  g.add(t);
  putBox(t, 28, 7, 22, 0, 0, 0, bundStone);
  putBox(t, 24, Math.max(4, wall - 13), 18, 0, 7, 0, bundStone);
  putBox(t, 22, 6, 16, 0, wall - 6, 0, bundStone);
  for (let i = -3; i <= 3; i++) {
    putBox(t, 0.7, wall - 8, 0.85, i * 3.3, 6.2, 9.4, bundPlain);
    putBox(t, 0.7, wall - 8, 0.85, i * 3.3, 6.2, -9.4, bundPlain);
  }
  const peaceRows = Math.max(4, Math.floor((wall - 16) / 3.6));
  for (let row = 0; row < peaceRows; row++) {
    for (let i = -2; i <= 2; i++) {
      putWindow(t, 1.7, 2.15, i * 3.3, 8.2 + row * 3.55, 9.05, { reveal: 0.32, pediment: row === 1 && i === 0 });
    }
  }
  putCorniceRun(t, 26, wall - 0.4, 12.2, 1);
  putBox(t, 30, 1.4, 24, 0, wall - 0.2, 0, bundStone);
  for (let k = 1; k <= 3; k++) {
    putBox(t, 24.6, 0.42, 18.6, 0, 7.2 + k * ((wall - 14) / 4), 0, bundPlain);
  }
  const sideRows = Math.min(peaceRows, 7);
  for (let row = 0; row < sideRows; row++) {
    for (let i = -1; i <= 1; i++) {
      putWindow(t, 1.45, 1.9, 12.15, 8.4 + row * 3.55, i * 4.4, { ax: 'x', sign: 1, reveal: 0.26 });
      putWindow(t, 1.45, 1.9, -12.15, 8.4 + row * 3.55, i * 4.4, { ax: 'x', sign: -1, reveal: 0.26 });
    }
  }
  add(t, new THREE.CylinderGeometry(1.1, 1.35, 2.2, 8).translate(0, wall + 1.3, 0), bundPlain);
  const roof = new THREE.CylinderGeometry(0.45, 13.2, roofH, 4);
  roof.rotateY(Math.PI / 4);
  roof.translate(0, wall + roofH / 2, 0);
  const mesh = add(t, roof, copperRoof);
  mesh.userData.part = 'peace-roof';
  return g;
}

// A hip roof over a w x d rectangle: four sloped faces meeting a ridge of
// length `ridge` along X.
function hipRoof(w, d, rise, ridge) {
  const hw = w / 2;
  const hd = d / 2;
  const hr = Math.min(ridge, w) / 2;
  const v = [
    [-hw, 0, -hd], [hw, 0, -hd], [hw, 0, hd], [-hw, 0, hd],
    [-hr, rise, 0], [hr, rise, 0],
  ];
  const faces = [[0, 4, 5, 1], [1, 5, 2], [2, 5, 4, 3], [3, 4, 0]];
  const pos = [];
  for (const f of faces) {
    const tris = f.length === 3 ? [f] : [[f[0], f[1], f[2]], [f[0], f[2], f[3]]];
    for (const tri of tris) for (const i of tri) pos.push(...v[i]);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return geo;
}

// 1937 Bank of China: Art Deco setbacks and a blue-green Chinese hip roof.
export function boc(h) {
  const g = new THREE.Group();
  const roofH = Math.max(13, h * 0.22);
  const body = h - roofH;
  putBox(g, 32, body * 0.48, 26, 0, 0, 0, bundStone);
  putBox(g, 26, body * 0.28, 21, 0, body * 0.48, 0, bundStone);
  putBox(g, 20, body * 0.24, 16, 0, body * 0.76, 0, bundStone);
  const bocRows = Math.max(5, Math.floor(body / 4.4));
  for (let row = 0; row < bocRows; row++) {
    for (let i = -2; i <= 2; i++) {
      putWindow(g, 1.7, 2.3, i * 4.2, 2.4 + row * (body * 0.78 / bocRows), 13.05, { reveal: 0.3 });
    }
  }
  putCorniceRun(g, 30, body - 0.5, 13.4, 1);
  putBox(g, 28, 1.15, 22, 0, body - 0.3, 0, glazeRoof);
  for (const sx of [-1, 1]) {
    putBox(g, 1.15, body * 0.5, 1.15, sx * 15.4, 0, 12.4, bundPlain);
    putBox(g, 0.9, body * 0.28, 0.9, sx * 12.4, body * 0.48, 10.1, bundPlain);
  }
  const upperRows = Math.max(3, Math.floor(body * 0.28 / 4.2));
  for (let row = 0; row < upperRows; row++) {
    for (let i = -1; i <= 1; i++) {
      putWindow(g, 1.5, 2.05, i * 3.6, body * 0.5 + row * 3.8, 10.55, { reveal: 0.26 });
    }
  }
  for (let row = 0; row < Math.min(bocRows, 8); row++) {
    for (let i = -1; i <= 1; i++) {
      putWindow(g, 1.4, 2.0, 16.15, 3.2 + row * (body * 0.42 / Math.min(bocRows, 8)), i * 4.2, { ax: 'x', sign: 1, reveal: 0.24 });
      putWindow(g, 1.4, 2.0, -16.15, 3.2 + row * (body * 0.42 / Math.min(bocRows, 8)), i * 4.2, { ax: 'x', sign: -1, reveal: 0.24 });
    }
  }
  // A low glazed hip roof with deep eaves and a short ridge: Chinese in
  // profile, not a spire.
  const eave = new THREE.BoxGeometry(23.5, 0.7, 19.5);
  eave.translate(0, body + 0.35, 0);
  add(g, eave, glazeRoof);
  const hip = hipRoof(21.5, 17.5, roofH * 0.48, 7.5);
  hip.translate(0, body + 0.7, 0);
  const capMesh = add(g, hip, glazeRoof);
  capMesh.userData.part = 'boc-roof';
  return g;
}

// A stone frontage: podium, shaft, cornice, and the one feature that
// distinguishes the building from the next one along the Bund. What the row
// shares is drawn here too: a rusticated base with arched openings and a
// central door, a belt course over it, pedimented windows on the principal
// floor, a balustrade along the roof, and windows on the side elevations,
// which the street corners and the river promenade both look onto.
function bundFront(g, spec) {
  const floorH = spec.floorH || 4.15;
  const h = spec.floors * floorH;
  const { w, d } = spec;
  const base = h * 0.16;
  putBox(g, w, base, d, 0, 0, 0, bundStone);
  putBox(g, w * 0.96, h * 0.84, d * 0.92, 0, base, 0, spec.body || bundStone);
  putBox(g, w * 1.05, 1.35, d * 1.04, 0, h - 1.15, 0, bundPlain);
  putCorniceRun(g, w * 0.96, h - 1.2, d * 0.5, 1);
  // rustication: deep horizontal joints across the base, and a belt course on top
  const joints = Math.max(2, Math.round(base / 0.9));
  for (let i = 1; i < joints; i++) {
    putBox(g, w * 1.002, 0.07, 0.08, 0, (base * i) / joints, d * 0.5, jointMat);
  }
  putBox(g, w * 1.01, 0.42, d * 1.01, 0, base - 0.05, 0, bundPlain);
  // ground floor: arched openings either side of a taller central door
  const groundBays = Math.max(3, Math.round(w / 5.2) | 1);
  const archW = Math.min(2.8, (w * 0.78) / groundBays);
  for (let b = 0; b < groundBays; b++) {
    const x = -w * 0.4 + (w * 0.8 * (b + 0.5)) / groundBays;
    const door = b === (groundBays - 1) / 2;
    const ah = base * (door ? 0.82 : 0.68);
    putWindow(g, door ? archW * 1.25 : archW, ah, x, door ? 0.15 : base * 0.14, d * 0.5, { reveal: 0.42, arch: true });
  }
  const rows = Math.max(3, (spec.floors || 5) - 1);
  const bays = Math.max(3, Math.round(w / 4.4));
  const y0 = h * 0.2;
  const rowH = (h * 0.62) / rows;
  for (let row = 0; row < rows; row++) {
    for (let b = 0; b < bays; b++) {
      const x = -w * 0.38 + (w * 0.76 * (b + 0.5)) / bays;
      putWindow(g, Math.min(2.3, (w * 0.7) / bays), rowH * 0.62, x, y0 + row * rowH, d * 0.47, {
        reveal: 0.3,
        // the principal floor carries a pediment over every window
        pediment: row === 1,
      });
    }
  }
  // side elevations: the same floors, fewer and narrower bays
  const sideBays = Math.max(2, Math.round((d * 0.8) / 4.6));
  for (const sign of [-1, 1]) {
    for (let row = 0; row < rows; row++) {
      for (let b = 0; b < sideBays; b++) {
        const z = -d * 0.36 + (d * 0.72 * (b + 0.5)) / sideBays;
        putWindow(g, Math.min(1.9, (d * 0.6) / sideBays), rowH * 0.6, sign * w * 0.48, y0 + row * rowH, z, {
          ax: 'x', sign, reveal: 0.26,
        });
      }
    }
  }
  // roof balustrade: posts at the bays, balusters between
  const railY = h + 0.2;
  const railW = w * 1.0;
  putBox(g, railW, 0.22, 0.5, 0, railY, d * 0.49, bundPlain);
  putBox(g, railW, 0.2, 0.56, 0, railY + 1.0, d * 0.49, bundPlain);
  const posts = bays + 1;
  for (let i = 0; i < posts; i++) {
    putBox(g, 0.5, 1.0, 0.5, -railW / 2 + 0.25 + ((railW - 0.5) * i) / (posts - 1), railY + 0.02, d * 0.49, bundPlain);
  }
  const n = Math.max(12, Math.floor(railW / 0.36));
  const baluster = new THREE.CylinderGeometry(0.07, 0.11, 0.78, 6);
  const balusters = new THREE.InstancedMesh(baluster, bundPlain, n);
  balusters.castShadow = true;
  balusters.receiveShadow = true;
  balusters.frustumCulled = false;
  const dummy = new THREE.Object3D();
  for (let i = 0; i < n; i++) {
    dummy.position.set(-railW / 2 + (i + 0.5) * (railW / n), railY + 0.61, d * 0.49);
    dummy.updateMatrix();
    balusters.setMatrixAt(i, dummy.matrix);
  }
  balusters.instanceMatrix.needsUpdate = true;
  balusters.userData.part = 'bund-balustrade';
  g.add(balusters);
  const cols = spec.cols || 0;
  if (cols > 0) {
    const y0c = h * (spec.colFrom || 0.2);
    const colH = h * ((spec.colTo || 0.78) - (spec.colFrom || 0.2));
    const xs = cols === 2
      ? [-2.4, 2.4]
      : Array.from({ length: cols }, (_, i) => -w * 0.36 + (w * 0.72 * i) / Math.max(1, cols - 1));
    for (const x of xs) {
      const r = 0.52;
      add(g, new THREE.CylinderGeometry(r * 0.9, r, colH * 0.86, 12).translate(x, y0c + colH * 0.43, d * 0.52), bundPlain);
      const bell = new THREE.CylinderGeometry(r * 1.45, r * 0.95, r * 1.1, 10);
      bell.translate(x, y0c + colH * 0.86 + r * 0.4, d * 0.52);
      add(g, bell, bundPlain);
      putBox(g, r * 2.5, r * 0.36, r * 2.5, x, y0c + colH * 0.86 + r * 0.95, d * 0.52, bundPlain);
    }
    // the entablature the order carries
    const span = cols === 2 ? 7.2 : w * 0.78;
    putBox(g, span, 0.55, 0.7, 0, y0c + colH * 0.86 + 0.95, d * 0.5, bundPlain);
  }
  if (spec.fins) {
    for (let i = 0; i < spec.fins; i++) {
      const x = -w * 0.4 + (w * 0.8 * i) / (spec.fins - 1);
      putBox(g, 0.42, h * 0.76, 0.7, x, h * 0.14, d * 0.48, bundPlain);
    }
  }
  if (spec.raise) putBox(g, w * 0.38, spec.raise, d * 0.62, 0, h, 0, bundStone);
  if (spec.pavilions) {
    const spots = spec.pavilions === 1 ? [0] : [-w * 0.32, w * 0.32];
    for (const x of spots) {
      if (spec.cupolas) {
        // a baroque turret: square drum, columned lantern stage, stone dome
        const pw = w * 0.13;
        const z = d * 0.3;
        putBox(g, pw, 4.2, pw, x, h, z, bundStone);
        putBox(g, pw * 1.12, 0.45, pw * 1.12, x, h + 4.2, z, bundPlain);
        for (const [cx, cz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
          add(g, new THREE.CylinderGeometry(0.18, 0.2, 2.4, 8).translate(x + cx * pw * 0.38, h + 5.85, z + cz * pw * 0.38), bundPlain);
        }
        add(g, new THREE.CylinderGeometry(pw * 0.32, pw * 0.32, 2.4, 12).translate(x, h + 5.85, z), bundStone);
        putBox(g, pw * 1.0, 0.35, pw * 1.0, x, h + 7.05, z, bundPlain);
        const dome = add(g, new THREE.SphereGeometry(pw * 0.48, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 1.25, 1).translate(x, h + 7.4, z), bundPlain);
        dome.userData.part = 'bund-cupola';
        add(g, new THREE.CylinderGeometry(0.05, 0.14, 1.6, 6).translate(x, h + 7.4 + pw * 0.6 + 0.8, z), bundPlain);
      } else {
        putBox(g, w * 0.14, 5.2, d * 0.26, x, h, 0, bundStone);
        const cap = new THREE.ConeGeometry(w * 0.1, 3.4, 4);
        cap.rotateY(Math.PI / 4);
        cap.translate(x, h + 6.4, 0);
        add(g, cap, bundPlain);
      }
    }
  }
  if (spec.dome) {
    const r = spec.dome;
    add(g, new THREE.CylinderGeometry(r * 0.7, r, 2.8, 16).translate(0, h + 1.4, 0), bundPlain);
    add(g, new THREE.SphereGeometry(r, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, h + 2.8, 0), bundPlain);
  }
  return g;
}

// Shanghai Club, now the Waldorf: a long baroque front and two domed
// turrets at the ends of the roof.
export function club(h) {
  const g = new THREE.Group();
  const s = h / 34;
  return bundFront(g, { w: 36 * s, d: 22 * s, floors: 6, floorH: 4.7 * s, cols: 6, pavilions: 2, cupolas: true });
}

// Union Building, Bund 4: a renaissance granite block with an ionic portal.
export function union(h) {
  const g = new THREE.Group();
  const s = h / 32;
  return bundFront(g, { w: 32 * s, d: 22 * s, floors: 7, floorH: 4.15 * s, cols: 4 });
}

// Nissin Building, Bund 5: horizontal courses and a heavy cornice.
export function nisshin(h) {
  const g = new THREE.Group();
  const s = h / 32;
  return bundFront(g, { w: 30 * s, d: 22 * s, floors: 7, floorH: 4.2 * s });
}

// Chartered Bank, Bund 18: two giant columns in the centre of the front.
export function bund18(h) {
  const g = new THREE.Group();
  const s = h / 30;
  return bundFront(g, { w: 28 * s, d: 22 * s, floors: 6, floorH: 4.4 * s, cols: 2, colFrom: 0.18, colTo: 0.82 });
}

// Peace Hotel south building: a lower renaissance block with roof pavilions.
export function peaceSouth(h) {
  const g = new THREE.Group();
  const s = h / 32;
  return bundFront(g, { w: 30 * s, d: 20 * s, floors: 6, floorH: 4.5 * s, cols: 5, pavilions: 2 });
}

// 1948 Bank of Communications, Bund 14, now the trade-union building.
// C. H. Gonda: a pale art-deco slab, black marble base, dense vertical fins,
// and a raised central section that steps back. The river face is shifted
// onto the east edge of the footprint, just north of the customs house.
export function bocom(h) {
  const g = new THREE.Group();
  const s = h / 38;
  const W = 36;
  const D = 42;
  const front = 26;
  const zc = front - D / 2;
  const baseH = 4.6 * s;
  const shaftH = 25.2 * s;
  const bodyTop = baseH + shaftH;
  const body = putBox(g, W, bodyTop, D, 0, 0, zc, customsWall);
  body.userData.part = 'bocom-body';
  putBox(g, W + 0.3, baseH, D + 0.25, 0, 0, zc, marbleBase);
  putBox(g, W + 1.3, 0.7 * s, D + 1.1, 0, bodyTop - 0.2 * s, zc, bundPlain);

  const fins = 13;
  for (let i = 0; i < fins; i++) {
    const x = -W * 0.46 + (W * 0.92 * i) / (fins - 1);
    const tall = Math.abs(i - (fins - 1) / 2) < 2.2;
    putBox(g, 0.42, shaftH + (tall ? 3.2 * s : 0), 0.95, x, baseH, front - 0.15, bundPlain);
    if (i < fins - 1) {
      const wx = -W * 0.46 + (W * 0.92 * (i + 0.5)) / (fins - 1);
      for (let row = 0; row < 5; row++) {
        const rowH = shaftH / 5;
        putWindow(g, 1.25, rowH * 0.55, wx, baseH + row * rowH + rowH * 0.2, front, { reveal: 0.28 });
      }
    }
  }
  for (const sign of [-1, 1]) {
    for (let i = 0; i < 8; i++) {
      const z = zc - D * 0.36 + i * (D * 0.1);
      putBox(g, 0.7, shaftH * 0.92, 0.38, sign * (W / 2 + 0.15), baseH, z, bundPlain);
    }
  }
  putWindow(g, 5.4, 4.2 * s, 0, 0.35 * s, front, { reveal: 0.4, arch: true });
  putCorniceRun(g, W * 0.94, bodyTop - 0.15 * s, front, s);

  const towerW = 13.5;
  const tower = putBox(g, towerW, 5.4 * s, 14, 0, bodyTop, front - 8, customsWall);
  tower.userData.part = 'bocom-tower';
  putBox(g, towerW + 0.8, 0.45 * s, 14.6, 0, bodyTop + 5.1 * s, front - 8, bundPlain);
  for (let i = -2; i <= 2; i++) {
    putBox(g, 0.36, 5.2 * s, 0.7, i * 2.3, bodyTop, front - 1.3, bundPlain);
  }
  putBox(g, 8.2, 2.4 * s, 9, 0, bodyTop + 5.4 * s, front - 8, customsWall);
  putBox(g, 8.8, 0.4 * s, 9.6, 0, bodyTop + 7.5 * s, front - 8, bundPlain);
  return g;
}

// Taiwan Bank, now the merchants' bank on this block: a temple front of four columns.
export function merchants(h) {
  const g = new THREE.Group();
  const s = h / 28;
  return bundFront(g, { w: 24 * s, d: 20 * s, floors: 6, floorH: 4.2 * s, cols: 4 });
}

// Jardine Matheson, Bund 27: a corinthian centre and a dome on the roof screen.
export function jardine(h) {
  const g = new THREE.Group();
  const s = h / 38;
  return bundFront(g, { w: 34 * s, d: 24 * s, floors: 7, floorH: 4.5 * s, cols: 4, dome: 5.2 * s });
}

// Banque de l'Indochine, Bund 29: a French front with a giant ionic order.
export function indochine(h) {
  const g = new THREE.Group();
  const s = h / 30;
  return bundFront(g, { w: 22 * s, d: 24 * s, floors: 6, floorH: 4.4 * s, cols: 4 });
}

// Bund 1, the former Asia Building: a stone block with a corner dome.
export function asia(h) {
  const g = new THREE.Group();
  const s = h / 32;
  bundFront(g, { w: 36 * s, d: 22 * s, floors: 6, floorH: 4.5 * s, cols: 5 });
  const x = 13 * s;
  add(g, new THREE.CylinderGeometry(3.1 * s, 3.5 * s, 3.6 * s, 12).translate(x, h + 1.8 * s, 5 * s), bundPlain);
  add(g, new THREE.SphereGeometry(3.3 * s, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2).translate(x, h + 3.6 * s, 5 * s), bundPlain);
  return g;
}

// Russo-Chinese Bank, now the foreign-exchange centre: a short block and a cupola.
export function russo(h) {
  const g = new THREE.Group();
  const s = h / 26;
  return bundFront(g, { w: 32 * s, d: 22 * s, floors: 5, floorH: 4.3 * s, cols: 4, dome: 4.2 * s });
}

// Yokohama Specie Bank, the low ICBC block just north of the Bank of China.
export function yokohama(h) {
  const g = new THREE.Group();
  const s = h / 32;
  return bundFront(g, { w: 34 * s, d: 22 * s, floors: 6, floorH: 4.4 * s, cols: 6 });
}
