export function pathFromFlat(flat) {
  const pts = [];
  for (let i = 0; i < flat.length; i += 3) pts.push({ x: flat[i], y: flat[i + 1], z: flat[i + 2] });
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  }
  return { pts, cum, length: cum[cum.length - 1] || 0 };
}

// Position and direction at `dist` metres along the path (wrapping). Pass
// `out` to reuse an object in per-frame loops.
export function samplePath(path, dist, out = {}) {
  const length = path.length || 1;
  let d = dist % length;
  if (d < 0) d += length;
  // First vertex at or past d, by bisection: long rail and river paths have
  // thousands of points and every car, person and carriage samples each step.
  const cum = path.cum;
  let lo = 1;
  let hi = Math.max(1, cum.length - 1);
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] < d) lo = mid + 1;
    else hi = mid;
  }
  const i = lo;
  const i1 = Math.min(path.pts.length - 1, Math.max(1, i));
  const i0 = i1 - 1;
  const span = (path.cum[i1] - path.cum[i0]) || 1;
  const t = Math.max(0, Math.min(1, (d - path.cum[i0]) / span));
  const a = path.pts[i0];
  const b = path.pts[i1];
  out.x = a.x + (b.x - a.x) * t;
  out.y = a.y + (b.y - a.y) * t;
  out.z = a.z + (b.z - a.z) * t;
  out.dx = b.x - a.x;
  out.dz = b.z - a.z;
  return out;
}

export function headingOf(dx, dz) {
  return Math.atan2(dz, dx);
}

export function yawFromHeading(dx, dz) {
  // Geometry faces +X. Three.js Y rotation maps +X to (cos θ, -sin θ) in (x, z).
  return Math.atan2(-dz, dx);
}
