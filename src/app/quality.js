// Adaptive quality. Phones and weak GPUs cannot hold the idle resolution the
// view starts at, and the city animates all the time, so a slow GPU means a
// slow view for as long as the page is open. This watches the frame time
// while the camera is still (moving frames already drop to a lower
// resolution) and steps the idle quality down when frames stay slow, then
// back up when they stay fast.
export const LEVELS = Object.freeze([
  Object.freeze({ scale: 1, ao: true }),
  Object.freeze({ scale: 0.8, ao: true }),
  Object.freeze({ scale: 0.8, ao: false }),
  Object.freeze({ scale: 0.65, ao: false }),
]);

export function createQualityGovernor({
  onChange = () => {},
  slowMs = 40, // a window whose median frame is slower (under 25 fps) steps down
  fastMs = 20, // windows whose median is faster (over 50 fps) step up...
  fastWindows = 3, // ...when this many come in a row
  windowSeconds = 1.5, // still time averaged per decision
  warmupSeconds = 5, // start-up compiles and uploads are not the GPU's pace
  settleSeconds = 3, // after a change, wait before the next
  // A gap this long is a hidden tab, not a pace. Shorter hitches (a shader
  // compile, a tile upload) land in a window but do not move its median.
  hiddenSeconds = 1,
} = {}) {
  let level = 0;
  let clock = 0;
  let lastChange = -Infinity;
  const frames = [];
  let span = 0;
  let fastRun = 0;

  function set(next) {
    if (next === level) return;
    level = next;
    lastChange = clock;
    fastRun = 0;
    onChange(LEVELS[level], level);
  }

  return {
    get level() { return level; },
    get settings() { return LEVELS[level]; },
    // dt: seconds since the last frame, unclamped; still: the camera is at rest.
    sample(dt, still) {
      clock += dt;
      if (!still || dt <= 0 || dt >= hiddenSeconds) {
        // A pause in stillness starts a fresh window: a mix of moving and
        // still frames measures neither.
        if (!still) { frames.length = 0; span = 0; }
        return level;
      }
      if (clock < warmupSeconds) return level;
      frames.push(dt);
      span += dt;
      if (span < windowSeconds || frames.length < 3) return level;
      frames.sort((a, b) => a - b);
      const medianMs = frames[frames.length >> 1] * 1000;
      frames.length = 0;
      span = 0;
      if (clock - lastChange < settleSeconds) return level;
      if (medianMs > slowMs) {
        fastRun = 0;
        if (level < LEVELS.length - 1) set(level + 1);
      } else if (medianMs < fastMs) {
        fastRun += 1;
        if (fastRun >= fastWindows && level > 0) set(level - 1);
      } else {
        fastRun = 0;
      }
      return level;
    },
  };
}
