import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { beamGeometry, beamMaterial, lampScene } from './lamplight.js';

function paint(geo, hex) {
  const color = new THREE.Color(hex);
  const arr = new Float32Array(geo.getAttribute('position').count * 3);
  for (let i = 0; i < arr.length; i += 3) {
    arr[i] = color.r; arr[i + 1] = color.g; arr[i + 2] = color.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function carGeometry() {
  const body = paint(new THREE.BoxGeometry(4.2, 0.62, 1.72).translate(0, 0.55, 0), 0xffffff);
  const roof = paint(new THREE.BoxGeometry(2.05, 0.5, 1.5).translate(-0.25, 1.05, 0), 0x2a2e33);
  const wheelGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.18, 8);
  wheelGeo.rotateX(Math.PI / 2);
  const wheels = [];
  for (const [x, z] of [[1.25, 0.78], [1.25, -0.78], [-1.25, 0.78], [-1.25, -0.78]]) {
    const w = paint(wheelGeo.clone().translate(x, 0.32, z), 0x1a1c1f);
    wheels.push(w);
  }
  return mergeGeometries([body, roof, ...wheels]);
}

const PAINTS = [0xf4f4f2, 0x23272c, 0x8e969e, 0xb4232a, 0x1d4f8c, 0xd6a31c, 0x1e6b4c, 0xe7e2d8];

// Paint belongs to the car, not to its instance slot: streets.js packs the cars
// near the camera into the first slots and repaints a slot when its car changes.
export function carPaint(i, color) {
  return color.setHex(i % 7 === 0 ? 0xd6a31c : PAINTS[i % PAINTS.length]);
}

export function createCarFleet(count) {
  const geo = carGeometry();
  const bodyMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.32, metalness: 0.45 });
  const body = new THREE.InstancedMesh(geo, bodyMat, count);
  body.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const glassGeo = new THREE.BoxGeometry(1.7, 0.38, 1.35).translate(-0.15, 1.08, 0);
  const glass = new THREE.InstancedMesh(glassGeo, new THREE.MeshStandardMaterial({
    color: 0x0c1218, roughness: 0.08, metalness: 0.9,
  }), count);
  glass.instanceMatrix = body.instanceMatrix;
  const lampGeo = new THREE.BoxGeometry(0.12, 0.12, 0.22);
  const left = lampGeo.clone().translate(2.08, 0.58, 0.55);
  const right = lampGeo.clone().translate(2.08, 0.58, -0.55);
  const lampsGeo = mergeGeometries([left, right]);
  const lampMat = new THREE.MeshStandardMaterial({
    color: 0xfff6df,
    emissive: new THREE.Color('#ffe1a8'),
    emissiveIntensity: 0,
  });
  const lamps = new THREE.InstancedMesh(lampsGeo, lampMat, count);
  lamps.instanceMatrix = body.instanceMatrix;
  const color = new THREE.Color();
  for (let i = 0; i < count; i++) body.setColorAt(i, carPaint(i, color));
  body.instanceColor.needsUpdate = true;
  const beams = new THREE.InstancedMesh(beamGeometry(4.2), beamMaterial, count);
  beams.instanceMatrix = body.instanceMatrix;
  beams.frustumCulled = false;
  beams.updateMatrixWorld(true);
  // No valid transforms until the first pose buffer arrives.
  body.count = glass.count = lamps.count = beams.count = 0;
  lampScene.add(beams);
  body.castShadow = false;
  body.frustumCulled = false;
  glass.frustumCulled = false;
  lamps.frustumCulled = false;
  return { body, glass, lamps, lampMat, beams, dummy: new THREE.Object3D(), count };
}

const CLOTHES = [0x243044, 0x8c3a3a, 0x2f4a38, 0xc4b8a4, 0x1d3d6e, 0x6b5344, 0xd8d4cc, 0x3d3a44];

const PANTS = [0x1c1e22, 0x243044, 0x3a322c, 0x2c3340, 0x4a4036, 0x1a2744];

export function shirtPaint(i, color) {
  return color.setHex(CLOTHES[i % CLOTHES.length]);
}

export function pantsPaint(i, color) {
  return color.setHex(PANTS[(i * 3) % PANTS.length]);
}

export function createPersonFleet(count) {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0 });
  const shirt = mergeGeometries([
    paint(new THREE.BoxGeometry(0.36, 0.48, 0.2).translate(0, 1.02, 0), 0xffffff),
    paint(new THREE.BoxGeometry(0.1, 0.4, 0.1).translate(-0.24, 0.98, 0), 0xffffff),
    paint(new THREE.BoxGeometry(0.1, 0.4, 0.1).translate(0.24, 0.98, 0), 0xffffff),
  ]);
  const mesh = new THREE.InstancedMesh(shirt, mat, count);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  const legsGeo = mergeGeometries([
    paint(new THREE.BoxGeometry(0.12, 0.56, 0.14).translate(-0.09, 0.28, 0), 0xffffff),
    paint(new THREE.BoxGeometry(0.12, 0.56, 0.14).translate(0.09, 0.28, 0), 0xffffff),
  ]);
  const legs = new THREE.InstancedMesh(legsGeo, mat.clone(), count);
  legs.instanceMatrix = mesh.instanceMatrix;
  legs.frustumCulled = false;
  const headGeo = new THREE.SphereGeometry(0.13, 8, 6).translate(0, 1.4, 0);
  const heads = new THREE.InstancedMesh(headGeo, new THREE.MeshStandardMaterial({
    color: 0xd2b49a, roughness: 0.65,
  }), count);
  heads.instanceMatrix = mesh.instanceMatrix;
  heads.frustumCulled = false;
  const color = new THREE.Color();
  for (let i = 0; i < count; i++) {
    mesh.setColorAt(i, shirtPaint(i, color));
    legs.setColorAt(i, pantsPaint(i, color));
  }
  mesh.instanceColor.needsUpdate = true;
  legs.instanceColor.needsUpdate = true;
  mesh.count = legs.count = heads.count = 0;
  return { mesh, legs, heads, dummy: new THREE.Object3D(), count };
}

export const WAKE_LAYER = 2;

// Huangpu sightseeing boats: a 46 m hull, navy below the rubbing strake and
// white above, with three stepped decks. By night the deck windows glow and an
// LED line runs along every deck edge, each boat in its own colour, which is
// what the river looks like from the Bund in films and photographs.
const CRUISE_TRIM = [0xffc870, 0xffffff, 0x7fc8ff, 0xff5fb4, 0xffd23c, 0x8cffb4];

export function createCruiseFleet(count) {
  const boxes = [
    [46, 1.4, 9.2, 0, 0.5, 0x1d2a44],
    [46.2, 1.5, 9.3, 0, 1.9, 0xf2efe8],
    [38, 2.6, 8.2, -1.5, 3.95, 0xf4f1ea],
    [28, 2.4, 7.2, -3.5, 6.45, 0xeeeae2],
    [13, 1.8, 6, -6, 8.55, 0xe6e2da],
  ].map(([l, h, w, x, y, c]) => paint(new THREE.BoxGeometry(l, h, w).translate(x, y, 0), c));
  // A rounded-off bow: a wedge on the hull.
  const bow = paint(new THREE.CylinderGeometry(0.1, 4.65, 2.9, 3, 1).rotateZ(-Math.PI / 2).translate(24.2, 1.2, 0), 0xf2efe8);
  const body = new THREE.InstancedMesh(mergeGeometries([...boxes, bow]), new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.5, metalness: 0.1,
  }), count);
  // Window bands on both decks, a hair proud of the cabin sides.
  const winMat = new THREE.MeshStandardMaterial({
    color: 0x26303a, roughness: 0.12, metalness: 0.5,
    emissive: new THREE.Color(0xffd9a0), emissiveIntensity: 0,
  });
  const windows = new THREE.InstancedMesh(mergeGeometries([
    new THREE.BoxGeometry(35, 1.25, 8.3).translate(-1.5, 4.05, 0),
    new THREE.BoxGeometry(25, 1.15, 7.3).translate(-3.5, 6.5, 0),
  ]), winMat, count);
  // LED outline along each deck edge.
  const trimMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, emissive: new THREE.Color(0xffffff), emissiveIntensity: 0,
  });
  trimMat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      '#include <emissivemap_fragment>\n#ifdef USE_COLOR\ntotalEmissiveRadiance *= vColor.rgb;\n#endif',
    );
  };
  trimMat.customProgramCacheKey = () => 'cruise-trim-1';
  const edge = (l, w, x, y) => [
    new THREE.BoxGeometry(l, 0.16, 0.16).translate(x, y, w / 2),
    new THREE.BoxGeometry(l, 0.16, 0.16).translate(x, y, -w / 2),
  ];
  const trim = new THREE.InstancedMesh(mergeGeometries([
    ...edge(46.3, 9.35, 0, 2.66), ...edge(38.1, 8.3, -1.5, 5.26), ...edge(28.1, 7.3, -3.5, 7.66), ...edge(13.1, 6.1, -6, 9.46),
  ]), trimMat, count);
  const color = new THREE.Color();
  for (let i = 0; i < count; i++) trim.setColorAt(i, color.setHex(CRUISE_TRIM[i % CRUISE_TRIM.length]));
  trim.instanceColor.needsUpdate = true;
  for (const mesh of [body, windows, trim]) {
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
  }
  body.castShadow = true;
  return { body, windows, trim, winMat, trimMat, dummy: new THREE.Object3D(), count };
}

function wakeTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 32;
  const g = canvas.getContext('2d');
  const along = g.createLinearGradient(0, 0, 128, 0);
  along.addColorStop(0, 'rgba(255,255,255,0)');
  along.addColorStop(0.55, 'rgba(255,255,255,0.28)');
  along.addColorStop(1, 'rgba(255,255,255,0.75)');
  g.fillStyle = along;
  g.fillRect(0, 0, 128, 32);
  g.globalCompositeOperation = 'destination-in';
  const across = g.createLinearGradient(0, 0, 0, 32);
  across.addColorStop(0, 'rgba(0,0,0,0)');
  across.addColorStop(0.5, 'rgba(0,0,0,1)');
  across.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = across;
  g.fillRect(0, 0, 128, 32);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createBoatFleet(count) {
  const hull = paint(new THREE.BoxGeometry(16, 1.15, 4.2).translate(0, 0.7, 0), 0xf4f1ea);
  const stripe = paint(new THREE.BoxGeometry(16.05, 0.28, 4.25).translate(0, 1.15, 0), 0x1a3a6b);
  const cabin = paint(new THREE.BoxGeometry(5.2, 1.5, 3.1).translate(-1.2, 1.9, 0), 0xe7e2d6);
  const geo = mergeGeometries([hull, stripe, cabin]);
  const body = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.42, metalness: 0.2,
  }), count);
  body.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  body.frustumCulled = false;
  const glass = new THREE.InstancedMesh(
    new THREE.BoxGeometry(3.4, 0.7, 2.7).translate(-1.2, 2.15, 0),
    new THREE.MeshStandardMaterial({ color: 0x9bb4c4, roughness: 0.08, metalness: 0.6 }),
    count,
  );
  glass.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  glass.frustumCulled = false;
  const lampGeo = new THREE.BoxGeometry(0.35, 0.22, 0.35);
  const bow = lampGeo.clone().translate(7.4, 1.35, 0);
  const port = lampGeo.clone().translate(-6.2, 1.45, 1.7);
  const starboard = lampGeo.clone().translate(-6.2, 1.45, -1.7);
  const colorOf = (geo, hex) => {
    const c = new THREE.Color(hex);
    const n = geo.getAttribute('position').count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return geo;
  };
  const lampsGeo = mergeGeometries([
    colorOf(bow, 0xfff4d2),
    colorOf(port, 0xff3030),
    colorOf(starboard, 0x30ff68),
  ]);
  const lampMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    emissive: new THREE.Color('#ffffff'),
    emissiveIntensity: 0,
  });
  lampMat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      '#include <emissivemap_fragment>\n#ifdef USE_COLOR\ntotalEmissiveRadiance *= vColor.rgb;\n#endif',
    );
  };
  lampMat.customProgramCacheKey = () => 'boat-nav-2';
  const lamps = new THREE.InstancedMesh(lampsGeo, lampMat, count);
  lamps.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  lamps.frustumCulled = false;
  const color = new THREE.Color();
  const paints = [0xf7f4ee, 0xf7f4ee, 0xd8dee6, 0xc4553a];
  for (let i = 0; i < count; i++) {
    color.setHex(paints[i % paints.length]);
    body.setColorAt(i, color);
  }
  body.instanceColor.needsUpdate = true;
  const wake = new THREE.InstancedMesh(
    new THREE.PlaneGeometry(26, 2.4).rotateX(-Math.PI / 2).translate(-20, 0.08, 0),
    new THREE.MeshBasicMaterial({
      color: 0xc5d5de, map: wakeTexture(), transparent: true, opacity: 0.55, depthWrite: false,
    }),
    count,
  );
  wake.layers.set(WAKE_LAYER);
  wake.renderOrder = 2;
  wake.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  wake.frustumCulled = false;
  return { body, glass, lamps, lampMat, wake, dummy: new THREE.Object3D(), count };
}

const _yaw = new THREE.Euler(0, 0, 0, 'YXZ');
const _quat = new THREE.Quaternion();
const _pos = new THREE.Vector3();
const _scl = new THREE.Vector3();

export function setVehicleMatrix(mesh, index, dummy, x, y, z, dx, dz, scale = 1) {
  _yaw.y = Math.atan2(-dz, dx);
  _quat.setFromEuler(_yaw);
  _pos.set(x, y, z);
  _scl.set(scale, scale, scale);
  dummy.matrix.compose(_pos, _quat, _scl);
  mesh.setMatrixAt(index, dummy.matrix);
}

export function createTrainMesh(count) {
  const body = new THREE.BoxGeometry(15.5, 3.1, 2.7).translate(0, 2.15, 0);
  const band = new THREE.BoxGeometry(15.6, 0.45, 2.75).translate(0, 2.7, 0);
  paint(body, 0xffffff);
  paint(band, 0x1a1a1a);
  const geo = mergeGeometries([body, band]);
  const mesh = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4, metalness: 0.3 }), count);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  const windows = new THREE.InstancedMesh(
    new THREE.BoxGeometry(12.5, 0.7, 2.76).translate(0, 2.55, 0),
    new THREE.MeshStandardMaterial({
      color: 0x2a3440,
      roughness: 0.15,
      metalness: 0.6,
      emissive: new THREE.Color('#f4e2b8'),
      emissiveIntensity: 0,
    }),
    count,
  );
  windows.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  windows.frustumCulled = false;
  return { mesh, windows };
}
