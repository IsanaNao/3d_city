import * as THREE from 'three';
import {
  BloomEffect, EffectComposer, EffectPass, Effect, EffectAttribute, RenderPass,
  SMAAEffect, SMAAPreset, ToneMappingEffect, ToneMappingMode,
} from 'postprocessing';
import { N8AOPostPass } from 'n8ao';

// Height fog on the finished frame: density falls off exponentially with
// height, integrated along each view ray; the sky takes what a ray to the
// horizon would.
class FogEffect extends Effect {
  constructor(camera) {
    super('Fog', /* glsl */`
      uniform mat4 uInverseProjection;
      uniform mat4 uCamWorld;
      uniform vec3 uColor;
      uniform float uDensity;
      uniform float uHeight;
      uniform float uGround;
      void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
        vec4 p = uInverseProjection * vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
        vec3 view = p.xyz / p.w;
        vec3 dir = normalize(mat3(uCamWorld) * view);
        float dist = depth >= 1.0 ? 60000.0 : length(view);
        float eye = (uCamWorld[3].y - uGround) / uHeight;
        float k = dir.y * dist / uHeight;
        float through = uDensity * exp(-max(eye, 0.0)) * dist * (abs(k) > 1e-3 ? (1.0 - exp(-k)) / k : 1.0);
        outputColor = vec4(mix(inputColor.rgb, uColor, 1.0 - exp(-through)), inputColor.a);
      }`, {
      attributes: EffectAttribute.DEPTH,
      uniforms: new Map([
        ['uInverseProjection', new THREE.Uniform(camera.projectionMatrixInverse)],
        ['uCamWorld', new THREE.Uniform(camera.matrixWorld)],
        ['uColor', new THREE.Uniform(new THREE.Color(0.7, 0.72, 0.75))],
        ['uDensity', new THREE.Uniform(0.00012)],
        ['uHeight', new THREE.Uniform(320)],
        ['uGround', new THREE.Uniform(0)],
      ]),
    });
  }
}

// Screen-space reflections in window glass. The facade shader leaves its
// glass share in alpha (1 = no glass, 0.5 = all glass). For those pixels the
// view ray is mirrored about the surface normal (rebuilt from depth) and
// marched through the depth buffer; what it meets replaces part of the sky
// the glass reflected so far. Misses keep the sky. Alpha leaves as 1.
class ReflectEffect extends Effect {
  constructor(camera) {
    super('Reflect', /* glsl */`
      uniform mat4 uProj;
      uniform mat4 uInverseProjection;
      uniform float uStrength;
      uniform float uMaxDist;
      uniform float uDebug;
      vec3 viewAt(vec2 uv, float d) {
        vec4 p = uInverseProjection * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
        return p.xyz / p.w;
      }
      vec3 viewAtUv(vec2 uv) { return viewAt(uv, readDepth(uv)); }
      void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
        float mirror = clamp((1.0 - inputColor.a) * 2.0, 0.0, 1.0);
        outputColor = vec4(inputColor.rgb, 1.0);
        if (uDebug > 0.5) outputColor.rgb = mix(inputColor.rgb * 0.3, vec3(1.0, 0.0, 0.0), mirror * 0.5);
        if (mirror < 0.02 || depth >= 1.0 || uStrength <= 0.0) return;
        vec3 P = viewAt(uv, depth);
        // normal from the nearer neighbour on each axis, so edges do not bend it
        vec3 pl = viewAtUv(uv - vec2(texelSize.x, 0.0)), pr = viewAtUv(uv + vec2(texelSize.x, 0.0));
        vec3 pb = viewAtUv(uv - vec2(0.0, texelSize.y)), pt = viewAtUv(uv + vec2(0.0, texelSize.y));
        vec3 dx = abs(pr.z - P.z) < abs(P.z - pl.z) ? pr - P : P - pl;
        vec3 dy = abs(pt.z - P.z) < abs(P.z - pb.z) ? pt - P : P - pb;
        vec3 N = normalize(cross(dx, dy));
        vec3 V = normalize(P);
        if (dot(N, V) > 0.0) N = -N;
        vec3 R = reflect(V, N);
        float cosv = max(dot(-V, N), 0.0);
        // curtain glass reads as a mirror well before grazing
        float fres = 0.35 + 0.65 * pow(1.0 - cosv, 3.0);
        // rays back towards the eye leave the picture at once
        float away = 1.0 - smoothstep(-0.1, 0.35, R.z);
        // faint glass is not worth a march
        if (away * fres * mirror < 0.06) return;

        float dist = length(P);
        float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        float tPrev = 0.0;
        float t = max(1.5, dist * 0.004) * (0.6 + 0.8 * jitter);
        float maxT = uMaxDist;
        vec2 hitUv = vec2(-1.0);
        for (int i = 0; i < 22; i++) {
          if (t > maxT) break;
          vec3 Q = P + R * t;
          if (Q.z > -0.1) break;
          vec4 c = uProj * vec4(Q, 1.0);
          vec2 q = c.xy / c.w * 0.5 + 0.5;
          if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) break;
          float sd = readDepth(q);
          if (sd < 1.0) {
            float sz = viewAt(q, sd).z;
            float behind = sz - Q.z;
            float thick = max(2.0, (t - tPrev) * 1.5 + 0.02 * -Q.z);
            if (behind > 0.0 && behind < thick) {
              // refine between the last miss and this hit
              float lo = tPrev, hi = t;
              for (int j = 0; j < 4; j++) {
                float m = 0.5 * (lo + hi);
                vec3 M = P + R * m;
                vec4 mc = uProj * vec4(M, 1.0);
                vec2 mq = mc.xy / mc.w * 0.5 + 0.5;
                if (viewAt(mq, readDepth(mq)).z - M.z > 0.0) hi = m; else lo = m;
              }
              vec3 H = P + R * hi;
              vec4 hc = uProj * vec4(H, 1.0);
              hitUv = hc.xy / hc.w * 0.5 + 0.5;
              t = hi;
              break;
            }
          }
          tPrev = t;
          t *= 1.3;
          t += 0.6;
        }
        if (hitUv.x < 0.0) return;
        if (uDebug > 0.5) { outputColor = vec4(texture2D(inputBuffer, hitUv).rgb, 1.0); return; }
        vec2 e = min(hitUv, 1.0 - hitUv);
        float edge = smoothstep(0.0, 0.08, min(e.x, e.y));
        float fade = edge * away * (1.0 - smoothstep(0.6 * maxT, maxT, t)) * (1.0 - smoothstep(2500.0, 4000.0, dist));
        vec3 seen = texture2D(inputBuffer, hitUv).rgb;
        // The glass's own tint stays under the reflection, and a lit room
        // behind the pane keeps at least half its light.
        float k = mirror * fres * fade * uStrength;
        vec3 mixed = mix(inputColor.rgb, seen * 0.9 + inputColor.rgb * 0.1, k);
        outputColor = vec4(max(mixed, inputColor.rgb * (1.0 - 0.5 * k)), 1.0);
      }`, {
      attributes: EffectAttribute.DEPTH,
      uniforms: new Map([
        ['uProj', new THREE.Uniform(camera.projectionMatrix)],
        ['uInverseProjection', new THREE.Uniform(camera.projectionMatrixInverse)],
        ['uStrength', new THREE.Uniform(1)],
        ['uMaxDist', new THREE.Uniform(900)],
        ['uDebug', new THREE.Uniform(0)],
      ]),
    });
  }
}

class Balance extends Effect {
  constructor() {
    super('Balance', 'uniform vec3 gain; void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) { outputColor = vec4(inputColor.rgb * gain, inputColor.a); }',
      { uniforms: new Map([['gain', new THREE.Uniform(new THREE.Vector3(1, 1, 1))], ['exposure', new THREE.Uniform(1)]]) });
  }
}

// Photo-editor style finishing, as in the tokyo viewer: lifted highlights and
// shadows, a touch of magenta tint correction, vignette.
class Picture extends Effect {
  constructor() {
    super('Picture', /* glsl */`
      uniform float highlights, shadows, tint, vignette, saturation;
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec3 c = max(inputColor.rgb, 0.0);
        c *= vec3(1.0, 1.0 - 0.1 * tint, 1.0) * (1.0 + 0.05 * tint);
        vec3 g = pow(c, vec3(1.0 / 2.2));
        float l = dot(g, vec3(0.2126, 0.7152, 0.0722));
        g += 0.3 * shadows * (1.0 - smoothstep(0.0, 0.5, l)) * (1.0 - l) * g / max(l, 0.05) * 0.5 + 0.3 * highlights * smoothstep(0.5, 1.0, l) * l;
        l = dot(g, vec3(0.2126, 0.7152, 0.0722));
        g = mix(vec3(l), g, saturation);
        g *= 1.0 - vignette * smoothstep(0.35, 1.0, length(uv - 0.5) * 1.3);
        outputColor = vec4(pow(max(g, 0.0), vec3(2.2)), inputColor.a);
      }`, {
      uniforms: new Map([
        ['highlights', new THREE.Uniform(0.15)], ['shadows', new THREE.Uniform(0.03)], ['tint', new THREE.Uniform(-0.25)],
        ['vignette', new THREE.Uniform(0.18)], ['saturation', new THREE.Uniform(1.06)],
      ]),
    });
  }
}

class Dither extends Effect {
  constructor() {
    super('Dither', /* glsl */`
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        outputColor = vec4(inputColor.rgb + (n - 0.5) / 255.0, inputColor.a);
      }`);
  }
}

export function createPost(renderer, scene, camera, { ao = true, reflect: reflectWanted = true, reflectDebug = false } = {}) {
  renderer.toneMapping = THREE.NoToneMapping;
  const composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType });
  composer.addPass(new RenderPass(scene, camera));
  // Glass reflections come first: they read the glass mask the scene left in
  // alpha, and every later pass sees alpha 1 again.
  const reflect = new ReflectEffect(camera);
  const reflectPass = new EffectPass(camera, reflect);
  composer.addPass(reflectPass);
  let reflectAllowed = reflectWanted;
  reflect.uniforms.get('uStrength').value = reflectWanted ? 1 : 0;
  reflect.uniforms.get('uDebug').value = reflectDebug ? 1 : 0;
  let aoPass = null;
  let aoAllowed = true;
  let interactive = false;
  if (ao) {
    aoPass = new N8AOPostPass(scene, camera, window.innerWidth, window.innerHeight);
    Object.assign(aoPass.configuration, {
      aoRadius: 7, distanceFalloff: 1, intensity: 2.6, halfRes: true, gammaCorrection: false,
      aoSamples: 8, denoiseSamples: 4,
    });
    aoPass.configuration.color = new THREE.Color(0.02, 0.02, 0.03);
    composer.addPass(aoPass);
  }
  const fog = new FogEffect(camera);
  composer.addPass(new EffectPass(camera, fog));
  const balance = new Balance();
  const bloom = new BloomEffect({ intensity: 0.5, luminanceThreshold: 0.9, luminanceSmoothing: 0.2, mipmapBlur: true });
  const toneMapping = new ToneMappingEffect({ mode: ToneMappingMode.NEUTRAL });
  const picture = new Picture();
  composer.addPass(new EffectPass(camera, balance, bloom, toneMapping, picture, new Dither()));
  composer.addPass(new EffectPass(camera, new SMAAEffect({ preset: SMAAPreset.MEDIUM })));

  return {
    composer,
    ao: aoPass,
    reflect: reflectPass,
    setSize(w, h) { composer.setSize(w, h); },
    // AO is off while the camera moves, and off for good at low quality.
    // Reflections too: the march is the costliest per-pixel step after AO.
    setInteractive(on) {
      interactive = on;
      if (aoPass) aoPass.enabled = aoAllowed && !interactive;
      reflect.uniforms.get('uStrength').value = reflectAllowed && !interactive ? 1 : 0;
    },
    setQuality({ ao: allowed, reflect: reflectOn = allowed }) {
      aoAllowed = allowed;
      reflectAllowed = reflectWanted && reflectOn;
      if (aoPass) aoPass.enabled = aoAllowed && !interactive;
      reflect.uniforms.get('uStrength').value = reflectAllowed && !interactive ? 1 : 0;
    },
    // env: the Environment for this frame; ground: the height fog sits on.
    apply(env, ground) {
      balance.uniforms.get('gain').value.copy(env.balance).multiplyScalar(env.exposure);
      bloom.intensity = env.bloom;
      const u = fog.uniforms;
      u.get('uColor').value.copy(env.fogColor).multiplyScalar(1 / env.exposure);
      u.get('uGround').value = ground;
    },
    render(dt) { composer.render(dt); },
  };
}
