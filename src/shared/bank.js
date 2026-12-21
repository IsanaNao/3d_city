// Flood-wall geometry helpers shared by the main thread (terrain paint) and
// the tile worker (park drape trimming). No three.js here: workers import it.

export function segDist(px, pz, ax, az, bx, bz) {
  const abx = bx - ax;
  const abz = bz - az;
  const ab2 = abx * abx + abz * abz || 1e-6;
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / ab2));
  return Math.hypot(px - (ax + abx * t), pz - (az + abz * t));
}

// Embankment polylines as flat segments with the promenade width.
export function embankmentSegments(lines) {
  const out = [];
  for (const line of lines || []) {
    const pts = line.points || [];
    const width = line.width || 24;
    for (let i = 1; i < pts.length; i++) {
      out.push({
        ax: pts[i - 1].x, az: pts[i - 1].z, bx: pts[i].x, bz: pts[i].z, width,
      });
    }
  }
  return out;
}

// A bucketed point-near-segment test: is (x, z) within the promenade width
// (plus `extra`) of any embankment segment?
export function hardBankHash(segments) {
  const cell = 48;
  const buckets = new Map();
  const key = (ix, iz) => (ix + 32768) * 65536 + (iz + 32768);
  for (const seg of segments) {
    const minX = Math.min(seg.ax, seg.bx) - seg.width - 8;
    const maxX = Math.max(seg.ax, seg.bx) + seg.width + 8;
    const minZ = Math.min(seg.az, seg.bz) - seg.width - 8;
    const maxZ = Math.max(seg.az, seg.bz) + seg.width + 8;
    const ix0 = Math.floor(minX / cell);
    const ix1 = Math.floor(maxX / cell);
    const iz0 = Math.floor(minZ / cell);
    const iz1 = Math.floor(maxZ / cell);
    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iz = iz0; iz <= iz1; iz++) {
        const k = key(ix, iz);
        let list = buckets.get(k);
        if (!list) { list = []; buckets.set(k, list); }
        list.push(seg);
      }
    }
  }
  return (x, z, extra = 0) => {
    const ix = Math.floor(x / cell);
    const iz = Math.floor(z / cell);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const list = buckets.get(key(ix + dx, iz + dz));
        if (!list) continue;
        for (const seg of list) {
          if (segDist(x, z, seg.ax, seg.az, seg.bx, seg.bz) < seg.width + extra) return true;
        }
      }
    }
    return false;
  };
}
