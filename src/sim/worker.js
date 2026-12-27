// Street traffic and pedestrians run here so dragging the camera does not
// compete with the simulation for the main thread. The main thread asks for a
// step each frame; while a step is in flight it simply skips asking, so slow
// frames never queue work up. Pose buffers are transferred, not copied, and
// handed back for reuse.
import { ROAD } from '../shared/kinds.js';
import { plotLabels, roadNearField, segmentsFromFlat } from '../shared/bank.js';
import { CAR_STRIDE, PERSON_STRIDE, createStreets, roadSegmentBuffer, stepStreets, writeCarPoses, writePersonPoses } from './poses.js';

let streets = null;

self.onmessage = async (event) => {
  const msg = event.data;
  if (msg.type === 'init') {
    try {
      const res = await fetch(msg.url);
      if (!res.ok) throw new Error(`roads.json ${res.status}`);
      const roads = await res.json();
      streets = createStreets(roads, { crowdBox: msg.crowdBox });
      const segments = roadSegmentBuffer(roads);
      // The terrain's pavement paint needs every grid point's distance to a
      // carriageway; it is measured here rather than on the main thread.
      // Service roads (estate lanes, driveways) get no band of pavement and do
      // not split a block: an estate stays one block with lawns up to its lanes.
      const streetSegments = roadSegmentBuffer({ edges: roads.edges.filter((edge) => edge.cls !== ROAD.SERVICE) });
      const nearRoad = msg.grid ? roadNearField(msg.grid, segmentsFromFlat(streetSegments)) : null;
      const plots = nearRoad ? plotLabels(nearRoad, msg.grid.cols, msg.grid.rows) : null;
      self.postMessage({
        type: 'ready',
        cars: streets.sim ? streets.sim.cars.length : 0,
        people: streets.crowd ? streets.crowd.people.length : 0,
        segments,
        nearRoad,
        plots,
      }, nearRoad ? [segments.buffer, nearRoad.buffer, plots.buffer] : [segments.buffer]);
    } catch (error) {
      self.postMessage({ type: 'error', message: String(error) });
    }
    return;
  }
  if (msg.type === 'step' && streets) {
    try {
      step(msg);
    } catch (error) {
      // Report instead of going quiet: the main thread waits for every reply.
      self.postMessage({ type: 'error', message: String(error) });
    }
  }
};

function step(msg) {
  if (msg.dt > 0) stepStreets(streets, msg.dt);
  const cars = streets.sim ? writeCarPoses(streets.sim, msg.cars?.length === streets.sim.cars.length * CAR_STRIDE ? msg.cars : new Float32Array(streets.sim.cars.length * CAR_STRIDE)) : new Float32Array(0);
  const people = streets.crowd ? writePersonPoses(streets.crowd, msg.people?.length === streets.crowd.people.length * PERSON_STRIDE ? msg.people : new Float32Array(streets.crowd.people.length * PERSON_STRIDE)) : new Float32Array(0);
  self.postMessage({ type: 'poses', cars, people }, [cars.buffer, people.buffer]);
}
