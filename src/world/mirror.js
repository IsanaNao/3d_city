import * as THREE from 'three';
import { cityUniforms } from './materials.js';

// Idle resolution. main.js lowers `scale` while the camera is moving; a lasting
// half-size target turned the towers into blocks.
const SCALE = 1;
// Drop the river bed. A world clip, not an oblique near plane: Lengyel's
// projection threw the skyline out of the mirror when the camera looked
// along the water.
const CLIP = 0.35;
// Water meshes live on this layer only, so the mirror camera never sees them.
export const WATER_LAYER = 1;
// Ground, roads and street furniture: drawn in the view, left out of the
// mirror, where they would sit below the water line or be a pixel wide.
export const DETAIL_LAYER = 3;

const _rot = new THREE.Matrix4();
const _up = new THREE.Vector3(0, 1, 0);
const _pos = new THREE.Vector3();
const _look = new THREE.Vector3();
const _waterClip = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const _clipList = [_waterClip];

// The renderer's clipping planes for every other pass: one plane that never
// clips. A material's program depends on how many planes are active, so a
// view with none and a mirror with one would compile every material twice.
// With the same count both share one program; the view pays one dot product
// per fragment.
export const VIEW_CLIP = Object.freeze([new THREE.Plane(new THREE.Vector3(0, 1, 0), 1e9)]);
const _bias = new THREE.Matrix4().set(
  0.5, 0.0, 0.0, 0.5,
  0.0, 0.5, 0.0, 0.5,
  0.0, 0.0, 0.5, 0.5,
  0.0, 0.0, 0.0, 1.0,
);
const _projView = new THREE.Matrix4();

export class WaterMirror {
  // uniforms: where the picture goes; the river's by default, or a pond's.
  constructor(renderer, uniforms = cityUniforms) {
    this.renderer = renderer;
    this.u = uniforms;
    this.target = new THREE.WebGLRenderTarget(4, 4, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: false,
    });
    this.camera = new THREE.PerspectiveCamera();
    this.camera.layers.set(0);
    this.blank = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    this.blank.needsUpdate = true;
    this.u.uMirror.value = this.blank;
    this.size = new THREE.Vector2();
    this.clear = new THREE.Color(0, 0, 0);
    this.enabled = true;
    this.scale = SCALE;
  }

  // y: the water level, or null when no water is in view.
  update(scene, camera, y) {
    if (!this.enabled || y == null) { this.u.uMirrorOn.value = 0; return; }
    const r = this.renderer;
    r.getDrawingBufferSize(this.size).multiplyScalar(this.scale).floor();
    if (this.target.width !== this.size.x || this.target.height !== this.size.y) this.target.setSize(this.size.x, this.size.y);

    const cam = this.camera;
    _pos.setFromMatrixPosition(camera.matrixWorld);
    _look.set(0, 0, -1).applyMatrix4(_rot.extractRotation(camera.matrixWorld)).add(_pos);
    cam.position.set(_pos.x, 2 * y - _pos.y, _pos.z);
    cam.up.set(0, 1, 0).applyMatrix4(_rot).reflect(_up);
    cam.lookAt(_look.x, 2 * y - _look.y, _look.z);
    cam.near = camera.near;
    cam.far = camera.far;
    cam.aspect = camera.aspect;
    cam.fov = camera.fov;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();

    // Bias is folded in before anything else, matching Reflector. The clip
    // plane does not touch this matrix, so the sample has no oblique seam.
    _projView.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this.u.uMirrorMatrix.value.multiplyMatrices(_bias, _projView);

    const state = {
      target: r.getRenderTarget(),
      shadows: r.shadowMap.autoUpdate,
      clear: r.getClearColor(new THREE.Color()),
      alpha: r.getClearAlpha(),
      planes: r.clippingPlanes,
    };
    this.u.uMirror.value = this.blank;
    this.u.uMirrorOn.value = 0;
    _waterClip.normal.set(0, 1, 0);
    _waterClip.constant = -(y - CLIP);
    r.clippingPlanes = _clipList;
    r.shadowMap.autoUpdate = false;
    r.setRenderTarget(this.target);
    r.setClearColor(this.clear, 0);
    r.clear();
    r.render(scene, cam);
    r.setRenderTarget(state.target);
    r.setClearColor(state.clear, state.alpha);
    r.shadowMap.autoUpdate = state.shadows;
    r.clippingPlanes = state.planes;
    this.u.uMirror.value = this.target.texture;
    this.u.uMirrorOn.value = 1;
  }
}
