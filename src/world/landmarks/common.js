import * as THREE from 'three';
import { cityUniforms, mirrorAlpha } from '../materials.js';

// Materials and mesh helpers shared by the landmark builders.

export const dark = new THREE.MeshStandardMaterial({ color: 0x3a4148, metalness: 0.45, roughness: 0.5 });
export const beaconMat = new THREE.MeshStandardMaterial({
  color: 0xff3030, emissive: new THREE.Color(0xff2020), emissiveIntensity: 0.4,
});
export const clockMat = new THREE.MeshStandardMaterial({
  color: 0xf4efe4, emissive: new THREE.Color(0xffe2a8), emissiveIntensity: 0,
});

export function glassMaterial(hex) {
  const mat = new THREE.MeshStandardMaterial({ color: hex, metalness: 0.62, roughness: 0.16 });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = cityUniforms.uNight;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vLm;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLm = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight;\nvarying vec3 vLm;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        float fyD = vLm.y / 4.15;
        float band = smoothstep(0.0, 0.08, fract(fyD)) * (1.0 - smoothstep(0.86, 0.98, fract(fyD)));
        diffuseColor.rgb = mix(diffuseColor.rgb * vec3(0.55, 0.6, 0.66), diffuseColor.rgb, band);
      `)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        // Offices at night are lit window by window, with a few floors fully
        // on. Whole floors switching together read as black-and-white zebra.
        float fy = vLm.y / 4.15;
        float row = floor(fy);
        float pane = smoothstep(0.1, 0.2, fract(fy)) * (1.0 - smoothstep(0.8, 0.92, fract(fy)));
        vec3 cellId = vec3(floor(vLm.x / 3.2), row, floor(vLm.z / 3.2));
        float roomHash = fract(sin(dot(cellId, vec3(12.99, 78.23, 37.71))) * 43758.5);
        float floorHash = fract(sin(row * 17.13) * 43758.5);
        float on = max(step(0.62, roomHash), step(0.88, floorHash));
        float warmth = 0.75 + 0.5 * fract(roomHash * 7.1);
        totalEmissiveRadiance += vec3(1.0, 0.84, 0.6) * pane * on * warmth * uNight * 0.42;
        totalEmissiveRadiance += vec3(0.5, 0.6, 0.75) * pane * uNight * 0.03;
      `)
      .replace('#include <opaque_fragment>', mirrorAlpha('band * 0.85'));
  };
  mat.customProgramCacheKey = () => `lm-glass4-${hex}`;
  return mat;
}

export function add(group, geo, mat) {
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  geo.computeBoundingSphere();
  group.add(mesh);
  return mesh;
}

export function tag(mesh, part, angle) {
  mesh.userData.part = part;
  if (angle != null) mesh.userData.angle = angle;
  return mesh;
}

// A closed glass shell. latN and lonN only divide the painted mullion grid.

export const concrete = new THREE.MeshStandardMaterial({ color: 0xc3ccd4, metalness: 0.35, roughness: 0.48 });

export function along(angle, radius, y) {
  return new THREE.Vector3(Math.cos(angle) * radius, y, Math.sin(angle) * radius);
}

export function tube(group, points, radius, mat, part, angle) {
  const curve = points.length === 2
    ? new THREE.LineCurve3(points[0], points[1])
    : new THREE.CatmullRomCurve3(points);
  const geo = new THREE.TubeGeometry(curve, Math.max(2, (points.length - 1) * 6), radius, 20, false);
  return tag(add(group, geo, mat), part, angle);
}

export function extrudeUp(shape, depth) {
  const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 6 });
  geo.rotateX(-Math.PI / 2);
  return geo;
}
