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

// For every grid point, the distance to the nearest segment less its half
// width, written only within `pad` metres of a segment.
export function distanceField(grid, segments, pad, field) {
  const { originX, originZ, step, cols, rows } = grid;
  for (const seg of segments) {
    const reach = pad + (seg.width || 0);
    const c0 = Math.max(0, Math.floor((Math.min(seg.ax, seg.bx) - reach - originX) / step));
    const c1 = Math.min(cols - 1, Math.ceil((Math.max(seg.ax, seg.bx) + reach - originX) / step));
    const r0 = Math.max(0, Math.floor((Math.min(seg.az, seg.bz) - reach - originZ) / step));
    const r1 = Math.min(rows - 1, Math.ceil((Math.max(seg.az, seg.bz) + reach - originZ) / step));
    for (let r = r0; r <= r1; r++) {
      const z = originZ + r * step;
      for (let c = c0; c <= c1; c++) {
        const d = segDist(originX + c * step, z, seg.ax, seg.az, seg.bx, seg.bz) - (seg.width || 0);
        const i = r * cols + c;
        if (d < field[i]) field[i] = d;
      }
    }
  }
  return field;
}

// Distance from each grid point to the nearest carriageway centreline, out to
// 22 m (40 beyond). The terrain paints pavement from it.
export function roadNearField(grid, segments) {
  return distanceField(grid, segments, 22, new Float32Array(grid.cols * grid.rows).fill(40));
}

// Segments from a flat ax az bx bz buffer.
export function segmentsFromFlat(flat) {
  const out = [];
  for (let k = 0; k + 3 < flat.length; k += 4) out.push({ ax: flat[k], az: flat[k + 1], bx: flat[k + 2], bz: flat[k + 3] });
  return out;
}

// Street blocks: the connected stretches of ground more than `clear` metres
// from any carriageway centre, numbered from 0. Cells in the street band get
// -1. The ground paint picks one cover for a whole block from this, so turf
// and yards end at the streets around them instead of at a fixed square grid.
export function plotLabels(nearRoad, cols, rows, clear = 10) {
  const label = new Int32Array(cols * rows).fill(-1);
  const stack = new Int32Array(cols * rows);
  let next = 0;
  for (let start = 0; start < label.length; start++) {
    if (label[start] !== -1 || nearRoad[start] < clear) continue;
    let top = 0;
    stack[top++] = start;
    label[start] = next;
    while (top) {
      const i = stack[--top];
      const c = i % cols;
      const r = (i - c) / cols;
      if (c > 0 && label[i - 1] === -1 && nearRoad[i - 1] >= clear) { label[i - 1] = next; stack[top++] = i - 1; }
      if (c < cols - 1 && label[i + 1] === -1 && nearRoad[i + 1] >= clear) { label[i + 1] = next; stack[top++] = i + 1; }
      if (r > 0 && label[i - cols] === -1 && nearRoad[i - cols] >= clear) { label[i - cols] = next; stack[top++] = i - cols; }
      if (r < rows - 1 && label[i + cols] === -1 && nearRoad[i + cols] >= clear) { label[i + cols] = next; stack[top++] = i + cols; }
    }
    next++;
  }
  return label;
}
