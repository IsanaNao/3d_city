import * as THREE from 'three';

// A material's shaders are compiled the first time it is drawn, so a
// landmark that first comes into view mid-flight stalls that frame. Once the
// city is in place, compile every material in the scene, seen or not, for
// each view that draws it. That includes the lamp light map, which only
// draws after dark. Where the browser compiles in parallel this runs
// off the frame; elsewhere it moves the wait to the end of loading.
//
// Scene passes draw into linear render targets, never the canvas, and the
// water mirror draws with a clipping plane; both change which program a
// material needs. compileAsync reads that state synchronously, and the frame
// loop must not draw with it, so it is restored before this yields.
const _target = new THREE.WebGLRenderTarget(1, 1);
const _clip = [new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)];

// Each view: { camera, scene? (defaults to `scene`), clipped? }.
export async function warmShaders(renderer, scene, views) {
  const target = renderer.getRenderTarget();
  const planes = renderer.clippingPlanes;
  const pending = [];
  try {
    renderer.setRenderTarget(_target);
    for (const view of views) {
      renderer.clippingPlanes = view.clipped ? _clip : planes;
      pending.push(renderer.compileAsync(view.scene ?? scene, view.camera));
    }
  } catch (error) {
    console.warn('Shader warm-up skipped:', error);
  } finally {
    renderer.clippingPlanes = planes;
    renderer.setRenderTarget(target);
  }
  try {
    await Promise.all(pending);
  } catch (error) {
    console.warn('Shader warm-up skipped:', error);
  }
}
