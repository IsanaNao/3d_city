import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { pick } from '../../src/app/pick.js';
import { createClusters } from '../../src/world/clusters.js';

const box = (z, size = 10) => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(size, size, size), new THREE.MeshBasicMaterial());
  mesh.position.set(0, 0, z);
  mesh.updateMatrixWorld(true);
  return mesh;
};

function scene({ landmarkZ = null, bridgeZ = null, hidden = false } = {}) {
  const building = box(-100);
  const landmarks = new THREE.Group();
  if (landmarkZ != null) {
    const model = new THREE.Group();
    model.userData.landmark = { id: 'pearl', name: '东方明珠广播电视塔', h: 468 };
    const part = box(landmarkZ);
    part.visible = !hidden;
    model.add(part);
    landmarks.add(model);
  }
  const bridges = new THREE.Group();
  if (bridgeZ != null) bridges.add(box(bridgeZ));
  landmarks.updateMatrixWorld(true);
  bridges.updateMatrixWorld(true);
  return { pickables: [building], landmarks, bridges, building };
}

// Looking down -z from the origin.
const ray = new THREE.Raycaster(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1));

test('the nearest of building, landmark and bridge wins', () => {
  const plain = scene();
  assert.equal(pick(ray, plain).building.object, plain.building);
  // A landmark in front of the building is what was clicked.
  assert.equal(pick(ray, scene({ landmarkZ: -50 })).landmark.name, '东方明珠广播电视塔');
  // Behind it, the building is.
  const behind = scene({ landmarkZ: -150 });
  assert.equal(pick(ray, behind).building.object, behind.building);
  // A hidden landmark part (the beams by day) does not catch the click.
  const hidden = scene({ landmarkZ: -50, hidden: true });
  assert.equal(pick(ray, hidden).building.object, hidden.building);
  // A bridge deck in front hides the building and shows no card.
  assert.equal(pick(ray, scene({ bridgeZ: -50 })), null);
  assert.equal(pick(new THREE.Raycaster(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 1)), plain), null);
});

test('distant merged buildings still pick the original tile and occlude landmarks', () => {
  const view = scene({ landmarkZ: -160 });
  const world = new THREE.Scene();
  const clusters = createClusters(world);
  const a = new THREE.Group();
  const b = new THREE.Group();
  for (const [group, mesh, tx] of [[a, view.building, 0], [b, box(-250), 1]]) {
    group.add(mesh);
    group.userData.parts = { building: mesh };
    world.add(group);
    clusters.add(group, tx, -1);
  }
  clusters.update(new THREE.Vector3(4000, 0, 0));
  assert.equal(view.building.visible, false);
  assert.equal(pick(ray, view)?.building?.object, view.building);
  a.visible = false;
  assert.equal(pick(ray, view)?.landmark?.id, 'pearl');
  a.visible = true;
  clusters.update(new THREE.Vector3());
  assert.equal(pick(ray, view)?.building?.object, view.building);
  view.building.visible = false;
  assert.equal(pick(ray, view)?.landmark?.id, 'pearl');
});
