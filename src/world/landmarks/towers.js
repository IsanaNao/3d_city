import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { cityUniforms } from '../materials.js';
import { add, beaconMat, concrete, dark, extrudeUp, glassMaterial, tag, tube } from './common.js';

// Lujiazui and North Bund towers: Shanghai Tower, SWFC, Jin Mao, White Magnolia.

export const shanghaiCrownMat = new THREE.MeshStandardMaterial({
  color: 0x9eb4c6, metalness: 0.62, roughness: 0.16,
  emissive: new THREE.Color(0x3aa0ff), emissiveIntensity: 0,
});
export const swfcEdgeMat = new THREE.MeshStandardMaterial({
  color: 0xc5ced6, metalness: 0.72, roughness: 0.32,
  emissive: new THREE.Color(0xd8e4ee), emissiveIntensity: 0,
  side: THREE.DoubleSide,
});
swfcEdgeMat.onBeforeCompile = (shader) => {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vEdgeL;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvEdgeL = position;');
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vEdgeL;')
    .replace('#include <color_fragment>', `#include <color_fragment>
      vec2 ep = abs(vEdgeL.y) > max(abs(vEdgeL.x), abs(vEdgeL.z))
        ? vEdgeL.xz : vec2(abs(vEdgeL.x) > abs(vEdgeL.z) ? vEdgeL.z : vEdgeL.x, vEdgeL.y);
      vec2 cell = ep / vec2(1.7, 2.4);
      vec2 f = fract(cell);
      vec2 fw = max(fwidth(cell), vec2(1e-3));
      float seam = 1.0 - smoothstep(0.04, 0.1, min(min(f.x, 1.0 - f.x) / fw.x, min(f.y, 1.0 - f.y) / fw.y));
      float grain = fract(sin(dot(floor(cell), vec2(12.7, 3.1))) * 43758.5);
      vec3 silver = vec3(0.62, 0.66, 0.7) * (0.86 + 0.2 * grain);
      diffuseColor.rgb = mix(silver, silver * 0.45, clamp(seam, 0.0, 1.0));
    `);
};
swfcEdgeMat.customProgramCacheKey = () => 'lm-swfc-edge-2';
const glassBlue = glassMaterial(0x9eb4c6);
const shanghaiGlass = glassBlue.clone();
shanghaiGlass.vertexColors = true;
shanghaiGlass.onBeforeCompile = (shader, renderer) => {
  glassBlue.onBeforeCompile(shader, renderer);
  shader.fragmentShader = shader.fragmentShader.replace(
    'totalEmissiveRadiance += vec3(1.0, 0.84, 0.6) * pane * on * warmth * uNight * 0.42;',
    `float story = floor(vLm.y / 16.6);
      float storyTint = 0.74 + 0.48 * fract(sin(story * 17.2) * 43758.5);
      diffuseColor.rgb *= storyTint;
      // Nine zones stacked about 61 m apart; the refuge and sky-lobby floors
      // between them read as pale rings by day and soft light rings at night.
      float zone = fract(vLm.y / 61.0);
      float zoneBand = smoothstep(0.0, 0.012, zone) * (1.0 - smoothstep(0.045, 0.058, zone));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.66, 0.7, 0.72), zoneBand * 0.75 * (1.0 - uNight));
      totalEmissiveRadiance += vec3(0.78, 0.9, 1.0) * zoneBand * uNight * 0.55;
      // Office light here is cool white.
      totalEmissiveRadiance += vec3(0.86, 0.92, 1.0) * pane * on * warmth * uNight * 0.36 * vColor.rgb * storyTint * (1.0 - zoneBand);`,
  );
};
shanghaiGlass.customProgramCacheKey = () => 'lm-shanghai-glass-5';
shanghaiGlass.side = THREE.DoubleSide;
const glassSilver = glassMaterial(0xb7c3ce);
glassBlue.side = THREE.DoubleSide;
glassSilver.side = THREE.DoubleSide;
const swfcGlass = new THREE.MeshStandardMaterial({
  color: 0x8ea4b8, metalness: 0.78, roughness: 0.16, side: THREE.DoubleSide,
});
swfcGlass.onBeforeCompile = (shader) => {
  shader.uniforms.uNight = cityUniforms.uNight;
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vSwfcL;\nvarying vec3 vSwfcN;\nvarying vec3 vSwfcW;\nvarying vec3 vSwfcNw;')
    .replace('#include <begin_vertex>', `#include <begin_vertex>
      vSwfcL = position;
      vSwfcN = normal;
      vSwfcW = (modelMatrix * vec4(transformed, 1.0)).xyz;
      vSwfcNw = normalize(mat3(modelMatrix) * normal);`);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>
      uniform float uNight;
      varying vec3 vSwfcL;
      varying vec3 vSwfcN;
      varying vec3 vSwfcW;
      varying vec3 vSwfcNw;`)
    .replace('#include <color_fragment>', `#include <color_fragment>
      float along = abs(vSwfcN.z) > abs(vSwfcN.x) ? vSwfcL.x : vSwfcL.z;
      if (abs(vSwfcN.y) > 0.65) along = vSwfcL.x;
      float dist = distance(cameraPosition, vSwfcW);
      float pitchX = mix(3.1, 9.0, smoothstep(280.0, 1200.0, dist));
      float pitchY = mix(4.0, 11.0, smoothstep(280.0, 1200.0, dist));
      vec2 cell = vec2(along / pitchX, vSwfcL.y / pitchY);
      vec2 f = fract(cell);
      float edge = min(min(f.x, 1.0 - f.x), min(f.y, 1.0 - f.y));
      float mullion = 1.0 - smoothstep(0.06, 0.16, edge);
      vec3 pane = vec3(0.22, 0.34, 0.46);
      vec3 bar = vec3(0.78, 0.82, 0.86);
      vec3 V = normalize(cameraPosition - vSwfcW);
      float fres = pow(1.0 - max(dot(normalize(vSwfcNw), V), 0.0), 2.2);
      vec3 sky = mix(vec3(0.55, 0.68, 0.82), vec3(0.9, 0.94, 0.98), fres);
      pane = mix(pane, sky, 0.42 + 0.4 * fres);
      diffuseColor.rgb = mix(pane, bar, mullion * 0.9);
    `)
    .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      float rowE = floor(vSwfcL.y / 4.2);
      float fvE = fract(vSwfcL.y / 4.2);
      float paneE = smoothstep(0.1, 0.2, fvE) * (1.0 - smoothstep(0.78, 0.9, fvE));
      // Window by window, with a few floors fully lit, like the other towers.
      float colE = floor(along / 3.1);
      float roomE = fract(sin(dot(vec2(colE, rowE), vec2(12.99, 78.23))) * 43758.5);
      float onE = max(step(0.62, roomE), step(0.9, fract(sin(rowE * 12.9) * 43758.5)));
      float warmE = 0.75 + 0.5 * fract(roomE * 7.1);
      totalEmissiveRadiance += vec3(1.0, 0.84, 0.6) * paneE * onE * warmE * uNight * 0.42;
      totalEmissiveRadiance += vec3(0.5, 0.6, 0.75) * paneE * uNight * 0.03;
    `);
};
swfcGlass.customProgramCacheKey = () => 'lm-swfc-glass-6';
// White Magnolia Plaza (Sinar Mas Centre, SOM 2017): a square plan with
// rounded corners whose four faces bow outward, banded floor by floor with the
// perforated metal light shelves SOM used for daylighting. Near the top the
// faces lean in and the corners cut back, so the glass rises past the roof as
// an open screen instead of ending in a flat box or a cantilevered disk.
export const magnoliaShelf = new THREE.MeshStandardMaterial({
  color: 0xdfe4e8, metalness: 0.6, roughness: 0.38, emissive: new THREE.Color(0xe8f2ff), emissiveIntensity: 0,
});

function magnoliaRing(segs, half, bow, corner, y) {
  const pts = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const c = Math.cos(a);
    const sn = Math.sin(a);
    // A superellipse gives the rounded square; the corner term trims the
    // diagonals so the crown reads as four petals pulling apart.
    const n = 5;
    const r0 = 1 / Math.pow(Math.abs(c) ** n + Math.abs(sn) ** n, 1 / n);
    const diag = Math.abs(Math.sin(2 * a)) ** 6;
    const face = Math.abs(Math.cos(2 * a)) ** 4;
    const r = half * r0 * (1 - corner * diag) + bow * face;
    pts.push(new THREE.Vector3(c * r, y, sn * r));
  }
  // Same winding as ringPoints, which shellBetween and capRing expect.
  return pts;
}

export function magnolia(h) {
  const g = new THREE.Group();
  const s = h / 319.5;
  const segs = 64;
  const roofY = 300 * s;
  // Plan half-width and bow along the height: slight entasis at mid-height,
  // then the crown leans in over the last 40 m.
  const profile = (y) => {
    const t = y / h;
    const lean = t > 0.86 ? (t - 0.86) / 0.14 : 0;
    return {
      half: (23 + 0.8 * Math.sin(Math.PI * Math.min(t / 0.86, 1))) * s * (1 - 0.2 * lean * lean),
      bow: 1.6 * s * (1 - 0.5 * lean),
      corner: 0.04 + 0.16 * lean * lean,
    };
  };
  const levels = [];
  for (let y = 0; y < h - 0.01; y += 12 * s) levels.push(y);
  for (const y of [roofY, h - 6 * s, h]) if (!levels.includes(y)) levels.push(y);
  levels.sort((x, z) => x - z);
  const rings = levels.map((y) => { const p = profile(y); return magnoliaRing(segs, p.half, p.bow, p.corner, y); });
  const shaft = new THREE.Group();
  for (let i = 0; i + 1 < rings.length && levels[i + 1] <= roofY + 1e-6; i++) shellBetween(shaft, rings[i], rings[i + 1], glassBlue);
  shaft.children.forEach((m) => tag(m, 'shaft'));
  g.add(...shaft.children);
  // The crown screen is the same glass carried past the roof with no lid.
  const crown = new THREE.Group();
  for (let i = 0; i + 1 < rings.length; i++) if (levels[i] >= roofY - 1e-6) shellBetween(crown, rings[i], rings[i + 1], glassSilver);
  crown.children.forEach((m) => tag(m, 'crown'));
  g.add(...crown.children);
  const roofRing = magnoliaRing(segs, profile(roofY).half - 0.3 * s, profile(roofY).bow, profile(roofY).corner, roofY);
  const roof = new THREE.Group();
  capRing(roof, roofRing, concrete);
  tag(roof.children[0], 'roof');
  g.add(roof.children[0]);
  // Light shelves: one merged mesh so seventy bands cost one draw call.
  const shelves = [];
  for (let y = 8 * s; y < roofY - 2 * s; y += 4.4 * s) {
    const p = profile(y);
    const outer = magnoliaRing(segs, p.half + 0.9 * s, p.bow, p.corner, y);
    const inner = magnoliaRing(segs, p.half - 0.1 * s, p.bow, p.corner, y);
    const shape = new THREE.Shape(outer.map((v) => new THREE.Vector2(v.x, -v.z)));
    shape.holes.push(new THREE.Path(inner.map((v) => new THREE.Vector2(v.x, -v.z))));
    const geo = extrudeUp(shape, 0.35 * s);
    geo.translate(0, y, 0);
    shelves.push(geo);
  }
  tag(add(g, mergeGeometries(shelves), magnoliaShelf), 'shelf');
  // Crown top edge: a lit rim, the brightest line on the tower at night.
  const rimTop = magnoliaRing(segs, profile(h).half + 0.4 * s, profile(h).bow, profile(h).corner, h - 0.8 * s);
  const rimShape = new THREE.Shape(rimTop.map((v) => new THREE.Vector2(v.x, -v.z)));
  rimShape.holes.push(new THREE.Path(magnoliaRing(segs, profile(h).half - 0.6 * s, profile(h).bow, profile(h).corner, 0).map((v) => new THREE.Vector2(v.x, -v.z))));
  const rim = extrudeUp(rimShape, 0.8 * s);
  rim.translate(0, h - 0.8 * s, 0);
  tag(add(g, rim, magnoliaShelf), 'rim');
  return g;
}

function ringPoints(segs, radius, twist, y, lobes) {
  const pts = [];
  for (let s = 0; s < segs; s++) {
    const a = (s / segs) * Math.PI * 2;
    const r = radius * (lobes ? 0.74 + 0.26 * Math.cos(3 * a) : 1);
    const ang = a + twist;
    pts.push(new THREE.Vector3(Math.cos(ang) * r, y, Math.sin(ang) * r));
  }
  return pts;
}

function shellBetween(group, a, b, mat, closed = true) {
  const geo = new THREE.BufferGeometry();
  const pos = [];
  const idx = [];
  const n = a.length;
  const quads = closed ? n : n - 1;
  for (let i = 0; i < quads; i++) {
    const i2 = (i + 1) % n;
    const base = pos.length / 3;
    // Rings run counter-clockwise seen from below, so this order faces out.
    for (const p of [a[i], b[i], b[i2], a[i2]]) pos.push(p.x, p.y, p.z);
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  add(group, geo, mat);
}

function capRing(group, ring, mat) {
  const geo = new THREE.BufferGeometry();
  const pos = [0, ring[0].y, 0];
  for (const p of ring) pos.push(p.x, p.y, p.z);
  const idx = [];
  // Faces up: setback decks and roofs are seen from above.
  for (let i = 0; i < ring.length; i++) idx.push(0, ((i + 1) % ring.length) + 1, i + 1);
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  add(group, geo, mat);
}

// The notch is a recess in the same glass, a shade darker: not a black slit.
const slotMat = new THREE.MeshStandardMaterial({ color: 0x55697a, metalness: 0.5, roughness: 0.22 });
slotMat.side = THREE.DoubleSide;
const ribMat = new THREE.MeshStandardMaterial({ color: 0xe7eef3, metalness: 0.48, roughness: 0.3 });
ribMat.side = THREE.DoubleSide;

// Gensler: equilateral triangle with tangential corner arcs, one notched vertex,
// 120° linear twist, wide lower third, about 55% narrower at the crown.
function shanghaiRing(segs, radius, twist, y) {
  const pts = [];
  for (let s = 0; s < segs; s++) {
    const a = (s / segs) * Math.PI * 2;
    let k = 0.76 + 0.24 * Math.cos(3 * a);
    const raw = a > Math.PI ? a - Math.PI * 2 : a;
    // A wide, deep groove on one vertex. Deep enough to break the silhouette,
    // still above the flat faces so the plan ratio stays under 2.1.
    const notch = Math.exp(-((raw / 0.38) ** 2));
    k *= 1 - 0.46 * notch;
    const ang = a + twist;
    pts.push(new THREE.Vector3(Math.cos(ang) * radius * k, y, Math.sin(ang) * radius * k));
  }
  return pts;
}

function quadsMesh(group, quads, mat, colorOf) {
  if (!quads.length) return;
  const geo = new THREE.BufferGeometry();
  const pos = [];
  const col = [];
  const idx = [];
  for (let i = 0; i < quads.length; i += 4) {
    const base = pos.length / 3;
    for (let k = 0; k < 4; k++) {
      const p = quads[i + k];
      pos.push(p.x, p.y, p.z);
      if (colorOf) {
        const c = colorOf(p);
        col.push(c, c, c);
      }
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  if (colorOf) geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  add(group, geo, mat);
}

// Wide dark groove that travels with the 120° twist, so the spiral still
// reads when the tower is only a few pixels wide.
function spiralShade(p, h, yScale) {
  const t = p.y / (h * yScale);
  const twist = Math.min(Math.max(t, 0), 0.9) * (120 * Math.PI / 180);
  let a = Math.atan2(p.z, p.x) - twist;
  a = Math.atan2(Math.sin(a), Math.cos(a));
  const notch = Math.exp(-((Math.abs(a) / 0.62) ** 2));
  return 1 - 0.3 * notch;
}

export function shanghai(h) {
  const g = new THREE.Group();
  const segs = 72;
  const steps = 70;
  const yScale = 0.985;
  let prev = null;
  const glass = [];
  const slot = [];
  const rib = [];
  const kindOf = (i) => {
    const a = ((i + 0.5) / segs) * Math.PI * 2;
    const raw = a > Math.PI ? a - Math.PI * 2 : a;
    if (Math.abs(raw) < 0.46) return slot;
    for (const v of [(2 * Math.PI) / 3, (4 * Math.PI) / 3]) {
      let d = Math.abs(a - v);
      d = Math.min(d, Math.PI * 2 - d);
      if (d < 0.09) return rib;
    }
    return glass;
  };
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    // Taper through the shaft, then a shoulder. The open crown is built
    // afterwards as ribs, not a skinned needle.
    const u = Math.min(t, 0.86) / 0.86;
    const body = 1 - 0.5 * (u ** 1.22);
    let profile = 1;
    if (t > 0.86 && t <= 0.902) {
      const s = (t - 0.86) / 0.042;
      profile = 1 + 0.12 * Math.sin(Math.min(1, s) * Math.PI);
    } else if (t > 0.902) {
      break;
    }
    const y = t * h * yScale;
    const twist = Math.min(t, 0.9) * (120 * Math.PI / 180);
    const radius = 34 * body * profile;
    const ring = shanghaiRing(segs, radius, twist, y);
    if (prev) {
      for (let s = 0; s < segs; s++) {
        const s2 = (s + 1) % segs;
        kindOf(s).push(prev[s], prev[s2], ring[s2], ring[s]);
      }
    }
    if (t > 0.04 && t < 0.88 && i % 2 === 0) {
      const ang = twist;
      const rad = radius * 0.56;
      const fin = new THREE.BoxGeometry(0.9, (h * yScale) / steps * 2.6, 5.2);
      fin.rotateY(-ang);
      fin.translate(Math.cos(ang) * rad, y, Math.sin(ang) * rad);
      add(g, fin, slotMat);
    }
    prev = ring;
  }
  quadsMesh(g, glass, shanghaiGlass, (p) => spiralShade(p, h, yScale));
  quadsMesh(g, slot, slotMat);
  quadsMesh(g, rib, ribMat);
  // The crown is the outer curtain wall carried past the top floor as an open
  // frame: it keeps the shaft's width instead of closing to a point, and its
  // parapet climbs toward the notch, so the top reads as one sloped cut.
  const ribCount = 30;
  const crownT0 = 0.902;
  const crownTwist = 0.9 * (120 * Math.PI / 180);
  const topT = (raw) => 0.952 + 0.048 * ((1 + Math.cos(raw)) / 2) ** 1.6;
  const ribAt = (a, t) => {
    let kk = 0.76 + 0.24 * Math.cos(3 * a);
    const raw = a > Math.PI ? a - Math.PI * 2 : a;
    kk *= 1 - 0.46 * Math.exp(-((raw / 0.38) ** 2));
    const s = (t - crownT0) / (1 - crownT0);
    const radius = 34 * 0.5 * (1.0 - 0.07 * s) * kk;
    const ang = a + crownTwist;
    return new THREE.Vector3(Math.cos(ang) * radius, t * h * yScale, Math.sin(ang) * radius);
  };
  const tops = [];
  for (let k = 0; k < ribCount; k++) {
    const a = (k / ribCount) * Math.PI * 2;
    const raw = a > Math.PI ? a - Math.PI * 2 : a;
    const t1 = topT(raw);
    tops.push(t1);
    tube(g, [ribAt(a, crownT0), ribAt(a, (crownT0 + t1) / 2), ribAt(a, t1)], 0.55, shanghaiCrownMat, 'crown-rib');
  }
  // Hoops run only between ribs that reach them; the parapet follows the slope.
  for (const t of [0.918, 0.934, 0.95, 0.966, 0.982]) {
    for (let k = 0; k < ribCount; k++) {
      const k2 = (k + 1) % ribCount;
      if (tops[k] < t || tops[k2] < t) continue;
      const a = (k / ribCount) * Math.PI * 2;
      const a2 = (k2 / ribCount) * Math.PI * 2;
      tube(g, [ribAt(a, t), ribAt(a2, t)], 0.36, shanghaiCrownMat, 'crown-hoop');
    }
  }
  for (let k = 0; k < ribCount; k++) {
    const k2 = (k + 1) % ribCount;
    const a = (k / ribCount) * Math.PI * 2;
    const a2 = (k2 / ribCount) * Math.PI * 2;
    tube(g, [ribAt(a, tops[k]), ribAt(a2, tops[k2])], 0.5, shanghaiCrownMat, 'crown-parapet');
  }
  const lipT = 0.882;
  const lipTwist = lipT * (120 * Math.PI / 180);
  const lipY = lipT * h * yScale;
  const lipInner = shanghaiRing(segs, 16.2, lipTwist, lipY);
  const lipOuter = shanghaiRing(segs, 18.6, lipTwist, lipY + 0.4);
  const lip = [];
  for (let s = 0; s < segs; s++) {
    const s2 = (s + 1) % segs;
    lip.push(lipInner[s], lipInner[s2], lipOuter[s2], lipOuter[s]);
  }
  quadsMesh(g, lip, ribMat);
  // Floor plates and a core, so the shaft is a building and not an empty skin.
  for (let i = 2; i < steps; i += 4) {
    const t = i / steps;
    if (t > 0.84) break;
    const u = t / 0.86;
    const body = 1 - 0.5 * (u ** 1.22);
    const y = t * h * yScale;
    const deck = new THREE.CylinderGeometry(34 * body * 0.46, 34 * body * 0.46, 0.55, 18);
    deck.translate(0, y, 0);
    tag(add(g, deck, dark), 'interior');
  }
  const coreH = h * 0.8;
  const core = new THREE.CylinderGeometry(5.2, 8.2, coreH, 10);
  core.translate(0, coreH * 0.5, 0);
  tag(add(g, core, dark), 'interior');
  return g;
}

// KPF: a square shaft. Two opposite faces sweep inward from about a third of
// the way up and finish on one long, flat roof edge with sharp corners.
// The aperture is cut through those broad faces. It is an inverted trapezoid:
// a horizontal sill, straight sides, and a wider horizontal head.
function swfcSection(t) {
  const w = 58 * (1 - 0.055 * Math.max(0, t - 0.12));
  const arc0 = 0.3;
  const roofD = 17.2;
  let d = 58;
  if (t > arc0) {
    const u = (t - arc0) / (1 - arc0);
    d = 58 + (roofD - 58) * (u ** 1.08);
  }
  // The crown is a true rectangle. A chamfer here reads as a bottle cap.
  const chamfer = t > 0.76 ? 0 : Math.min(1.35, w * 0.03) * Math.min(1, Math.max(0, (t - 0.2) * 2.4));
  return { w, d, chamfer };
}

function swfcRing(t, y) {
  const { w, d, chamfer } = swfcSection(t);
  const hw = w / 2;
  const hd = d / 2;
  const c = Math.min(chamfer, hw * 0.18, hd * 0.8);
  return [
    [-hw + c, hd], [hw - c, hd], [hw, hd - c], [hw, -hd + c],
    [hw - c, -hd], [-hw + c, -hd], [-hw, -hd + c], [-hw, hd - c],
  ].map(([x, z]) => new THREE.Vector3(x, y, z));
}

export function swfc(h) {
  const g = new THREE.Group();
  const yOf = (t) => t * h * 0.992;
  // Sill and head are horizontal. The glass bridge above them is about a
  // third of the opening, with a thin silver soffit, not a second tower.
  const hole0 = 432 / (h * 0.992);
  const hole1 = 476 / (h * 0.992);
  const openHalf = (t) => {
    const u = Math.min(1, Math.max(0, (t - hole0) / (hole1 - hole0)));
    return 13.5 + (21.5 - 13.5) * u;
  };
  const ts = [0, hole0, hole1, 1];
  for (let i = 1; i < 42; i++) ts.push(i / 42);
  for (let i = 1; i < 10; i++) ts.push(hole0 + (hole1 - hole0) * i / 10);
  ts.sort((a, b) => a - b);
  const samples = [];
  for (const t of ts) {
    if (!samples.length || t - samples[samples.length - 1] > 1e-4) samples.push(t);
  }
  const glass = [];
  const frame = [];
  const push = (list, a, b, c, d) => list.push(a, b, c, d);
  const wall = (list, a0, a1, b0, b1) => push(list, a0, a1, b1, b0);
  for (let i = 0; i < samples.length - 1; i++) {
    const t0 = samples[i];
    const t1 = samples[i + 1];
    const ringA = swfcRing(t0, yOf(t0));
    const ringB = swfcRing(t1, yOf(t1));
    for (const edge of [1, 2, 3, 5, 6, 7]) {
      const e2 = (edge + 1) % 8;
      wall(glass, ringA[edge], ringA[e2], ringB[edge], ringB[e2]);
    }
    const open = t0 >= hole0 - 1e-6 && t1 <= hole1 + 1e-6;
    for (const face of [0, 4]) {
      const a0 = ringA[face];
      const a1 = ringA[(face + 1) % 8];
      const b0 = ringB[face];
      const b1 = ringB[(face + 1) % 8];
      if (!open) {
        wall(glass, a0, a1, b0, b1);
        continue;
      }
      const jamb = (p0, p1, q0, q1, x0, x1, u0, u1) => {
        const at = (p, q, x) => new THREE.Vector3(x, p.y, p.z + (q.z - p.z) * 0);
        wall(frame, at(p0, p1, x0), at(p0, p1, x1), at(q0, q1, u0), at(q0, q1, u1));
      };
      const loA = Math.min(a0.x, a1.x);
      const hiA = Math.max(a0.x, a1.x);
      const loB = Math.min(b0.x, b1.x);
      const hiB = Math.max(b0.x, b1.x);
      const inLoA = Math.max(loA, -openHalf(t0));
      const inHiA = Math.min(hiA, openHalf(t0));
      const inLoB = Math.max(loB, -openHalf(t1));
      const inHiB = Math.min(hiB, openHalf(t1));
      if (inLoA >= inHiA - 0.2) {
        wall(glass, a0, a1, b0, b1);
        continue;
      }
      if (inLoA - loA > 0.15) jamb(a0, a1, b0, b1, loA, inLoA, loB, inLoB);
      if (hiA - inHiA > 0.15) jamb(a0, a1, b0, b1, inHiA, hiA, inHiB, hiB);
    }
  }
  const sillY = yOf(hole0);
  const headY = yOf(hole1);
  const sill = swfcSection(hole0);
  const head = swfcSection(hole1);
  const hz = (sec) => sec.d / 2;
  const rim = (y, half, hd) => {
    const p = (x, z) => new THREE.Vector3(x, y, z);
    push(frame, p(-half, hd), p(half, hd), p(half, -hd), p(-half, -hd));
  };
  rim(sillY, openHalf(hole0), hz(sill));
  rim(headY, openHalf(hole1), hz(head));
  for (let i = 0; i < 10; i++) {
    const t0 = hole0 + (hole1 - hole0) * i / 10;
    const t1 = hole0 + (hole1 - hole0) * (i + 1) / 10;
    const d0 = swfcSection(t0).d / 2;
    const d1 = swfcSection(t1).d / 2;
    const y0 = yOf(t0);
    const y1 = yOf(t1);
    for (const sign of [-1, 1]) {
      const x0 = sign * openHalf(t0);
      const x1 = sign * openHalf(t1);
      const p = (x, y, z) => new THREE.Vector3(x, y, z);
      wall(frame, p(x0, y0, d0), p(x0, y0, -d0), p(x1, y1, d1), p(x1, y1, -d1));
    }
  }
  quadsMesh(g, glass, swfcGlass);
  quadsMesh(g, frame, swfcEdgeMat);
  // A thin slab, flush with the opening, so the sill is one horizontal line.
  const sillBar = new THREE.BoxGeometry(openHalf(hole0) * 2, 2.2, sill.d * 0.96);
  sillBar.translate(0, sillY - 1.1, 0);
  tag(add(g, sillBar, swfcEdgeMat), 'swfc-sill');
  const soffitH = 1.5;
  const soffit = new THREE.BoxGeometry(openHalf(hole1) * 2, soffitH, Math.max(14, head.d * 0.94));
  soffit.translate(0, headY + soffitH / 2, 0);
  tag(add(g, soffit, swfcEdgeMat), 'swfc-lintel');
  const crown = swfcSection(1);
  const roof = new THREE.BoxGeometry(crown.w, 1.5, crown.d);
  roof.translate(0, yOf(1) + 0.75, 0);
  add(g, roof, swfcEdgeMat);
  for (let i = 1; i < 9; i++) {
    const t = i / 9;
    if (t > hole0 - 0.03 && t < hole1 + 0.05) continue;
    const sec = swfcSection(t);
    const slab = new THREE.BoxGeometry(sec.w * 0.9, 0.55, sec.d * 0.9);
    slab.translate(0, yOf(t), 0);
    tag(add(g, slab, dark), 'interior');
  }
  const core = new THREE.BoxGeometry(9, yOf(hole0 * 0.92), 9);
  core.translate(0, yOf(hole0 * 0.46), 0);
  tag(add(g, core, dark), 'interior');
  return g;
}

let jinGrid = null;
function jinmaoMaterial() {
  if (jinGrid) return jinGrid;
  jinGrid = new THREE.MeshStandardMaterial({ color: 0xd7dee6, metalness: 0.62, roughness: 0.28 });
  jinGrid.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = cityUniforms.uNight;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vGrid;\nvarying vec3 vLm;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGrid = uv;\nvLm = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight;\nvarying vec2 vGrid;\nvarying vec3 vLm;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        float fu = fract(vGrid.x * 9.0);
        float fv = fract(vLm.y / 4.2);
        float edge = min(min(fu, 1.0 - fu), min(fv, 1.0 - fv));
        float frame = 1.0 - smoothstep(0.07, 0.16, edge);
        vec3 metal = vec3(0.78, 0.81, 0.84);
        vec3 glass = vec3(0.38, 0.50, 0.60);
        diffuseColor.rgb = mix(glass, metal, frame);
        float tier = floor(vLm.y / 18.0);
        diffuseColor.rgb *= 0.78 + 0.4 * fract(sin(tier * 13.7) * 43758.5);
        // Night exposure would otherwise turn the bare metal white.
        diffuseColor.rgb *= mix(1.0, 0.22, uNight);
        float pane = 1.0 - frame;
        float row = floor(vLm.y / 4.2);
        float col = floor(vGrid.x * 9.0);
        float on = step(0.66, fract(sin(row * 12.1 + col * 7.7) * 43758.5));
        // Cool silver flood on the lattice, warm windows, gold only on the crown.
        // Night: floodlights on each setback ledge wash the tier above it, so
        // every tier is brightest at its foot and fades upward. The metal
        // grid catches most of it; the glass stays darker with a few rooms lit.
        float rise = clamp(vGrid.y, 0.0, 1.0);
        float wash = 0.1 + 0.55 * pow(1.0 - rise, 1.8);
        vec3 flood = vec3(1.0, 0.84, 0.6);
        totalEmissiveRadiance += flood * wash * (0.3 + 0.7 * frame) * uNight;
        totalEmissiveRadiance += vec3(1.0, 0.8, 0.55) * pane * on * uNight * 0.06;
        float crown = smoothstep(348.0, 372.0, vLm.y);
        totalEmissiveRadiance += vec3(1.0, 0.76, 0.32) * crown * uNight * (0.35 + frame * 0.6);
      `);
  };
  jinGrid.customProgramCacheKey = () => 'lm-jin-grid-9';
  return jinGrid;
}

function shellGrid(group, a, b, mat) {
  const geo = new THREE.BufferGeometry();
  const pos = [];
  const uv = [];
  const idx = [];
  const n = a.length;
  for (let i = 0; i < n; i++) {
    const i2 = (i + 1) % n;
    const base = pos.length / 3;
    for (const p of [a[i], b[i], b[i2], a[i2]]) pos.push(p.x, p.y, p.z);
    uv.push(0, 0, 0, 1, 1, 1, 1, 0);
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  add(group, geo, mat);
}

// The spire's plant floors are the brightest part of the tower at night.
export const jinSpireMat = new THREE.MeshStandardMaterial({
  color: 0xdfe2e6, metalness: 0.45, roughness: 0.3,
  emissive: new THREE.Color(0xfff0d0), emissiveIntensity: 0,
});

let jinSteel = null;
function jinmaoSteel() {
  if (jinSteel) return jinSteel;
  jinSteel = new THREE.MeshStandardMaterial({ color: 0xd9dcdf, metalness: 0.45, roughness: 0.34 });
  jinSteel.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = cityUniforms.uNight;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        diffuseColor.rgb *= mix(1.0, 0.3, uNight);
        // The ledges carry the floodlights: a warm line at every setback.
        totalEmissiveRadiance += vec3(1.0, 0.86, 0.62) * uNight * 0.38;
      `);
  };
  jinSteel.customProgramCacheKey = () => 'lm-jin-steel-4';
  return jinSteel;
}

export function jinmao(h) {
  const g = new THREE.Group();
  const s = h / 420.5;
  // SOM: 88 floors in 16 segments. Each office segment drops by 1/8 of the
  // 16-story base (2 floors) until the 8-story hotel; the crown then steps
  // down to level 88. Roof 385.5 m, spire 35 m, on the 420.5 m tower.
  const floor = (385.5 * s) / 88;
  const segments = [16, 14, 12, 10, 8, 6, 4, 5, 4, 3, 2, 2, 1, 1];
  let y = 0;
  let radius = 32 * s;
  const grid = jinmaoMaterial();
  const twist = Math.PI / 8;
  segments.forEach((stories, i) => {
    const tierH = stories * floor;
    const next = radius * (i < 7 ? 0.88 : 0.78);
    const lower = ringPoints(8, radius, twist, y, false);
    const neck = ringPoints(8, radius, twist, y + tierH * 0.84, false);
    const lip = ringPoints(8, radius * 1.045, twist, y + tierH * 0.92, false);
    const shelf = ringPoints(8, next, twist, y + tierH, false);
    shellGrid(g, lower, neck, grid);
    shellBetween(g, neck, lip, jinmaoSteel());
    shellBetween(g, lip, shelf, jinmaoSteel());
    for (let k = 0; k < lower.length; k++) {
      const p = lower[k];
      const len = Math.hypot(p.x, p.z) || 1;
      const ox = p.x / len;
      const oz = p.z / len;
      const fin = new THREE.BoxGeometry(0.55 * s, tierH * 0.96, 1.35 * s);
      fin.rotateY(Math.atan2(ox, oz));
      fin.translate(p.x + ox * 0.7 * s, y + tierH * 0.48, p.z + oz * 0.7 * s);
      add(g, fin, jinmaoSteel());
    }
    if (i === 0) capRing(g, lower, dark);
    const deck = shelf.map((p) => new THREE.Vector3(p.x * 0.9, p.y - 0.2, p.z * 0.9));
    capRing(g, deck, dark);
    y += tierH;
    radius = next;
  });
  const core = new THREE.CylinderGeometry(3.2 * s, 7.5 * s, Math.max(y, 1), 8);
  core.translate(0, y * 0.5, 0);
  add(g, core, dark);
  const spireH = Math.max(8 * s, h - y);
  const spire = new THREE.CylinderGeometry(0.28 * s, Math.max(radius * 0.92, 0.7), spireH, 8);
  spire.rotateY(-twist);
  spire.translate(0, y + spireH / 2, 0);
  tag(add(g, spire, jinSpireMat), 'spire');
  add(g, new THREE.SphereGeometry(0.55 * s, 8, 6).translate(0, h, 0), beaconMat);
  return g;
}
