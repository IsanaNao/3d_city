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

function crosswalk(points, ys, width) {
  if (polylineLength(points) < 16) return null;
  const far = pointAlongFromEnd(points, ys, 14);
  const near = pointAlongFromEnd(points, ys, 6);
  if (!far || !near) return null;
  return {
    points: [[far.x, far.z], [near.x, near.z]],
    y: [far.y + 0.05, near.y + 0.05],
    width,
    cls: ROAD.CROSSWALK,
    flags: 0,
  };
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

export function buildRoadGraph(roads, signals, isSplit = roadJunctions(roads)) {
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
  const crosswalks = [];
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
    const end = piece.points.at(-1);
    const junction = isSplit(end) || nodes[b]?.signal;
    if (junction && length >= 4 && piece.road.cls !== ROAD.MOTORWAY && piece.road.cls !== ROAD.LINK) {
      const mark = crosswalk(piece.points, piece.y, Math.min(piece.road.width, 46));
      if (mark) crosswalks.push(mark);
    }
  }
  return { nodes, edges, crosswalks };
}
