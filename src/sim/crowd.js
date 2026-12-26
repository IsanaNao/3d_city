import { mulberry32 } from '../shared/rng.js';
import { pathFromFlat, samplePath } from './path.js';

const SKIP = new Set([0, 9]);

function midpoint(edge) {
  const pts = edge.path.pts;
  const p = pts[Math.floor(pts.length / 2)] || pts[0];
  return p || { x: 0, z: 0 };
}

// The Bund area's origin, as in tools/pipeline/config.mjs (a test keeps the
// two the same). Its crowd is placed in those coordinates. A manifest
// without an origin is from before areas: the Bund.
export const BUND_ORIGIN = [121.4978, 31.239];
export function inBundFrame(origin) {
  if (!origin) return true;
  return Math.abs(origin.lon - BUND_ORIGIN[0]) < 1e-7 && Math.abs(origin.lat - BUND_ORIGIN[1]) < 1e-7;
}

// Where people walk in the Bund area: the riverfront and Lujiazui, which
// lie west of its centre. Another area is centred on itself.
export const BUND_CROWD = { minX: -1500, maxX: 900, minZ: -1100, maxZ: 1100 };
export const CENTRED_CROWD = { minX: -1200, maxX: 1200, minZ: -1100, maxZ: 1100 };

export function createCrowd(graph, { seed = 11, box = BUND_CROWD } = {}) {
  const walks = graph.walks || [];
  const edges = walks.length
    ? walks.filter((edge) => edge.length > 18)
    : (graph.edges || []).filter((edge) => edge.length > 28 && !SKIP.has(edge.cls));
  if (!edges.length) return { people: [] };
  const rng = mulberry32(seed);
  const eligible = [];
  for (const edge of edges) {
    const mid = midpoint(edge);
    const central = mid.x > box.minX && mid.x < box.maxX && mid.z > box.minZ && mid.z < box.maxZ;
    if (!central || edge.cls > 4) continue;
    eligible.push(edge);
  }
  // Major roads first, and a step sized to the whole set, so one district
  // does not consume the cap before Lujiazui's sidewalks are reached.
  eligible.sort((a, b) => a.cls - b.cls || b.length - a.length);
  const major = eligible.filter((edge) => edge.cls <= 2);
  const minor = eligible.filter((edge) => edge.cls > 2);
  const majorLen = major.reduce((sum, edge) => sum + edge.length, 0) || 1;
  const majorStep = Math.max(16, majorLen / 1100);
  const people = [];
  const place = (list, stepFor) => {
    for (const edge of list) {
      const step = stepFor(edge);
      const half = walks.length ? Math.max(0.35, (edge.sidewalk || 3.2) * 0.28) : 0.8;
      for (let dist = 4 + rng() * step * 0.4; dist < edge.length && people.length < 1600; dist += step) {
        people.push({
          edge,
          dist,
          speed: 0.85 + rng() * 0.7,
          dir: 1,
          side: 1,
          offset: (rng() * 2 - 1) * half,
          phase: rng() * Math.PI * 2,
        });
      }
      if (people.length >= 1600) return;
    }
  };
  place(major, (edge) => (edge.cls <= 1 ? majorStep * 0.7 : majorStep));
  place(minor, () => 70);
  return { people };
}

// Strollers on the riverside promenades, walking both ways along the lanes
// (from promenadeLanes). The Bund deck is the busiest walk in the city, so
// it gets most of them. Same person shape as the street crowd.
// Walking lanes down the shopping streets: four lines across the street,
// on the ground. `weight` makes them busier than the riverside, metre for metre.
export function shopStreetLanes(streets, heightAt, offsets = [-7, -2.5, 2.5, 7]) {
  const lanes = [];
  for (const street of streets || []) {
    const pts = street.points;
    if (!pts || pts.length < 2) continue;
    for (const off of offsets) {
      const flat = [];
      for (let i = 0; i < pts.length; i++) {
        const a = pts[Math.max(0, i - 1)];
        const b = pts[Math.min(pts.length - 1, i + 1)];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const x = pts[i][0] - ((b[1] - a[1]) / len) * off;
        const z = pts[i][1] + ((b[0] - a[0]) / len) * off;
        flat.push(x, heightAt(x, z) + 0.05, z);
      }
      lanes.push({ points: flat, weight: 5 });
    }
  }
  return lanes;
}

export function createPromenade(lanes, { seed = 23, count = 2600 } = {}) {
  const rng = mulberry32(seed);
  const paths = [];
  for (const lane of lanes || []) {
    const n = lane.points.length / 3;
    if (n < 2) continue;
    const back = [];
    for (let i = n - 1; i >= 0; i--) back.push(lane.points[i * 3], lane.points[i * 3 + 1], lane.points[i * 3 + 2]);
    for (const flat of [lane.points, back]) {
      const path = pathFromFlat(flat);
      if (path.length > 30) paths.push({ path, length: path.length, weight: path.length * (lane.weight ?? (lane.bund ? 4 : 1)) });
    }
  }
  const total = paths.reduce((s, p) => s + p.weight, 0);
  const people = [];
  if (!total) return { people };
  for (const edge of paths) {
    const n = Math.round((count * edge.weight) / total);
    for (let i = 0; i < n; i++) {
      people.push({
        edge,
        dist: rng() * edge.length,
        speed: 0.6 + rng() * 0.75,
        side: 1,
        offset: (rng() * 2 - 1) * 2.2,
        phase: rng() * Math.PI * 2,
      });
    }
  }
  return { people };
}

// People walk to the end of their stretch of pavement and turn back; they
// used to jump from the end to the start.
export function stepCrowd(crowd, dt) {
  if (!crowd) return;
  for (const person of crowd.people) {
    const length = person.edge.length;
    person.dist += person.speed * (person.dir ?? 1) * dt;
    if (person.dist > length) { person.dist = Math.max(0, 2 * length - person.dist); person.dir = -1; }
    if (person.dist < 0) { person.dist = Math.min(length, -person.dist); person.dir = 1; }
    person.phase += dt * (person.speed * 2.2);
  }
}

export function personPose(person) {
  // samplePath wraps, so the far end itself would read as the start.
  const pose = samplePath(person.edge.path, Math.min(person.dist, person.edge.path.length * (1 - 1e-9)));
  // The offset follows the pavement's direction, not the walker's, so a
  // person turning back stays in the same lane of the pavement.
  const len = Math.hypot(pose.dx, pose.dz) || 1;
  const nx = -pose.dz / len;
  const nz = pose.dx / len;
  const facing = person.dir < 0 ? -1 : 1;
  return {
    x: pose.x + nx * person.offset * person.side,
    y: pose.y,
    z: pose.z + nz * person.offset * person.side,
    dx: pose.dx * facing,
    dz: pose.dz * facing,
    bob: Math.abs(Math.sin(person.phase)) * 0.05,
  };
}

function curvePath(samples, waterY) {
  const flat = [];
  for (const p of samples) flat.push(p[0], waterY + 0.15, p[1]);
  return pathFromFlat(flat);
}

// Two lanes in the Huangpu channel off the Bund, plus one further toward Lujiazui.
// When a centreline is available the lanes follow its curve instead of a straight x.
// The straight lanes are where the river runs in the Bund area; elsewhere
// they crossed dry land, so a lane is kept only if `overWater` holds along it.
export function createBoats(waterY, centerline, { overWater = () => true } = {}) {
  const line = (centerline || []).filter((p) => Array.isArray(p) && p.length >= 2);
  if (line.length >= 6) {
    const path = curvePath(line, waterY);
    // cruise: the share of the lane that are the big lit sightseeing boats;
    // the rest are small launches. The slow inner lane by the Bund is all cruise.
    const lanes = [
      { offset: 24, speed: 3.4, dir: 1, cruise: 0.5 },
      { offset: -40, speed: 2.7, dir: -1, cruise: 0.5 },
      { offset: 78, speed: 4.1, dir: 1, cruise: 0 },
      { offset: -92, speed: 2.1, dir: -1, cruise: 1, count: 4 },
    ];
    let near0 = 0;
    let near1 = path.length;
    for (let i = 0; i < path.pts.length; i++) {
      if (Math.abs(path.pts[i].z) < 900) { near0 = path.cum[i]; break; }
    }
    for (let i = path.pts.length - 1; i >= 0; i--) {
      if (Math.abs(path.pts[i].z) < 900) { near1 = path.cum[i]; break; }
    }
    const span = Math.max(120, near1 - near0);
    const boats = [];
    for (const lane of lanes) {
      const n = lane.count || 5;
      for (let i = 0; i < n; i++) {
        boats.push({
          path,
          offset: lane.offset,
          speed: lane.speed,
          dir: lane.dir,
          dist: near0 + span * (i + 0.22) / n,
          y: waterY + 0.15,
          cruise: (i % 2) < lane.cruise * 2 - 0.01 || lane.cruise >= 1,
        });
      }
    }
    return boats;
  }
  const lanes = [
    { x: -900, z0: -820, z1: 980, speed: 3.6, dir: 1 },
    { x: -760, z0: -820, z1: 980, speed: 2.8, dir: -1 },
    { x: -420, z0: -360, z1: 640, speed: 4.4, dir: 1 },
  ].filter((lane) => {
    for (let z = lane.z0; z <= lane.z1; z += 40) if (!overWater(lane.x, z)) return false;
    return true;
  });
  const boats = [];
  for (const lane of lanes) {
    const span = lane.z1 - lane.z0;
    for (let i = 0; i < 3; i++) {
      boats.push({
        ...lane,
        z: lane.z0 + (span * (i + 0.35)) / 3,
        y: waterY + 0.15,
      });
    }
  }
  return boats;
}

export function stepBoats(boats, dt) {
  for (const boat of boats) {
    if (boat.path) {
      boat.dist += boat.speed * boat.dir * dt;
      const len = boat.path.length || 1;
      if (boat.dist >= len) boat.dist -= len;
      if (boat.dist < 0) boat.dist += len;
      continue;
    }
    boat.z += boat.speed * boat.dir * dt;
    if (boat.z > boat.z1) boat.z = boat.z0;
    if (boat.z < boat.z0) boat.z = boat.z1;
  }
}

const _boatPath = {};

// Boats wrap from the end of their lane to its start, which lies at the
// edge of the area. They shrink away over the last stretch and grow back
// at the start, instead of vanishing at one end and appearing at the other.
const FADE = 80;
const edgeFade = (along, length) => Math.max(0, Math.min(1, Math.min(along, length - along) / FADE));

// Pass `out` to reuse one pose object per boat across frames.
export function boatPose(boat, out = {}) {
  if (!boat.path) {
    out.x = boat.x; out.y = boat.y; out.z = boat.z; out.dx = 0; out.dz = boat.dir || 1;
    out.fade = edgeFade(boat.z - boat.z0, boat.z1 - boat.z0);
    return out;
  }
  out.fade = edgeFade(boat.dist, boat.path.length || 1);
  const pose = samplePath(boat.path, boat.dist, _boatPath);
  const len = Math.hypot(pose.dx, pose.dz) || 1;
  const nx = -pose.dz / len;
  const nz = pose.dx / len;
  out.x = pose.x + nx * boat.offset;
  out.y = boat.y;
  out.z = pose.z + nz * boat.offset;
  out.dx = pose.dx * boat.dir;
  out.dz = pose.dz * boat.dir;
  return out;
}
