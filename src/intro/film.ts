// The last pass: colour split on hits, soft edges, the mood's grade, vignette and grain.
// What it draws is checked by number: node tests/shaders.ts film
import * as THREE from "three";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";

export function filmPass() {
  const uniforms = {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uAspect: { value: 1 },
    uHit: { value: 0 },
    uRes: { value: new THREE.Vector2(1, 1) },
    uLift: { value: new THREE.Vector3() },
    uGain: { value: new THREE.Vector3(1, 1, 1) },
  };
  return new ShaderPass({
    uniforms,
    vertexShader:
      "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }",
    fragmentShader: `
      uniform sampler2D tDiffuse; uniform float uTime, uAspect, uHit; uniform vec2 uRes; uniform vec3 uLift, uGain; varying vec2 vUv;
      float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233))) * 43758.5453); }
      void main(){
        vec2 d0 = vUv - 0.5;
        float ca = 0.0016 + uHit * 0.014;
        vec3 c = vec3(texture2D(tDiffuse, vUv + d0 * ca).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv - d0 * ca).b);
        // depth of field, cheaply: the frame softens toward its edges, so the subject in the middle stays the sharpest thing
        float soft = smoothstep(0.42, 0.95, length(d0 * vec2(uAspect, 1.0)));
        if (soft > 0.01) {
          vec2 px = soft * 3.2 * uRes.y / 900.0 / uRes; vec3 acc = c;
          for (int k = 0; k < 8; k++) { float a = float(k) * 0.785398 + 0.4; acc += texture2D(tDiffuse, vUv + vec2(cos(a), sin(a)) * px * (1.0 + mod(float(k), 2.0))).rgb; }
          c = mix(c, acc / 9.0, min(1.0, soft * 1.4));
        }
        c = floor(c * 256.0 + 0.5) / 256.0;
        c = c * uGain + uLift * (1.0 - clamp(dot(c, vec3(0.3, 0.59, 0.11)) * 2.0, 0.0, 1.0));
        vec2 d = (vUv - 0.5) * vec2(uAspect, 1.0);
        c *= mix(1.0, 0.52, smoothstep(0.35, 1.05, length(d)));
        c += (h(vUv * 1000.0 + fract(uTime) * 61.0) - 0.5) * 0.028;
        gl_FragColor = vec4(c, 1.0);
      }`,
  }) as ShaderPass & { uniforms: typeof uniforms }; // ShaderPass clones the uniforms, keeping their shape
}
