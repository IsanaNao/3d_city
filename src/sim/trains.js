import { pathFromFlat, samplePath } from './path.js';

const LINE_COLORS = {
  1: 0xe4002b,
  2: 0x87c232,
  3: 0xfcd600,
  4: 0x512c8c,
  7: 0xff6900,
  8: 0x0094d8,
  9: 0x91c5db,
  10: 0xc9a7d8,
  11: 0x83272d,
  12: 0x007a61,
  13: 0xef95c1,
  14: 0x827a68,
  18: 0xc4984f,
};

export function lineColor(ref) {
  const match = String(ref || '').match(/\d+/);
  if (match && LINE_COLORS[Number(match[0])]) return LINE_COLORS[Number(match[0])];
  let h = 0;
  const s = String(ref || 'rail');
  for (let i = 0; i < s.length; i++) h = (h * 33 + s.charCodeAt(i)) >>> 0;
  const palette = [0xd0d4dc, 0xc4564a, 0x3d7ea6, 0xd0a24a, 0x6a8f4e];
  return palette[h % palette.length];
}

const GAP = 18; // metres between carriage centres

export function prepareLines(data) {
  return (data.lines || []).map((line) => {
    const path = pathFromFlat(line.points);
    const carriages = path.length > 240 ? 4 : path.length > 80 ? 2 : 1;
    const first = path.pts[0];
    const last = path.pts[path.pts.length - 1];
    return {
      ...line,
      path,
      length: path.length,
      carriages,
      // A line that closes on itself runs round; any other runs end to end
      // and back, like a metro shuttle.
      loop: !!first && !!last && Math.hypot(last.x - first.x, last.z - first.z) < 2,
      color: lineColor(line.ref || line.name),
    };
  }).filter((line) => line.length > 40);
}

// Open lines: `pos` is where the train's rear end is, between 0 and
// (length - train length), and `dir` the direction of travel. Before, every
// line wrapped like a loop: a train leaving the first station had its rear
// carriages at the far end of the line, and one reaching the last station
// jumped back to the first.
function travel(line) {
  return Math.max(0, line.length - line.carriages * GAP);
}

export function createTrains(lines) {
  const trains = [];
  for (const line of lines) {
    const count = Math.min(3, Math.max(1, Math.floor(line.length / 700)));
    for (let i = 0; i < count; i++) {
      const speed = line.tunnel ? 16 : 12;
      if (line.loop) {
        trains.push({ line, dist: (i / count) * line.length, speed });
        continue;
      }
      // Spread over one round trip: out, then back.
      const span = travel(line);
      const s = (i / count) * 2 * span;
      trains.push({ line, speed, pos: s <= span ? s : 2 * span - s, dir: s <= span ? 1 : -1 });
    }
  }
  return trains.slice(0, 12);
}

export function stepTrains(trains, dt) {
  for (const train of trains) {
    if (train.pos === undefined) {
      // The length is the line's: trains never had their own, which made
      // every position NaN after the first step and hid all trains.
      train.dist = (train.dist + train.speed * dt) % train.line.length;
      continue;
    }
    const span = travel(train.line);
    train.pos += train.dir * train.speed * dt;
    if (train.pos > span) { train.pos = Math.max(0, 2 * span - train.pos); train.dir = -1; }
    if (train.pos < 0) { train.pos = Math.min(span, -train.pos); train.dir = 1; }
  }
}

// One pose per carriage, the leading one first, each facing the direction
// of travel. Pass `out` (an array kept between frames) to reuse the pose
// objects instead of allocating them every frame.
export function trainPoses(train, out = []) {
  const n = train.line.carriages;
  const path = train.line.path;
  for (let i = 0; i < n; i++) {
    if (train.pos === undefined) {
      out[i] = samplePath(path, train.dist - (i + 0.5) * GAP, out[i]);
      continue;
    }
    const along = train.dir > 0 ? train.pos + (n - i - 0.5) * GAP : train.pos + (i + 0.5) * GAP;
    // samplePath wraps, so the far end itself would read as the start.
    const pose = samplePath(path, Math.min(path.length * (1 - 1e-9), along), out[i]);
    if (train.dir < 0) { pose.dx = -pose.dx; pose.dz = -pose.dz; }
    out[i] = pose;
  }
  out.length = n;
  return out;
}
