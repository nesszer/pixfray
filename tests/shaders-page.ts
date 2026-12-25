// Runs in the page tests/shaders.ts opens: draws the home page's own shaders (src/intro/) at a size, time and input the
// test picks, and hands back every pixel as floats, bottom row first.
import * as THREE from "three";
import { FullScreenQuad } from "three/examples/jsm/postprocessing/Pass.js";
import { bevel } from "../src/intro/bevel.ts";
import { filmPass } from "../src/intro/film.ts";

type Image = (x: number, y: number, col: number) => number | [r: number, g: number, b: number];
// The picture handed to the film pass: x and y run 0 to 1 from the bottom left; col is the pixel column.
const IMAGES: Record<"grey" | "colour" | "black" | "edge" | "stripes", Image> = {
  grey: () => 0.5,
  colour: () => [0.6, 0.5, 0.3], // a different level in each channel, so a swap shows
  black: () => 0,
  edge: (x) => (x < 0.75 ? 1 : 0), // white, then black from three quarters across
  stripes: (_x, _y, col) => (col % 4 < 2 ? 0.9 : 0.1),
};
export type FilmShot = {
  image: keyof typeof IMAGES;
  time?: number;
  hit?: number;
  lift?: [number, number, number];
  gain?: [number, number, number];
};
export type BevelShot = {
  amount?: number;
  scale?: [number, number, number]; // of the instance
  turn?: number; // degrees
  axis?: "y" | "z"; // what it turns about: z (the default) is the view axis, y brings a side face to the front
  turnBy?: "instance" | "mesh";
};

const renderer = new THREE.WebGLRenderer({ canvas: document.createElement("canvas") });
if (!renderer.getContext().getExtension("EXT_color_buffer_float")) throw new Error("no float render targets here");
renderer.debug.onShaderError = (gl, program, vertex, fragment) => {
  const log = [gl.getProgramInfoLog(program), gl.getShaderInfoLog(vertex), gl.getShaderInfoLog(fragment)];
  throw new Error("the shader does not compile: " + log.filter(Boolean).join("\n"));
};

function read(w: number, h: number, draw: () => void) {
  const target = new THREE.WebGLRenderTarget(w, h, { type: THREE.FloatType });
  const out = new Float32Array(w * h * 4);
  renderer.setRenderTarget(target);
  draw();
  renderer.readRenderTargetPixels(target, 0, 0, w, h, out);
  renderer.setRenderTarget(null);
  target.dispose();
  // base64: a plain array this long takes seconds to cross into the test
  let bytes = "";
  const raw = new Uint8Array(out.buffer);
  for (let i = 0; i < raw.length; i += 32768) bytes += String.fromCharCode(...raw.subarray(i, i + 32768));
  return btoa(bytes);
}

const shaders = {
  film(shot: FilmShot, w: number, h: number) {
    const data = new Float32Array(w * h * 4);
    for (let row = 0, i = 0; row < h; row++)
      for (let col = 0; col < w; col++, i += 4) {
        const v = IMAGES[shot.image]((col + 0.5) / w, (row + 0.5) / h, col);
        const [r, g, b] = typeof v === "number" ? [v, v, v] : v;
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
        data[i + 3] = 1;
      }
    const map = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType);
    renderer.getContext().getExtension("OES_texture_float_linear");
    map.minFilter = map.magFilter = THREE.LinearFilter;
    map.needsUpdate = true;
    const pass = filmPass(),
      u = pass.uniforms;
    Object.assign(u.tDiffuse, { value: map });
    u.uTime.value = shot.time ?? 0;
    u.uAspect.value = w / h;
    u.uHit.value = shot.hit ?? 0;
    u.uRes.value.set(w, h);
    if (shot.lift) u.uLift.value.set(...shot.lift);
    if (shot.gain) u.uGain.value.set(...shot.gain);
    const quad = new FullScreenQuad(pass.material);
    const out = read(w, h, () => quad.render(renderer));
    quad.dispose();
    pass.dispose();
    map.dispose();
    return out;
  },
  // The front face of a one-unit cube seen straight on (the frame is 2 units tall). A pixel holds the shading normal
  // (x right, y up, z to the camera) and alpha 1; the background is all zero.
  bevel(shot: BevelShot, w: number, h: number) {
    const mat = new THREE.MeshStandardMaterial();
    mat.onBeforeCompile = (sh) => {
      const last = "#include <dithering_fragment>";
      if (!sh.fragmentShader.includes(last)) throw new Error("three moved " + last);
      sh.fragmentShader = sh.fragmentShader.replace(last, "gl_FragColor = vec4(normal, 1.0);");
    };
    bevel(mat, [0.5, 0.5, 0.5], shot.amount);
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat, 1);
    const turn = new THREE.Quaternion().setFromAxisAngle(
      shot.axis === "y" ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1),
      THREE.MathUtils.degToRad(shot.turn ?? 0),
    );
    const onMesh = shot.turnBy === "mesh";
    if (onMesh) mesh.quaternion.copy(turn);
    const still = new THREE.Quaternion();
    const scale = new THREE.Vector3(...(shot.scale ?? [1, 1, 1]));
    mesh.setMatrixAt(0, new THREE.Matrix4().compose(new THREE.Vector3(), onMesh ? still : turn, scale));
    const scene = new THREE.Scene();
    scene.add(mesh);
    const camera = new THREE.OrthographicCamera(-w / h, w / h, 1, -1, 0.1, 10);
    camera.position.z = 5;
    renderer.setClearColor(0x000000, 0);
    const out = read(w, h, () => renderer.render(scene, camera));
    mesh.geometry.dispose();
    mesh.dispose();
    mat.dispose();
    return out;
  },
};
export type Shaders = typeof shaders;
Object.assign(window, { shaders });
