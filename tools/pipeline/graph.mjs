import { ROAD } from '../../src/shared/kinds.js';
import { coordKey, offsetPolyline, polylineLength } from './geom.mjs';

function pointAlongFromEnd(points, ys, dist) {
  let remain = dist;
  for (let i = points.length - 1; i > 0; i--) {
    const a = points[i - 1];
    const b = points[i];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len >= remain) {
      const t = remain / (len || 1);
      return {
        x: b[0] + (a[0] - b[0]) * t,
        z: b[1] + (a[1] - b[1]) * t,
        y: ys[i] + (ys[i - 1] - ys[i]) * (remain / (len || 1)),
      };
    }
    remain -= len;
  }
  return null;
}

// A zebra across a road, depth metres deep, starting setback metres back
// from the junction at the end of points.
function crosswalk(points, ys, width, setback, depth = 5) {
  if (polylineLength(points) < setback + depth + 2) return null;
  const far = pointAlongFromEnd(points, ys, setback + depth);
  const near = pointAlongFromEnd(points, ys, setback);
  if (!far || !near) return null;
  return {
    points: [[far.x, far.z], [near.x, near.z]],
    y: [far.y + 0.05, near.y + 0.05],
    width,
    cls: ROAD.CROSSWALK,
    flags: 0,
  };
}

const MAJOR = new Set([ROAD.PRIMARY, ROAD.SECONDARY, ROAD.TERTIARY]);
const NO_ZEBRA = new Set([ROAD.MOTORWAY, ROAD.LINK, ROAD.SERVICE]);

// Zebras go on the arms of signalled junctions and of major crossings, and across the mouth of a side
// street where it meets a bigger road. Driveways, service roads and the joins
// in a street that merely continues get none. Each zebra sits just outside the
// widest road it meets, not at a fixed distance inside it.
// onRoad(x, z, y, road), when given, says whether a point lies on a carriageway
// other than road; a zebra then steps back until it clears the far carriageway
// of a split boulevard as well.
function junctionCrosswalks(nodes, arms, onRoad = null) {
  const out = [];
  arms.forEach((list, id) => {
    if (list.length < 3) return;
    const node = nodes[id];
    const roads = list.map((arm) => arm.piece.road);
    const majors = roads.filter((road) => MAJOR.has(road.cls)).length;
    const minor = Math.max(...roads.map((road) => road.cls ?? ROAD.RESIDENTIAL));
    for (const arm of list) {
      const road = arm.piece.road;
      if (NO_ZEBRA.has(road.cls)) continue;
      // Two major roads crossing (three or more major arms) are signalled in
      // practice even where OSM has no signal node.
      const crossing = node.signal || majors >= 3;
      if (!crossing && !(majors >= 2 && road.cls === minor && !MAJOR.has(road.cls))) continue;
      let cross = 0;
      for (const other of roads) if (other !== road) cross = Math.max(cross, other.width / 2);
      const setback = Math.min(30, cross + 1.5);
      const points = arm.atEnd ? arm.piece.points : arm.piece.points.slice().reverse();
      const ys = arm.atEnd ? arm.piece.y : arm.piece.y.slice().reverse();
      const width = Math.min(road.width, 46);
      let mark = crosswalk(points, ys, width, setback);
      for (let back = setback; mark && onRoad && back <= 40; back += 2) {
        mark = crosswalk(points, ys, width, back);
        if (!mark) break;
        const blocked = mark.points.some(([x, z], k) => onRoad(x, z, mark.y[k], road));
        if (!blocked) break;
        if (back + 2 > 40) mark = null;
      }
      if (mark) out.push(mark);
    }
  });
  return out;
}

function convexHull(points) {
  const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), p) <= 0) upper.pop();
    upper.push(p);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

// The paved box of a junction. Each arm meets the others with its own end
// cut square, so the corners between arms showed bare ground and the lane
// lines of every arm ran on through the middle. One plain patch is laid over
// the box: each arm is cut just past the roads that cross it, with a 3 m
// chamfer standing in for the kerb radius.
function junctionPads(nodes, arms) {
  const out = [];
  arms.forEach((list, id) => {
    if (list.length < 3) return;
    if (list.some((arm) => arm.piece.road.bridge || arm.piece.road.ribbon)) return;
    const node = nodes[id];
    const ends = list.map((arm) => {
      const points = arm.atEnd ? arm.piece.points : arm.piece.points.slice().reverse();
      const ys = arm.atEnd ? arm.piece.y : arm.piece.y.slice().reverse();
      const n = points.length;
      // The arm's heading away from the node, from its last few metres.
      const back = pointAlongFromEnd(points, ys, Math.min(6, polylineLength(points))) || { x: points[n - 2][0], z: points[n - 2][1] };
      const len = Math.hypot(back.x - node.x, back.z - node.z) || 1;
      return { arm, points, ys, ux: (back.x - node.x) / len, uz: (back.z - node.z) / len, half: arm.piece.road.width / 2 };
    });
    const ring = [];
    let top = -Infinity;
    let cls = ROAD.RESIDENTIAL;
    let widest = 0;
    for (const end of ends) {
      // How far along this arm its edges clear every road that crosses it.
      let reach = 0;
      for (const other of ends) {
        if (other === end || other.arm.piece.road === end.arm.piece.road) continue;
        const cos = end.ux * other.ux + end.uz * other.uz;
        const sin = Math.sqrt(Math.max(0, 1 - cos * cos));
        // A street that merely carries on does not cross this arm.
        if (sin < 0.34 && cos < 0) continue;
        reach = Math.max(reach, other.half / Math.max(sin, 0.34) + end.half * Math.abs(cos) / Math.max(sin, 0.34));
      }
      reach = Math.min(Math.min(reach, 25) + 3, polylineLength(end.points));
      const p = pointAlongFromEnd(end.points, end.ys, reach);
      if (!p) continue;
      if (Math.abs(p.y - node.y) > 1.2) return;
      ring.push([p.x - end.uz * end.half, p.z + end.ux * end.half, p.y], [p.x + end.uz * end.half, p.z - end.ux * end.half, p.y]);
      top = Math.max(top, end.ys.at(-1));
      if (end.half > widest) {
        widest = end.half;
        cls = end.arm.piece.road.cls;
      }
    }
    if (ring.length < 6) return;
    const hull = convexHull(ring);
    if (hull.length < 3) return;
    out.push({ ring: hull.map(([x, z]) => [x, z]), y: hull.map((p) => p[2]), x: node.x, z: node.z, top, cls: cls === ROAD.MOTORWAY ? ROAD.PRIMARY : cls });
  });
  return out;
}

// A crossing at the same x,z need not connect (e.g. a viaduct).
// Older geometry-only inputs have no OSM IDs, so keep their coordinate key.
const nodeKey = (p) => p[2] ?? coordKey(p[0], p[1]);

// Find shared vertices before inserting regular samples. Two samples that
// happen to coincide do not create a new turn.
export function roadJunctions(roads) {
  const first = new Map();
  const shared = new Set();
  for (const road of roads) {
    if (!road.drive) continue;
    for (const p of road.points) {
      const key = nodeKey(p);
      if (!first.has(key)) first.set(key, road);
      else if (first.get(key) !== road) shared.add(key);
    }
  }
  return (p) => shared.has(nodeKey(p));
}

export function buildRoadGraph(roads, signals, isSplit = roadJunctions(roads), onRoad = null) {
  const drive = roads.filter((road) => road.drive && road.points.length >= 2);
  const nodes = [];
  const index = new Map();
  const nodeFor = (point, y) => {
    const key = nodeKey(point);
    const [x, z] = point;
    if (index.has(key)) return index.get(key);
    const id = nodes.length;
    nodes.push({ x, y, z, signal: 0 });
    index.set(key, id);
    return id;
  };

  const pieces = [];
  drive.forEach((road) => {
    let curP = [road.points[0]];
    let curY = [road.y[0]];
    for (let i = 1; i < road.points.length; i++) {
      curP.push(road.points[i]);
      curY.push(road.y[i]);
      if (i === road.points.length - 1 || isSplit(road.points[i])) {
        if (curP.length >= 2) pieces.push({ road, points: curP, y: curY });
        curP = [road.points[i]];
        curY = [road.y[i]];
      }
    }
  });

  for (const piece of pieces) {
    const a = piece.points[0];
    const b = piece.points[piece.points.length - 1];
    nodeFor(a, piece.y[0]);
    nodeFor(b, piece.y.at(-1));
  }
  for (const node of nodes) {
    for (const signal of signals) {
      if ((node.x - signal.x) ** 2 + (node.z - signal.z) ** 2 < 18 * 18) {
        node.signal = 1;
        break;
      }
    }
  }

  const edges = [];
  const arms = new Map();
  const arm = (id, piece, atEnd) => {
    let list = arms.get(id);
    if (!list) arms.set(id, list = []);
    list.push({ piece, atEnd });
  };
  for (const piece of pieces) {
    const length = polylineLength(piece.points);
    // Short pieces are kept: OSM splits a street at every junction, and the
    // few metres between the two halves of a dual carriageway are often
    // all that joins them. Dropping them cut the network into dead ends.
    if (length < 0.5) continue;
    // Keep the simulated stream on a lane centre rather than a divider.
    // On a shared single lane keep opposing traffic to the right.
    const { lanes = 2, width, oneway } = piece.road;
    const tracks = oneway ? lanes : Math.max(2, lanes);
    const offset = width * ((Math.floor(tracks * 0.75) + 0.5) / tracks - 0.5);
    const lane = offsetPolyline(piece.points, offset);
    const flat = [];
    for (let i = 0; i < lane.length; i++) flat.push(lane[i][0], piece.y[i] ?? piece.y[piece.y.length - 1], lane[i][1]);
    const a = nodeFor(piece.points[0], piece.y[0]);
    const b = nodeFor(piece.points.at(-1), piece.y.at(-1));
    const forward = {
      a, b, speed: piece.road.speed, cls: piece.road.cls, points: flat,
    };
    edges.push(forward);
    if (!piece.road.oneway) {
      const backPoints = piece.points.slice().reverse();
      const backY = piece.y.slice().reverse();
      const laneB = offsetPolyline(backPoints, offset);
      const flatB = [];
      for (let i = 0; i < laneB.length; i++) flatB.push(laneB[i][0], backY[i] ?? backY.at(-1), laneB[i][1]);
      edges.push({ a: b, b: a, speed: piece.road.speed, cls: piece.road.cls, points: flatB });
    }
    if (a !== b) {
      arm(a, piece, false);
      arm(b, piece, true);
    }
  }
  return { nodes, edges, crosswalks: junctionCrosswalks(nodes, arms, onRoad), pads: junctionPads(nodes, arms) };
}
