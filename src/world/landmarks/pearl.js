import * as THREE from 'three';
import { cityUniforms } from '../materials.js';
import { add, along, beaconMat, dark, tag, tube } from './common.js';

// Oriental Pearl: three splayed columns, two pink spheres, a spire, and its night show.

// Rose-silver glass. The shell is closed; mullions and the night cells are paint.
// Sky reflection is added here because the shared env-map term is disabled.
export const pearlMat = new THREE.MeshStandardMaterial({
  color: 0xb07a82, metalness: 0.46, roughness: 0.22,
  emissive: new THREE.Color(0x000000), emissiveIntensity: 0,
  transparent: false, opacity: 1, depthWrite: true, side: THREE.FrontSide,
});
const PEARL_SHOW = /* glsl */`
uniform float uNight;
uniform float uShowScheme;
uniform float uShowNext;
uniform float uShowFade;
uniform float uShowPhase;
uniform float uShowCycle;
varying float vTowerY;
// A single moving band crosses the legs, columns and balls without
// restarting at each mesh. Y is local to the tower, independent of terrain.
float pearlPulse() {
  float wave = 0.5 + 0.5 * cos(6.2831853 * (vTowerY / 166.0 - 3.0 * uShowCycle));
  return wave * wave * wave;
}
vec3 pearlHue(float h) {
  return clamp(abs(fract(h + vec3(0.0, 0.6666667, 0.3333333)) * 6.0 - 3.0) - 1.0, 0.0, 1.0);
}
// Set by the sphere shader before showColor: which ball (0 lower, 1 upper,
// 0.5 anything else) and the true azimuth 0..1. The patterned schemes need
// both; the plain colours ignore them, so member shaders can leave defaults.
float gPearlOrb = 0.5;
float gPearlLon = 0.0;
vec3 schemeColor(float id, float lat, float lon) {
  float i = mod(id, 11.0);
  if (i < 0.5) return vec3(1.0, 0.05, 0.10);
  if (i < 1.5) return vec3(1.0, 0.06, 0.52);
  if (i < 2.5) return vec3(0.15, 0.45, 1.0);
  if (i < 3.5) return vec3(0.55, 0.16, 1.0);
  if (i < 4.5) return vec3(1.0, 0.72, 0.22);
  if (i < 5.5) return vec3(0.15, 0.95, 0.35);
  if (i < 6.5) return pearlHue(fract(lat * 1.7 + lon + uShowPhase + uShowCycle));
  // Latitude runs from 0 at the top to 1 at the bottom.
  if (i < 7.5) {
    // One broad gradient across both balls, drifting round the tower.
    float t = 0.5 + 0.5 * sin(lat * 2.4 + gPearlLon * 6.2831853 + (uShowPhase * 3.0 + uShowCycle) * 6.2831853);
    return mix(vec3(0.55, 0.12, 1.0), vec3(0.1, 0.85, 1.0), t);
  }
  if (i < 8.5) {
    // A soft colour wave rising from the bottom of each ball.
    float w = fract(lat * 1.2 + uShowPhase * 8.0 + 3.0 * uShowCycle);
    float t = smoothstep(0.0, 0.35, w) * (1.0 - smoothstep(0.55, 0.95, w));
    return mix(vec3(0.15, 0.4, 1.0), vec3(1.0, 0.08, 0.5), t);
  }
  if (i < 9.5) {
    // Six meridian stripes turning slowly about the axis.
    float st = 0.5 + 0.5 * sin(((gPearlLon + uShowPhase * 4.0) * 6.0 + 3.0 * uShowCycle) * 6.2831853);
    // Red against saturated gold: a pale stripe is normalised down to grey.
    return mix(vec3(1.0, 0.04, 0.1), vec3(1.0, 0.62, 0.08), smoothstep(0.25, 0.75, st));
  }
  // Upper and lower balls trade blue and pink back and forth.
  // Cosine so the slot opens on full contrast, not the shared midpoint.
  float k = 0.5 + 0.5 * cos((uShowPhase * 10.0 + 2.0 * uShowCycle) * 6.2831853);
  float side = gPearlOrb < 0.25 ? k : gPearlOrb > 0.75 ? 1.0 - k : 0.5;
  return mix(vec3(1.0, 0.05, 0.5), vec3(0.2, 0.5, 1.0), side);
}
vec3 showColor(float lat, float lon) {
  return mix(schemeColor(uShowScheme, lat, lon), schemeColor(uShowNext, lat, lon), uShowFade);
}
vec3 showNorm(vec3 show, float luma) {
  float y = max(dot(show, vec3(0.2126, 0.7152, 0.0722)), 0.2);
  return show * (luma / y);
}
`;

function bindPearlShow(shader) {
  shader.uniforms.uNight = cityUniforms.uNight;
  shader.uniforms.uShowScheme = cityUniforms.uShowScheme;
  shader.uniforms.uShowNext = cityUniforms.uShowNext;
  shader.uniforms.uShowFade = cityUniforms.uShowFade;
  shader.uniforms.uShowPhase = cityUniforms.uShowPhase;
  shader.uniforms.uShowCycle = cityUniforms.uShowCycle;
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying float vTowerY;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTowerY = position.y;');
}

pearlMat.onBeforeCompile = (shader) => {
  bindPearlShow(shader);
  shader.uniforms.uSky = cityUniforms.uSky;
  shader.uniforms.uHorizon = cityUniforms.uHorizon;
  shader.uniforms.uSkyGain = cityUniforms.uSkyGain;
  shader.uniforms.uSunDir = cityUniforms.uSunDir;
  shader.uniforms.uSunGlint = cityUniforms.uSunGlint;
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nattribute float aLat;\nattribute vec2 aGrid;\nvarying vec2 vPane;\nvarying float vLat;\nvarying vec2 vGrid;\nvarying vec3 vPearlN;\nvarying vec3 vPearlW;')
    .replace('#include <begin_vertex>', `#include <begin_vertex>
      vPane = uv;
      vLat = aLat;
      vGrid = aGrid;
      vPearlN = normalize(mat3(modelMatrix) * objectNormal);
      vPearlW = (modelMatrix * vec4(transformed, 1.0)).xyz;`);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>
      ${PEARL_SHOW}
      uniform float uSkyGain;
      uniform vec3 uSky;
      uniform vec3 uHorizon;
      uniform vec3 uSunDir;
      uniform vec3 uSunGlint;
      varying vec2 vPane;
      varying float vLat;
      varying vec2 vGrid;
      varying vec3 vPearlN;
      varying vec3 vPearlW;`)
    .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      vec2 panels = max(vGrid, vec2(1.0));
      vec2 cell = vPane * panels;
      vec2 fw = max(fwidth(cell), vec2(0.001));
      vec2 pane = fract(cell);
      float edge = min(min(pane.x, 1.0 - pane.x), min(pane.y, 1.0 - pane.y));
      float aa = max(fw.x, fw.y);
      // A mullion is at least a pixel wide and fades out once the panels get
      // small on screen; a hairline aliased into a maze of broken dashes.
      float line = 1.0 - smoothstep(0.012, 0.012 + max(aa * 1.1, 0.012), edge);
      float glass = 1.0 - line * (1.0 - smoothstep(0.035, 0.12, aa));
      float panelId = dot(floor(cell), vec2(1.0, 17.0));
      float hash = fract(sin(panelId * 12.9898) * 43758.5453);
      float vary = 0.95 + 0.06 * hash;
      float bottom = smoothstep(0.28, 0.92, vLat);
      vec3 rose = vec3(0.57, 0.105, 0.22) * vary * mix(1.04, 0.8, bottom);
      // Mullions are a lighter rose-silver, not white: from a distance the
      // shell reads as one smooth colour, as it does in photographs.
      vec3 mullion = mix(vec3(0.82, 0.34, 0.38), vec3(0.78, 0.76, 0.78), 0.45);
      // Only the two main balls are painted 44 and 36 rows high, so the paint
      // grid tells them apart without another vertex attribute.
      gPearlOrb = vGrid.y > 40.0 ? 0.0 : vGrid.y > 30.0 ? 1.0 : 0.5;
      gPearlLon = vPane.x;
      vec3 show = showColor(vLat, vPane.x);
      vec3 showN = showNorm(show, 0.42);
      // The shell is an even field of LED points, brightest round the middle.
      // Up close each panel shows its point; far away they average to a glow.
      float dotMask = 1.0 - smoothstep(0.16, 0.3, length(pane - 0.5));
      float dotFar = smoothstep(0.12, 0.4, aa);
      float led = mix(0.22 + 1.4 * dotMask, 0.56, dotFar);
      float girth = 0.72 + 0.32 * sin(clamp(vLat, 0.0, 1.0) * 3.14159);
      float belt = max(
        1.0 - smoothstep(0.016, 0.032, abs(vLat - 0.50)),
        max(
          1.0 - smoothstep(0.009, 0.02, abs(vLat - 0.34)),
          1.0 - smoothstep(0.009, 0.02, abs(vLat - 0.66))
        )
      );
      float steps = abs(fract(vLat * 16.0 + 0.5) - 0.5);
      float rows = mix(1.0 - smoothstep(0.06, 0.20, steps), 0.26,
                       smoothstep(0.18, 0.72, fwidth(vLat) * 16.0));
      float pulse = pearlPulse();
      float ripple = 0.5 + 0.5 * cos(6.2831853 * (2.0 * vPane.x + vLat - uShowCycle * 2.0));
      led *= 0.52 + pulse * 0.64 + ripple * 0.42;
      totalEmissiveRadiance += showN * led * (0.62 + 1.24 * rows) * girth * glass * (1.0 - belt) * uNight;
      totalEmissiveRadiance += mix(showN, vec3(1.0, 0.93, 0.82), 0.5) * belt * uNight * 0.9;
      totalEmissiveRadiance += vec3(0.05, 0.035, 0.03) * (1.0 - glass) * uNight;
      vec3 N = normalize(vPearlN);
      vec3 V = normalize(cameraPosition - vPearlW);
      vec3 R = reflect(-V, N);
      float up = clamp(R.y, -1.0, 1.0);
      vec3 skyRef = mix(uHorizon, uSky, pow(clamp(up, 0.0, 1.0), 0.55)) * uSkyGain * 0.55;
      vec3 cityRef = mix(vec3(0.42, 0.36, 0.30), vec3(0.12, 0.11, 0.12), pow(clamp(-up, 0.0, 1.0), 0.65));
      float cityWin = 0.0;
      cityRef += vec3(0.7, 0.55, 0.32) * cityWin * 0.35 * clamp(-up, 0.0, 1.0);
      vec3 envRef = mix(cityRef, skyRef, smoothstep(-0.2, 0.28, up));
      float fres = pow(1.0 - max(dot(V, N), 0.0), 2.1);
      float day = 1.0 - uNight;
      vec3 glassCol = mix(rose, envRef, day * (0.1 + 0.22 * fres));
      // The lower ball has a narrow band of rose glazing between silver
      // caps. The upper one is glazed down to the projecting skywalk.
      float equator = abs(vLat - 0.5);
      float lower = step(40.0, panels.y);
      float upper = step(30.0, panels.y) - lower;
      float roseBand = mix(1.0, 1.0 - smoothstep(0.103, 0.11, equator), lower);
      roseBand = mix(roseBand, 1.0 - smoothstep(0.545, 0.555, vLat), upper);
      vec2 lattice = vec2(vPane.x * 36.0, vLat * 14.0);
      vec2 diag = vec2(lattice.x + lattice.y, lattice.x - lattice.y);
      vec2 df = max(fwidth(diag), vec2(0.001));
      vec2 wires = (1.0 - smoothstep(vec2(0.014), vec2(0.034) + df * 0.45,
                    abs(fract(diag + 0.5) - 0.5))) * (1.0 - smoothstep(vec2(0.32), vec2(0.92), df));
      float brace = max(wires.x, wires.y) * roseBand * (lower + upper);
      vec2 port = vec2(fract(vPane.x * 36.0) - 0.5, (equator - 0.17) * 18.0);
      float porthole = lower * (1.0 - smoothstep(0.075, 0.14, length(port))) * (1.0 - dotFar);
      float skywalk = upper * (1.0 - smoothstep(0.017, 0.024, abs(vLat - 0.59)));
      vec3 silver = vec3(0.56, 0.58, 0.62) * (1.0 - 0.7 * porthole - 0.88 * skywalk);
      vec3 glazing = mix(mullion, glassCol, glass);
      diffuseColor.rgb = mix(silver, mix(glazing, vec3(0.81, 0.76, 0.74), brace), roseBand);
      diffuseColor.rgb = mix(diffuseColor.rgb, showN * 0.11, uNight);
      roughnessFactor = mix(0.52, 0.19, roseBand * glass);
      metalnessFactor = mix(0.32, 0.5, roseBand * glass);
      totalEmissiveRadiance += envRef * glass * day * roseBand * 0.22 * (0.35 + 0.4 * fres);
    `)
    .replace('#include <opaque_fragment>', `reflectedLight.directSpecular *= 0.18;
      reflectedLight.indirectSpecular *= 0.32;
      #include <opaque_fragment>`);
};
pearlMat.customProgramCacheKey = () => 'lm-pearl-rose-21';
export const pearlBand = new THREE.MeshStandardMaterial({
  color: 0xf4f1ea, metalness: 0.35, roughness: 0.32,
  emissive: new THREE.Color(0xffe2b0), emissiveIntensity: 0,
});
// The columns, legs and beams are cast concrete painted off-white, matte.
export const columnMat = new THREE.MeshStandardMaterial({
  color: 0xe8e5de, metalness: 0.04, roughness: 0.72,
  emissive: new THREE.Color(0x000000), emissiveIntensity: 0,
});
// Columns and legs differ only in ring count and paint; as uniforms they
// share one program.
function pearlMemberShader(shader, rings, metal) {
  bindPearlShow(shader);
  shader.uniforms.uRings = { value: rings };
  shader.uniforms.uMetal = { value: metal };
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec2 vColUv;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvColUv = uv;');
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>
      ${PEARL_SHOW}
      uniform float uRings;
      uniform vec3 uMetal;
      varying vec2 vColUv;`)
    .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      float along = vColUv.x;
      float around = vColUv.y;
      // Day: matte concrete with faint pour joints. Night: the members go dark
      // and three LED lines run up each one in the show colour, with a ring
      // at each joint, as on the real tower.
      float ring = 1.0 - smoothstep(0.012, 0.035, abs(fract(along * uRings) - 0.5));
      float strip = 1.0 - smoothstep(0.01, 0.028, abs(fract(around * 3.0) - 0.5));
      vec3 metal = uMetal;
      diffuseColor.rgb = metal * (1.0 - 0.1 * ring) * mix(1.0, 0.3, uNight);
      // Average unresolved strips over a pixel instead of blinking between
      // fully lit and unlit as the camera moves across the river.
      strip = mix(strip, 0.038, smoothstep(0.04, 0.31, fwidth(around) * 3.0));
      ring = mix(ring, 0.047, smoothstep(0.05, 0.35, fwidth(along) * uRings));
      vec3 showN = showNorm(showColor(along, around), 0.5);
      float pulse = pearlPulse();
      totalEmissiveRadiance += showN * (strip * 0.95 + ring * 0.45 + 0.055) * (0.55 + 1.45 * pulse) * uNight;
      totalEmissiveRadiance += vec3(0.85, 0.88, 0.95) * uNight * 0.04;
    `);
}
columnMat.onBeforeCompile = (shader) => pearlMemberShader(shader, 4, new THREE.Color(0.96, 0.97, 0.98));
columnMat.customProgramCacheKey = () => 'lm-pearl-member-18';
export const legMat = new THREE.MeshStandardMaterial({
  color: 0xe2dfd8, metalness: 0.04, roughness: 0.74,
  emissive: new THREE.Color(0x000000), emissiveIntensity: 0,
});
legMat.onBeforeCompile = (shader) => pearlMemberShader(shader, 3, new THREE.Color(0.90, 0.91, 0.92));
legMat.customProgramCacheKey = () => 'lm-pearl-member-18';
function paneledSphere(group, radius, centerY, latN, lonN, mat, part, paintLat, paintLon) {
  const geo = new THREE.SphereGeometry(radius, lonN * 2, latN * 2);
  geo.translate(0, centerY, 0);
  const uv = geo.getAttribute('uv');
  const lat = new Float32Array(uv.count);
  const grid = new Float32Array(uv.count * 2);
  const pLat = paintLat || latN;
  const pLon = paintLon || lonN;
  for (let i = 0; i < uv.count; i++) {
    lat[i] = 1 - uv.getY(i);
    grid[i * 2] = pLon;
    grid[i * 2 + 1] = pLat;
  }
  geo.setAttribute('aLat', new THREE.Float32BufferAttribute(lat, 1));
  geo.setAttribute('aGrid', new THREE.Float32BufferAttribute(grid, 2));
  return tag(add(group, geo, mat), part);
}

function sphereRing(group, radius, centerY, dy, tube) {
  const ringR = Math.sqrt(Math.max(0.4, radius * radius - dy * dy));
  const geo = new THREE.TorusGeometry(ringR + tube * 0.25, tube, 6, 42);
  geo.rotateX(Math.PI / 2);
  geo.translate(0, centerY + dy, 0);
  add(group, geo, pearlBand);
}

// Published figures for the 468 m tower, scaled if a different height is passed in.
// Lower sphere Ø50 m at 93 m, upper Ø45 m at 272.5 m, space capsule Ø16 m at 342 m.
// Three 9 m columns link the large spheres; three splayed legs carry them from the ground.
function pearlMeasures(h) {
  const s = h / 468;
  return {
    s,
    lowerC: 93 * s,
    lowerR: 25 * s,
    upperC: 272.5 * s,
    upperR: 22.5 * s,
    capsuleC: 342 * s,
    capsuleR: 8 * s,
    // Three Ø9 m columns on a circle; the 7 m legs meet them at 93 m, 60° to the ground.
    colR: 8.2 * s,
    legR: 3.5 * s,
    shaftR: 4.5 * s,
    podR: 6 * s,
    plinth: 5.45 * s,
  };
}
export const beamMat = new THREE.ShaderMaterial({
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  side: THREE.DoubleSide,
  uniforms: {
    uNight: cityUniforms.uNight,
    uColor: { value: new THREE.Color(1, 0.15, 0.25) },
  },
  vertexShader: `
    varying vec2 vUv;
    varying vec3 vWorld;
    void main() {
      vUv = uv;
      vec4 w = modelMatrix * vec4(position, 1.0);
      vWorld = w.xyz;
      gl_Position = projectionMatrix * viewMatrix * w;
    }
  `,
  fragmentShader: `
    uniform float uNight;
    uniform vec3 uColor;
    varying vec2 vUv;
    varying vec3 vWorld;
    void main() {
      float along = vUv.y;
      float across = abs(fract(vUv.x) - 0.5) * 2.0;
      float core = exp(-across * across * 7.0);
      float fade = smoothstep(0.0, 0.04, along) * (1.0 - smoothstep(0.15, 0.92, along));
      float dist = distance(cameraPosition, vWorld);
      float far = smoothstep(80.0, 1400.0, dist);
      float a = core * fade * uNight * mix(0.16, 0.045, far);
      if (a < 0.008) discard;
      gl_FragColor = vec4(uColor, a);
    }
  `,
});

// First intersection of the segment with a sphere on the Y axis. The columns
// stop on the shell; they do not run through the glass.
function sphereHit(from, to, centerY, radius) {
  const center = new THREE.Vector3(0, centerY, 0);
  const dir = to.clone().sub(from);
  const len = dir.length() || 1;
  dir.multiplyScalar(1 / len);
  const oc = from.clone().sub(center);
  const b = oc.dot(dir);
  const c = oc.lengthSq() - radius * radius;
  const disc = b * b - c;
  if (disc < 0) return null;
  const t = -b - Math.sqrt(disc);
  if (t < -0.5 || t > len + 0.5) return null;
  return from.clone().addScaledVector(dir, Math.max(0, t));
}

function buryToward(point, toward, dist) {
  const d = toward.clone().sub(point);
  const len = d.length() || 1;
  return point.clone().addScaledVector(d, Math.min(dist, len * 0.45) / len);
}

// Built from the published structure: three Ø9 m columns rise from the
// podium through both spheres; 6 m cross-beams tie them at five levels, and
// at each level a Ø12 m hotel sphere sits between the columns on the axis.
// Three Ø7 m legs lean in at 60° and meet the columns at the lower sphere.
// One shaft carries the space capsule, and a stepped mast tops it out.
export function pearl(h) {
  const g = new THREE.Group();
  const m = pearlMeasures(h);
  // One leg toward the usual southeast view, so the tripod reads in the close camera.
  const angles = [0, 1, 2].map((k) => (k / 3) * Math.PI * 2 + 0.85);
  const upperCenter = new THREE.Vector3(0, m.upperC, 0);
  const columns = [];
  // The feet land on the second podium terrace.
  const legFootY = 2.45 * m.s + m.legR * 0.55;
  const legRun = (m.lowerC - legFootY) / Math.tan(Math.PI / 3);

  for (const angle of angles) {
    const inLower = along(angle, m.colR, m.lowerC);
    const inUpper = along(angle, m.colR, m.upperC);
    // Below the lower sphere, from the podium up into the glass.
    const base = along(angle, m.colR, m.plinth);
    const under = sphereHit(base, inLower, m.lowerC, m.lowerR) || along(angle, m.colR, m.lowerC - m.lowerR);
    tube(g, [base, buryToward(under, inLower, 1.2 * m.s)], m.shaftR, columnMat, 'column-base', angle);
    // Between the spheres: one straight shaft, seated in both shells.
    const above = sphereHit(along(angle, m.colR, m.lowerC + m.lowerR + 4 * m.s), inLower, m.lowerC, m.lowerR);
    const below = sphereHit(along(angle, m.colR, m.upperC - m.upperR - 4 * m.s), inUpper, m.upperC, m.upperR);
    const start = buryToward(above, inLower, 1.2 * m.s);
    const end = buryToward(below, inUpper, 1.2 * m.s);
    tube(g, [start, end], m.shaftR, columnMat, 'shaft', angle);
    columns.push(angle);
    // The leg, straight, at 60°, ending on the lower shell.
    const foot = along(angle, m.colR + legRun, legFootY);
    const hit = sphereHit(foot, inLower, m.lowerC, m.lowerR) || inLower;
    // Three silver joints and their inner struts complete the eleven spheres.
    const joint = foot.clone().lerp(inLower, 0.34);
    const ball = new THREE.SphereGeometry(5.3 * m.s, 24, 14);
    ball.translate(joint.x, joint.y, joint.z);
    tag(add(g, ball, pearlBand), 'leg-joint', angle);
    tube(g, [along(angle, m.colR, m.plinth), joint], 1.65 * m.s, legMat, 'brace', angle);
    tube(g, [foot, buryToward(hit, inLower, m.legR * 0.6)], m.legR, legMat, 'leg', angle);
  }

  // Five beam levels between the spheres, each with its hotel sphere.
  const y0 = m.lowerC + m.lowerR;
  const y1 = m.upperC - m.upperR;
  for (let k = 1; k <= 5; k++) {
    const y = y0 + ((y1 - y0) * k) / 6;
    paneledSphere(g, m.podR, y, 12, 20, pearlMat, 'pod', 8, 14);
    for (let i = 0; i < 3; i++) {
      const a = along(columns[i], m.colR, y);
      const b = along(columns[(i + 1) % 3], m.colR, y);
      const len = a.distanceTo(b);
      const beam = new THREE.BoxGeometry(len, 4.2 * m.s, 4.6 * m.s);
      beam.rotateY(-Math.atan2(b.z - a.z, b.x - a.x));
      beam.translate((a.x + b.x) / 2, y, (a.z + b.z) / 2);
      tag(add(g, beam, columnMat), 'beam');
    }
  }

  paneledSphere(g, m.lowerR, m.lowerC, 32, 64, pearlMat, 'lower-sphere', 44, 80);
  sphereRing(g, m.lowerR, m.lowerC, 0, 1.0 * m.s);
  paneledSphere(g, m.upperR, m.upperC, 32, 64, pearlMat, 'upper-sphere', 36, 64);
  // The projecting observation deck is below the upper sphere's equator.
  sphereRing(g, m.upperR, m.upperC, -5.2 * m.s, 0.8 * m.s);
  const deck = new THREE.CylinderGeometry(21.9 * m.s, 21.2 * m.s, 2.6 * m.s, 72, 1, true);
  deck.translate(0, m.upperC - 6.6 * m.s, 0);
  tag(add(g, deck, dark), 'skywalk');

  const mastLow = sphereHit(along(0, 0, m.upperC + m.upperR + 4 * m.s), upperCenter, m.upperC, m.upperR)
    || along(0, 0, m.upperC + m.upperR);
  const mastHigh = sphereHit(along(0, 0, m.capsuleC - m.capsuleR - 3 * m.s), new THREE.Vector3(0, m.capsuleC, 0), m.capsuleC, m.capsuleR)
    || along(0, 0, m.capsuleC - m.capsuleR);
  tube(g, [mastLow, mastHigh], 3.4 * m.s, columnMat, 'mast');
  paneledSphere(g, m.capsuleR, m.capsuleC, 24, 40, pearlMat, 'capsule', 10, 16);
  sphereRing(g, m.capsuleR, m.capsuleC, 0, 0.5 * m.s);
  // Stacked communications platforms below the capsule.
  for (let i = 0; i < 7; i++) {
    const collar = new THREE.CylinderGeometry(4.6 * m.s, 4.6 * m.s, 0.65 * m.s, 24);
    collar.translate(0, (301 + i * 4.5) * m.s, 0);
    tag(add(g, collar, pearlBand), 'mast-collar');
  }
  // The 110 m mast narrows in stages rather than as one cone.
  let y = m.capsuleC + m.capsuleR * 0.8;
  const stages = [[2.2, 1.8, 0.3], [1.5, 1.2, 0.3], [0.9, 0.55, 0.25], [0.4, 0.18, 0.15]];
  const mastH = h - y;
  for (const [r0, r1, share] of stages) {
    const sh = mastH * share;
    const geo = new THREE.CylinderGeometry(r1 * m.s, r0 * m.s, sh, 10);
    geo.translate(0, y + sh / 2, 0);
    tag(add(g, geo, columnMat), 'antenna');
    y += sh;
  }
  add(g, new THREE.SphereGeometry(1.1 * m.s, 10, 8).translate(0, h * 0.998, 0), beaconMat);
  pearlPlinth(g, m, angles);
  return g;
}

const plinthMat = new THREE.MeshStandardMaterial({ color: 0xd8d3c9, roughness: 0.86, metalness: 0.03 });
const treadMat = new THREE.MeshStandardMaterial({ color: 0xc4bfb4, roughness: 0.92, metalness: 0.02 });

// The tower stands on a circular stepped podium. Stairs occupy the three
// gaps between the legs; the terraces are the arcs the legs stand on.
function pearlPlinth(g, m, angles) {
  const s = m.s;
  const gap = 0.5;
  const terraces = [
    { r: 78, y0: 0.04, y1: 1.15 },
    { r: 64, y0: 1.1, y1: 2.45 },
    { r: 52, y0: 2.4, y1: 3.9 },
    { r: 43, y0: 3.85, y1: 5.45 },
  ];
  for (const terrace of terraces) {
    for (let k = 0; k < 3; k++) {
      const gapCenter = angles[k] + Math.PI / 3;
      const a0 = gapCenter + gap / 2;
      const a1 = gapCenter + (Math.PI * 2) / 3 - gap / 2;
      const segs = Math.max(8, Math.round(((a1 - a0) / (Math.PI * 2)) * 36));
      const geo = new THREE.CylinderGeometry(terrace.r * s, terrace.r * s, (terrace.y1 - terrace.y0) * s, segs, 1, false, a0, a1 - a0);
      geo.translate(0, ((terrace.y0 + terrace.y1) / 2) * s, 0);
      tag(add(g, geo, plinthMat), 'plinth');
    }
  }
  for (let k = 0; k < 3; k++) {
    const angle = angles[k] + Math.PI / 3;
    const steps = 16;
    for (let i = 0; i < steps; i++) {
      const t = (i + 0.5) / steps;
      const radius = (80 - t * 38) * s;
      const y = (0.18 + t * 5.15) * s;
      const geo = new THREE.BoxGeometry(2.3 * s, 0.3 * s, 7.4 * s);
      geo.rotateY(-angle);
      geo.translate(Math.cos(angle) * radius, y, Math.sin(angle) * radius);
      tag(add(g, geo, treadMat), 'stair', angle);
    }
  }
}
