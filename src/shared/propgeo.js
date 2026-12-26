// Rooftop and quay blocks (air conditioners, water tanks, stair penthouses,
// pier posts) as one indexed position/normal mesh per tile. Built as typed
// arrays so the tile worker does it: hundreds of small three.js geometries
// and a merge per tile used to run on the main thread.
import { PROP } from './kinds.js';

// The shapes and sizes the viewer has always drawn for each kind.
function shapeOf(prop) {
  const s = prop.scale;
  if (prop.kind === PROP.AC) return { box: [s * 1.5, prop.extra, s] };
  if (prop.kind === PROP.TANK) return { cyl: [s * 0.55, s * 0.55, prop.extra, 8] };
  if (prop.kind === PROP.PENTHOUSE) return { box: [s, prop.extra, s * 0.72] };
  if (prop.kind === PROP.PIER) return { cyl: [0.45, 0.7, Math.max(1.2, prop.extra || 4), 6] };
  return null;
}

function countOf(shape) {
  if (shape.box) return { v: 24, i: 36 };
  const n = shape.cyl[3];
  // Side (2 rows of n+1), two caps (n centres + n+1 rim each).
  return { v: 2 * (n + 1) + 2 * (2 * n + 1), i: 6 * n + 6 * n };
}

const FACES = [
  // normal, then two in-plane axes (u, v) with u x v = normal
  [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
  [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
  [[0, 1, 0], [1, 0, 0], [0, 0, -1]],
  [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
  [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
  [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
];

export function staticPropArrays(props) {
  const shapes = [];
  let nv = 0;
  let ni = 0;
  for (const prop of props) {
    const shape = shapeOf(prop);
    if (!shape) continue;
    const c = countOf(shape);
    nv += c.v;
    ni += c.i;
    shapes.push([prop, shape]);
  }
  if (!shapes.length) return null;
  const position = new Float32Array(nv * 3);
  const normal = new Float32Array(nv * 3);
  const index = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
  let v = 0;
  let i = 0;
  for (const [prop, shape] of shapes) {
    const rot = prop.rot || 0;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    // Local y-up shape standing on y = 0, turned about Y (three.js rotateY),
    // then moved to the prop.
    const put = (x, y, z, nx, ny, nz) => {
      const o = v * 3;
      position[o] = cos * x + sin * z + prop.x;
      position[o + 1] = y + prop.y;
      position[o + 2] = -sin * x + cos * z + prop.z;
      normal[o] = cos * nx + sin * nz;
      normal[o + 1] = ny;
      normal[o + 2] = -sin * nx + cos * nz;
      return v++;
    };
    if (shape.box) {
      const [w, h, d] = shape.box;
      const half = [w / 2, h / 2, d / 2];
      for (const [n, a, b] of FACES) {
        const base = v;
        for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          const p = [0, 1, 2].map((k) => (n[k] + a[k] * su + b[k] * sv) * half[k] + (k === 1 ? h / 2 : 0));
          put(p[0], p[1], p[2], n[0], n[1], n[2]);
        }
        index.set([base, base + 1, base + 2, base, base + 2, base + 3], i);
        i += 6;
      }
      continue;
    }
    const [top, bottom, h, n] = shape.cyl;
    // Side normals lean with the taper, as three.js CylinderGeometry does.
    const slope = (bottom - top) / h;
    const rows = [];
    for (const [y, r] of [[h, top], [0, bottom]]) {
      const row = [];
      for (let x = 0; x <= n; x++) {
        const t = (x / n) * Math.PI * 2;
        const s = Math.sin(t);
        const c = Math.cos(t);
        const len = Math.hypot(s, slope, c);
        row.push(put(r * s, y, r * c, s / len, slope / len, c / len));
      }
      rows.push(row);
    }
    for (let x = 0; x < n; x++) {
      const a = rows[0][x];
      const b = rows[1][x];
      const c = rows[1][x + 1];
      const d = rows[0][x + 1];
      index.set([a, b, d, b, c, d], i);
      i += 6;
    }
    for (const [y, r, sign] of [[h, top, 1], [0, bottom, -1]]) {
      const centres = v;
      for (let x = 0; x < n; x++) put(0, y, 0, 0, sign, 0);
      const rim = v;
      for (let x = 0; x <= n; x++) {
        const t = (x / n) * Math.PI * 2;
        put(r * Math.sin(t), y, r * Math.cos(t), 0, sign, 0);
      }
      for (let x = 0; x < n; x++) {
        const c = centres + x;
        const e = rim + x;
        if (sign > 0) index.set([e, e + 1, c], i);
        else index.set([e + 1, e, c], i);
        i += 3;
      }
    }
  }
  return { position, normal, index };
}
