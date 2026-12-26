// What a click lands on. Ordinary buildings are merged per tile and carry
// their records; landmarks and bridges are separate models that stand in
// front of them. Only the nearest thing drawn counts: clicking the Pearl
// used to describe whatever ordinary block the ray reached behind it.

function drawn(object) {
  for (let o = object; o; o = o.parent) if (!o.visible) return false;
  return true;
}

function landmarkOf(object) {
  for (let o = object; o; o = o.parent) if (o.userData.landmark) return o.userData.landmark;
  return null;
}

// The raycaster does not skip hidden meshes (the Pearl's beams by day).
function firstDrawn(hits) {
  return hits.find((hit) => drawn(hit.object)) || null;
}

// Returns { building: hit } for a merged tile building, { landmark: item }
// for a landmark, or null for nothing, empty ground or a bridge deck.
export function pick(raycaster, { pickables = [], landmarks = null, bridges = null }) {
  // Distant blocks draw a merged mesh but the individual tile meshes
  // still own the triangle-to-building IDs. Only accept hidden sources
  // while their replacement is actually drawn.
  const building = raycaster.intersectObjects(pickables, false).find(({ object }) => {
    if (object.visible) return drawn(object);
    const block = object.parent?.userData.block;
    return block?.meshes.building && block.merged.has(object) && drawn(object.parent) && drawn(block.meshes.building);
  });
  const mark = landmarks ? firstDrawn(raycaster.intersectObject(landmarks, true)) : null;
  const deck = bridges ? firstDrawn(raycaster.intersectObject(bridges, true)) : null;
  const best = [building, mark, deck].filter(Boolean).sort((a, b) => a.distance - b.distance)[0];
  if (!best) return null;
  if (best === building) return { building };
  if (best === mark) return { landmark: landmarkOf(mark.object) };
  return null;
}
