import * as THREE from 'three';
import { KIND } from '../shared/kinds.js';
import { mulberry32 } from '../shared/rng.js';
import { cityUniforms } from './materials.js';
import { DETAIL_LAYER } from './mirror.js';

// The compiled area stops at its bounds; past them was an empty plain and
// the Huangpu simply ended, so aerial views looked like a city on a sea.
// The outskirts are plain blocks on a jittered grid out to REACH metres:
// low-rise mostly, residential slabs and the odd tall tower, thinning with
// distance. They are only a skyline in the haze, never data.
const REACH = 8000;
const CELL = 95;
const RIVER_HALF = 230;

// Follow the river from one end of its centreline to the area's edge: step
// along, and re-centre on the run of wet cells across the current heading.
export function traceRiverExit(start, prev, isWet, bounds, step = 40) {
  let [x, z] = start;
  let dx = start[0] - prev[0];
  let dz = start[1] - prev[1];
  let len = Math.hypot(dx, dz) || 1;
  dx /= len;
  dz /= len;
  const inside = (px, pz) => px > bounds.minX && px < bounds.maxX && pz > bounds.minZ && pz < bounds.maxZ;
  for (let i = 0; i < 400 && inside(x, z); i++) {
    const nx = x + dx * step;
    const nz = z + dz * step;
    // Across the heading, find the wet run nearest the centre.
    let lo = 0;
    let hi = 0;
    if (isWet(nx, nz)) {
      while (lo > -600 && isWet(nx - dz * (lo - 10), nz + dx * (lo - 10))) lo -= 10;
      while (hi < 600 && isWet(nx - dz * (hi + 10), nz + dx * (hi + 10))) hi += 10;
    }
    const mid = (lo + hi) / 2;
    const cx = nx - dz * mid;
    const cz = nz + dx * mid;
    const ndx = cx - x;
    const ndz = cz - z;
    len = Math.hypot(ndx, ndz) || 1;
    // Smooth the heading so one odd sample does not swing the course.
    dx = dx * 0.6 + (ndx / len) * 0.4;
    dz = dz * 0.6 + (ndz / len) * 0.4;
    len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    x = cx;
    z = cz;
  }
  return { x, z, dx, dz };
}

function distToRay(px, pz, ray) {
  const t = Math.max(0, (px - ray.x) * ray.dx + (pz - ray.z) * ray.dz);
  return Math.hypot(px - (ray.x + ray.dx * t), pz - (ray.z + ray.dz * t));
}

// Plain data, so the layout can be tested without a GPU.
export function outskirtsLayout(bounds, rivers = [], { seed = 7, reach = REACH, cell = CELL } = {}) {
  const rng = mulberry32(seed);
  const blocks = [];
  const x0 = bounds.minX - reach;
  const x1 = bounds.maxX + reach;
  const z0 = bounds.minZ - reach;
  const z1 = bounds.maxZ + reach;
  for (let gx = x0; gx < x1; gx += cell) {
    for (let gz = z0; gz < z1; gz += cell) {
      const cx = gx + cell * (0.25 + rng() * 0.5);
      const cz = gz + cell * (0.25 + rng() * 0.5);
      const roll = rng();
      const kindRoll = rng();
      const shape = rng();
      const yaw = rng();
      // Distance outside the bounds; nothing inside or on the very edge.
      const ox = Math.max(bounds.minX - cx, 0, cx - bounds.maxX);
      const oz = Math.max(bounds.minZ - cz, 0, cz - bounds.maxZ);
      const out = Math.hypot(ox, oz);
      if (out < 40) continue;
      if (rivers.some((ray) => distToRay(cx, cz, ray) < RIVER_HALF + 40)) continue;
      // Dense next to the area, about a third as dense at the far edge.
      if (roll > 0.85 - 0.5 * (out / reach)) continue;
      let w;
      let d;
      let h;
      if (kindRoll < 0.12) {
        // Office and hotel towers.
        w = 26 + shape * 18;
        d = w * (0.8 + yaw * 0.4);
        h = 100 + shape * 110;
      } else if (kindRoll < 0.5) {
        // The eighteen to thirty storey residential slabs that fill Shanghai.
        w = 34 + shape * 22;
        d = 15 + yaw * 6;
        h = 50 + shape * 45;
      } else {
        w = 30 + shape * 40;
        d = 20 + yaw * 30;
        h = 12 + shape * 22;
      }
      blocks.push({ x: cx, z: cz, w, d, h, rot: (yaw - 0.5) * 0.5, tone: rng() });
    }
  }
  return blocks;
}

export function riverRibbon(rivers, y, reach = REACH + 2000) {
  const positions = [];
  const colors = [];
  for (const ray of rivers) {
    const px = -ray.dz * RIVER_HALF;
    const pz = ray.dx * RIVER_HALF;
    // Start a little inside the bounds so the ribbon meets the carved river.
    const ax = ray.x - ray.dx * 200;
    const az = ray.z - ray.dz * 200;
    const bx = ray.x + ray.dx * reach;
    const bz = ray.z + ray.dz * reach;
    const quad = [
      [ax + px, az + pz], [bx + px, bz + pz], [bx - px, bz - pz],
      [ax + px, az + pz], [bx - px, bz - pz], [ax - px, az - pz],
    ];
    for (const [qx, qz] of quad) {
      positions.push(qx, y, qz);
      // The carpet shader treats this colour as water and leaves it alone.
      colors.push(0.2, 0.22, 0.24);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

function outskirtsMaterial() {
  const material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0 });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = cityUniforms.uNight;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vOut;\nvarying vec3 vOutN;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec4 outWorld = modelMatrix * instanceMatrix * vec4(position, 1.0);
        vOut = outWorld.xyz;
        vOutN = normal;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uNight;
        varying vec3 vOut;
        varying vec3 vOutN;
        float outHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          // Window rows by day, a scatter of lit flats by night. Below a
          // pixel the grid resolves to its average so it does not shimmer.
          bool wall = abs(vOutN.y) < 0.5;
          vec2 cellP = vec2(dot(vOut.xz, vec2(0.7071, 0.7071)) / 3.4, vOut.y / 3.2);
          vec2 f = fract(cellP);
          float fw = max(fwidth(cellP.x), fwidth(cellP.y));
          float pane = mix(step(0.25, f.x) * step(0.3, f.y), 0.55, smoothstep(0.25, 0.8, fw));
          if (wall) diffuseColor.rgb *= 1.0 - 0.28 * pane;
          // Night: dark masses; the windows carry the light.
          // Far off, a stand-in block is a dim mass with a sprinkle of light:
          // at full brightness the whole horizon read as an amber wall.
          diffuseColor.rgb *= 1.0 - 0.9 * uNight;
          float lit = mix(step(0.8, outHash(floor(cellP) + floor(vOut.xz / 40.0))), 0.12, smoothstep(0.25, 0.8, fw));
          vec3 warm = mix(vec3(1.0, 0.78, 0.5), vec3(0.85, 0.9, 1.0), step(0.7, outHash(floor(vOut.xz / 40.0))));
          if (wall) totalEmissiveRadiance += warm * lit * pane * uNight * 0.45;
        }`);
  };
  material.customProgramCacheKey = () => 'outskirts-3';
  return material;
}

let sharedMaterial = null;

function blockMesh(count, name) {
  const geo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  // The floor face is never seen.
  geo.setIndex(Array.from(geo.index.array).filter((_, i) => Math.floor(i / 3) !== 6 && Math.floor(i / 3) !== 7));
  sharedMaterial ||= outskirtsMaterial();
  const mesh = new THREE.InstancedMesh(geo, sharedMaterial, count);
  mesh.layers.set(DETAIL_LAYER);
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.frustumCulled = false;
  mesh.name = name;
  return mesh;
}

const _dummy = new THREE.Object3D();
const _color = new THREE.Color();

function placeBlock(mesh, i, x, y, z, w, h, d, rot, tone, tall) {
  _dummy.position.set(x, y, z);
  _dummy.rotation.set(0, rot, 0);
  _dummy.scale.set(w, h, d);
  _dummy.updateMatrix();
  mesh.setMatrixAt(i, _dummy.matrix);
  // Concrete greys and tiled beiges, a few blue-glass towers.
  if (tall && tone > 0.5) _color.setRGB(0.42, 0.5, 0.58);
  else _color.setRGB(0.55 + tone * 0.2, 0.54 + tone * 0.17, 0.52 + tone * 0.12);
  mesh.setColorAt(i, _color);
}

export function createOutskirts(blocks, baseY) {
  const mesh = blockMesh(blocks.length, 'outskirts');
  blocks.forEach((b, i) => placeBlock(mesh, i, b.x, baseY, b.z, b.w, b.h, b.d, b.rot, b.tone, b.h > 100));
  mesh.instanceMatrix.needsUpdate = true;
  return mesh;
}

// The compiled buildings as plain boxes (tools/pipeline/compile.mjs
// skylineBoxes). They stand in for every tile that is not streamed in, so
// the whole area keeps its real skyline from far away, and a tile's boxes
// collapse once its detailed buildings arrive.
export function createSkyline(data, tileKeyOf) {
  const stride = data?.stride || 8;
  const boxes = data?.boxes || [];
  const count = Math.floor(boxes.length / stride);
  if (!count) return null;
  const mesh = blockMesh(count, 'skyline');
  const byTile = new Map();
  for (let i = 0; i < count; i++) {
    const o = i * stride;
    const [x, z, w, d, rot, y, h, kind] = boxes.slice(o, o + stride);
    const tone = ((Math.sin(x * 12.9898 + z * 78.233) * 43758.5453) % 1 + 1) % 1;
    placeBlock(mesh, i, x, y, z, w, h, d, rot, kind === KIND.HISTORIC ? 0.9 : tone, h > 90);
    const key = tileKeyOf(x, z);
    let list = byTile.get(key);
    if (!list) { list = []; byTile.set(key, list); }
    list.push(i);
  }
  const full = mesh.instanceMatrix.array.slice();
  const arr = mesh.instanceMatrix.array;
  const set = (key, on) => {
    const list = byTile.get(key);
    if (!list) return;
    for (const i of list) {
      for (let k = 0; k < 16; k++) arr[i * 16 + k] = on ? full[i * 16 + k] : 0;
    }
    mesh.instanceMatrix.needsUpdate = true;
  };
  return { mesh, hide: (key) => set(key, false), show: (key) => set(key, true) };
}
