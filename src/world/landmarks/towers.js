import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { cityUniforms, mirrorAlpha } from '../materials.js';
import { add, beaconMat, concrete, dark, extrudeUp, glassMaterial, tag } from './common.js';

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
const shanghaiGlass = new THREE.MeshStandardMaterial({
  color: 0x7794ad, metalness: 0.53, roughness: 0.21, side: THREE.DoubleSide,
});
shanghaiGlass.onBeforeCompile = (shader) => {
  shader.uniforms.uNight = cityUniforms.uNight;
  shader.uniforms.uShowCycle = cityUniforms.uShowCycle;
  shader.uniforms.uCrown = { value: shanghaiCrownMat.emissive };
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec2 vSkin;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSkin = uv;');
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>
      varying vec2 vSkin;
      uniform float uNight;
      uniform float uShowCycle;
      uniform vec3 uCrown;`)
    .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      // vSkin travels with the curtain wall, including the split in the crown.
      float u = vSkin.x;
      float y = vSkin.y;
      float seam = min(u, 1.0 - u);
      float recess = 1.0 - smoothstep(0.012, 0.026, seam);
      float reveal = 1.0 - smoothstep(0.002, 0.008, abs(seam - 0.027));
      vec2 cell = vec2(u * 144.0, y / 4.35);
      vec2 fw = max(fwidth(cell), vec2(0.001));
      vec2 edge = abs(fract(cell + 0.5) - 0.5);
      vec2 frame = (1.0 - smoothstep(vec2(0.025, 0.056), vec2(0.05, 0.09) + fw * 0.4, edge))
                 * (1.0 - smoothstep(vec2(0.3), vec2(0.95), fw));
      float zone = abs(fract((y - 10.0) / 64.0 + 0.5) - 0.5) * 64.0;
      float lobby = 1.0 - smoothstep(2.6, 3.8, zone);
      float crown = smoothstep(553.0, 567.0, y);
      float steel = max(frame.x * 0.58, reveal);
      float shoulder = pow(0.5 + 0.5 * cos(18.84956 * u), 6.0);
      vec3 pane = mix(vec3(0.095, 0.195, 0.30), vec3(0.35, 0.50, 0.60), u);
      pane *= (1.0 + 0.68 * shoulder) * (1.0 - frame.y * 0.55) * (1.0 - lobby * 0.48);
      diffuseColor.rgb = mix(pane, vec3(0.72, 0.82, 0.89), steel * 0.72);
      diffuseColor.rgb *= 1.0 - 0.78 * recess;
      float room = fract(sin(dot(floor(cell * vec2(0.5, 1.0)), vec2(12.99, 78.23))) * 43758.5);
      float lit = mix(step(0.63, room), 0.37, smoothstep(0.45, 1.3, fw.y));
      vec3 offices = vec3(0.84, 0.93, 1.0) * lit * (1.0 - frame.y) * 0.14;
      if (uNight > 0.0) {
        // The UVs turn with the real surface. Three ribbons wind past the
        // visible seam; the brighter leading edge travels up into the crown.
        float beat = uShowCycle * 6.2831853;
        float climb = y * 0.018 - 3.0 * beat;
        float wave = 0.5 + 0.5 * cos(18.84956 * u + 0.85 * sin(climb) - beat);
        float ribbon = wave * wave;
        ribbon *= ribbon;
        float crest = 0.5 + 0.5 * cos(climb + 6.2831853 * u);
        float arc = 0.5 + 0.5 * cos(12.56637 * u + (y - 560.0) * 0.089 - beat * 2.0);
        vec3 lights = mix(offices, uCrown * (0.13 + 0.62 * arc), crown);
        vec3 silk = mix(vec3(0.012, 0.085, 0.38), vec3(0.06, 0.64, 0.96), crest * crest);
        lights += silk * ribbon * (0.34 + 0.45 * crest) * (1.0 - 0.58 * crown);
        lights += vec3(0.56, 0.81, 1.0) * (0.15 * lobby + (0.15 + 0.42 * crest) * reveal);
        totalEmissiveRadiance += lights * uNight * (1.0 - recess);
      }
    `)
    .replace('#include <opaque_fragment>', mirrorAlpha('(1.0 - steel) * (1.0 - recess) * 0.95'));
};
shanghaiGlass.customProgramCacheKey = () => 'lm-shanghai-skin-3';
const glassSilver = glassMaterial(0xb7c3ce);
glassBlue.side = THREE.DoubleSide;
glassSilver.side = THREE.DoubleSide;
export const swfcGlass = new THREE.MeshStandardMaterial({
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
      // The four original planes are diagonal. The two cuts face +/-Z.
      float cut = step(0.9, abs(vSwfcN.z));
      float along = mix(vSwfcL.x * 1.414214, vSwfcL.x, cut);
      vec2 cell = vec2(along / 1.65, vSwfcL.y / 4.2);
      vec2 fw = max(fwidth(cell), vec2(0.001));
      vec2 edge = abs(fract(cell + 0.5) - 0.5);
      vec2 grid = (1.0 - smoothstep(vec2(0.018), vec2(0.04, 0.065) + fw * 0.36, edge))
                * (1.0 - smoothstep(vec2(0.32), vec2(0.95), fw));
      vec3 V = normalize(cameraPosition - vSwfcW);
      float fres = pow(max(0.0, 1.0 - abs(dot(normalize(vSwfcNw), V))), 2.2);
      vec3 pane = mix(vec3(0.082, 0.155, 0.245), vec3(0.17, 0.35, 0.52), cut);
      float belt = 1.0 - smoothstep(0.032, 0.046, abs(fract(vSwfcL.y / 50.4) - 0.5));
      pane *= 1.0 - 0.34 * belt;
      diffuseColor.rgb = mix(pane + 0.18 * fres, vec3(0.65, 0.77, 0.88), max(grid.x, grid.y) * 0.48);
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
      totalEmissiveRadiance += vec3(0.70, 0.86, 1.0) * mix(paneE * onE * warmE, 0.32, smoothstep(0.5, 1.25, fw.y)) * uNight * 0.26;
      // Reflected blue uplight follows the horizontal fins on the cut faces.
      float fins = mix(1.0 - smoothstep(0.046, 0.095 + 0.3 * fw.y, edge.y),
                       0.18, smoothstep(0.3, 0.95, fw.y));
      float wash = exp(-0.006 * along * along);
      float bridge = 1.0 - smoothstep(2.2, 3.6, abs(vSwfcL.y - 478.0));
      vec3 accent = vec3(0.055, 0.27, 0.64) * (0.38 + 0.62 * wash) * (0.12 + fins);
      totalEmissiveRadiance += uNight * cut * (accent + vec3(0.45, 0.65, 0.86) * bridge);
    `)
    .replace('#include <opaque_fragment>', mirrorAlpha('1.0 - max(grid.x, grid.y)'));
};
swfcGlass.customProgramCacheKey = () => 'lm-swfc-glass-8';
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
  // Winding for shellBetween and capRing.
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

function quadsMesh(group, quads, mat) {
  if (!quads.length) return;
  const geo = new THREE.BufferGeometry();
  const pos = [];
  const idx = [];
  for (let i = 0; i < quads.length; i += 4) {
    const base = pos.length / 3;
    for (let k = 0; k < 4; k++) {
      const p = quads[i + k];
      pos.push(p.x, p.y, p.z);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  add(group, geo, mat);
}

// The Bund footprint spans about 103 x 96 m, with a split on the SW corner.
// A rounded triangle (first two harmonics) stays convex between its corners.
// The narrow fold and the descending roof edge share the same angular seam.
export function shanghai(h) {
  const g = new THREE.Group();
  const segs = 96;
  const rows = 72;
  const pos = [];
  const uv = [];
  const idx = [];
  const scale = h / 632;
  const roof = [];
  const rim = [];
  for (let j = 0; j <= rows; j++) {
    const ring = [];
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const a = u * Math.PI * 2;
      const edge = Math.min(u, 1 - u);
      const fold = Math.exp(-((edge / 0.014) ** 2));
      const top = i < 2 ? 598 + i * 17 : 632 - 34 * (i - 2) / (segs - 2);
      const y = j <= 66 ? j * 8.75 : 577.5 + (top - 577.5) * (j - 66) / 6;
      const t = y / 632;
      const twist = -1.61 + (2 * Math.PI / 3) * t;
      const radius = scale * 48.5 * (1 - 0.49 * t ** 1.18) * (1 - 0.32 * fold);
      const p = new THREE.Vector3(
        radius * (Math.cos(a + twist) + 0.15 * Math.cos(twist - 2 * a)),
        y * scale,
        radius * (Math.sin(a + twist) + 0.15 * Math.sin(twist - 2 * a)),
      );
      ring.push(p);
      pos.push(p.x, p.y, p.z);
      uv.push(u, y);
      if (i && j) {
        const k = j * (segs + 1) + i;
        idx.push(k - segs - 2, k - 1, k, k - segs - 2, k, k - segs - 1);
      }
    }
    if (j === 66) roof.push(...ring.slice(0, -1));
    if (j === rows) rim.push(...ring);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  tag(add(g, geo, shanghaiGlass), 'curtain');
  // Open crown above the last occupied floor.
  capRing(g, roof, dark);
  const lip = rim.map((p) => new THREE.Vector3(p.x * 0.96, p.y, p.z * 0.96));
  shellBetween(g, rim, lip, shanghaiCrownMat, false);
  return g;
}

// KPF's two sweeping cuts clip opposite corners of a square, perpendicular
// to the viewing axis through the portal. The other diagonal stays full width.
// Heights and opening widths are estimates from the published elevations.
export function swfc(h) {
  const g = new THREE.Group();
  const scale = h / 492;
  const glass = [];
  const frame = [];
  const sill = 439;
  const head = 475;
  const roof = 490.5;
  const depth = (y) => 41.8 - 35.2 * (y / roof) ** 2.15;
  const span = (y) => 42.4 - depth(y);
  const opening = (y) => 23.5 + 6 * (y - sill) / (head - sill);
  const point = (x, y, z) => new THREE.Vector3(x, y, z).multiplyScalar(scale);
  const levels = [0, sill, head, roof];
  for (let i = 1; i < 48; i++) levels.push(i * roof / 48);
  levels.sort((a, b) => a - b);
  for (let i = 1; i < levels.length; i++) {
    const a = levels[i - 1];
    const b = levels[i];
    const open = a >= sill && b <= head;
    for (const side of [-1, 1]) {
      const face = (x, y) => point(x, y, side * depth(y));
      const wall = (list, left, right) => {
        const quad = [face(left(a), a), face(right(a), a), face(right(b), b), face(left(b), b)];
        list.push(...(side > 0 ? quad : quad.reverse()));
      };
      if (open) {
        wall(glass, (y) => -span(y), (y) => -opening(y));
        wall(glass, opening, span);
        const inside = (y, sign) => point(side * opening(y), y, sign * depth(y));
        frame.push(inside(a, -1), inside(a, 1), inside(b, 1), inside(b, -1));
      } else {
        wall(glass, (y) => -span(y), span);
      }
      // Continuous silver strips down the two curved arrises of each face.
      for (const sign of [-1, 1]) {
        const corner = (y) => point(sign * 42.4, y, 0);
        const edge = (y) => face(sign * span(y), y);
        const quad = [edge(a), corner(a), corner(b), edge(b)];
        glass.push(...(side === sign ? quad : quad.reverse()));
        const trim = (y, inset) => point(sign * (span(y) - inset), y, side * (depth(y) + 0.06));
        frame.push(trim(a, 0), trim(a, 0.46), trim(b, 0.46), trim(b, 0));
      }
    }
  }
  for (const y of [sill, head]) {
    const x = opening(y);
    const z = depth(y);
    frame.push(point(-x, y, z), point(x, y, z), point(x, y, -z), point(-x, y, -z));
    const dy = y === sill ? -0.75 : 0.75;
    for (const side of [-1, 1]) {
      const edgeZ = side * (z + 0.16);
      frame.push(point(-x, y, edgeZ), point(x, y, edgeZ),
        point(x, y + dy, edgeZ), point(-x, y + dy, edgeZ));
    }
  }
  quadsMesh(g, glass, swfcGlass);
  quadsMesh(g, frame, swfcEdgeMat);
  const x = span(roof);
  const z = depth(roof);
  const outline = [[-42.4, 0], [-x, z], [x, z], [42.4, 0], [x, -z], [-x, -z]];
  const shape = new THREE.Shape(outline.map(([px, pz]) => new THREE.Vector2(px * scale, -pz * scale)));
  const lid = extrudeUp(shape, 1.5 * scale).translate(0, roof * scale, 0);
  tag(add(g, lid, swfcEdgeMat), 'roof');
  return g;
}

let jinGrid = null;
export function jinmaoMaterial() {
  if (jinGrid) return jinGrid;
  jinGrid = new THREE.MeshStandardMaterial({ color: 0xd7dee6, metalness: 0.62, roughness: 0.28 });
  jinGrid.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = cityUniforms.uNight;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vGrid;\nvarying vec3 vLm;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGrid = uv;\nvLm = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight;\nvarying vec2 vGrid;\nvarying vec3 vLm;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        float fu = fract(vGrid.x);
        float fv = fract(vLm.y / 4.2);
        float edge = min(min(fu, 1.0 - fu), min(fv, 1.0 - fv));
        float frame = mix(1.0 - smoothstep(0.04, 0.10, edge), 0.24,
                          smoothstep(0.32, 0.92, fwidth(vGrid.x)));
        vec3 metal = vec3(0.78, 0.81, 0.84);
        vec3 glass = vec3(0.105, 0.16, 0.225);
        diffuseColor.rgb = mix(glass, metal, frame);
        float tier = floor(vLm.y / 18.0);
        diffuseColor.rgb *= 0.78 + 0.4 * fract(sin(tier * 13.7) * 43758.5);
        // Night exposure would otherwise turn the bare metal white.
        diffuseColor.rgb *= mix(1.0, 0.22, uNight);
        float pane = 1.0 - frame;
        float row = floor(vLm.y / 4.2);
        float col = floor(vGrid.x);
        float on = step(0.66, fract(sin(row * 12.1 + col * 7.7) * 43758.5));
        // Cool silver flood on the lattice, warm windows, gold only on the crown.
        // Night: floodlights on each setback ledge wash the tier above it, so
        // every tier is brightest at its foot and fades upward. The metal
        // grid catches most of it; the glass stays darker with a few rooms lit.
        float rise = clamp(vGrid.y, 0.0, 1.0);
        float wash = 0.07 + 0.46 * pow(1.0 - rise, 1.8);
        vec3 flood = vec3(1.0, 0.84, 0.6);
        totalEmissiveRadiance += flood * wash * (0.3 + 0.7 * frame) * uNight;
        totalEmissiveRadiance += vec3(1.0, 0.8, 0.55) * pane * on * uNight * 0.06;
        float crown = smoothstep(348.0, 372.0, vLm.y);
        totalEmissiveRadiance += vec3(1.0, 0.76, 0.32) * crown * uNight * (0.35 + frame * 0.6);
      `);
  };
  jinGrid.customProgramCacheKey = () => 'lm-jin-grid-10';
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
    const bays = Math.max(1, Math.round(a[i].distanceTo(a[i2]) / 1.65));
    uv.push(0, 0, 0, 1, bays, 1, bays, 0);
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

// SOM's tower has four projecting bays. Preserve the 20-corner cross seen
// in the footprint, with small bevels on the exposed tips of the wings.
function jinRing(width, reach, y) {
  const ring = [];
  const half = width * 0.34;
  const bevel = half * 0.18;
  for (let side = 0; side < 4; side++) {
    for (const [x, z] of [[reach, -half + bevel], [reach, half - bevel],
      [reach - bevel, half], [width, half], [width, width],
      [half, width], [half, reach - bevel]]) {
      ring.push(new THREE.Vector3(x, y, z).applyAxisAngle(UP, -side * Math.PI / 2));
    }
  }
  return ring;
}
const UP = new THREE.Vector3(0, 1, 0);

export function jinmao(h) {
  const g = new THREE.Group();
  const s = h / 420.5;
  // Approximate setback heights, core half-width and projection in metres.
  // The wings retreat first; the last plant floors form a stepped lantern.
  const tiers = [
    [0, 27, 46], [69, 26.4, 42], [128, 25.8, 38], [179, 25.2, 35],
    [222, 24.4, 32], [257, 23.6, 30], [283, 22.8, 28.5], [301, 21.5, 27],
    [320, 20.6, 25.5], [336, 19.6, 24], [348, 18, 22], [358, 16, 20],
    [366, 13, 16.5], [373, 10, 13], [379, 7.5, 10], [385.5, 5, 6.5],
  ];
  const grid = jinmaoMaterial();
  const steel = jinmaoSteel();
  for (let i = 1; i < tiers.length; i++) {
    const [base, width, reach] = tiers[i - 1];
    const [top, nextWidth, nextReach] = tiers[i];
    const ledge = Math.min(1.7, (top - base) * 0.16);
    const start = jinRing(width * s, reach * s, base * s);
    const neck = jinRing(width * s, reach * s, (top - ledge) * s);
    const lip = jinRing((width + 0.55) * s, (reach + 0.55) * s, (top - 0.45) * s);
    const shelf = jinRing(nextWidth * s, nextReach * s, top * s);
    shellGrid(g, start, neck, grid);
    shellBetween(g, neck, lip, steel);
    shellBetween(g, lip, shelf, steel);
    // Eight vertical silver piers bracket the blue glass bays.
    for (let k = 0; k < start.length; k += 7) {
      for (const p of [start[k], start[k + 1]]) {
        const fin = new THREE.BoxGeometry(1.05 * s, (top - base) * s, 1.05 * s);
        fin.translate(p.x, (base + top) * s / 2, p.z);
        add(g, fin, steel);
      }
    }
    if (i === tiers.length - 1) capRing(g, shelf, jinSpireMat);
  }
  // The central aerial rises above a cluster of short satellite pinnacles.
  for (let k = 0; k < 4; k++) {
    const a = k * Math.PI / 2;
    const finial = new THREE.CylinderGeometry(0.18 * s, 1.18 * s, 18 * s, 8);
    finial.translate(8.5 * s * Math.cos(a), 387 * s, 8.5 * s * Math.sin(a));
    tag(add(g, finial, jinSpireMat), 'pinnacle');
  }
  const spire = new THREE.CylinderGeometry(0.23 * s, 1.65 * s, 35 * s, 8);
  spire.translate(0, 403 * s, 0);
  tag(add(g, spire, jinSpireMat), 'spire');
  add(g, new THREE.SphereGeometry(0.5 * s, 8, 6).translate(0, h - 0.5 * s, 0), beaconMat);
  return g;
}
