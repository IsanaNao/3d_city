import { mulberry32 } from '../shared/rng.js';
import { headingOf, pathFromFlat, samplePath } from './path.js';

export const SIGNAL_PERIOD = 7;

// phase 0: north-south green. phase 1: east-west green.
export function approachIsGreen(heading, time) {
  const eastWest = Math.abs(Math.cos(heading)) >= Math.SQRT1_2;
  const phase = Math.floor(time / SIGNAL_PERIOD) % 2;
  return eastWest ? phase === 1 : phase === 0;
}

function angleDiff(a, b) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export function prepareGraph(data) {
  const edges = (data.edges || []).map((edge) => {
    const path = pathFromFlat(edge.points);
    const head0 = path.pts.length > 1 ? headingOf(path.pts[1].x - path.pts[0].x, path.pts[1].z - path.pts[0].z) : 0;
    const n = path.pts.length;
    const head1 = n > 1 ? headingOf(path.pts[n - 1].x - path.pts[n - 2].x, path.pts[n - 1].z - path.pts[n - 2].z) : head0;
    return { ...edge, path, head0, head1, length: path.length };
  }).filter((edge) => edge.length >= 0.5);
  const out = Array.from({ length: (data.nodes || []).length }, () => []);
  edges.forEach((edge, index) => {
    if (out[edge.a]) out[edge.a].push(index);
  });
  // Where traffic enters the area: edges whose start no edge leads to, such
  // as one-way streets cut by the area's edge. Counted over every edge, the
  // short ones dropped above included, so a street fed only by a short
  // connector is not taken for an entry in the middle of the city.
  const incoming = new Uint32Array((data.nodes || []).length);
  for (const edge of data.edges || []) if (edge.b < incoming.length) incoming[edge.b]++;
  const entries = edges.map((edge, index) => (incoming[edge.a] ? -1 : index)).filter((i) => i >= 0);
  const walks = (data.walks || []).map((edge) => {
    const path = pathFromFlat(edge.points);
    return { ...edge, path, length: path.length };
  }).filter((edge) => edge.length > 12);
  return { nodes: data.nodes || [], edges, out, walks, entries };
}

function weightedPick(items, rng) {
  let sum = 0;
  for (const item of items) sum += item.w;
  let r = rng() * sum;
  for (const item of items) {
    r -= item.w;
    if (r <= 0) return item.e;
  }
  return items[items.length - 1].e;
}

function pickNext(sim, edge) {
  const outs = sim.graph.out[edge.b] || [];
  if (!outs.length) return null;
  const choices = [];
  for (const index of outs) {
    const next = sim.graph.edges[index];
    if (next.a === edge.b && next.b === edge.a && outs.length > 1) continue;
    const turn = Math.abs(angleDiff(edge.head1, next.head0));
    if (turn > Math.PI * 0.85 && outs.length > 1) continue;
    choices.push({ e: index, w: Math.max(0.05, Math.cos(turn / 2) ** 2) });
  }
  const pool = choices.length ? choices : outs.map((index) => ({ e: index, w: 1 }));
  return weightedPick(pool, sim.rng);
}

// Cumulative spawn weight per edge, built once per graph: busy roads get more cars.
function spawnTable(graph) {
  if (graph.spawnTable) return graph.spawnTable;
  const cum = new Float64Array(graph.edges.length);
  let total = 0;
  graph.edges.forEach((edge, i) => {
    total += edge.length * (edge.cls <= 2 ? 6 : edge.cls === 5 ? 0.15 : 1);
    cum[i] = total;
  });
  graph.spawnTable = cum;
  return cum;
}

function spawn(sim, rng) {
  const edges = sim.graph.edges;
  const cum = spawnTable(sim.graph);
  const r = rng() * (cum[cum.length - 1] || 0);
  let lo = 0;
  let hi = cum.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] < r) lo = mid + 1;
    else hi = mid;
  }
  const pick = Math.max(0, lo);
  const edge = edges[pick];
  return {
    edge: pick,
    dist: rng() * edge.length,
    speed: edge.speed * 0.6,
    rate: 0.78 + rng() * 0.35,
  };
}

// A single pass serves the queue in arrival order. Never choose the same
// entrance twice in a step or spawn mid-street when all entries are busy.
function admitWaiting(sim) {
  const { entries, edges } = sim.graph;
  const start = Math.floor(sim.rng() * entries.length);
  const queue = sim.waiting.values();
  for (let i = 0; i < entries.length && sim.waiting.size; i++) {
    const index = entries[(start + i) % entries.length];
    const first = sim.buckets.get(index)?.[0];
    if (first?.edge === index && first.dist < 12) continue;
    const car = queue.next().value;
    sim.waiting.delete(car);
    car.edge = index;
    car.dist = 0;
    car.speed = edges[index].speed * 0.6;
    car.rate = 0.78 + sim.rng() * 0.35;
  }
}

export function createSim(graph, { count = 80, seed = 1 } = {}) {
  const rng = mulberry32(seed);
  const cars = [];
  const n = Math.max(0, Math.min(count, graph.edges.length ? count : 0));
  for (let i = 0; i < n; i++) cars.push(spawn({ graph, rng }, rng));
  return { graph, cars, rng, time: 0, waiting: new Set(), buckets: new Map(), active: [] };
}

const STOP_BACK = 6.5; // stop line, metres before the junction node
const SOFT_BRAKE = 5; // m/s², the braking curve a car follows to a red light
const HARD_BRAKE = 10; // m/s², the most a driver will brake for an amber

export function stepSim(sim, dt) {
  sim.time += dt;
  // Each car only needs the car just ahead on its edge. Sorting per edge once
  // and linking neighbours keeps the step linear in the number of cars.
  // Keep the arrays for reuse, but only clear and visit occupied edges.
  const { buckets, active } = sim;
  for (const list of active) list.length = 0;
  active.length = 0;
  for (const car of sim.cars) {
    if (car.edge < 0) continue;
    let list = buckets.get(car.edge);
    if (!list) buckets.set(car.edge, list = []);
    if (!list.length) active.push(list);
    list.push(car);
  }
  for (const list of active) {
    if (list.length > 1) list.sort((a, b) => a.dist - b.dist);
    for (let i = 0; i < list.length; i++) list[i].ahead = list[i + 1] || null;
  }
  for (const car of sim.cars) {
    const edge = sim.graph.edges[car.edge];
    if (!edge) { car.want = 0; continue; }
    let want = edge.speed * car.rate;
    const node = sim.graph.nodes[edge.b];
    const remain = edge.length - car.dist;
    // On red, a car that can still stop before the line brakes smoothly to
    // it; one too close or too fast to stop clears the junction, as on amber.
    // Cars used to brake past the line and then be pulled back to it, a
    // visible jump of up to 4.5 m backwards.
    const toLine = edge.length - STOP_BACK - car.dist;
    // A car that has begun stopping stays stopped until green, also once it
    // stands on the line itself.
    if (node?.signal && remain < 24 && !approachIsGreen(edge.head1, sim.time)) {
      const speed = car.speed ?? 0;
      if (car.stopping || (toLine > 0 && speed * speed <= 2 * HARD_BRAKE * toLine)) {
        car.stopping = true;
        want = Math.min(want, Math.sqrt(2 * SOFT_BRAKE * Math.max(0, toLine)));
      }
    } else {
      car.stopping = false;
    }
    if (car.ahead) {
      const gap = car.ahead.dist - car.dist;
      if (gap < 12) want = Math.min(want, Math.max(0, gap - 7) * 1.15);
    }
    car.want = want;
  }
  for (const car of sim.cars) {
    let edge = sim.graph.edges[car.edge];
    if (!edge) continue;
    const want = car.want ?? 0;
    const accel = want >= car.speed ? 7 : 14;
    if (car.speed < want) car.speed = Math.min(want, car.speed + accel * dt);
    else car.speed = Math.max(want, car.speed - accel * dt);
    if (want < 0.05 && car.speed < 0.35) car.speed = 0;
    // A stopping car ends on the line, not a step beyond it.
    let step = car.speed * dt;
    const stopAt = edge.length - STOP_BACK;
    if (car.stopping && car.dist + step > stopAt) {
      step = Math.max(0, stopAt - car.dist);
      car.speed = Math.min(car.speed, step / dt);
    }
    car.dist += step;
    // Several half-metre connectors can fit inside a single step.
    while (car.dist >= edge.length) {
      const next = pickNext(sim, edge);
      car.stopping = false;
      if (next == null) {
        if (sim.graph.entries.length) {
          car.edge = -1; // carPose returns null until admitted
          sim.waiting.add(car);
        } else {
          // A closed network with no inflow has no entry to wait for.
          Object.assign(car, spawn(sim, sim.rng));
        }
        break;
      }
      car.dist -= edge.length;
      car.edge = next;
      edge = sim.graph.edges[next];
    }
  }
  if (sim.waiting.size) admitWaiting(sim);
}

export function carPose(sim, car) {
  const edge = sim.graph.edges[car.edge];
  if (!edge) return null;
  return samplePath(edge.path, Math.min(car.dist, Math.max(0, edge.length - 0.05)));
}
