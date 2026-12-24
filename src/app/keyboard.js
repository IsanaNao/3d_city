// Keyboard movement: WASD or the arrow keys slide the view, Shift runs, N
// toggles day and night, Escape closes the building card.
import * as THREE from 'three';

const MOVE_KEYS = {
  w: 'fwd', arrowup: 'fwd', s: 'back', arrowdown: 'back', d: 'right', arrowright: 'right', a: 'left', arrowleft: 'left',
};
const UP = new THREE.Vector3(0, 1, 0);

// Keys typed into the panel (the time slider takes arrow keys) stay there.
function typing(event) {
  return event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]');
}

export function createKeyboard({ camera, controls, onNight, onEscape }) {
  const keys = new Set();
  const forward = new THREE.Vector3();
  const right = new THREE.Vector3();
  const delta = new THREE.Vector3();

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { onEscape?.(); return; }
    if (typing(event) || event.ctrlKey || event.metaKey || event.altKey) return;
    const key = event.key.toLowerCase();
    keys.add(key);
    if (key === 'n' && !event.repeat) onNight?.();
    if (key === ' ' || key in MOVE_KEYS) event.preventDefault();
  });
  window.addEventListener('keyup', (event) => keys.delete(event.key.toLowerCase()));
  // A key released while the window was in the background never sends keyup;
  // without this the view keeps sliding after switching back.
  window.addEventListener('blur', () => keys.clear());
  document.addEventListener('visibilitychange', () => { if (document.hidden) keys.clear(); });

  return {
    get active() { return keys.size > 0; },
    move(dt) {
      if (!keys.size) return;
      camera.getWorldDirection(forward);
      forward.y = 0;
      if (forward.lengthSq() < 1e-6) forward.set(0, 0, -1);
      forward.normalize();
      right.crossVectors(forward, UP).normalize();
      delta.set(0, 0, 0);
      for (const key of keys) {
        const move = MOVE_KEYS[key];
        if (move === 'fwd') delta.add(forward);
        else if (move === 'back') delta.sub(forward);
        else if (move === 'right') delta.add(right);
        else if (move === 'left') delta.sub(right);
      }
      if (delta.lengthSq() === 0) return;
      delta.normalize().multiplyScalar((keys.has('shift') ? 280 : 90) * dt);
      controls.target.add(delta);
      camera.position.add(delta);
    },
  };
}
