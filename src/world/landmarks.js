import * as THREE from 'three';
import { cityUniforms } from './materials.js';
import { CROWN_RGB, SCHEME_RGB, pearlShow } from '../shared/show.js';
import { beaconMat, clockMat } from './landmarks/common.js';
import { beamMat, columnMat, legMat, pearl, pearlBand, pearlMat } from './landmarks/pearl.js';
import {
  jinSpireMat, jinmao, jinmaoMaterial, magnolia, magnoliaShelf, shanghai, shanghaiCrownMat, swfc, swfcEdgeMat, swfcGlass,
} from './landmarks/towers.js';
import { asia, boc, bocom, bund18, bundPlain, bundStone, club, copperRoof, customs, customsWall, glazeRoof, hsbc, indochine, jardine, merchants, nisshin, peace, peaceSouth, russo, union, yokohama } from './landmarks/bund.js';

// Self-made stand-ins for towers an extruded footprint cannot describe. The
// builders live in ./landmarks/: pearl.js (Oriental Pearl), towers.js
// (Shanghai Tower, SWFC, Jin Mao, White Magnolia) and bund.js (the Bund row);
// common.js holds the materials and helpers they share.

const BUILDERS = {
  pearl, shanghai, swfc, jinmao, customs, magnolia, hsbc, peace, boc,
  club, union, nisshin, bund18, peaceSouth, bocom, merchants, jardine, indochine,
  asia, russo, yokohama,
};

export const landmarkNight = { pearlMat, pearlBand, beaconMat, clockMat };

// The OSM outline in the model's own frame (the inverse of rotation.y = yaw).
function localRing(item, yaw) {
  if (!item.ring || item.ring.length < 3) return null;
  const c = Math.cos(yaw);
  const sn = Math.sin(yaw);
  return item.ring.map(([x, z]) => {
    const dx = x - item.x;
    const dz = z - item.z;
    return [dx * c - dz * sn, dx * sn + dz * c];
  });
}

// Materials whose shaders read the model's own axes or heights (the SWFC
// skin, Jin Mao's floor grid, the Pearl's columns); merging them across
// models would move their panel grids.
export const LOCAL_AXIS_MATERIALS = new Set([swfcGlass, swfcEdgeMat, jinmaoMaterial(), columnMat, legMat]);

export function createLandmarks(list) {
  const group = new THREE.Group();
  group.name = 'landmarks';
  // Kept on the group: merging across models can empty the per-model groups.
  group.userData.list = list || [];
  for (const item of list || []) {
    const build = BUILDERS[item.id];
    if (!build) continue;
    // SWFC's footprint is nearly square, so the longest edge does not say which
    // face holds the aperture. The opening faces the river, southwest.
    const faceRiver = /^(customs|hsbc|peace|boc|club|union|nisshin|bund18|peaceSouth|bocom|merchants|jardine|indochine|asia|russo|yokohama)$/.test(item.id);
    const yaw = item.id === 'swfc' ? -Math.PI / 4 : faceRiver ? Math.PI / 2 : (item.yaw || 0);
    const model = build(item.h, { ring: localRing(item, yaw) });
    model.position.set(item.x, item.y, item.z);
    model.rotation.y = yaw;
    model.userData.landmark = item;
    group.add(model);
  }
  return group;
}

export function syncPearlShow(hour, pin) {
  const show = pearlShow(hour, pin);
  cityUniforms.uShowScheme.value = show.scheme;
  cityUniforms.uShowNext.value = show.next;
  cityUniforms.uShowFade.value = show.fade;
  cityUniforms.uShowPhase.value = show.pattern;
  const rgb = SCHEME_RGB[show.scheme];
  const nxt = SCHEME_RGB[show.next];
  const mix = (i) => rgb[i] * (1 - show.fade) + nxt[i] * show.fade;
  cityUniforms.uShowRGB.value.setRGB(mix(0), mix(1), mix(2));
  beamMat.uniforms.uColor.value.setRGB(mix(0), mix(1), mix(2));
  legMat.emissive.setRGB(mix(0) * 0.8, mix(1) * 0.8, mix(2) * 0.8);
  pearlBand.emissive.setRGB(mix(0), mix(1), mix(2));
  beaconMat.emissive.setRGB(mix(0), mix(1), mix(2));
  const crown = CROWN_RGB[show.scheme];
  const nextCrown = CROWN_RGB[show.next];
  const blend = (i) => crown[i] * (1 - show.fade) + nextCrown[i] * show.fade;
  shanghaiCrownMat.emissive.setRGB(blend(0), blend(1), blend(2));
  swfcEdgeMat.emissive.setRGB(0.72 + mix(0) * 0.22, 0.88, 1);
}

export function syncLandmarkNight(night) {
  pearlMat.emissiveIntensity = 0;
  pearlBand.emissiveIntensity = 0.02 + night * 1.35;
  columnMat.emissiveIntensity = 0;
  legMat.emissiveIntensity = 0;
  shanghaiCrownMat.emissiveIntensity = night * 0.32;
  swfcEdgeMat.emissiveIntensity = night * 0.48;
  jinSpireMat.emissiveIntensity = night * 1.1;
  bundStone.emissiveIntensity = 0;
  bundPlain.emissiveIntensity = 0;
  customsWall.emissiveIntensity = 0;
  copperRoof.emissiveIntensity = night * 0.5;
  glazeRoof.emissiveIntensity = night * 0.42;
  beaconMat.emissiveIntensity = 0.35 + night * 2;
  clockMat.emissiveIntensity = night * 0.62;
  // The shelf edges carry linear LEDs, so at night the tower reads as stacked white lines.
  magnoliaShelf.emissiveIntensity = night * 0.55;
}
