import * as THREE from 'three';
import { FACADE_LAYERS, GROUND_LAYERS, WALL_LAYERS } from '../shared/textures.js';
import { photoUniforms } from './textures.js';

export const cityUniforms = {
  uNight: { value: 0 },
  uDark: { value: 0 },
  uDay: { value: 1 },
  uTime: { value: 0 },
  uSunDir: { value: new THREE.Vector3(0.4, 0.8, 0.2) },
  uSunGlint: { value: new THREE.Color(0, 0, 0) },
  uSky: { value: new THREE.Color(0.17, 0.33, 0.62) },
  uHorizon: { value: new THREE.Color(0.68, 0.76, 0.85) },
  // Sky colours are display values; this brings them into scene radiance.
  uSkyGain: { value: 1 },
  uWarm: { value: 0 },
  uCloudCover: { value: 0 },
  uHaze: { value: 0 },
  uShowScheme: { value: 0 },
  uShowNext: { value: 0 },
  uShowFade: { value: 0 },
  uShowPhase: { value: 0 },
  // The Pearl's current colour, and 0..1 for how far the riverfront towers
  // have joined its show (src/shared/sun.js lightShow).
  uShowRGB: { value: new THREE.Color(1, 0.1, 0.3) },
  uLightShow: { value: 0 },
  uShowCycle: { value: 0 },
  uNightBlue: { value: 0.35 },
  uLampOn: { value: 0 },
  uLampMap: { value: null },
  uLampRect: { value: new THREE.Vector4(0, 0, 1, 0) },
  uMirror: { value: null },
  uMirrorMatrix: { value: new THREE.Matrix4() },
  uMirrorOn: { value: 0 },
};

const NOISE = /* glsl */`
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), f.x), f.y);
}
float box(float x, float a, float b, float w) {
  return smoothstep(a - w, a + w, x) - smoothstep(b - w, b + w, x);
}
// A pulse [a, b) repeating every 1, box-filtered over a footprint w: its exact
// coverage of the pixel. Unlike box() it tends to the duty cycle b - a as the
// period shrinks below a pixel, so a far grid settles instead of shimmering.
float pulseSum(float x, float a, float b) { return floor(x) * (b - a) + clamp(fract(x) - a, 0.0, b - a); }
float pulse(float x, float a, float b, float w) {
  w = max(w, 1e-4);
  return (pulseSum(x + 0.5 * w, a, b) - pulseSum(x - 0.5 * w, a, b)) / w;
}
// A periodic line drawn with fixed-width smoothsteps aliases once its period
// nears a pixel. Fade it to its mean over the period first; t is the
// line's coordinate in periods.
float settle(float line, float mean, float t) {
  return mix(line, mean, smoothstep(0.25, 0.6, fwidth(t)));
}
vec3 hue(float h) { return clamp(abs(fract(h + vec3(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0) - 1.0, 0.0, 1.0); }
`;

// Street lamps and headlights are drawn from straight above into a light map
// (lamplight.js); every surface facing the sky takes its lamp light from it.
const LAMP_PARS = /* glsl */`
uniform float uLampOn;
uniform sampler2D uLampMap;
uniform vec4 uLampRect;
`;
const LAMP_READ = /* glsl */`
#include <lights_fragment_end>
if (uLampOn > 0.5) {
  vec2 lampUv = vec2(vWorld.x - uLampRect.x, uLampRect.y - vWorld.z) / (2.0 * uLampRect.z) + 0.5;
  vec2 lampEdge = smoothstep(vec2(0.0), vec2(0.04), lampUv) * (1.0 - smoothstep(vec2(0.96), vec2(1.0), lampUv));
  float lampUp = smoothstep(0.25, 0.7, normalize(vWn).y);
  reflectedLight.directDiffuse += texture2D(uLampMap, lampUv).rgb * lampEdge.x * lampEdge.y * lampUp * material.diffuseColor;
}
`;

// ---------------------------------------------------------------- photo textures
// Detail photos (textures.js) are divided by their mean colour, so they carry the
// pattern of tile, brick or stone while the surface keeps its own colour. Their
// normal maps go through a screen-space tangent frame, so no tangents are stored.
const glf = (n) => (Number.isInteger(n) ? `${n}.0` : String(+n.toFixed(6)));
const layerConsts = (prefix, layers) => layers.map((l, i) => `const float ${prefix}_${l.key.toUpperCase()} = ${glf(i)};`).join('\n');
const PHOTO_PARS = /* glsl */`
uniform float uPhotoOn;
vec2 gUv = vec2(0.0);
vec3 gNt = vec3(0.0, 0.0, 1.0);
float gNs = 0.0;
vec3 photoNormal(vec3 n, vec3 eye, vec2 uv, vec3 m) {
  vec3 q0 = dFdx(eye), q1 = dFdy(eye);
  vec2 st0 = dFdx(uv), st1 = dFdy(uv);
  vec3 q1perp = cross(q1, n), q0perp = cross(n, q0);
  vec3 T = q1perp * st0.x + q0perp * st1.x;
  vec3 B = q1perp * st0.y + q0perp * st1.y;
  float det = max(dot(T, T), dot(B, B));
  float s = det == 0.0 ? 0.0 : inversesqrt(det);
  return normalize(T * (m.x * s) + B * (m.y * s) + n * m.z);
}
// the photos are stored top row first and sampled with v growing downwards
vec3 readNormal(sampler2DArray map, vec2 uv, float layer) {
  vec3 m = texture(map, vec3(uv, layer)).xyz * 2.0 - 1.0;
  return vec3(m.x, -m.y, m.z);
}
`;
const PHOTO_NORMAL = /* glsl */`
#include <normal_fragment_maps>
normal = photoNormal(normal, -vViewPosition, gUv, normalize(mix(vec3(0.0, 0.0, 1.0), gNt, gNs)));
`;

const WORLD_VERT_PARS = 'varying vec3 vWorld;\nvarying vec3 vWn;';
const WORLD_VERT_SET = 'vWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvWn = normalize(mat3(modelMatrix) * objectNormal);';

// ---------------------------------------------------------------- facade
// Windows are laid out per wall: vWall.x is metres along the wall and vWall.y
// its length, so every wall holds a whole number of bays and corners never cut
// through a window. Edges are anti-aliased with screen derivatives; when a
// window shrinks to a pixel or two the grid fades to its average.
const FACADE_PARS = /* glsl */`
uniform float uNight;
uniform float uDark;
uniform float uTime;
uniform float uNightBlue;
uniform float uShowScheme;
uniform vec3 uShowRGB;
uniform float uLightShow;
uniform float uShowPhase;
uniform vec3 uSunDir;
uniform vec3 uSunGlint;
varying float vSeed;
varying float vBase;
varying float vTop;
varying float vKind;
varying vec3 vWall;
${WORLD_VERT_PARS}
float gRough, gMetal;
vec3 gEmissive = vec3(0.0);
// how much of this pixel is mirror glass, for the screen-space reflection pass
float gMirror = 0.0;
vec3 gGlint = vec3(0.0);
uniform sampler2DArray uWallAlb;
uniform sampler2DArray uWallNor;
uniform sampler2DArray uFacade;
uniform vec3 uWallMean[${WALL_LAYERS.length}];
uniform vec2 uWallScale[${WALL_LAYERS.length}];
${layerConsts('W', WALL_LAYERS)}
${PHOTO_PARS}
${NOISE}
// Which photo a building wears: a detail layer for plain walls (and the parapet of
// photo-facade towers), and optionally a whole-facade photo with its own windows.
void pickPhoto(float kind, float height, float sf, bool glassy, out float layer, out float photo) {
  float p = fract(sf * 7.31), q = fract(sf * 13.7);
  photo = -1.0;
  if (kind > 5.5) layer = W_STONE;
  else if (glassy) { layer = W_CONCRETE; photo = p < 0.55 ? 0.0 : 1.0; }
  else if (kind > 1.5 && kind < 3.5) {
    layer = q < 0.5 ? W_CONCRETE : W_CLADDING;
    if (height > 60.0 && p < 0.55) photo = p < 0.28 ? 0.0 : 1.0;
    else if (height > 12.0 && p > 0.7) photo = 3.0;
  } else if (kind > 0.5 && kind < 1.5) {
    if (height < 13.0) layer = p < 0.45 ? W_BRICK_MIXED : p < 0.7 ? W_BRICK : W_PLASTER;
    else {
      layer = q < 0.6 ? W_TILE : W_MOSAIC;
      if (p < 0.16) photo = 2.0;
    }
  } else if (kind > 3.5 && kind < 4.5) layer = p < 0.6 ? W_METAL : W_CONCRETE;
  else if (kind > 4.5) layer = W_CONCRETE;
  else if (height > 30.0) layer = p < 0.5 ? W_TILE : W_CONCRETE;
  else layer = p < 0.45 ? W_PLASTER : p < 0.7 ? W_BRICK_MIXED : p < 0.85 ? W_MOSAIC : W_CONCRETE;
}
// Brick keeps the colour of the photographed brick; other layers take the building's.
float ownColour(float layer) {
  return layer == W_BRICK ? 0.85 : layer == W_BRICK_MIXED ? 0.75 : layer == W_STONE ? 0.25 : 0.0;
}
`;

// Each facade photo dictates the window grid: storey height, bay width and opening.
const FACADE_GRID = FACADE_LAYERS.map((l, i) => `if (photo == ${glf(i)}) { floorH = ${glf(l.floor)}; pitch = ${glf(l.floor * l.aspect)}; r = vec4(${l.win.map(glf).join(', ')}); pgrid = vec4(${glf(l.grid[0])}, ${glf(l.grid[1])}, ${glf(l.offset[0])}, ${glf(l.offset[1])}); }`).join('\n      else ');

const FACADE_MAIN = /* glsl */`
{
  vec3 gN = normalize(vWn);
  vec3 gT = abs(gN.y) > 0.95 ? vec3(1.0, 0.0, 0.0) : normalize(cross(vec3(0.0, 1.0, 0.0), gN));
  vec3 gB = cross(gN, gT);
  float height = max(vTop - vBase, 0.5);
  float v = vWorld.y - vBase;
  float kind = floor(vKind + 0.5);
  // Interpolated per-building constants drift by a few ulps; hash only integers.
  float seed = floor(vSeed + 0.5);
  float sf = seed / 997.0;
  bool isRoof = vWall.y < 0.0;
  // vWall.z: odd = glass curtain wall; twos carry a named tower's night style
  // (src/shared/towers.js): 1 media wall, 2 white, 3 blue outline, 4 gold crown.
  float wallFlag = floor(vWall.z + 0.5);
  float namedNight = floor(wallFlag * 0.5 + 0.01);
  bool glassy = mod(wallFlag, 2.0) > 0.5 || kind > 4.5 && kind < 5.5;
  vec3 wall = pow(diffuseColor.rgb, vec3(2.2));
  vec3 rawCol = wall;
  vec2 st = isRoof ? vWorld.xz : vec2(vWall.x, vWorld.y);
    wall *= 0.9 + 0.2 * vnoise(st * 0.11 + seed * 0.37);
    wall *= 0.95 + 0.1 * vnoise(st * vec2(1.7, 3.1) + seed);
    float blot = vnoise(st * 0.028 + seed * 0.17);
    wall *= 0.84 + 0.32 * blot;
  gRough = 0.86; gMetal = 0.0;

  float layer = -1.0, photo = -1.0, gGrime = 1.0;
  float bundCorn = 0.0, bundGraze = 0.0, bundTop = 0.0;
  if (uPhotoOn > 0.5) {
    pickPhoto(kind, height, sf, glassy, layer, photo);
    if (isRoof) { layer = W_ROOF; photo = -1.0; }
    int li = int(layer);
    vec2 repeat = kind > 5.5 ? vec2(1.0) : mix(vec2(0.68), vec2(1.42), fract(sf * vec2(2.3, 6.1)));
    gUv = (isRoof ? vec2(vWorld.x, -vWorld.z) : vec2(vWall.x, -v)) * uWallScale[li] * repeat + fract(sf * vec2(13.1, 7.7));
    if (kind < 5.5) gUv.x += step(0.5, fract((v + seed) / 14.0)) * 0.5;
    vec3 tex = texture(uWallAlb, vec3(gUv, layer)).rgb;
    wall = mix(wall * tex / uWallMean[li], tex * (0.9 + 0.2 * vnoise(st * 0.11 + seed * 0.37)), ownColour(layer));
    gNt = readNormal(uWallNor, gUv, layer);
    gNs = 1.0;
  }

  if (isRoof) {
    if (gN.y > 0.62) {
      // concrete roofs: lighter and greyer than the walls, with patched membranes
      float patchy = vnoise(vWorld.xz * 0.18 + seed);
      wall = mix(wall, vec3(dot(wall, vec3(0.3, 0.59, 0.11))) * vec3(1.0, 0.99, 0.97), 0.55) * (0.5 + 0.18 * patchy);
      gRough = 0.92;
    }
  } else {
    if (!glassy) {
      // rain streaks, a dirty base, run-off under the roofline
      float streak = vnoise(vec2(st.x * 2.2, st.y * 0.13 + seed * 0.4));
      float grime = smoothstep(0.55, 0.95, streak) * 0.1
        + (1.0 - smoothstep(0.0, 1.6, v)) * 0.12
        + smoothstep(height - 2.5, height, v) * streak * 0.14;
      wall *= 1.0 - grime;
      gGrime = 1.0 - grime;
    }
    // Bund ashlar: rusticated base, a cornice each floor, warm floodlight from the promenade.
    if (kind > 5.5) {
      vec3 buff = vec3(0.58, 0.48, 0.38);
      float grain = 0.9 + 0.14 * vnoise(st * vec2(0.42, 0.9) + seed);
      wall = mix(wall, buff, 0.66) * grain;
      float course = smoothstep(0.72, 0.94, fract(v * 1.7));
      float podium = 1.0 - smoothstep(0.0, 8.0, v);
      wall *= mix(1.0, 0.62, podium * (0.45 + 0.55 * course));
      float pierA = smoothstep(0.86, 0.98, fract(vWall.x / 6.4));
      wall = mix(wall, wall * vec3(0.78, 0.74, 0.68), pierA * 0.7);
      float corn = smoothstep(0.82, 0.94, fract(v / 4.4));
      wall *= 1.0 - corn * 0.5;
      wall += vec3(0.05, 0.04, 0.028) * corn * 0.35;
      bundGraze = pow(1.0 - smoothstep(0.0, max(height * 0.72, 8.0), v), 1.35);
      bundCorn = corn;
      bundTop = smoothstep(height - 2.4, height - 0.35, v);
    }
  }
  if (!isRoof && height > 80.0 && kind > 1.5 && kind < 5.5) {
    float style = mod(seed, 6.0);
    if (style < 0.5) {
      wall = mix(wall, vec3(0.36, 0.50, 0.64), 0.82);
      gRough = 0.16;
      gMetal = 0.62;
    } else if (style < 1.5) {
      wall = mix(wall, vec3(0.72, 0.60, 0.48), 0.82);
      gRough = 0.58;
      gMetal = 0.05;
    } else if (style < 2.5) {
      wall = mix(wall, vec3(0.46, 0.54, 0.52), 0.76);
      gRough = 0.4;
      gMetal = 0.16;
    } else if (style < 3.5) {
      wall = mix(wall, vec3(0.76, 0.80, 0.82), 0.84);
      gRough = 0.16;
      gMetal = 0.52;
    } else if (style < 4.5) {
      wall = mix(wall, vec3(0.82, 0.78, 0.70), 0.86);
      gRough = 0.62;
      gMetal = 0.04;
    } else {
      wall = mix(wall, vec3(0.24, 0.34, 0.48), 0.84);
      gRough = 0.18;
      gMetal = 0.58;
    }
  }
  // Yuyuan's Ming-Qing buildings (kind 7): white plaster between red-brown
  // posts, lattice windows, lattice shopfronts on the ground floor, grey
  // tile roofs. The eave tubes and lanterns (wall marker -2) light up in
  // their own colour at night, as on the bazaar's evening outline.
  bool classical = kind > 6.5;
  if (classical) {
    if (vWall.y < -1.5) {
      // By day the tubes are dark fittings on the tile; lanterns stay red.
      bool lantern = rawCol.g < 0.05;
      wall = lantern ? rawCol * 0.45 : vec3(0.06, 0.06, 0.065);
      gEmissive += rawCol * uNight * 2.4;
      gRough = 0.5;
    } else if (isRoof) {
      vec2 across = normalize(vec2(-gN.z, gN.x) + vec2(1e-4, 0.0));
      float rib = smoothstep(0.16, 0.32, abs(fract(dot(vWorld.xz, across) / 0.34) - 0.5));
      wall = rawCol * mix(0.55, 1.05, rib) * (0.88 + 0.24 * vnoise(vWorld.xz * 0.35 + seed));
      if (gN.y < -0.5) wall = vec3(0.13, 0.05, 0.03);
      gRough = 0.78;
    } else {
      float fh = 3.6;
      float row = floor(v / fh);
      float fy = fract(v / fh);
      float bay = 3.4;
      float bayId = floor(vWall.x / bay);
      float fx = fract(vWall.x / bay);
      float post = 1.0 - step(0.06, fx) * step(fx, 0.94);
      float beam = step(0.86, fy) + (1.0 - step(0.05, fy));
      vec3 plaster = rawCol * (0.92 + 0.12 * vnoise(st * 0.4 + seed));
      vec3 timber = vec3(0.22, 0.06, 0.035);
      vec3 col = plaster;
      float open = 0.0;
      float lattice = 0.0;
      if (row < 0.5) {
        open = step(0.08, fy) * step(fy, 0.84) * (1.0 - post);
        vec2 lp = fract(vec2(vWall.x, v) / 0.3);
        lattice = 1.0 - step(0.14, lp.x) * step(0.14, lp.y);
        col = mix(vec3(0.36, 0.11, 0.06), vec3(0.07, 0.05, 0.04), open * (1.0 - lattice));
      } else {
        open = step(0.3, fy) * step(fy, 0.74) * step(0.2, fx) * step(fx, 0.8);
        vec2 lp = fract(vec2(vWall.x, v) / 0.24);
        lattice = 1.0 - step(0.16, lp.x) * step(0.16, lp.y);
        col = mix(plaster, mix(vec3(0.3, 0.09, 0.05), vec3(0.62, 0.52, 0.38), 1.0 - lattice), open);
      }
      col = mix(col, timber, clamp(max(post, beam), 0.0, 1.0));
      wall = col;
      float on = step(0.22, hash12(vec2(bayId, row) + seed));
      gEmissive += vec3(1.0, 0.66, 0.34) * open * (1.0 - lattice) * on * uNight * (row < 0.5 ? 1.8 : 1.0);
      gRough = 0.82;
    }
  }
  diffuseColor.rgb = wall;

  if (!classical && !isRoof && v > 0.0 && v < height - 0.6) {
    float floorH = 3.35, pitch = 3.9;
    vec4 r = vec4(0.14, 0.86, 0.3, 0.82);
    float office = 0.0;
    if (kind < 0.5) { floorH = 3.4; pitch = 4.2; r = vec4(0.22, 0.78, 0.32, 0.8); }
    else if (kind < 1.5) { floorH = 3.0; pitch = 3.3; r = vec4(0.16, 0.84, 0.3, 0.8); }
    else if (kind < 2.5) { floorH = 3.9; pitch = 3.0; r = vec4(0.08, 0.92, 0.28, 0.86); office = 1.0; }
    else if (kind < 3.5) { floorH = 3.8; pitch = 3.6; r = vec4(0.12, 0.88, 0.3, 0.82); office = 1.0; }
    else if (kind < 4.5) { floorH = 5.2; pitch = 6.5; r = vec4(0.3, 0.7, 0.55, 0.8); }
    else if (kind < 5.5) { office = 1.0; }
    else { floorH = 3.5 + mod(seed, 3.0) * 0.7; pitch = 2.6 + mod(seed * 1.7, 3.0); r = vec4(0.28, 0.72, 0.22, 0.84); office = 1.0; }
    if (glassy) { floorH = 3.9; pitch = 1.5; r = vec4(0.0, 1.0, 0.24, 1.0); office = 1.0; }
    // Ordinary towers: several grids, each jittered so neighbours do not share a module.
    float towerStyle = mod(seed, 6.0);
    bool towerShaft = height > 80.0 && kind > 1.5 && kind < 5.5 && !glassy;
    float gridJitter = 0.82 + mod(seed * 1.7, 5.0) * 0.08;
    float pitchJitter = 0.75 + mod(seed * 3.1, 4.0) * 0.18;
    if (towerShaft) {
      if (towerStyle < 0.5) {
        r = vec4(0.04, 0.96, 0.12, 0.92);
        floorH = 3.55 * gridJitter;
        pitch = 2.05 * pitchJitter;
      } else if (towerStyle < 1.5) {
        r = vec4(0.28, 0.72, 0.34, 0.78);
        floorH = 3.4 * gridJitter;
        pitch = 4.6 * pitchJitter;
      } else if (towerStyle < 2.5) {
        r = vec4(0.02, 0.98, 0.42, 0.72);
        floorH = 4.5 * gridJitter;
        pitch = 8.4 * pitchJitter;
      } else if (towerStyle < 3.5) {
        r = vec4(0.06, 0.94, 0.18, 0.88);
        floorH = 3.15 * gridJitter;
        pitch = 1.7 * pitchJitter;
      } else if (towerStyle < 4.5) {
        r = vec4(0.32, 0.68, 0.38, 0.74);
        floorH = 3.7 * gridJitter;
        pitch = 5.4 * pitchJitter;
      } else {
        r = vec4(0.08, 0.92, 0.16, 0.86);
        floorH = 4.1 * gridJitter;
        pitch = 6.8 * pitchJitter;
      }
    }
    vec4 pgrid = vec4(1.0, 1.0, 0.0, 0.0);
    if (photo > -0.5) {
      ${FACADE_GRID}
      if (photo < 1.5) office = 1.0;
    }

    // Mid-rise podiums get their own module before the cell grid is built.
    bool podiumBlock = height > 14.0 && height < 110.0 && kind < 5.5 && !glassy && !(height > 80.0 && kind > 1.5);
    if (podiumBlock) {
      floorH = 3.3;
      pitch = 3.4;
      r = vec4(0.06, 0.94, 0.1, 0.9);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.6, 0.56), 0.72);
    }
    float cols = max(1.0, floor(vWall.y / pitch + 0.5));
    float cellW = max(vWall.y, 0.5) / cols;
    // A wall has a whole number of aligned bays, even across floor bands.
    float u = vWall.x / cellW;
    float fyAll = v / floorH, row = floor(fyAll), col = floor(u);
    vec2 room = vec2(col + mod(seed, 61.0) * 17.0, row + mod(seed, 53.0) * 13.0);
    float fx = fract(u), fy = fract(fyAll);
    float wx = max(fwidth(u), 1e-4), wy = max(fwidth(fyAll), 1e-4);
    float far = smoothstep(0.2, 0.6, max(wx, wy));

    bool shop = row < 0.5 && (kind > 2.5 && kind < 3.5 || kind > 5.5 && height < 40.0 || kind < 0.5 && height < 24.0);
    if (podiumBlock && v < 11.0) {
      shop = true;
      r = vec4(0.03, 0.97, 0.02, 0.94);
    }
    if (shop && !podiumBlock) r = vec4(0.05, 0.95, 0.03, 0.8);
    if (height > 70.0 && kind > 1.5 && kind < 5.5) photo = -1.0;
    if (podiumBlock) photo = -1.0;
    bool usePhoto = photo > -0.5 && !shop;
    vec4 ph = vec4(0.0);
    if (usePhoto) {
      // Shift only by whole photo cells. Arbitrary scale or fractional
      // shifts detach the glass mask from the rooms lit behind it.
      // Each two-floor band is cut into runs of two to four bays, and every
      // run reads its own part of the photo, so the same blinds and stains do
      // not come round again every photo width along the wall.
      float band = floor(fyAll * 0.5);
      float flip = step(0.5, hash12(vec2(band, seed + 2.0)));
      float run = floor(u / (2.0 + floor(hash12(vec2(band, seed + 5.0)) * 3.0)));
      float slide = floor(hash12(vec2(band + 3.0 + run * 7.13, seed)) * pgrid.x);
      float lift = floor(hash12(vec2(run + 11.0, band + seed * 0.37)) * pgrid.y);
      vec2 cell = vec2(mix(u, -u, flip) + slide, fyAll + floor(fract(sf * 3.7) * pgrid.y) + lift);
      vec2 puv = (cell + pgrid.zw) * vec2(1.0, -1.0) / pgrid.xy;
      // Choose mip levels from the continuous grid, not the band offsets.
      vec2 uvScale = vec2(1.0 - 2.0 * flip, -1.0) / pgrid.xy;
      vec2 grid = vec2(u, fyAll);
      ph = textureGrad(uFacade, vec3(puv, photo), dFdx(grid) * uvScale, dFdy(grid) * uvScale);
    }
    float valid = 1.0;
    if (kind < 1.5 && !shop && !usePhoto) valid *= step(podiumBlock ? 0.04 : 0.18, hash12(room + 41.0));
    // Rooms with no window average out once a cell is a few pixels wide.
    valid = mix(valid, 1.0 - (podiumBlock ? 0.04 : 0.18) * step(kind, 1.5) * (shop || usePhoto ? 0.0 : 1.0), far);
    float inWin = usePhoto ? smoothstep(0.25, 0.75, ph.a) : pulse(u, r.x, r.y, wx) * pulse(fyAll, r.z, r.w, wy) * valid;
    gNs *= usePhoto ? 0.0 : 1.0 - inWin;

    // frame and mullions, in metres from the window edge
    vec2 wmin = vec2(r.x * cellW, r.z * floorH), wmax = vec2(r.y * cellW, r.w * floorH);
    vec2 pm = vec2(fx * cellW, fy * floorH);
    float edge = min(min(pm.x - wmin.x, wmax.x - pm.x), min(pm.y - wmin.y, wmax.y - pm.y));
    float fw = glassy ? 0.045 : 0.065, ew = max(fwidth(edge), 1e-4);
    // The frame is a band fw wide inside the opening. Its box-filtered
    // coverage: a sub-pixel frame dims evenly instead of snapping to a
    // whole dark pixel wherever a pixel centre happens to land near an edge.
    float frame = clamp((min(fw, edge + 0.5 * ew) - max(0.0, edge - 0.5 * ew)) / ew, 0.0, 1.0);
    float panes = max(1.0, floor((wmax.x - wmin.x) / 1.25 + 0.5));
    float mxc = (pm.x - wmin.x) / max(wmax.x - wmin.x, 0.01) * panes;
    float mw = 0.03 * panes / max(wmax.x - wmin.x, 0.01);
    frame = max(frame, panes > 1.5 ? 1.0 - pulse(mxc, mw, 1.0 - mw, max(fwidth(mxc), 1e-4)) : 0.0);
    float tallOffice = height > 80.0 && kind > 1.5 && kind < 5.5 ? 1.0 : 0.0;
    // At skyline distance the mullions used to vanish, leaving zebra floor bands.
    float frameFade = mix(1.0 - far, mix(1.0, 0.78, far), tallOffice);
    frame *= usePhoto ? 0.0 : frameFade;
    if (podiumBlock && !usePhoto) {
      float floorLine = settle(1.0 - smoothstep(0.0, 0.22, min(fract(v / floorH), 1.0 - fract(v / floorH))), 0.22, v / floorH);
      frame = max(frame, floorLine * 0.9);
    }
    float pier = tallOffice * settle(1.0 - smoothstep(0.02, 0.1, abs(fract((col + 0.5) / 5.0) - 0.5)), 0.12, u / 5.0);
    frame = max(frame, pier);
    float pane = inWin * (1.0 - frame);
    // Refuge and plant floors: Chinese towers over 100 m give up a storey
    // every 15 to 18 to louvres. The band stays dark at night and breaks the
    // shaft into the stacks a real tower reads as.
    float refugeEvery = 15.0 + floor(hash12(vec2(seed, 9.0)) * 4.0);
    float refugePhase = floor(hash12(vec2(seed, 13.0)) * 6.0);
    float refuge = (height > 100.0 && !shop && !usePhoto && !podiumBlock && v > 28.0 && v < height - 10.0
      && mod(row + refugePhase, refugeEvery) < 0.5) ? 1.0 : 0.0;
    float louvre = refuge * inWin * (1.0 - frame);
    pane *= 1.0 - refuge;

    // interior mapping: the view ray meets a room box behind the glass
    vec3 V = normalize(vWorld - cameraPosition);
    vec3 rd = vec3(dot(V, gT) / cellW, dot(V, gB) / floorH, dot(V, gN) / 4.5) + vec3(1e-5, 1e-5, 0.0);
    vec3 ro = vec3(fx, fy, 0.0);
    vec2 tA = (step(0.0, rd.xy) - ro.xy) / rd.xy;
    float tz = -1.0 / min(rd.z, -1e-4);
    float tHit = min(min(tA.x, tA.y), tz);
    vec3 hp = ro + rd * tHit;
    float rh = hash12(room);
    vec3 interior = mix(vec3(0.74, 0.69, 0.6), vec3(0.6, 0.63, 0.68), rh);
    float shade = 0.62;
    if (tHit == tz) shade = 0.5 + 0.28 * step(0.42, hp.y);
    else if (tHit == tA.y) shade = rd.y > 0.0 ? 1.0 : 0.38;
    interior *= shade * mix(1.0, 0.5, clamp(-hp.z, 0.0, 1.0));
    float blind = step(0.5, hash12(room + 7.7)) * hash12(room + 3.1);
    float wyLocal = (fy - r.z) / (r.w - r.z);
    if (!shop && wyLocal > 1.0 - blind * 0.85) interior = mix(vec3(0.8, 0.78, 0.72), vec3(0.68, 0.7, 0.74), rh) * 0.75;
    interior = mix(interior, vec3(0.42, 0.42, 0.4), far);

    // lit rooms: shops and offices more often than homes; no two buildings alike
    float onRate = shop ? 0.75 : office > 0.5 ? 0.32 : 0.34;
    float b1 = fract(sf * 11.7), b2 = fract(sf * 17.3), b3 = fract(sf * 23.9);
    onRate *= mix(0.35, 1.9, b1);
    if (!shop && office > 0.5 && b2 > 0.4) onRate = mix(0.42, 0.92, step(0.5, hash12(vec2(row * 3.0 + mod(seed, 37.0), mod(seed, 53.0)))));
    // Tall towers light whole floors. At distance every pixel of a floor agrees,
    // so the skyline reads as bands instead of a field of random dots.
    float tall = smoothstep(70.0, 110.0, height);
    // Most floors stay lit. A dark floor is a dimmer band, not a black void.
    float floorOn = step(0.14, hash12(vec2(floor(row) + mod(seed, 89.0) * 3.0, 4.0)));
    float floorGlow = mix(0.58, 1.0, floorOn);
    if (!shop) onRate = mix(onRate, mix(0.5, 0.94, floorOn), tall);
    onRate = clamp(onRate, 0.0, 0.95);
    float slot = floor(uTime / (90.0 + 240.0 * hash12(room + 37.0)) + hash12(room + 41.0) * 64.0);
    float fickle = step(0.6, hash12(room + 31.0));
    float onClose = step(1.0 - onRate, hash12(room + 23.0 + fickle * vec2(mod(slot, 61.0) * 7.13, mod(slot, 47.0) * 3.71)));
    // Below a pixel a window resolves to its building's share of lit rooms,
    // so a far estate is a scatter of light, not a wall of lit glass.
    float farOn = mix(clamp(onRate * 1.15, 0.0, 1.0) * mix(0.7, 1.0, floorOn), floorGlow, tall);
    float on = mix(onClose, farOn, far);
    if (towerShaft || height > 70.0) {
      // Adjacent bays share an office. Keep the floor average once the
      // windows become too small to resolve individual suites.
      float bays = max(1.0, floor(7.5 / cellW + 0.5));
      float suite = hash12(vec2(floor(col / bays) + seed, row));
      float occupied = mix(0.12, 1.16, step(0.18, suite));
      on = floorGlow * mix(occupied, 1.0, far);
    }
    // The shop floors of an office or shopping podium stay lit late; the
    // floors above, and housing slabs of the same height, light room by room.
    bool podiumLit = podiumBlock && kind > 1.5 && kind < 3.5;
    if (podiumLit && shop) on = max(on, 0.9);

    float tint = hash12(room + 61.0);
    vec3 warm = mix(vec3(1.0, 0.6, 0.3), vec3(1.0, 0.82, 0.6), hash12(room + 67.0));
    vec3 cool = mix(vec3(1.0, 0.95, 0.86), mix(vec3(0.78, 0.9, 1.0), vec3(0.42, 0.66, 1.0), uNightBlue), hash12(room + 71.0));
    float coolShare = mix(0.25, mix(0.12, 0.95, step(0.35, b2)), office) + 0.45 * uNightBlue;
    vec3 lamp = mix(warm, cool, step(1.0 - coolShare, mix(tint, 0.5 * b3 + 0.5 * tint, office)));
    lamp = mix(lamp, vec3(0.3, 0.55, 1.0), step(0.93 - 0.22 * uNightBlue, tint) * mix(1.0 - office, 1.0, uNightBlue));
    float glow = mix(0.3, 1.35, hash12(room + 1.3)) * mix(0.65, 1.25, b3);
    glow = mix(glow, mix(0.62, 1.0, floorOn), max(far, tall * 0.65));

    vec3 glassTint = glassy ? mix(vec3(0.2, 0.3, 0.38), vec3(0.3, 0.33, 0.34), fract(sf * 5.7)) : vec3(0.1, 0.11, 0.12);
    if (kind > 5.5) glassTint = vec3(0.045, 0.05, 0.055);
    vec3 frameCol = fract(sf * 3.3) < 0.5 ? vec3(0.16, 0.17, 0.18) : vec3(0.62, 0.63, 0.63);
    if (usePhoto) {
      // the photo's own colours, nudged towards the building's tint
      vec3 tintBy = diffuseColor.rgb / max(dot(diffuseColor.rgb, vec3(0.333)), 1e-3);
      vec3 pc = ph.rgb * mix(vec3(1.0), tintBy, 0.2) * (0.85 + 0.3 * fract(sf * 9.1));
      pc *= 0.78 + 0.44 * hash12(vec2(floor(fyAll), seed));
      diffuseColor.rgb = pc * gGrime;
      glassTint = mix(pc, glassTint, 0.25);
      // Rooms differ behind the same photo: a little darker or lighter, and
      // about one in five with a pale blind let down part of the way.
      glassTint *= 0.85 + 0.3 * hash12(room + 89.0);
      float drop = hash12(room + 93.0);
      float blind = step(0.8, hash12(room + 91.0)) * step(1.0 - (0.25 + 0.6 * drop), fy) * (1.0 - far);
      glassTint = mix(glassTint, vec3(0.5, 0.48, 0.44) * (0.8 + 0.3 * drop), blind * 0.7);
    }
    diffuseColor.rgb = mix(diffuseColor.rgb, frameCol, inWin * frame);
    diffuseColor.rgb = mix(diffuseColor.rgb, glassTint, pane);
    gMirror = pane * (glassy ? 0.9 : kind > 5.5 ? 0.25 : 0.45);
    float slat = smoothstep(0.35, 0.5, fract(pm.y / 0.32)) * (1.0 - far);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.3, 0.32, 0.34) * (0.72 + 0.28 * slat), louvre);
    if (tallOffice > 0.5 && !usePhoto) {
      float spandrel = settle(1.0 - smoothstep(0.0, 0.18, min(fy, 1.0 - fy)), 0.18, fyAll);
      float spandrelAmt = towerStyle < 0.5 ? 0.32
        : towerStyle < 1.5 ? 0.18
        : towerStyle < 2.5 ? 0.74
        : towerStyle < 3.5 ? 0.2
        : towerStyle < 4.5 ? 0.28
        : 0.42;
      diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.42, 0.46, 0.5), spandrel * (1.0 - pane) * spandrelAmt);
      float podium = 1.0 - smoothstep(12.0, 20.0, v);
      vec3 podiumCol = (towerStyle > 3.5 && towerStyle < 4.5) || towerStyle < 1.5
        ? vec3(0.40, 0.38, 0.34) : vec3(0.28, 0.32, 0.36);
      diffuseColor.rgb = mix(diffuseColor.rgb, podiumCol, podium * 0.82 * (1.0 - pane * 0.4));
      float lip = 1.0 - smoothstep(0.0, 1.1, abs(v - 16.0));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.72, 0.7, 0.66), lip * 0.65);
    }
    gRough = mix(gRough, 0.45, inWin * frame);
    gRough = mix(gRough, 0.06, pane);
    gMetal = mix(gMetal, 0.92, pane);
    float daylight = (1.0 - uNight) * (shop ? 0.3 : glassy ? 0.06 : 0.12);
    // A lit room is not an even panel: the light comes from a lamp somewhere
    // inside, many windows have a curtain drawn, and some light spills out.
    {
      vec2 inPane = vec2((fx - r.x) / (r.y - r.x), (fy - r.z) / (r.w - r.z));
      vec2 lampAt = vec2(0.25 + 0.5 * hash12(room + 12.1), 0.55 + 0.35 * hash12(room + 14.9));
      float fall = 0.32 + 0.95 * exp(-3.2 * dot(inPane - lampAt, inPane - lampAt));
      float curtain = step(0.52, hash12(room + 16.3)) * (shop ? 0.0 : 1.0);
      vec3 cloth = mix(vec3(0.95, 0.82, 0.62), vec3(0.85, 0.86, 0.84), hash12(room + 18.7)) * 0.42;
      vec3 soft = mix(vec3(1.0, 0.8, 0.58), lamp, 0.45);
      vec3 room3 = mix(interior * fall, cloth * (0.75 + 0.35 * fall), curtain);
      room3 = mix(room3, vec3(0.3), far * (1.0 - tall));
      // At distance every window used to fade to one amber, so the whole
      // skyline went orange. Offices read cool white (4000-5000 K), homes
      // stay warm, and a minority of offices keep a warmer tone.
      vec3 farTone = office > 0.5
        ? mix(vec3(1.0, 0.88, 0.7), vec3(0.86, 0.92, 1.0), step(0.3, b2))
        : mix(vec3(1.0, 0.76, 0.46), vec3(1.0, 0.86, 0.66), b3);
      // Scaled to what a lit room averages up close (lamp falloff, curtains),
      // or a mid-rise block 600 m off glowed three times brighter than near.
      room3 = mix(room3, farTone * mix(0.4, 0.7, tall), far);
      soft = mix(soft, farTone, far);
      float power = uNight * on * glow * 0.78 * 1.75;
      // The Bund's front row is washed in full from the promenade. Heritage
      // blocks further in are lit more sparingly: about half carry a softer
      // wash, the rest only their windows. A washed face dims its windows.
      float bundFront = smoothstep(-1380.0, -1320.0, vWorld.x) * (1.0 - smoothstep(-960.0, -900.0, vWorld.x))
        * step(-600.0, vWorld.z) * step(vWorld.z, 480.0);
      float flood = max(bundFront, step(0.5, fract(sf * 13.1)) * 0.4);
      if (kind > 5.5) power *= mix(1.0, 0.22, flood);
      gEmissive += pane * (interior * daylight + room3 * soft * power);
      if (tallOffice > 0.5) {
        float bayW = towerStyle < 0.5 ? 3.0
          : towerStyle < 1.5 ? 5.5
          : towerStyle < 2.5 ? 9.0
          : towerStyle < 3.5 ? 2.4
          : towerStyle < 4.5 ? 6.2
          : 8.0;
        float bay = fract(vWall.x / bayW);
        float pierCut = settle(1.0 - smoothstep(0.0, 0.18, bay) * (1.0 - smoothstep(0.82, 1.0, bay)), 0.18, vWall.x / bayW);
        if (towerStyle > 1.5 && towerStyle < 2.5) pierCut = 0.0;
        if (towerStyle > 0.5 && towerStyle < 1.5) pierCut *= 0.25;
        if (towerStyle > 3.5 && towerStyle < 4.5) pierCut *= 0.35;
        float slab = settle(1.0 - smoothstep(0.0, 0.2, min(fract(v / floorH), 1.0 - fract(v / floorH))), 0.2, v / floorH);
        float slabAmt = (towerStyle > 1.5 && towerStyle < 2.5) ? 1.0 : 0.72;
        float gridCut = max(pierCut, slab * slabAmt);
        gEmissive *= mix(1.0, 0.1, gridCut);
        diffuseColor.rgb *= mix(1.0, 0.48, gridCut * 0.85);
      }
      if (kind > 5.5) {
        float stone = 1.0 - pane;
        float wash = 0.62 + 0.4 * bundGraze;
        float edge = 1.55 * bundCorn + 1.05 * bundTop;
        float pilaster = smoothstep(0.9, 0.99, fract(vWall.x / 6.8));
        gEmissive += wall * vec3(1.05, 0.62, 0.26) * uNight * stone * wash * flood;
        gEmissive += vec3(1.02, 0.56, 0.2) * uNight * stone * (edge + pilaster * 0.42) * flood;
      }
      float spill = (1.0 - far) * valid * power * 0.16;
      gEmissive += soft * spill * (inWin * frame * 0.6 + (1.0 - inWin) * exp(min(edge, 0.0) * 4.5) * step(-0.9, edge));
    }
    // the sun in the glass: a hot core and a wandering glare, plus the sheen of the sky at a glancing angle
    {
      vec2 wob = vec2(vnoise(st * 0.8 + seed * 0.09) - 0.5, vnoise(st * 0.8 + 31.0 + seed * 0.09) - 0.5) * 0.035;
      vec3 paneN = normalize(gT * wob.x + gB * wob.y + gN);
      float s = max(dot(reflect(V, paneN), uSunDir), 0.0);
      gGlint = pane * uSunGlint * (pow(s, 1400.0) * 14.0 + pow(s, 90.0) * 0.35 + pow(s, 7.0) * 0.1) * step(0.0, dot(gN, uSunDir));
      float graze = pow(1.0 - max(dot(-V, gN), 0.0), 3.0);
      gGlint += pane * 2.0 * uSunGlint * 0.035 * max(dot(paneN, uSunDir), 0.0) * (0.6 + 0.8 * hash12(room + 15.7));
      gEmissive += pane * 2.0 * (1.0 - uNight) * vec3(0.45, 0.6, 0.82) * (0.015 + 0.22 * graze) * (0.7 + 0.6 * hash12(room + 19.3));
      if (height > 85.0 && kind > 1.5 && kind < 4.5) {
        gEmissive += (1.0 - uNight) * vec3(0.32, 0.46, 0.64) * (0.06 + 0.32 * graze);
      }
    }
    // A few towers carry a coloured crown. The rest stay warm window-light.
    {
      float pickA = fract(sf * 31.7), hu = fract(sf * 47.3);
      float crown = smoothstep(0.8, 0.96, v / height);
      float accent = tall * step(0.9, pickA) * uNight * crown;
      vec3 accentCol = hu < 0.28 ? vec3(0.25, 0.55, 1.0)
        : hu < 0.55 ? vec3(1.0, 0.72, 0.28)
        : hu < 0.75 ? vec3(0.2, 0.85, 0.45)
        : vec3(0.35, 0.85, 1.0);
      gEmissive = mix(gEmissive, gEmissive * accentCol * 1.25 + accentCol * pane * 0.4, accent);
    }
    // A minority of the tall frontage carries a thin show-tinted edge. The rest stay warm floor bands.
    // Outline lighting, as Shanghai's tall frontage has: LED lines up the
    // corners and round the crown. Most are white or ice blue, some gold,
    // a few take the show colour. About half of the tall towers carry it.
    bool namedLine = namedNight > 1.5;
    if (vWall.y > 0.0 && (namedLine || (tall > 0.55 && height > 100.0 && fract(sf * 19.7) > 0.45))) {
      float edgeDist = min(vWall.x, max(vWall.y - vWall.x, 0.0));
      float lineW = mix(0.35, 1.4, far);
      // Never thinner than about a pixel and a half: a thinner line crawls
      // along the corner as the camera moves. A widened line dims to match.
      float lineFit = max(lineW, 1.5 * fwidth(vWall.x));
      float side = (1.0 - smoothstep(lineFit * 0.4, lineFit, edgeDist)) * lineW / lineFit;
      float crownLine = smoothstep(0.93, 0.95, v / height) * (1.0 - smoothstep(0.965, 0.975, v / height));
      float pick = fract(sf * 5.3);
      if (namedNight > 1.5 && namedNight < 2.5) pick = 0.2;
      if (namedNight > 2.5 && namedNight < 3.5) pick = 0.6;
      if (namedNight > 3.5) pick = 0.8;
      float led = fract(sf * 2.7 + uShowScheme / 7.0 + uShowPhase * 0.2);
      vec3 line = pick < 0.5 ? vec3(0.9, 0.95, 1.0)
        : pick < 0.72 ? vec3(0.55, 0.8, 1.0)
        : pick < 0.9 ? vec3(1.0, 0.82, 0.5)
        : hue(led);
      gEmissive += line * uNight * (side * 0.55 + crownLine * 0.9);
    }
    // A gold-crown tower floods its top tenth warm.
    if (namedNight > 3.5) {
      float top = smoothstep(0.86, 0.94, v / height);
      gEmissive += vec3(1.0, 0.72, 0.36) * uNight * top * 0.55;
    }
    // The riverfront video walls: the face above the podium is one LED
    // screen. Slow colour fields drift across it; up close the pixels show.
    if (namedNight > 0.5 && namedNight < 1.5 && vWall.y > 0.0 && v > 14.0 && v < height - 4.0) {
      float tt = uTime * 0.22;
      float field = sin(vWall.x * 0.055 + tt * 2.1) + sin(v * 0.04 - tt * 1.3)
        + sin((vWall.x + v) * 0.026 + tt) + 0.6 * sin(length(vec2(vWall.x - vWall.y * 0.5, v - height * 0.5)) * 0.08 - tt * 2.6);
      // One theme colour at a time, slowly changing, over a darker ground;
      // bright shapes drift through it and lines of white text sweep past.
      vec3 theme = mix(hue(fract(tt * 0.015 + sf * 3.1)), vec3(1.0), 0.22);
      float shape = smoothstep(0.4, 1.6, field);
      vec3 screen = theme * (0.16 + 0.84 * shape);
      float textRow = step(0.82, fract(v / 9.0 - tt * 0.35)) * step(0.35, fract(vWall.x / 2.4 + floor(v / 9.0) * 0.37));
      screen = mix(screen, vec3(1.0, 0.97, 0.92), textRow * 0.85);
      vec2 led = fract(vec2(vWall.x, v) / 1.2);
      float pix = mix(0.55 + 0.45 * step(0.2, led.x) * step(0.2, led.y), 0.8, far);
      gEmissive = mix(gEmissive, screen * 0.85 * pix, uNight);
      diffuseColor.rgb *= mix(1.0, 0.25, uNight);
    }
    // The riverfront light show: Lujiazui's tall towers take the Pearl's
    // colour together. A wave sweeps across the skyline, so neighbouring
    // towers light in turn, and bright bands climb each facade. Outside the
    // show window this is off and the towers keep their own night look.
    // Rings ripple out from the Pearl across the Lujiazui peninsula, so only
    // part of the skyline is lit at a time; the north bank is not part of it.
    vec2 fromPearl = vWorld.xz - vec2(-242.0, -321.0);
    // The Lujiazui bend: within about 1.1 km of the bend's middle, plus the
    // inland Pudong lobe east of it. A plain circle reached over the river
    // and lit towers by Yuyuan and on the North Bund.
    float inBend = 1.0 - smoothstep(1050.0, 1150.0, length(vWorld.xz - vec2(100.0, 0.0)));
    float inland = step(350.0, vWorld.x) * step(-700.0, vWorld.z)
      * (1.0 - smoothstep(1300.0, 1500.0, length(vWorld.xz - vec2(250.0, 60.0))));
    float onPeninsula = max(inBend, inland);
    if (uLightShow > 0.001 && height > 90.0 && vWorld.x > -950.0 && onPeninsula > 0.0) {
      float sweep = pow(0.5 + 0.5 * sin(length(fromPearl) * 0.009 - uTime * 0.7), 3.0);
      float climb = fract(v / max(height, 1.0) * 1.4 - uTime * 0.16 + fract(sf * 3.7) * 0.3);
      float band = smoothstep(0.0, 0.06, climb) * (1.0 - smoothstep(0.1, 0.2, climb));
      vec3 accent = mix(uShowRGB, vec3(1.0), 0.6);
      vec3 showCol = (uShowRGB * 0.85 * (0.12 + 1.1 * sweep) + accent * band * (0.35 + 0.9 * sweep));
      float amount = uLightShow * uNight * onPeninsula;
      gEmissive = mix(gEmissive, showCol * (0.55 + 0.45 * pane), amount * 0.85);
      diffuseColor.rgb *= 1.0 - 0.6 * amount;
    }
    if (tall > 0.55) {
      float parapet = smoothstep(0.94, 0.975, v / height) * (1.0 - smoothstep(0.99, 1.0, v / height));
      gEmissive += vec3(0.75, 0.82, 0.92) * uNight * parapet * 0.34;
    }
    // the lintel shades the top of the opening
    if (!usePhoto) diffuseColor.rgb *= 1.0 - 0.35 * inWin * (1.0 - smoothstep(0.0, 0.18, wmax.y - pm.y)) * (1.0 - far);
    if (podiumBlock) {
      if (podiumLit) {
        float belt = max(exp(-abs(v - 10.2) * 1.15), exp(-abs(v - 3.4) * 1.5));
        vec3 podLed = mix(vec3(1.0, 0.58, 0.24), vec3(0.35, 0.72, 1.0), step(0.55, fract(sf * 4.1 + vWall.x * 0.02)));
        gEmissive += podLed * uNight * belt * 0.85;
        gEmissive += pane * vec3(1.0, 0.74, 0.42) * uNight * 0.2 * on;
      }
      float pierT = vWall.x / mix(3.6, 6.2, fract(sf * 2.3));
      float pierM = settle(1.0 - smoothstep(0.0, 0.16, abs(fract(pierT) - 0.5)), 0.16, pierT);
      diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.55, 0.57, 0.6), pierM * 0.85);
      float beltCourse = settle(smoothstep(0.78, 0.94, fract(v / max(floorH, 0.5))), 0.14, v / max(floorH, 0.5));
      diffuseColor.rgb *= 1.0 - beltCourse * 0.28;
    }
    if (shop) {
      // Signboards only over the street-level shopfronts; the podium's upper
      // floors keep plain glazing rather than a coloured band on every floor.
      float sign = box(fy, 0.84, 0.985, wy) * box(fx, 0.03, 0.97, wx) * step(0.25, hash12(room + 57.0)) * step(row, 0.5);
      vec3 sc = mix(hue(hash12(room + 71.0)), vec3(0.95), 0.35 * step(0.6, hash12(room + 83.0)));
      diffuseColor.rgb = mix(diffuseColor.rgb, sc * 0.75, sign);
      gEmissive += sign * sc * uNight * 1.6;
      gRough = mix(gRough, 0.4, sign);
    }
  }
}
`;

// Glass leaves its mirror share in alpha for the screen-space reflection pass
// (src/world/post.js): 1 = none, 0.5 = all glass. The pass puts alpha back to 1.
export function mirrorAlpha(share) {
  return `#include <opaque_fragment>\ngl_FragColor.a = 1.0 - 0.5 * clamp(${share}, 0.0, 1.0);`;
}

function patchFacade(shader) {
  Object.assign(shader.uniforms, cityUniforms, photoUniforms);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>
      attribute float aSeed;
      attribute float aBase;
      attribute float aTop;
      attribute float aKind;
      attribute vec3 aWall;
      varying float vSeed;
      varying float vBase;
      varying float vTop;
      varying float vKind;
      varying vec3 vWall;
      ${WORLD_VERT_PARS}`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>
      vWall = aWall;
      vSeed = aSeed;
      vBase = aBase;
      vTop = aTop;
      vKind = aKind;
      ${WORLD_VERT_SET}`);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${FACADE_PARS}`)
    .replace('#include <color_fragment>', `#include <color_fragment>\n${FACADE_MAIN}`)
    .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = gRough;')
    .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = gMetal;')
    .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += gEmissive;')
    .replace('#include <normal_fragment_maps>', PHOTO_NORMAL)
    // the direct diffuse light is zero in shadow: it tells whether the sun reaches this pane
    .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\nreflectedLight.directSpecular += gGlint * smoothstep(0.0, 0.002, dot(reflectedLight.directDiffuse, vec3(0.333)));')
    .replace('#include <opaque_fragment>', mirrorAlpha('gMirror'));
}

export function createBuildingMaterial() {
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0 });
  material.onBeforeCompile = patchFacade;
  material.customProgramCacheKey = () => 'sh-facade-40';
  return material;
}

// ---------------------------------------------------------------- ground
// Land cover and terrain: vertex colours are sRGB; texture comes from noise.
const GROUND_PARS = /* glsl */`
uniform sampler2DArray uGroundAlb;
uniform sampler2DArray uGroundNor;
uniform vec3 uGroundMean[${GROUND_LAYERS.length}];
uniform vec2 uGroundScale[${GROUND_LAYERS.length}];
${layerConsts('G', GROUND_LAYERS)}
${PHOTO_PARS}
`;

// carpet: the whole-area terrain and the plane beyond it. Past about a
// kilometre they read as dense city (street blocks by day, a lit street grid
// at night) instead of the turf-and-yard patchwork, which from a drone looked
// like farmland around Lujiazui.
export function createGroundMaterial({ carpet = false } = {}) {
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.93, metalness: 0 });
  if (carpet) material.defines = { CITY_CARPET: '' };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, cityUniforms, photoUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${WORLD_VERT_PARS}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${WORLD_VERT_SET}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${WORLD_VERT_PARS}\n${LAMP_PARS}\n${NOISE}\n${GROUND_PARS}\n#ifdef CITY_CARPET\nuniform float uNight;\n#endif`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          vec3 c = pow(diffuseColor.rgb, vec3(2.2));
          float blotch = vnoise(vWorld.xz * 0.045);
          float grain = vnoise(vWorld.xz * 0.9);
          float sat = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
          // grass and trees: the yellower, greyer green of real turf
          // The cover is painted on an 8 m grid; a wobble in the threshold
          // turns its stair-stepped edges into a ragged verge.
          float wob = (vnoise(vWorld.xz * 0.17) - 0.5) * 0.04 + (vnoise(vWorld.xz * 0.6) - 0.5) * 0.015;
          float green = smoothstep(0.02, 0.07, c.g - max(c.r, c.b) + wob);
          // bare earth: brown, much less blue than any paving
          float earth = (1.0 - smoothstep(0.45, 0.55, c.b / max(c.r, 1e-3))) * (1.0 - green);
          float turf = dot(c, vec3(0.3, 0.59, 0.11));
          c = mix(c, mix(vec3(turf), c, 0.6) * vec3(1.22, 1.12, 0.72) * 1.3, green);
          c *= (0.93 + 0.14 * blotch) * (0.95 + 0.1 * grain);
          if (uPhotoOn > 0.5) {
            vec2 uv = vec2(vWorld.x, -vWorld.z);
            int gi = int(G_GRASS), pi = int(G_PAVEMENT);
            vec2 uvG = uv * uGroundScale[gi], uvP = uv * uGroundScale[pi];
            vec3 grassTex = texture(uGroundAlb, vec3(uvG, G_GRASS)).rgb / uGroundMean[gi];
            vec3 paveTex = texture(uGroundAlb, vec3(uvP, G_PAVEMENT)).rgb / uGroundMean[pi];
            float soft = max(green, earth);
            c *= mix(paveTex, grassTex, soft);
            gUv = soft > 0.5 ? uvG : uvP;
            gNt = readNormal(uGroundNor, gUv, soft > 0.5 ? G_GRASS : G_PAVEMENT);
            gNs = 0.8;
          }
          // Quay and promenade: stone slabs, so the bank is not one flat grey.
          if (green < 0.25 && earth < 0.5) {
            vec2 q = vWorld.xz / vec2(1.25, 0.8);
            q.x += 0.5 * mod(floor(q.y), 2.0);
            vec2 f = fract(q);
            vec2 fw = max(fwidth(q), vec2(1e-4));
            float fine = 1.0 - smoothstep(0.45, 1.25, max(fw.x, fw.y));
            float edge = min(min(f.x, 1.0 - f.x) / fw.x, min(f.y, 1.0 - f.y) / fw.y);
            float joint = (1.0 - smoothstep(0.4, 1.3, edge)) * fine;
            c *= 0.78 + 0.32 * hash12(floor(q) + 3.1);
            c = mix(c, c * 0.52, joint);
          }
          diffuseColor.rgb = c;
        }
        #ifdef CITY_CARPET
        {
          float dist = distance(cameraPosition, vWorld);
          float k = smoothstep(700.0, 1500.0, dist);
          bool wet = vColor.b > vColor.r + 0.05 && vColor.g < 0.25;
          if (k > 0.0 && !wet) {
            // 64 m street blocks, each split into a few roofs; about one block
            // in nine is a park. Below a pixel the pattern resolves to its mean.
            // Districts turn and their blocks change size, so from above the
            // grid does not read as one ruled sheet laid over the real streets.
            vec2 wq = vWorld.xz;
            float ang = (vnoise(wq * 0.0006) - 0.5) * 1.3;
            vec2 q = mat2(cos(ang), -sin(ang), sin(ang), cos(ang)) * wq
              + 22.0 * vec2(vnoise(wq * 0.003), vnoise(wq * 0.003 + 9.1));
            vec2 bp = q / mix(46.0, 92.0, vnoise(wq * 0.0011 + 3.0));
            vec2 id = floor(bp);
            vec2 f = fract(bp);
            vec2 fwb = max(fwidth(bp), vec2(1e-4));
            float aaB = smoothstep(0.08, 0.3, max(fwb.x, fwb.y));
            float streetSharp = 1.0 - step(0.1, f.x) * step(0.1, f.y);
            float street = mix(streetSharp, 0.19, aaB);
            float park = step(0.89, hash12(id + 7.3));
            vec2 sub = floor(f * 3.0);
            float hb = hash12(id * 3.1 + sub);
            vec3 roof = mix(vec3(0.36, 0.36, 0.37), vec3(0.56, 0.53, 0.49), hb);
            roof = mix(roof, vec3(0.42, 0.5, 0.56), step(0.92, hb));
            roof = mix(roof, vec3(0.45, 0.47, 0.44), aaB);
            vec3 block = mix(roof, vec3(0.31, 0.38, 0.25), park);
            vec3 city = mix(block, vec3(0.27, 0.27, 0.28), street);
            diffuseColor.rgb = mix(diffuseColor.rgb, city, k);
            // Night: an orange street grid and scattered lit windows.
            vec2 wp = vWorld.xz / 5.0;
            float aaW = smoothstep(0.3, 1.0, max(fwidth(wp.x), fwidth(wp.y)));
            float win = mix(step(0.82, hash12(floor(wp))), 0.18, aaW) * (1.0 - street) * (1.0 - park);
            vec3 winCol = mix(vec3(1.0, 0.82, 0.58), vec3(0.85, 0.9, 1.0), step(0.5, hash12(id + 1.7)));
            totalEmissiveRadiance += uNight * k * (win * winCol * 0.22 + street * vec3(1.0, 0.6, 0.3) * 0.2);
          }
        }
        #endif`)
      .replace('#include <normal_fragment_maps>', PHOTO_NORMAL)
      .replace('#include <lights_fragment_end>', LAMP_READ);
  };
  material.customProgramCacheKey = () => (carpet ? 'sh-ground-carpet-4' : 'sh-ground-5');
  return material;
}

// Average a strip over the pixel footprint. Narrow paint fades with its
// coverage instead of blinking on and off as the camera moves.
const ROAD_PAINT = /* glsl */`
float stripCoverage(float d, float halfWidth, float pixel) {
  return clamp((halfWidth - abs(d)) / pixel + 0.5, 0.0, min(1.0, 2.0 * halfWidth / pixel));
}
float repeatPaint(float phase, float duty, float pixel) {
  float stripe = stripCoverage(fract(phase) - 0.5, duty * 0.5, pixel);
  return mix(stripe, duty, smoothstep(0.35, 1.0, pixel));
}
`;

const ROAD = /* glsl */`
  float cls = vCls;
  float across = vRoad.x;
  float along = vRoad.y;
  vec2 pixel = max(fwidth(vRoad), vec2(1e-4));
  float grain = vnoise(vWorld.xz * 1.3) * 0.6 + vnoise(vWorld.xz * 0.21) * 0.4;
  vec3 col = vec3(0.075, 0.077, 0.08) * (0.85 + 0.3 * grain);
  if (cls < 0.5) col *= 0.9;
  float rough = 0.86 - 0.1 * grain;
  bool under = vFlags > 0.5 && vFlags < 1.5;
  bool tunnel = vFlags > 1.5 && vFlags < 2.5;
  bool curb = vFlags > 2.5 && vFlags < 3.5;
  // a junction box: plain asphalt, no lane paint
  bool fill = vFlags > 3.5 && vFlags < 4.5;
  bool median = cls > 9.5 && cls < 10.5;
  float lanes = vFlags > 9.5 ? clamp(floor(vFlags + 0.5) - 10.0, 1.0, 12.0) : 2.0;
  vec2 ruv = vec2(vWorld.x, -vWorld.z);
  if (curb) {
    col = vec3(0.42, 0.41, 0.39);
    rough = 0.72;
    gNs = 0.0;
  } else if (under) {
    col *= 0.45;
    gNs = 0.0;
  }
  if (uPhotoOn > 0.5 && cls < 7.5 && !curb && !under) {
    int ai = int(G_ASPHALT);
    gUv = ruv * uGroundScale[ai];
    vec3 det = texture(uGroundAlb, vec3(gUv, G_ASPHALT)).rgb / uGroundMean[ai];
    col *= det;
    gNt = readNormal(uGroundNor, gUv, G_ASPHALT);
    gNs = 0.7;
  }
  if (cls > 7.5 && cls < 8.5 && !curb && uPhotoOn > 0.5) {
    int pi = int(G_PAVERS);
    gUv = ruv * uGroundScale[pi];
    vec3 det = texture(uGroundAlb, vec3(gUv, G_PAVERS)).rgb / uGroundMean[pi];
    col = vec3(0.3, 0.295, 0.28) * det * (0.92 + 0.16 * grain);
    gNt = readNormal(uGroundNor, gUv, G_PAVERS);
    gNs = 1.0;
    rough = 0.88;
  } else if (cls > 7.5 && cls < 8.5 && !curb) {
    // pavement: pale concrete slabs in running bond, fading out when smaller than a pixel
    vec2 q = vec2(along, across * 2.0) / vec2(0.6, 0.3);
    q.x += 0.5 * mod(floor(q.y), 2.0);
    vec2 f = fract(q), w = fwidth(q);
    float fine = 1.0 - smoothstep(0.3, 0.9, max(w.x, w.y));
    vec2 e = min(f, 1.0 - f) / max(w, vec2(1e-4));
    float joint = (1.0 - smoothstep(0.5, 1.5, min(e.x, e.y))) * fine;
    col = vec3(0.3, 0.295, 0.28) * (0.92 + 0.16 * hash12(floor(q))) * (0.9 + 0.2 * grain);
    col = mix(col, col * 0.55, joint);
    rough = 0.88;
  } else if (cls > 6.5 && cls < 7.5) {
    // Bars run with traffic and repeat across the road. Old tiles have
    // no width, so retain a four-lane estimate for those crossings.
    float width = vFlags > 10.0 ? vFlags - 10.0 : 14.0;
    float bars = max(1.0, floor(width / 0.8 + 0.5));
    float stripe = repeatPaint((across + 1.0) * 0.5 * bars, 0.55, pixel.x * 0.5 * bars);
    col = mix(col, vec3(0.72, 0.72, 0.68) * (0.9 + 0.15 * grain), stripe);
    rough = 0.7;
    gNs = 0.0;
  } else if (median) {
    // Kerbed median: a concrete kerb along both edges; a narrow one is
    // concrete all across, a wider one is planted with low shrubs.
    float width = max(vFlags - 10.0, 0.5);
    float x = (across * 0.5 + 0.5) * width;
    float edge = min(x, width - x);
    float px = max(pixel.x * 0.5 * width, 1e-3);
    float kerb = 1.0 - smoothstep(0.22 - px, 0.22 + px, edge);
    vec3 stone = vec3(0.4, 0.39, 0.37) * (0.9 + 0.2 * grain);
    vec3 green = vec3(0.13, 0.2, 0.08) * (0.65 + 0.7 * vnoise(vWorld.xz * 1.9)) * (0.85 + 0.3 * vnoise(vWorld.xz * 0.37));
    if (uPhotoOn > 0.5) {
      int gi = int(G_GRASS);
      vec2 guv = ruv * uGroundScale[gi] * 1.6;
      green *= texture(uGroundAlb, vec3(guv, G_GRASS)).rgb / uGroundMean[gi];
    }
    vec3 bed = width < 2.0 ? stone : green;
    col = mix(bed, stone * 1.08, kerb);
    rough = 0.9;
    gNs = 0.0;
  } else if (cls > 8.5 && cls < 9.5) {
    col = vec3(0.07, 0.07, 0.075);
    float sleeper = step(0.62, fract(along * 0.85));
    col = mix(col, vec3(0.2, 0.15, 0.1), sleeper * 0.85);
    float rail = 1.0 - smoothstep(0.015, 0.045, abs(abs(across) - 0.62));
    col = mix(col, vec3(0.5, 0.51, 0.53), rail);
    rough = mix(rough, 0.3, rail);
    if (tunnel) totalEmissiveRadiance += vec3(0.25, 0.55, 0.85) * uNight * 0.45;
  } else if (!under && !curb && !fill && cls < 6.5) {
    // Distances in approximate metres, so paint on the Bund boulevard
    // is no wider than it is on a two-lane road.
    bool oneWay = vFlags - floor(vFlags + 0.5) > 0.125;
    float halfWidth = 0.5 * (lanes * 3.35 + 0.5);
    float x = across * halfWidth;
    float px = pixel.x * halfWidth;
    float paint = stripCoverage(abs(x) - (halfWidth - 0.25), 0.075, px);
    vec3 paintCol = vec3(0.75, 0.75, 0.7);
    if (lanes > 1.5) {
      // Only the nearest internal divider can be resolved at street scale.
      float divider = clamp(floor((across + 1.0) * lanes * 0.5 + 0.5), 1.0, lanes - 1.0);
      float d = x - (2.0 * divider / lanes - 1.0) * halfWidth;
      bool center = !oneWay && 2.0 * divider == lanes;
      if (center && cls < 3.5) {
        // The reconstructed Bund boulevard retains its narrow median.
        float separation = lanes >= 8.0 ? 0.48 : 0.155;
        if (lanes >= 8.0) col = mix(col, vec3(0.1, 0.105, 0.09), stripCoverage(d, 0.4, px));
        float yellow = stripCoverage(abs(d) - separation, 0.075, px);
        paintCol = mix(paintCol, vec3(0.88, 0.55, 0.055), step(paint, yellow));
        paint = max(paint, yellow);
      } else if (center || cls < 3.5 || oneWay) {
        float period = cls < 0.5 ? 15.0 : 6.0;
        float dash = repeatPaint(along / period, 0.5, pixel.y / period);
        paint = max(paint, stripCoverage(d, 0.075, px) * dash);
      }
    }
    col = mix(col, paintCol * (0.9 + 0.15 * grain), clamp(paint, 0.0, 1.0) * 0.92);
    gNs *= 1.0 - 0.55 * clamp(paint, 0.0, 1.0);
  }
  diffuseColor.rgb = col;
  roughnessFactor = rough;
`;

export function createRoadMaterial() {
  const material = new THREE.MeshStandardMaterial({ color: 0xffffff, side: THREE.DoubleSide, roughness: 0.86, metalness: 0 });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, cityUniforms, photoUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec2 aRoad;
        attribute float aCls;
        attribute float aFlags;
        varying vec2 vRoad;
        varying float vCls;
        varying float vFlags;
        ${WORLD_VERT_PARS}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vRoad = aRoad;
        vCls = aCls;
        vFlags = aFlags;
        ${WORLD_VERT_SET}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uNight;
        varying vec2 vRoad;
        varying float vCls;
        varying float vFlags;
        ${WORLD_VERT_PARS}
        ${LAMP_PARS}
        ${NOISE}
        ${GROUND_PARS}
        ${ROAD_PAINT}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        ${ROAD}
        // From a drone height a lamp pool is a texel wide and the streets go
        // dark; in aerial night footage carriageways are continuous orange
        // lines, brightest on the arterials.
        if (vCls < 6.5 && !under && !curb) {
          float farRoad = smoothstep(350.0, 1600.0, distance(cameraPosition, vWorld));
          totalEmissiveRadiance += vec3(1.0, 0.62, 0.3) * uNight * farRoad * (vCls < 2.5 ? 0.38 : 0.16);
        }`)
      .replace('#include <normal_fragment_maps>', PHOTO_NORMAL)
      .replace('#include <lights_fragment_end>', LAMP_READ);
  };
  material.customProgramCacheKey = () => 'sh-road-9';
  material.polygonOffset = true;
  material.polygonOffsetFactor = -1;
  material.polygonOffsetUnits = -1;
  return material;
}

// ---------------------------------------------------------------- water
// Calm river water: what is seen of it is mostly what it mirrors, by Fresnel's
// share. The mirror picture (mirror.js) holds the city drawn upside down.
// Garden ponds stand metres above the river, so they get their own planar
// mirror; these uniforms stand in for the river's in the pond material.
export const pondMirrorUniforms = {
  uMirror: { value: null },
  uMirrorMatrix: { value: new THREE.Matrix4() },
  uMirrorOn: { value: 0 },
};

export function createWaterMaterial(mirror = null) {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
    uniforms: mirror ? { ...cityUniforms, ...mirror } : cityUniforms,
    vertexShader: /* glsl */`
      varying vec3 vWorld;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }
    `,
    fragmentShader: /* glsl */`
      uniform float uTime;
      uniform float uDark;
      uniform float uHaze;
      uniform float uSkyGain;
      uniform vec3 uSky;
      uniform vec3 uHorizon;
      uniform vec3 uSunDir;
      uniform vec3 uSunGlint;
      uniform sampler2D uMirror;
      uniform mat4 uMirrorMatrix;
      uniform float uMirrorOn;
      varying vec3 vWorld;
      ${NOISE}
      float ripple(vec2 p, float t) {
        p += 3.2 * vec2(vnoise(p * 0.11 + t * 0.03), vnoise(p * 0.11 + 9.0 - t * 0.03));
        float h = 0.3 * sin(dot(p, vec2(0.92, 0.39)) * 1.1 + t * 1.1);
        h += 0.28 * sin(dot(p, vec2(-0.45, 0.89)) * 1.6 - t * 1.4 + 1.3);
        h += 0.22 * sin(dot(p, vec2(0.2, -0.98)) * 2.7 + t * 1.9 + 4.0);
        h += 0.9 * (vnoise(p * 0.8 + vec2(t * 0.25, -t * 0.18)) - 0.5);
        return h;
      }
      void main() {
        float t = uTime, e = 0.12;
        float dist = distance(cameraPosition, vWorld);
        float amp = mix(0.01, 0.02, uDark) * clamp(180.0 / dist - 0.05, 0.15, 1.0);
        vec2 slope = vec2(ripple(vWorld.xz + vec2(e, 0.0), t) - ripple(vWorld.xz - vec2(e, 0.0), t),
                          ripple(vWorld.xz + vec2(0.0, e), t) - ripple(vWorld.xz - vec2(0.0, e), t)) * (amp / (2.0 * e));
        // long swells that survive into the distance and break up the mirror a little
        slope += vec2(sin(vWorld.x * 0.05 + t * 0.4), cos(vWorld.z * 0.043 - t * 0.33)) * mix(0.008, 0.02, uDark);
        vec3 n = normalize(vec3(-slope.x, 1.0, -slope.y));
        vec3 wv = normalize(vWorld - cameraPosition);
        vec3 wr = reflect(wv, n);
        float fresnel = 0.05 + 0.95 * pow(1.0 - max(dot(-wv, n), 0.0), 4.0);
        // the Huangpu is silty. At night it is a dark base; the mirror sits on top by Fresnel.
        // By day it reads as brown-green, not blue: the water body is the
        // colour of the silt, and the sky it mirrors is tinted by it.
        vec3 silt = vec3(0.115, 0.105, 0.072);
        vec3 body = mix(silt, vec3(0.04, 0.055, 0.062) * 0.2, uDark);
        body = mix(body, uHorizon * 0.42, uHaze * 0.28);
        vec3 seen = mix(uHorizon, uSky, pow(clamp(abs(wr.y), 0.0, 1.0), 0.5)) * uSkyGain * 0.9;
        float thing = 0.0;
        if (uMirrorOn > 0.5) {
          // One planar reflection. The matrix already has the Reflector bias,
          // so this uv is the mirrored camera's picture of the point.
          vec4 mc = uMirrorMatrix * vec4(vWorld, 1.0);
          vec2 uv = mc.xy / max(mc.w, 1e-4);
          // The plain planar reflection lines up on its own. At night the
          // ripples stretch each light into a column towards the viewer: a
          // few taps step back towards the buildings in the mirror picture,
          // and the brightest of them keeps the lit windows from greying out.
          // From a drone the streaks would smear whole blocks, so they ease off.
          float lowEye = 1.0 - smoothstep(120.0, 420.0, cameraPosition.y - vWorld.y);
          uv += vec2(n.x * mix(0.006, 0.012, uDark), n.z * mix(0.012, 0.028, uDark));
          float edge = max(max(-uv.x, uv.x - 1.0), max(-uv.y, uv.y - 1.0));
          float outside = mc.w < 0.0 ? 1.0 : smoothstep(-0.02, 0.08, edge);
          seen = texture2D(uMirror, clamp(uv, 0.002, 0.998)).rgb;
          float streak = 0.011 * uDark * lowEye;
          if (streak > 0.0005) {
            vec3 sum = seen;
            vec3 peak = seen;
            float wsum = 1.0;
            // Dithered per pixel, so thin lines smear instead of repeating as rungs.
            float jit = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
            for (int i = 1; i < 6; i++) {
              float w = 1.0 - float(i) / 6.0;
              vec3 tap = texture2D(uMirror, clamp(uv - vec2(0.0, streak * (float(i) - 1.0 + jit)), 0.002, 0.998)).rgb;
              sum += tap * w;
              wsum += w;
              peak = max(peak, tap * (0.55 + 0.45 * w));
            }
            seen = mix(sum / wsum, peak, 0.45);
          }
          thing = 1.0 - outside;
        }
        float cover = mix(fresnel * 0.82, 0.4 + 0.48 * fresnel, uDark);
        seen *= mix(vec3(0.86, 0.84, 0.72), vec3(1.0), uDark);
        vec3 col = mix(body, seen, cover * thing);
        float s = max(dot(wr, uSunDir), 0.0);
        col += uSunGlint * (pow(s, 600.0) * 6.0 + pow(s, 60.0) * 0.12);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

// ---------------------------------------------------------------- sky
// Horizon to zenith gradient, the sun, optional procedural clouds, and a night
// sky with stars and the city's glow at the horizon. The same shader (without
// the sun's disc, with a ground below the horizon) is baked into the
// environment map that glass reflects.
export function createSkyMaterial({ sunDisc = 1, ground = false } = {}) {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: { ...cityUniforms, uSunDisc: { value: sunDisc }, uGround: { value: ground ? 1 : 0 } },
    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0);
        gl_Position.z = gl_Position.w * 0.9999995;
      }
    `,
    fragmentShader: /* glsl */`
      uniform vec3 uSky;
      uniform vec3 uHorizon;
      uniform vec3 uSunDir;
      uniform float uDark;
      uniform float uDay;
      uniform float uTime;
      uniform float uSunDisc;
      uniform float uGround;
      uniform float uSkyGain;
      uniform float uCloudCover;
      uniform float uWarm;
      uniform float uHaze;
      varying vec3 vDir;
      ${NOISE}
      float fbm(vec2 p) {
        float s = 0.0, a = 0.5;
        for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = p * 2.03 + vec2(17.1, 9.3); a *= 0.5; }
        return s;
      }
      void main() {
        vec3 d = normalize(vDir);
        float h = max(d.y, 0.0);
        float sd = max(dot(d, normalize(uSunDir)), 0.0);
        vec3 col = mix(uHorizon, uSky, pow(h, mix(0.5, 0.2, uWarm)));
        float sunUp = smoothstep(-0.08, 0.02, uSunDir.y);
        col += mix(vec3(1.0, 0.82, 0.6), uHorizon, 0.4) * (pow(sd, 12.0) * 0.18 + pow(sd, 4.0) * 0.12 * (1.0 - uDay)) * sunUp;
        col += vec3(1.0, 0.82, 0.6) * pow(sd, 180.0) * 0.5 * sunUp;
        col += vec3(1.0, 0.96, 0.88) * smoothstep(0.992, 0.9992, sd) * 1.6 * uSunDisc * sunUp * (1.0 - uDark);
        if (d.y > 0.0 && uCloudCover > 0.0) {
          vec2 p = d.xz / (d.y + 0.12) * 0.9 + vec2(uTime * 0.006, uTime * 0.002);
          float c = fbm(p);
          float cover = smoothstep(1.0 - uCloudCover, 1.0 - uCloudCover + 0.22, c);
          float lit = fbm(p + uSunDir.xz * 0.12);
          vec3 cloud = mix(vec3(0.95, 0.96, 0.98), vec3(0.55, 0.6, 0.68), smoothstep(0.35, 0.85, lit * cover + c * 0.4));
          cloud = cloud * mix(1.0, 0.06, uDark) + vec3(1.0, 0.7, 0.45) * pow(sd, 6.0) * 0.25 * (1.0 - uDay);
          col = mix(col, cloud, cover * smoothstep(0.0, 0.16, d.y) * 0.92);
        }
        vec2 sp = d.xz / (abs(d.y) + 0.35) * 220.0;
        float star = step(0.9975, hash12(floor(sp))) * smoothstep(0.1, 0.5, d.y);
        col += vec3(0.8, 0.85, 1.0) * star * 0.12 * uDark * uSunDisc;
        vec3 moonDir = normalize(vec3(-0.62, 0.74, -0.22));
        float moon = smoothstep(0.99955, 0.9999, max(dot(d, moonDir), 0.0));
        col += vec3(0.9, 0.92, 0.98) * moon * (0.15 + 1.1 * uDark);
        vec3 below = uGround > 0.5 ? vec3(0.3, 0.28, 0.25) * mix(1.0, 0.06, uDark) * (0.2 + 0.8 * uDay) : uHorizon;
        vec3 hazeZen = vec3(0.68, 0.74, 0.82);
        vec3 hazeHor = vec3(0.96, 0.84, 0.76);
        vec3 hazy = mix(hazeHor, hazeZen, pow(clamp(d.y, 0.0, 1.0), 0.38));
        hazy = mix(hazy, hazeHor, exp(-max(d.y, 0.0) * 2.8) * 0.62);
        col = mix(col, hazy, uHaze * smoothstep(-0.02, 0.1, d.y));
        col = mix(col, below, 1.0 - smoothstep(-0.06, 0.0, d.y));
        gl_FragColor = vec4(col * uSkyGain, 1.0);
      }
    `,
  });
}

export function makeCircleTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const g = canvas.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 4, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,0.9)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const SIGN_NAMES = ['江边面馆', '浦江茶室', '石库门', '外滩书店', '晨光旅馆', '南市菜场', '明珠咖啡', '老城厢'];
const SIGN_COLORS = ['#8d2e2b', '#1d4e89', '#8a5a22', '#1f6a4e', '#6d2d4d', '#a15c28', '#243044', '#7a1e2d'];

export function makeSignAtlas() {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 128;
  const g = canvas.getContext('2d');
  g.font = '700 22px "WenQuanYi Micro Hei", "Droid Sans Fallback", sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  for (let i = 0; i < 8; i++) {
    const x = i * 128;
    g.fillStyle = SIGN_COLORS[i];
    g.fillRect(x, 0, 128, 128);
    g.fillStyle = '#fff6e4';
    g.fillRect(x + 8, 16, 112, 96);
    g.fillStyle = SIGN_COLORS[i];
    const name = SIGN_NAMES[i];
    if (name.length <= 4) {
      g.fillText(name.slice(0, 2), x + 64, 48);
      g.fillText(name.slice(2), x + 64, 82);
    } else {
      g.font = '700 18px "WenQuanYi Micro Hei", "Droid Sans Fallback", sans-serif';
      g.fillText(name, x + 64, 64);
      g.font = '700 22px "WenQuanYi Micro Hei", "Droid Sans Fallback", sans-serif';
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  return tex;
}
