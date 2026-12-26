import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { duskHaze, formatHour, lightShow, shanghaiClock, sunVector } from './shared/sun.js';
import { advanceShow } from './shared/show.js';
import { syncLandmarkNight, syncPearlShow } from './world/landmarks.js';
import {
  BUND_CROWD, CENTRED_CROWD, boatPose, createBoats, createPromenade, inBundFrame, personPose, shopStreetLanes, stepBoats, stepCrowd,
} from './sim/crowd.js';
import { createTrains, prepareLines, stepTrains, trainPoses } from './sim/trains.js';
import { cityUniforms, createSkyMaterial, makeSignAtlas, pondMirrorUniforms } from './world/materials.js';
import { Environment, installSkyLight } from './world/environment.js';
import { createPost } from './world/post.js';
import { LampLight, lampWarmScene } from './world/lamplight.js';
import {
  DETAIL_LAYER, VIEW_CLIP, WaterMirror, WATER_LAYER,
} from './world/mirror.js';
import { createOutskirts, outskirtsLayout, riverRibbon, traceRiverExit } from './world/outskirts.js';
import { createStreamer, loadCity } from './world/streamer.js';
import { createKeyboard } from './app/keyboard.js';
import { showProblem } from './app/problem.js';
import { pick } from './app/pick.js';
import { createLayout } from './app/layout.js';
import { createQualityGovernor } from './app/quality.js';
import { warmShaders } from './app/warmup.js';
import { createStreets } from './app/streets.js';
import { syncBridgeNight } from './world/bridges.js';
import { promenadeLanes, syncEmbankmentNight } from './world/embankment.js';
import { loadPhotoTextures } from './world/textures.js';
import { neonMaterial, signMaterial } from './world/props.js';
import {
  WAKE_LAYER, createBoatFleet, createCruiseFleet, createPersonFleet, createTrainMesh, pantsPaint, setVehicleMatrix, shirtPaint,
} from './world/vehicles.js';

const base = import.meta.env.BASE_URL;
const params = new URLSearchParams(location.search);
const stage = document.querySelector('#stage');
const clockEl = document.querySelector('#clock');
const timeInput = document.querySelector('#time');
const statsEl = document.querySelector('#stats');
const subtitle = document.querySelector('#subtitle');
const credit = document.querySelector('#credit');
const gate = document.querySelector('#gate');
createLayout();
const inspect = document.querySelector('#inspect');
const trafficBox = document.querySelector('#traffic');
const trainsBox = document.querySelector('#trains');

installSkyLight();
const renderer = new THREE.WebGLRenderer({ antialias: false, stencil: false, powerPreference: 'high-performance' });
let fullDpr = Math.min(window.devicePixelRatio || 1, 1.5);
let idleDpr = fullDpr;
renderer.setPixelRatio(idleDpr);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.autoUpdate = false;
renderer.shadowMap.type = THREE.PCFShadowMap;
stage.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(52, window.innerWidth / window.innerHeight, 1.5, 22000);
camera.layers.enable(WATER_LAYER);
camera.layers.enable(DETAIL_LAYER);
camera.layers.enable(WAKE_LAYER);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
// up=1 lets a skyline camera look up at the towers. The default stays just above the horizon.
controls.maxPolarAngle = params.get('up') === '1' ? Math.PI * 0.62 : Math.PI * 0.49;
controls.minDistance = 25;
controls.maxDistance = 4500;
controls.screenSpacePanning = false;
controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
controls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE };

if (params.get('photo') !== '0') {
  loadPhotoTextures(renderer, base).then((ok) => {
    if (!ok) console.info('No photo textures: run npm run textures. Using procedural surfaces.');
  }).catch((error) => console.warn('Photo textures failed, using procedural surfaces:', error));
}

const env = new Environment(scene, renderer);
const post = createPost(renderer, scene, camera, { ao: params.get('ao') !== '0', reflect: params.get('ssr') !== '0', reflectDebug: params.get('ssr') === 'debug' });
const lampLight = new LampLight(renderer);
// Same plane count as the mirror's, so both draw with the same programs.
renderer.clippingPlanes = VIEW_CLIP;
const mirror = new WaterMirror(renderer);
mirror.enabled = params.get('mirror') !== '0';
// A second mirror for a garden pond near the camera (Yuyuan's lake).
const pondMirror = new WaterMirror(renderer, pondMirrorUniforms);
pondMirror.enabled = mirror.enabled;
let motionHold = 0;
let motionOn = false;
let shadowRevision = -1;
let shadowPending = false;
let shadowWait = 0;
let statsTimer = 0;
let frame = 0;
controls.addEventListener('start', () => { motionHold = 0.45; });
// ?adaptive=0 keeps full quality whatever the frame rate.
const quality = params.get('adaptive') === '0' ? null : createQualityGovernor({
  onChange(settings) {
    idleDpr = Math.max(0.75, fullDpr * settings.scale);
    post.setQuality(settings);
    applyResolution();
  },
});
function applyResolution() {
  renderer.setPixelRatio(motionOn ? Math.min(1, idleDpr) : idleDpr);
  renderer.setSize(window.innerWidth, window.innerHeight);
  post.setSize(window.innerWidth, window.innerHeight);
  post.setInteractive(motionOn);
  mirror.scale = motionOn ? 0.5 : 1;
  pondMirror.scale = motionOn ? 0.5 : 1;
}
if (params.has('clouds')) cityUniforms.uCloudCover.value = Number(params.get('clouds')) || 0;

const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 28, 18), createSkyMaterial());
sky.frustumCulled = false;
sky.renderOrder = -1;
scene.add(sky);
// Beyond the area: plain ground in the grey of unbuilt land, out to the horizon haze.
// The city goes on past the compiled area: the plane wears the same city
// carpet as the far terrain, so the horizon is streets, not a grey disc.
const beyondGeo = new THREE.CircleGeometry(30000, 64).rotateX(-Math.PI / 2);
beyondGeo.setAttribute('color', new THREE.Float32BufferAttribute(
  new Float32Array(beyondGeo.getAttribute('position').count * 3).fill(0.5), 3));
const beyond = new THREE.Mesh(beyondGeo, new THREE.MeshStandardMaterial({ color: 0x8a8a86, roughness: 0.95 }));
beyond.receiveShadow = true;
scene.add(beyond);
let waterLevel = 0;
const skyPreset = params.get('sky') || '';
// ?show=1 runs the riverfront towers' light show at any hour, ?show=0 never;
// otherwise it follows the evening clock. The checkbox below only plays or
// pauses the animation.
const showPin = params.get('show') === '1' ? 'on' : params.get('show') === '0' ? 'off' : '';
const showScheme = document.querySelector('#show-scheme');
showScheme.value = params.get('pearl') || '';
if (!showScheme.value) showScheme.value = '';
showScheme.addEventListener('change', () => syncPearlShow(hour, showScheme.value));
const showBox = document.querySelector('#light-show');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
let showOverride = params.get('show');
function setShowPreference() {
  showBox.checked = showOverride === '1' || (showOverride !== '0' && !reducedMotion.matches);
}
setShowPreference();
reducedMotion.addEventListener('change', setShowPreference);
showBox.addEventListener('change', () => { showOverride = showBox.checked ? '1' : '0'; });
const hazeFog = new THREE.Color(0.86, 0.78, 0.74);

const signAtlas = makeSignAtlas();
const signsMat = signMaterial(signAtlas);
const neonMat = neonMaterial();
// ?time=abc used to stop the start-up with NaN everywhere; -3 read as "-3:00".
const askedHour = Number.parseFloat(params.get('time'));
let hour = Number.isFinite(askedHour) ? ((askedHour % 24) + 24) % 24 : 10.5;
if (params.get('night') === '1' && !params.has('time')) hour = 21;
// Midsummer unless asked: long days for the slider. "Now" takes today's date
// in Shanghai, so a winter evening is dark at the right time.
let dayOfYear = Math.min(366, Math.max(1, Math.round(Number(params.get('day')) || 172)));
let dateLabel = '';
let trafficOn = params.get('traffic') !== '0';
let trainsOn = params.get('trains') !== '0';
trafficBox.checked = trafficOn;
trainsBox.checked = trainsOn;
timeInput.value = String(hour);

const keyboard = createKeyboard({
  camera,
  controls,
  onNight: () => document.querySelector('#night').click(),
  onEscape: () => { inspect.hidden = true; },
});
const streets = createStreets({
  scene,
  onReady(roads) {
    streamer.paintRoads(roads);
    applySun(true);
  },
});

const streamer = createStreamer({
  scene,
  getView: () => ({ target: controls.target, camera }),
});

let strollers = null;
let strollerMesh = null;
let strollerSlots = null;
let boats = null;
let boatMesh = null;
let cruiseMesh = null;
let trainMesh = null;
let trainList = [];
let running = false;
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let press = null;

const _sun = new THREE.Vector3();
let litHour = NaN;

// Everything that follows the time of day. It only changes when the hour
// does, or when new lit things (cars, boats, trains) join the scene, so it
// runs then rather than every frame.
function applyTime() {
  litHour = hour;
  const sunPos = sunVector(hour, dayOfYear, 31.23);
  env.setSun(_sun.set(sunPos.x, sunPos.y, sunPos.z));
  const haze = duskHaze(env.elevation, skyPreset);
  cityUniforms.uHaze.value = haze;
  if (haze > 0) env.fogColor.lerp(hazeFog, haze * 0.6);
  syncPearlShow(hour, showScheme.value);
  cityUniforms.uLightShow.value = lightShow(hour, showPin);
  cityUniforms.uSkyGain.value = 1 / env.exposure;
  const night = env.night;
  if (streamer.headMat) streamer.headMat.emissiveIntensity = night * 4;
  syncLandmarkNight(night);
  syncBridgeNight(night);
  syncEmbankmentNight(night);
  signsMat.emissiveIntensity = 0.15 + night * 0.9;
  neonMat.emissiveIntensity = 0.3 + night * 2.2;
  streets.setNight(night);
  if (boatMesh) boatMesh.lampMat.emissiveIntensity = 0.2 + night * 2.4;
  if (cruiseMesh) {
    cruiseMesh.winMat.emissiveIntensity = night * 1.1;
    cruiseMesh.trimMat.emissiveIntensity = 0.03 + night * 2.2;
  }
  if (trainMesh) trainMesh.windows.material.emissiveIntensity = night * 1.2;
  clockEl.textContent = dateLabel + formatHour(hour);
  // Screen readers would read the slider as "10.5".
  timeInput.setAttribute('aria-valuetext', clockEl.textContent);
}

// Per frame: the time-of-day state when the hour moved, then the shadow
// frustum and the height fog, which follow the camera. Returns true when the
// shadow map needs redrawing.
// Phones drop the WebGL context when the GPU is needed elsewhere, and
// drivers reset. three.js uploads geometry and textures again on restore,
// but what was drawn into render targets is gone: the per-frame ones
// (mirror, lamp map, post) redraw by themselves, the sky reflection map and
// the shadow map only when something changes, so they are forced here.
const CONTEXT_LOST = '显卡暂时中断，正在恢复画面…';
renderer.domElement.addEventListener('webglcontextlost', (event) => {
  event.preventDefault();
  statsEl.textContent = CONTEXT_LOST;
});
renderer.domElement.addEventListener('webglcontextrestored', () => {
  env.invalidateSky();
  env.bakeSky();
  renderer.shadowMap.needsUpdate = true;
});

function applySun(force = false) {
  if (force || hour !== litHour) applyTime();
  else env.bakeSky();
  const shadowMoved = env.follow(controls.target, camera);
  post.apply(env, controls.target.y);
  return shadowMoved || force;
}

const _lastCam = new THREE.Vector3();
const _lastTarget = new THREE.Vector3();
let _haveView = false;

function blockCamera() {
  const dist = _lastCam.distanceTo(camera.position);
  if (_haveView && dist >= 0.05) {
    const hit = streamer.collision.distance(_lastCam, camera.position);
    if (hit < dist) {
      const keep = Math.max(0, (hit - 2.8) / dist);
      camera.position.lerpVectors(_lastCam, camera.position, keep);
      if (controls.target.distanceTo(_lastTarget) > 0.02) {
        controls.target.lerpVectors(_lastTarget, controls.target, keep);
      }
    }
  }
  _haveView = true;
  _lastCam.copy(camera.position);
  _lastTarget.copy(controls.target);
}

function showCard(name, detail) {
  inspect.hidden = false;
  // OSM names are free text: set them as text, never as markup.
  const title = document.createElement('h2');
  title.textContent = name;
  const line = document.createElement('p');
  line.textContent = detail;
  inspect.replaceChildren(title, line);
}

function showBuilding(hit) {
  const list = hit.object.userData.buildings;
  const id = hit.object.geometry.getAttribute('aId')?.getX(hit.face.a);
  const info = list?.[id | 0];
  if (!info) { inspect.hidden = true; return; }
  showCard(info.name || '未命名建筑', `${info.kind} · ${info.storeys} 层 · 约 ${Math.round(info.height)} 米`);
}

// Promenade strollers live on the main thread: a few thousand, stepped here,
// packed like the street crowd so only the ones near the camera are drawn.
const STROLLER_RANGE = 650;
const _paint = new THREE.Color();
function packStrollers() {
  if (!strollerSlots) strollerSlots = new Int32Array(strollers.people.length).fill(-1);
  const eye = camera.position;
  let n = 0;
  let repaint = false;
  for (let i = 0; i < strollers.people.length; i++) {
    const pose = personPose(strollers.people[i]);
    const dx = pose.x - eye.x;
    const dy = pose.y - eye.y;
    const dz = pose.z - eye.z;
    if (dx * dx + dy * dy + dz * dz > STROLLER_RANGE * STROLLER_RANGE) continue;
    const y = pose.y + pose.bob;
    setVehicleMatrix(strollerMesh.mesh, n, strollerMesh.dummy, pose.x, y, pose.z, pose.dx, pose.dz);
    strollerMesh.legs.setMatrixAt(n, strollerMesh.dummy.matrix);
    strollerMesh.heads.setMatrixAt(n, strollerMesh.dummy.matrix);
    if (strollerSlots[n] !== i) {
      strollerSlots[n] = i;
      strollerMesh.mesh.setColorAt(n, shirtPaint(i + 7, _paint));
      strollerMesh.legs.setColorAt(n, pantsPaint(i + 3, _paint));
      repaint = true;
    }
    n += 1;
  }
  strollerMesh.mesh.count = strollerMesh.legs.count = strollerMesh.heads.count = n;
  for (const mesh of [strollerMesh.mesh, strollerMesh.legs, strollerMesh.heads]) mesh.instanceMatrix.needsUpdate = true;
  if (repaint) {
    strollerMesh.mesh.instanceColor.needsUpdate = true;
    strollerMesh.legs.instanceColor.needsUpdate = true;
  }
}

// Manifests from before presets were compiled in: the Bund area.
function presetsFor(bounds) {
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cz = (bounds.minZ + bounds.maxZ) / 2;
  return [
    ['overview', '俯瞰', [cx, Math.max(700, (bounds.maxX - bounds.minX) * 0.55), cz + 420], [cx, 12, cz]],
    ['bund', '外滩', [-180, 150, 220], [80, 30, -40]],
    ['lujiazui', '陆家嘴', [420, 220, 280], [180, 80, -30]],
  ];
}

function flyTo(position, target) {
  camera.position.set(position[0], position[1], position[2]);
  controls.target.set(target[0], target[1], target[2]);
  controls.update();
  // A jump is not a walk: the collision check starts again from here.
  _haveView = false;
}

let indexLoaded = false;

async function boot() {
  let index;
  try {
    const res = await fetch(`${base}tiles/index.json`);
    if (!res.ok) throw new Error('missing index');
    index = await res.json();
    if (!index.areas?.length) throw new Error('empty index');
    indexLoaded = true;
  } catch {
    gate.hidden = false;
    statsEl.textContent = '尚未编译城市数据';
    applySun();
    renderer.setAnimationLoop(() => post.render());
    return;
  }
  const areaId = params.get('area') || index.areas[0].id;
  if (!index.areas.some((item) => item.id === areaId)) {
    // A mistyped ?area= used to land on "no city data compiled yet".
    const known = index.areas.map((item) => `${item.id}（${item.name}）`).join('、');
    const error = new Error(`unknown area ${areaId}`);
    error.problem = ['没有这个区域', `地址里的 area=${areaId} 还没有编译过。已有的区域：${known}。把地址里的 area 换成其中一个，或者去掉它。`];
    throw error;
  }
  const city = await loadCity(areaId, base);
  if (city.manifest.landmarks?.some(({ id }) => id === 'pearl' || id === 'shanghai')) {
    document.querySelector('#show-option').hidden = false;
  }
  subtitle.textContent = city.manifest.name;
  document.title = `${city.manifest.name} · 上海三维`;
  credit.innerHTML = `${city.manifest.attribution.osm}<br>${city.manifest.attribution.dem}<br>照片纹理 Poly Haven · ambientCG (CC0)<br>做法来自 <a href="https://github.com/jeantimex/tokyo">jeantimex/tokyo</a>`;

  // Place the camera first, so the first tiles requested are the ones in view.
  const presetHost = document.querySelector('#presets');
  const presets = (city.manifest.presets?.length ? city.manifest.presets : presetsFor(city.manifest.bounds).map(([id, name, position, target]) => ({
    id, name, position, target,
  })));
  // The Bund faces east, so it is in its own shadow all afternoon; films shoot
  // it in the morning from the Lujiazui bank. This view sets the clock too.
  const customs = city.manifest.landmarks?.find((item) => item.id === 'customs');
  if (customs) {
    presets.push({
      id: 'bundmorning',
      name: '外滩清晨',
      position: [customs.x + 540, 24, customs.z - 100],
      target: [customs.x - 20, customs.y + 20, customs.z - 190],
      hour: 8.5,
    });
  }
  const applyPreset = (preset) => {
    flyTo(preset.position, preset.target);
    if (preset.hour != null) {
      followClock = false;
      hour = preset.hour;
      timeInput.value = String(hour);
      applySun();
    }
  };
  const wanted = params.get('view');
  const initial = presets.find((item) => item.id === wanted) || presets[0] || city.manifest.view;
  const triple = (key) => {
    const v = (params.get(key) || '').split(',').map(Number);
    return v.length === 3 && v.every(Number.isFinite) ? v : null;
  };
  const cam = triple('cam');
  if (cam) flyTo(cam, triple('look') || initial.target);
  else if (initial?.position) {
    flyTo(initial.position, initial.target);
    // An explicit ?time= wins over the view's own hour.
    if (initial.hour != null && !params.has('time') && !params.has('night')) applyPreset(initial);
  }
  for (const preset of presets) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = preset.name;
    button.addEventListener('click', () => applyPreset(preset));
    presetHost.appendChild(button);
  }

  await streamer.start(city, signAtlas);
  beyond.material = streamer.carpetMat;
  waterLevel = city.manifest.waterLevel ?? streamer.heightAt(0, 0);
  let lowest = Infinity;
  for (const h of city.terrain.heights) if (h < lowest) lowest = h;
  beyond.position.y = Math.min(waterLevel, lowest) - 1.5;
  // A skyline of plain blocks past the compiled area, kept off the Huangpu,
  // whose course is traced to the edge and carried on as a strip of water.
  const bounds = city.manifest.bounds;
  const river = city.manifest.riverCenter || [];
  const isWet = (x, z) => streamer.heightAt(x, z) < waterLevel + 0.2;
  const rivers = river.length > 4 && params.get('outskirts') !== '0'
    ? [traceRiverExit(river[0], river[3], isWet, bounds), traceRiverExit(river.at(-1), river.at(-4), isWet, bounds)]
    : [];
  if (bounds && params.get('outskirts') !== '0') {
    scene.add(createOutskirts(outskirtsLayout(bounds, rivers), beyond.position.y));
    const ribbon = new THREE.Mesh(riverRibbon(rivers, waterLevel - 0.05), streamer.carpetMat);
    ribbon.name = 'outskirts-river';
    scene.add(ribbon);
  }

  strollers = createPromenade([
    ...promenadeLanes(city.manifest.embankments, city.terrain, waterLevel),
    ...shopStreetLanes(city.manifest.shopStreets, (x, z) => streamer.heightAt(x, z)),
  ], { count: 3400 });
  if (strollers.people.length) {
    strollerMesh = createPersonFleet(strollers.people.length);
    scene.add(strollerMesh.mesh, strollerMesh.legs, strollerMesh.heads);
  }
  boats = createBoats(waterLevel, city.manifest.riverCenter, {
    overWater: (x, z) => streamer.heightAt(x, z) < waterLevel - 0.2,
  });
  // Launches and cruise boats are separate fleets; every boat keeps a wake.
  boatMesh = createBoatFleet(boats.length);
  boatMesh.body.count = boatMesh.glass.count = boatMesh.lamps.count = boats.filter((b) => !b.cruise).length;
  scene.add(boatMesh.body, boatMesh.glass, boatMesh.lamps, boatMesh.wake);
  const cruising = boats.filter((b) => b.cruise).length;
  if (cruising) {
    cruiseMesh = createCruiseFleet(cruising);
    scene.add(cruiseMesh.body, cruiseMesh.windows, cruiseMesh.trim);
  }
  const lines = prepareLines(city.rails);
  trainList = createTrains(lines);
  if (trainList.length) {
    const carriageCount = trainList.reduce((s, t) => s + t.line.carriages, 0);
    trainMesh = createTrainMesh(carriageCount);
    const color = new THREE.Color();
    let cursor = 0;
    for (const train of trainList) {
      for (let i = 0; i < train.line.carriages; i++) {
        color.setHex(train.line.color);
        trainMesh.mesh.setColorAt(cursor, color);
        cursor += 1;
      }
    }
    trainMesh.mesh.instanceColor.needsUpdate = true;
    scene.add(trainMesh.mesh, trainMesh.windows);
  }
  running = true;
  applySun(true);

  // Street traffic waits for the road graph, which the worker fetches and
  // parses itself behind the first frames.
  await new Promise((resolve) => requestAnimationFrame(resolve));
  const {
    originX, originZ, step, cols, rows,
  } = city.terrain;
  streets.start(new URL(`${city.root}roads.json`, location.href).href, {
    originX, originZ, step, cols, rows,
  }, inBundFrame(city.manifest.origin) ? BUND_CROWD : CENTRED_CROWD);
  applySun(true);
  // Compile every material now rather than when it first comes into view.
  // The mirror draws the same scene with the same programs as the view.
  warmShaders(renderer, scene, [
    { camera },
    { scene: lampWarmScene(), camera: lampLight.camera },
  ]);
}

// The frame loop picks up a new hour, so the shadow redraw is not lost.
timeInput.addEventListener('input', () => { hour = Number(timeInput.value); followClock = false; });
// 上海此刻 keeps following the clock, so a page left open turns to dusk on
// time, until the slider or the day/night button sets an hour by hand.
// ?time=now opens the page as if 上海此刻 had been pressed, for a screen
// left on a wall.
let followClock = params.get('time') === 'now';
let clockCheck = 0;
function readClock() {
  const now = shanghaiClock();
  // A whole minute at a time: the shadows are redrawn when the hour changes.
  hour = now.hour;
  if (now.dayOfYear !== dayOfYear) litHour = NaN;
  dayOfYear = now.dayOfYear;
  dateLabel = `${now.month}月${now.day}日 `;
  timeInput.value = String(hour);
}
if (followClock) readClock();
document.querySelector('#now').addEventListener('click', () => {
  followClock = true;
  readClock();
  litHour = NaN;
});
document.querySelector('#night').addEventListener('click', () => {
  followClock = false;
  hour = hour > 16 || hour < 6 ? 10.5 : 21;
  timeInput.value = String(hour);
});
trafficBox.addEventListener('change', () => { trafficOn = trafficBox.checked; });
trainsBox.addEventListener('change', () => { trainsOn = trainsBox.checked; });

function onResize() {
  // A collapsed frame (a hidden iframe, a minimised pop-up) has no height:
  // keep the last view rather than an infinite aspect ratio.
  if (!window.innerWidth || !window.innerHeight) return;
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  // Browser zoom and moving to another screen change the pixel ratio.
  fullDpr = Math.min(window.devicePixelRatio || 1, 1.5);
  idleDpr = Math.max(0.75, fullDpr * (quality?.settings.scale ?? 1));
  applyResolution();
}
window.addEventListener('resize', onResize);
// Dragging the window to a screen with another pixel ratio sends no resize.
(function watchPixelRatio() {
  window.matchMedia?.(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
    .addEventListener('change', () => { onResize(); watchPixelRatio(); }, { once: true });
}());
// A left click or a one-finger tap picks; a drag, a right-button turn or a
// gesture with more than one finger down does not.
const downPointers = new Set();
renderer.domElement.addEventListener('pointerdown', (event) => {
  // The first pointer of a new gesture: a lift that never arrived must not
  // leave a stale pointer behind and block every later tap.
  if (event.isPrimary) downPointers.clear();
  downPointers.add(event.pointerId);
  press = downPointers.size === 1 && event.button === 0 ? [event.clientX, event.clientY, event.pointerId] : null;
});
const lift = (event) => { downPointers.delete(event.pointerId); };
renderer.domElement.addEventListener('pointercancel', (event) => { lift(event); press = null; });
renderer.domElement.addEventListener('pointerup', (event) => {
  lift(event);
  if (!press || press[2] !== event.pointerId) return;
  const dx = event.clientX - press[0];
  const dy = event.clientY - press[1];
  press = null;
  if (dx * dx + dy * dy > 16) return;
  pointer.x = (event.clientX / window.innerWidth) * 2 - 1;
  pointer.y = -(event.clientY / window.innerHeight) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
  const picked = pick(raycaster, streamer);
  if (picked?.landmark) showCard(picked.landmark.name, `地标 · 约 ${Math.round(picked.landmark.h)} 米`);
  else if (picked?.building) showBuilding(picked.building);
  else inspect.hidden = true;
});

const _pose = {};
const _trainPoses = [];
const trainDummy = new THREE.Object3D();
const clock = new THREE.Timer();
let streamTimer = 0;
applySun();
boot().catch((error) => {
  console.error(error);
  if (Array.isArray(error?.problem)) { showProblem(...error.problem); return; }
  // Past the index there is data on disk: "nothing compiled yet" would mislead.
  if (indexLoaded) {
    showProblem('城市数据加载失败', `${error?.message || error}。确认开发服务器还在运行、数据编译完整，然后刷新页面。`);
    return;
  }
  gate.hidden = false;
  statsEl.textContent = error.message;
});

renderer.setAnimationLoop(() => {
  clock.update();
  const frameDt = clock.getDelta();
  const dt = Math.min(0.05, frameDt);
  cityUniforms.uTime.value += dt;
  if (running && env.night > 0 && showBox.checked && !document.hidden) {
    cityUniforms.uShowCycle.value = advanceShow(cityUniforms.uShowCycle.value, frameDt);
  }
  if (followClock && (clockCheck += frameDt) > 20) {
    clockCheck = 0;
    readClock();
  }
  const moved = controls.update();
  keyboard.move(dt);
  blockCamera();
  if (keyboard.active || moved) motionHold = 0.35;
  else motionHold = Math.max(0, motionHold - dt);
  const interactive = motionHold > 0;
  const wasMotion = motionOn;
  if (interactive !== motionOn) {
    motionOn = interactive;
    applyResolution();
  }
  if (running && quality) quality.sample(frameDt, !motionOn);
  if (running) {
    streamTimer += dt;
    if (streamTimer > 0.25) {
      streamer.update();
      streamTimer = 0;
    }
    const simDt = motionOn ? dt * 2 : dt;
    const simStep = !motionOn || (frame & 1) === 0;
    if (trafficOn && simStep) streets.request(simDt);
    if (boats && trafficOn) stepBoats(boats, dt);
    if (strollerMesh) {
      if (trafficOn && simStep) stepCrowd(strollers, simDt);
      if (simStep) packStrollers();
    }
    if (trainsOn) stepTrains(trainList, dt);
    streets.pack(camera.position);
    if (boatMesh && boats) {
      let launch = 0;
      let cruise = 0;
      for (let i = 0; i < boats.length; i++) {
        const boat = boats[i];
        const pose = boatPose(boat, _pose);
        if (boat.cruise && cruiseMesh) {
          const s = (0.9 + (cruise % 3) * 0.08) * pose.fade;
          // One matrix per boat, shared by its parts.
          setVehicleMatrix(cruiseMesh.body, cruise, cruiseMesh.dummy, pose.x, pose.y, pose.z, pose.dx, pose.dz, s);
          cruiseMesh.windows.setMatrixAt(cruise, cruiseMesh.dummy.matrix);
          cruiseMesh.trim.setMatrixAt(cruise, cruiseMesh.dummy.matrix);
          setVehicleMatrix(boatMesh.wake, i, boatMesh.dummy, pose.x, pose.y, pose.z, pose.dx, pose.dz, 2.2 * s);
          cruise += 1;
          continue;
        }
        const boatScale = (0.78 + (launch % 5) * 0.11) * pose.fade;
        setVehicleMatrix(boatMesh.body, launch, boatMesh.dummy, pose.x, pose.y, pose.z, pose.dx, pose.dz, boatScale);
        boatMesh.glass.setMatrixAt(launch, boatMesh.dummy.matrix);
        boatMesh.lamps.setMatrixAt(launch, boatMesh.dummy.matrix);
        boatMesh.wake.setMatrixAt(i, boatMesh.dummy.matrix);
        launch += 1;
      }
      if (cruiseMesh) {
        for (const mesh of [cruiseMesh.body, cruiseMesh.windows, cruiseMesh.trim]) mesh.instanceMatrix.needsUpdate = true;
      }
      for (const mesh of [boatMesh.body, boatMesh.glass, boatMesh.lamps, boatMesh.wake]) mesh.instanceMatrix.needsUpdate = true;
    }
    if (trainMesh) {
      let cursor = 0;
      for (let t = 0; t < trainList.length; t++) {
        _trainPoses[t] = trainPoses(trainList[t], _trainPoses[t]);
        for (const pose of _trainPoses[t]) {
          setVehicleMatrix(trainMesh.mesh, cursor, trainDummy, pose.x, pose.y, pose.z, pose.dx, pose.dz);
          trainMesh.windows.setMatrixAt(cursor, trainDummy.matrix);
          cursor += 1;
        }
      }
      trainMesh.mesh.instanceMatrix.needsUpdate = true;
      trainMesh.windows.instanceMatrix.needsUpdate = true;
    }
    statsTimer += dt;
    if (statsTimer > 0.5) {
      statsTimer = 0;
      const phase = env.night < 0.35 ? '白天' : env.dark < 0.75 ? '黄昏' : '夜晚';
      const failing = streamer.failingCount ? ` · ${streamer.failingCount} 个街区加载失败，稍后重试` : '';
      const reduced = quality?.level ? ` · 画质 ${Math.round(quality.settings.scale * 100)}%${quality.settings.ao ? '' : ' 无AO'}` : '';
      if (renderer.getContext().isContextLost()) statsEl.textContent = CONTEXT_LOST;
      else statsEl.textContent = `${phase} · 街区 ${streamer.loadedCount} / ${streamer.total} · 车辆 ${streets.count} · 列车 ${trainList.length}${reduced}${failing}`;
    }
  }
  // An unload and a load between frames can leave the count unchanged.
  if (applySun() || streamer.tileRevision !== shadowRevision) shadowPending = true;
  shadowWait = Math.max(0, shadowWait - dt);
  // Until the first shadow pass the sun has no shadow map, and every lit
  // material would sample an unbound depth texture (a GL error per draw).
  if (!env.sun.shadow.map) renderer.shadowMap.needsUpdate = true;
  else if (!interactive && (wasMotion || (shadowWait <= 0 && shadowPending))) {
    renderer.shadowMap.needsUpdate = true;
    shadowRevision = streamer.tileRevision;
    shadowPending = false;
    shadowWait = 0.35;
  }
  if (!motionOn || (frame & 1) === 0) lampLight.update(controls.target, camera.position, env.night);
  mirror.update(scene, camera, running && streamer.hasWater ? waterLevel : null);
  pondMirror.update(scene, camera, running ? streamer.nearestPond(camera.position.x, camera.position.z) : null);
  post.render(dt);
  frame += 1;
});

window.__app = { scene, camera, controls, renderer, env, post, streamer, lampLight, mirror, pondMirror, cityUniforms, flyTo, packStrollers: () => strollerMesh && packStrollers() };
