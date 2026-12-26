import * as THREE from 'three';
import { MeshBVH, acceleratedRaycast } from 'three-mesh-bvh';
import { TILE, tileKey } from '../shared/geo.js';

// Static building meshes and landmark models can straddle tile boundaries.
// Register their actual world bounds, including overhanging roofs.
// The hand-built landmarks merge into a few meshes of tens of thousands of
// triangles each; a plain raycast through the Pearl tested every one of them
// on each frame the camera moved nearby. Those meshes get a bounding volume
// hierarchy. A tree takes up to ~45 ms for the largest mesh, so browsers
// build them in a worker, one mesh at a time; elsewhere (tests, or if the
// worker fails) they are built in idle slices on this thread.
// `indirect` leaves the index buffer untouched, so drawing is unchanged.
const BVH_OPTIONS = { indirect: true };
const idle = () => new Promise((resolve) => {
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(resolve, { timeout: 2000 });
    return;
  }
  setTimeout(resolve, 16)?.unref?.();
});

let useWorker = typeof window !== 'undefined' && typeof Worker === 'function';
let treeWorker = null;

async function buildTree(geometry) {
  if (useWorker) {
    try {
      if (!treeWorker) {
        const { GenerateMeshBVHWorker } = await import('three-mesh-bvh/src/workers/GenerateMeshBVHWorker.js');
        treeWorker = new GenerateMeshBVHWorker();
      }
      return await treeWorker.generate(geometry, BVH_OPTIONS);
    } catch (error) {
      console.warn('BVH worker unavailable, building on the main thread:', error);
      useWorker = false;
      releaseTreeWorker();
    }
  }
  await idle();
  return new MeshBVH(geometry, BVH_OPTIONS);
}

function releaseTreeWorker() {
  treeWorker?.dispose();
  treeWorker = null;
}

export function createCollisionIndex() {
  const cells = new Map();
  const entries = new Map();
  const sweep = new THREE.Box3();
  const raycaster = new THREE.Raycaster();
  const candidates = [];
  const hits = [];
  let query = 0;
  // Only the nearest wall matters; each mesh can stop at its first hit.
  raycaster.firstHitOnly = true;
  const pending = [];
  let building = false;

  // One tree at a time, in order; a mesh removed meanwhile is skipped and a
  // tree that finishes after its mesh left is dropped.
  async function drain() {
    while (pending.length) {
      const mesh = pending[0];
      if (mesh.userData.collisionIndexed && !mesh.geometry.boundsTree) {
        try {
          const tree = await buildTree(mesh.geometry);
          if (mesh.userData.collisionIndexed) mesh.geometry.boundsTree = tree;
        } catch (error) {
          console.warn('Collision tree failed; this model keeps the plain raycast:', error);
        }
      }
      pending.shift();
    }
    releaseTreeWorker();
    building = false;
  }

  function schedule() {
    if (building) return;
    building = true;
    drain();
  }

  function visitCells(box, visit) {
    const maxX = Math.floor(box.max.x / TILE);
    const maxZ = Math.floor(box.max.z / TILE);
    if (!Number.isSafeInteger(maxX) || !Number.isSafeInteger(maxZ)) return;
    for (let x = Math.floor(box.min.x / TILE); x <= maxX; x++) {
      for (let z = Math.floor(box.min.z / TILE); z <= maxZ; z++) {
        visit(tileKey(x, z));
      }
    }
  }

  function consider(entry) {
    if (entry.seen === query) return;
    entry.seen = query;
    if (sweep.intersectsBox(entry.bounds)) candidates.push(entry.object);
  }

  function collect(key) {
    const cell = cells.get(key);
    if (cell) for (const entry of cell) consider(entry);
  }

  return {
    // `accelerate` marks large static models whose meshes get a BVH.
    add(object, { accelerate = false } = {}) {
      if (entries.has(object)) return;
      if (accelerate) {
        object.traverse((mesh) => {
          if (!mesh.isMesh || mesh.isInstancedMesh || mesh.geometry.boundsTree) return;
          // Falls back to the ordinary raycast until the tree exists.
          mesh.raycast = acceleratedRaycast;
          mesh.userData.collisionIndexed = true;
          pending.push(mesh);
        });
        schedule();
      }
      const bounds = new THREE.Box3().setFromObject(object);
      if (bounds.isEmpty()) return;
      const entry = { bounds, object, seen: 0 };
      entries.set(object, entry);
      visitCells(bounds, (key) => {
        if (!cells.has(key)) cells.set(key, new Set());
        cells.get(key).add(entry);
      });
    },
    remove(object) {
      const entry = entries.get(object);
      if (!entry) return;
      entries.delete(object);
      object.traverse((mesh) => {
        if (!mesh.userData?.collisionIndexed) return;
        mesh.userData.collisionIndexed = false;
        mesh.geometry.boundsTree = undefined;
      });
      visitCells(entry.bounds, (key) => {
        const cell = cells.get(key);
        cell.delete(entry);
        if (!cell.size) cells.delete(key);
      });
    },
    // Render clusters hide individual building meshes. Their original
    // triangles still describe the walls, even during a rapid zoom in.
    distance(from, to) {
      const length = from.distanceTo(to);
      if (!length || !entries.size) return Infinity;
      sweep.makeEmpty().expandByPoint(from).expandByPoint(to);
      query++;
      // A large jump can cover more empty cells than there are models.
      if (length > 4 * TILE) {
        for (const entry of entries.values()) consider(entry);
      } else {
        visitCells(sweep, collect);
      }
      if (!candidates.length) return Infinity;
      raycaster.ray.origin.copy(from);
      raycaster.ray.direction.subVectors(to, from).divideScalar(length);
      raycaster.far = length;
      raycaster.intersectObjects(candidates, true, hits);
      const distance = hits[0]?.distance ?? Infinity;
      candidates.length = hits.length = 0;
      return distance;
    },
    // Meshes still waiting for their BVH (tests and measurements).
    get pendingTrees() { return pending.length; },
  };
}
