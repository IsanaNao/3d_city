import * as THREE from 'three';
import { TILE, tileKey } from '../shared/geo.js';

// Static building meshes and landmark models can straddle tile boundaries.
// Register their actual world bounds, including overhanging roofs.
export function createCollisionIndex() {
  const cells = new Map();
  const entries = new Map();
  const sweep = new THREE.Box3();
  const raycaster = new THREE.Raycaster();
  const candidates = [];
  const hits = [];
  let query = 0;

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
    add(object) {
      if (entries.has(object)) return;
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
  };
}
