// Street traffic and pedestrians. The simulation runs in a worker
// (src/sim/worker.js); this side asks for steps, takes the pose buffers it
// sends back, and packs the agents near the camera into instanced meshes.
import * as THREE from 'three';
import { CAR_STRIDE, PERSON_STRIDE } from '../sim/poses.js';
import {
  carPaint, createCarFleet, createPersonFleet, pantsPaint, setVehicleMatrix, shirtPaint,
} from '../world/vehicles.js';

// Cars and people a few pixels long are not drawn: the ones near the camera
// are packed into the first instance slots and the meshes draw only those.
// A slot is repainted only when a different agent lands in it.
const CAR_RANGE = 1600;
const PERSON_RANGE = 650;

export function createStreets({ scene, onReady }) {
  const paint = new THREE.Color();
  let worker = null;
  const lastEye = new THREE.Vector3();
  // Both init and step need a reply before another request can be sent.
  let busy = false;
  let fresh = false;
  let count = 0;
  let poses = { cars: new Float32Array(0), people: new Float32Array(0) };
  let spare = { cars: null, people: null };
  let cars = null;
  let people = null;
  let carSlots = null;
  let personSlots = null;
  let night = 0;

  function stop(reason) {
    console.warn('Street traffic stopped:', reason);
    worker?.terminate();
    worker = null;
    busy = false;
  }

  function request(dt) {
    if (!worker || busy) return;
    busy = true;
    const { cars: c, people: p } = spare;
    spare = { cars: null, people: null };
    const transfer = [c, p].filter(Boolean).map((b) => b.buffer);
    worker.postMessage({ type: 'step', dt, cars: c, people: p }, transfer);
  }

  const near = (eye, x, y, z, range) => {
    const dx = x - eye.x;
    const dy = y - eye.y;
    const dz = z - eye.z;
    return dx * dx + dy * dy + dz * dz < range * range;
  };

  // Colour follows the car index, not the instance slot, so a car keeps its
  // paint as others come and go.
  function packCars(eye) {
    const list = poses.cars;
    const total = list.length / CAR_STRIDE;
    if (!carSlots) carSlots = new Int32Array(total).fill(-1);
    let n = 0;
    let repaint = false;
    for (let i = 0; i < total; i++) {
      const o = i * CAR_STRIDE;
      const x = list[o];
      if (Number.isNaN(x) || !near(eye, x, list[o + 1], list[o + 2], CAR_RANGE)) continue;
      setVehicleMatrix(cars.body, n, cars.dummy, x, list[o + 1], list[o + 2], list[o + 3], list[o + 4]);
      if (carSlots[n] !== i) {
        carSlots[n] = i;
        cars.body.setColorAt(n, carPaint(i, paint));
        repaint = true;
      }
      n += 1;
    }
    cars.body.count = cars.glass.count = cars.lamps.count = cars.beams.count = n;
    cars.body.instanceMatrix.needsUpdate = true;
    if (repaint) cars.body.instanceColor.needsUpdate = true;
  }

  function packPeople(eye) {
    const list = poses.people;
    const total = list.length / PERSON_STRIDE;
    if (!personSlots) personSlots = new Int32Array(total).fill(-1);
    let n = 0;
    let repaint = false;
    for (let i = 0; i < total; i++) {
      const o = i * PERSON_STRIDE;
      if (!near(eye, list[o], list[o + 1], list[o + 2], PERSON_RANGE)) continue;
      setVehicleMatrix(people.mesh, n, people.dummy, list[o], list[o + 1] + list[o + 5], list[o + 2], list[o + 3], list[o + 4]);
      if (personSlots[n] !== i) {
        personSlots[n] = i;
        people.mesh.setColorAt(n, shirtPaint(i, paint));
        people.legs.setColorAt(n, pantsPaint(i, paint));
        repaint = true;
      }
      n += 1;
    }
    people.mesh.count = people.legs.count = people.heads.count = n;
    people.mesh.instanceMatrix.needsUpdate = true;
    if (repaint) {
      people.mesh.instanceColor.needsUpdate = true;
      people.legs.instanceColor.needsUpdate = true;
    }
  }

  return {
    get count() { return count; },
    // The road graph is fetched and parsed by the worker itself.
    // `grid` (the terrain's origin, step and size) lets the worker measure the
    // road distance field the ground paint needs.
    start(url, grid = null, crowdBox = undefined) {
      try {
        worker = new Worker(new URL('../sim/worker.js', import.meta.url), { type: 'module' });
      } catch (error) {
        stop(error);
        return;
      }
      busy = true;
      worker.onmessage = (event) => {
        const msg = event.data;
        if (msg.type === 'error') {
          stop(msg.message);
        } else if (msg.type === 'ready') {
          count = msg.cars;
          if (msg.cars) {
            cars = createCarFleet(msg.cars);
            cars.lampMat.emissiveIntensity = 0.05 + night * 5;
            scene.add(cars.body, cars.glass, cars.lamps);
          }
          if (msg.people) {
            people = createPersonFleet(msg.people);
            scene.add(people.mesh, people.legs, people.heads);
          }
          onReady?.({ segments: msg.segments, nearRoad: msg.nearRoad, plots: msg.plots });
          // One zero-length step so parked traffic shows even with ?traffic=0.
          busy = false;
          request(0);
        } else if (msg.type === 'poses') {
          // The previous buffers go back to the worker on the next request.
          spare = { cars: poses.cars.length ? poses.cars : null, people: poses.people.length ? poses.people : null };
          poses = { cars: msg.cars, people: msg.people };
          busy = false;
          fresh = true;
        }
      };
      // A script error inside the worker would otherwise leave `busy` set
      // and the traffic frozen without a word.
      worker.onerror = (event) => stop(event.message || 'worker error');
      worker.postMessage({ type: 'init', url, grid, crowdBox });
    },
    request,
    // Even parked traffic needs culling after a camera move.
    pack(eye) {
      if (!fresh && (busy || lastEye.equals(eye))) return;
      lastEye.copy(eye);
      if (cars) packCars(eye);
      if (people) packPeople(eye);
      fresh = false;
    },
    setNight(value) {
      night = value;
      if (cars) cars.lampMat.emissiveIntensity = 0.05 + night * 5;
    },
  };
}
