import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { CELL_M, COLS, KIND, KINDS, PERSONALITIES, ROWS, T } from "./config";
import { paintGroundColors } from "./groundColor";
import type { Hover } from "./render";
import type { Sim } from "./sim";
import type { Building, World } from "./world";

const W_M = COLS * CELL_M; // 160 m
const H_M = ROWS * CELL_M; // 100 m
const WATER_Y = -0.3;
const MAX_TREES = 256;
const MAX_HEDGE = 8000;
const MAX_FENCE = 2 * (COLS + ROWS) + 8;
const MAX_LAMPS = 160;
const RAIN_DROPS = 7000;

/** Cell coordinates (x right, y down; cell centre = i + 0.5) to world metres. */
const wx = (cx: number): number => (cx - COLS / 2) * CELL_M;
const wz = (cy: number): number => (cy - ROWS / 2) * CELL_M;

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function lerpColor(out: THREE.Color, stops: [number, string][], x: number): THREE.Color {
  const tmp = new THREE.Color();
  if (x <= stops[0]![0]) return out.set(stops[0]![1]);
  for (let k = 1; k < stops.length; k++) {
    const [b, cb] = stops[k]!;
    if (x <= b) {
      const [a, ca] = stops[k - 1]!;
      return out.set(ca).lerp(tmp.set(cb), (x - a) / (b - a));
    }
  }
  return out.set(stops[stops.length - 1]![1]);
}

/** Tiling value-noise texture for ground grain (r: fine, g: coarse). */
function makeDetailTexture(): THREE.DataTexture {
  const N = 256;
  const data = new Uint8Array(N * N * 4);
  let s = 1234567;
  const rnd = (): number => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const lattice = (g: number): Float32Array => {
    const a = new Float32Array(g * g);
    for (let i = 0; i < a.length; i++) a[i] = rnd();
    return a;
  };
  const sample = (lat: Float32Array, g: number, x: number, y: number): number => {
    const fx = (x / N) * g;
    const fy = (y / N) * g;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const tx = fx - x0;
    const ty = fy - y0;
    const sx = tx * tx * (3 - 2 * tx);
    const sy = ty * ty * (3 - 2 * ty);
    const at = (i: number, j: number): number => lat[((j % g) * g + (i % g))]!;
    const a = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * sx;
    const b = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * sx;
    return a + (b - a) * sy;
  };
  const l1 = lattice(64);
  const l2 = lattice(16);
  const l3 = lattice(8);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const o = (y * N + x) * 4;
      const fine = 0.65 * sample(l1, 64, x, y) + 0.35 * rnd();
      data[o] = fine * 255;
      data[o + 1] = (0.6 * sample(l2, 16, x, y) + 0.4 * sample(l3, 8, x, y)) * 255;
      data[o + 2] = 0;
      data[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/** One 3 m window bay per tile; windows dark glass on a light wall (tinted by material colour). */
function makeFacadeTextures(): { map: THREE.CanvasTexture; emissive: THREE.CanvasTexture } {
  const S = 64;
  const BAYS = 4;
  const mk = (lit: boolean): THREE.CanvasTexture => {
    const c = document.createElement("canvas");
    c.width = c.height = S * BAYS;
    const g = c.getContext("2d")!;
    g.fillStyle = lit ? "#000" : "#e9e4da";
    g.fillRect(0, 0, c.width, c.height);
    let s = 99;
    for (let by = 0; by < BAYS; by++) {
      for (let bx = 0; bx < BAYS; bx++) {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        const on = (s >>> 24) / 255 < 0.62;
        const x = bx * S + S * 0.22;
        const y = by * S + S * 0.25;
        if (lit) {
          g.fillStyle = on ? "#ffd9a0" : "#000";
        } else {
          g.fillStyle = "#3a4a58";
        }
        g.fillRect(x, y, S * 0.56, S * 0.46);
        if (!lit) {
          g.fillStyle = "rgba(255,255,255,0.18)";
          g.fillRect(x, y, S * 0.56, S * 0.08);
          g.fillStyle = "rgba(0,0,0,0.12)";
          g.fillRect(bx * S, by * S + S * 0.92, S, S * 0.08);
        }
      }
    }
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  };
  return { map: mk(false), emissive: mk(true) };
}

/** A gable roof prism: ridge along x, spanning w (x) by d (z), apex height h, base at y=0. */
function gableGeometry(w: number, d: number, h: number): THREE.BufferGeometry {
  const x = w / 2 + 0.3;
  const z = d / 2 + 0.3;
  const p = [
    // two slopes
    -x, 0, z, x, 0, z, x, h, 0, -x, 0, z, x, h, 0, -x, h, 0,
    x, 0, -z, -x, 0, -z, -x, h, 0, x, 0, -z, -x, h, 0, x, h, 0,
    // gable ends
    x, 0, z, x, 0, -z, x, h, 0,
    -x, 0, -z, -x, 0, z, -x, h, 0,
  ];
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
  g.computeVertexNormals();
  return g;
}

/** Box with UVs scaled so a facade tile is 3 m x 3 m on every wall. Group order: +x,-x,+y,-y,+z,-z. */
function wallBox(w: number, h: number, d: number): THREE.BoxGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  const uv = g.getAttribute("uv") as THREE.BufferAttribute;
  const faceW = [d, d, w, w, w, w];
  const faceH = [h, h, d, d, h, h];
  for (let f = 0; f < 6; f++) {
    for (let k = 0; k < 4; k++) {
      const i = f * 4 + k;
      uv.setXY(i, (uv.getX(i) * faceW[f]!) / 12, (uv.getY(i) * faceH[f]!) / 12);
    }
  }
  return g;
}

export class Renderer3D {
  readonly canvas: HTMLCanvasElement;
  readonly orbits = true;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  private readonly raycaster = new THREE.Raycaster();

  private readonly sun = new THREE.DirectionalLight(0xffffff, 2.5);
  private readonly moon = new THREE.DirectionalLight(0x8095c8, 0);
  private readonly hemi = new THREE.HemisphereLight(0xbcd4ee, 0x4a5a30, 0.6);

  private readonly heights = new Float32Array((COLS + 1) * (ROWS + 1));
  private readonly groundMesh: THREE.Mesh;
  private readonly groundGeo: THREE.PlaneGeometry;
  private readonly groundMat: THREE.MeshStandardMaterial;
  private readonly groundData = new Uint8Array(COLS * ROWS * 4);
  private readonly groundTex: THREE.DataTexture;
  private readonly water: THREE.Mesh;

  private readonly buildingGroup = new THREE.Group();
  private readonly facade = makeFacadeTextures();
  private readonly wallMats = new Map<number, THREE.MeshStandardMaterial>();
  private readonly roofMat = new THREE.MeshStandardMaterial({ color: 0x6b4a3e, roughness: 0.85 });
  private readonly flatRoofMat = new THREE.MeshStandardMaterial({ color: 0x8a8c88, roughness: 0.9 });
  private readonly doorMat = new THREE.MeshStandardMaterial({ color: 0x3a2a1c, roughness: 0.6, emissive: 0xffc070, emissiveIntensity: 0 });
  private readonly trimMat = new THREE.MeshStandardMaterial({ color: 0xd8d2c4, roughness: 0.8 });
  private readonly glassMat = new THREE.MeshStandardMaterial({ color: 0x9fc4d4, roughness: 0.1, metalness: 0.1, transparent: true, opacity: 0.45 });

  private readonly trunks: THREE.InstancedMesh;
  private readonly canopies: THREE.InstancedMesh;
  private readonly hedges: THREE.InstancedMesh;
  private readonly fencePosts: THREE.InstancedMesh;
  private readonly fenceRails: THREE.InstancedMesh;
  private readonly lampPosts: THREE.InstancedMesh;
  private readonly lampHeads: THREE.InstancedMesh;
  private readonly lampHeadMat: THREE.MeshStandardMaterial;
  private readonly lampPools: THREE.InstancedMesh;
  private readonly lampPoolMat: THREE.MeshBasicMaterial;
  private readonly bodies: THREE.InstancedMesh;
  private readonly heads: THREE.InstancedMesh;
  private readonly rain: THREE.LineSegments;
  private readonly rainPos: Float32Array;
  private readonly rainVel: Float32Array;
  private readonly rainMat: THREE.LineBasicMaterial;

  private readonly hoverRing: THREE.Mesh;
  private readonly hoverBox: THREE.LineSegments;
  private readonly hoverRingMat: THREE.MeshBasicMaterial;

  private readonly walkPhase = new Float32Array(400);
  private readonly lastX = new Float32Array(400).fill(NaN);
  private readonly lastY = new Float32Array(400).fill(NaN);
  private readonly persColors = PERSONALITIES.map((p) => new THREE.Color(p.color));

  private world: World | null = null;
  private structVersion = -1;
  private lastTick = -1;
  private lastGroundRev = -1;
  private lastClock = performance.now();
  private frameNo = 0;
  private topDown = false;
  private slowFrames = 0;
  private maxPixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
  private readonly tmpM = new THREE.Matrix4();
  private readonly tmpQ = new THREE.Quaternion();
  private readonly tmpE = new THREE.Euler();
  private readonly tmpV = new THREE.Vector3();
  private readonly tmpS = new THREE.Vector3();
  private readonly tmpC = new THREE.Color();

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const r = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    this.renderer = r;
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.05;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;

    this.camera = new THREE.PerspectiveCamera(40, 1.6, 0.5, 1500);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.maxPolarAngle = THREE.MathUtils.degToRad(84);
    this.controls.minDistance = 6;
    this.controls.maxDistance = 420;
    this.controls.screenSpacePanning = false;
    this.setLeftOrbit(true);
    this.controls.addEventListener("change", () => {
      const t = this.controls.target;
      t.x = Math.max(-W_M * 0.7, Math.min(W_M * 0.7, t.x));
      t.z = Math.max(-H_M * 0.7, Math.min(H_M * 0.7, t.z));
    });

    // ---- lights
    const s = this.sun;
    s.castShadow = true;
    s.shadow.mapSize.set(2048, 2048);
    const sc = s.shadow.camera;
    sc.left = -W_M * 0.62;
    sc.right = W_M * 0.62;
    sc.top = H_M * 0.75;
    sc.bottom = -H_M * 0.75;
    sc.near = 10;
    sc.far = 420;
    s.shadow.bias = -0.0004;
    s.shadow.normalBias = 0.04;
    s.shadow.radius = 3;
    this.scene.add(s, s.target, this.moon, this.moon.target, this.hemi);
    this.moon.position.set(-60, 120, -80);

    // ---- ground (one vertex per cell corner; colours from a DataTexture updated as the sim runs)
    this.groundGeo = new THREE.PlaneGeometry(W_M, H_M, COLS, ROWS);
    this.groundGeo.rotateX(-Math.PI / 2);
    const uv = this.groundGeo.getAttribute("uv") as THREE.BufferAttribute;
    for (let j = 0; j <= ROWS; j++) for (let i = 0; i <= COLS; i++) uv.setXY(j * (COLS + 1) + i, i / COLS, j / ROWS);
    this.groundTex = new THREE.DataTexture(this.groundData, COLS, ROWS, THREE.RGBAFormat);
    this.groundTex.colorSpace = THREE.SRGBColorSpace;
    this.groundTex.magFilter = THREE.LinearFilter;
    this.groundTex.minFilter = THREE.LinearFilter;
    this.groundTex.generateMipmaps = false;
    this.groundTex.anisotropy = 4;
    this.groundMat = new THREE.MeshStandardMaterial({ map: this.groundTex, roughness: 0.95, metalness: 0 });
    const detail = makeDetailTexture();
    this.groundMat.onBeforeCompile = (shader) => {
      shader.uniforms.detailMap = { value: detail };
      shader.fragmentShader = "uniform sampler2D detailMap;\n" + shader.fragmentShader.replace(
        "#include <map_fragment>",
        `#include <map_fragment>
        float dnF = texture2D(detailMap, vMapUv * vec2(96.0, 60.0)).r;
        float dnC = texture2D(detailMap, vMapUv * vec2(9.0, 6.0)).g;
        diffuseColor.rgb *= 0.8 + 0.28 * dnF + 0.14 * dnC;`,
      );
    };
    this.groundMesh = new THREE.Mesh(this.groundGeo, this.groundMat);
    this.groundMesh.receiveShadow = true;
    this.scene.add(this.groundMesh);

    // surroundings: kerb, street and city lawn as rings around the park (holes so the pond can dip below)
    const ring = (outerW: number, outerH: number, innerW: number, innerH: number): THREE.ShapeGeometry => {
      const sh = new THREE.Shape();
      sh.moveTo(-outerW / 2, -outerH / 2).lineTo(outerW / 2, -outerH / 2).lineTo(outerW / 2, outerH / 2).lineTo(-outerW / 2, outerH / 2).closePath();
      const hole = new THREE.Path();
      hole.moveTo(-innerW / 2, -innerH / 2).lineTo(-innerW / 2, innerH / 2).lineTo(innerW / 2, innerH / 2).lineTo(innerW / 2, -innerH / 2).closePath();
      sh.holes.push(hole);
      return new THREE.ShapeGeometry(sh).rotateX(-Math.PI / 2);
    };
    const surround: [THREE.ShapeGeometry, number, number][] = [
      [ring(W_M + 6, H_M + 6, W_M - 0.02, H_M - 0.02), 0xb4b0a6, -0.05],
      [ring(W_M + 24, H_M + 24, W_M + 6, H_M + 6), 0x505456, -0.18],
      [ring(1400, 1400, W_M + 24, H_M + 24), 0x3e4a36, -0.1],
    ];
    for (const [geo, color, y] of surround) {
      const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color, roughness: 0.95 }));
      m.position.y = y;
      m.receiveShadow = true;
      this.scene.add(m);
    }

    this.water = new THREE.Mesh(
      new THREE.PlaneGeometry(W_M, H_M).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0x2a6178, roughness: 0.08, metalness: 0.2, transparent: true, opacity: 0.88 }),
    );
    this.water.position.y = WATER_Y;
    this.scene.add(this.water);

    this.scene.add(this.buildingGroup);

    // ---- instanced vegetation and fixtures
    const trunkGeo = new THREE.CylinderGeometry(0.16, 0.26, 1, 7).translate(0, 0.5, 0);
    this.trunks = new THREE.InstancedMesh(trunkGeo, new THREE.MeshStandardMaterial({ color: 0x4e3a28, roughness: 0.9 }), MAX_TREES);
    const canopyGeo = new THREE.IcosahedronGeometry(1, 1);
    this.canopies = new THREE.InstancedMesh(
      canopyGeo,
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, flatShading: true }),
      MAX_TREES * 4,
    );
    this.hedges = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.62, 1.25, 0.62).translate(0, 0.62, 0),
      new THREE.MeshStandardMaterial({ color: 0x2f5a2c, roughness: 0.95 }),
      MAX_HEDGE,
    );
    const wood = new THREE.MeshStandardMaterial({ color: 0x6a5238, roughness: 0.9 });
    this.fencePosts = new THREE.InstancedMesh(new THREE.BoxGeometry(0.14, 1.2, 0.14).translate(0, 0.6, 0), wood, MAX_FENCE);
    this.fenceRails = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.08, 0.06), wood, MAX_FENCE * 2);
    this.lampPosts = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.06, 0.08, 4, 6).translate(0, 2, 0),
      new THREE.MeshStandardMaterial({ color: 0x2a2c2e, roughness: 0.5, metalness: 0.6 }),
      MAX_LAMPS,
    );
    this.lampHeadMat = new THREE.MeshStandardMaterial({ color: 0xf0e8d0, emissive: 0xffcf80, emissiveIntensity: 0 });
    this.lampHeads = new THREE.InstancedMesh(new THREE.SphereGeometry(0.22, 10, 8).translate(0, 4.05, 0), this.lampHeadMat, MAX_LAMPS);
    this.lampPoolMat = new THREE.MeshBasicMaterial({
      map: this.makeGlowTexture(),
      color: 0xffc777,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
    });
    this.lampPools = new THREE.InstancedMesh(new THREE.PlaneGeometry(9, 9).rotateX(-Math.PI / 2), this.lampPoolMat, MAX_LAMPS);
    for (const m of [this.trunks, this.canopies, this.hedges, this.fencePosts, this.fenceRails, this.lampPosts]) {
      m.castShadow = true;
      m.receiveShadow = true;
      m.count = 0;
      m.frustumCulled = false;
      this.scene.add(m);
    }
    for (const m of [this.lampHeads, this.lampPools]) {
      m.count = 0;
      m.frustumCulled = false;
      this.scene.add(m);
    }

    // ---- walkers: instanced low-poly people (~1.7 m tall, ~0.45 m wide)
    const bodyGeo = new THREE.CapsuleGeometry(0.2, 0.8, 3, 8).translate(0, 0.62 + 0.2, 0);
    this.bodies = new THREE.InstancedMesh(bodyGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.75 }), 400);
    this.heads = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.12, 10, 8).translate(0, 1.56, 0),
      new THREE.MeshStandardMaterial({ color: 0xd9a77e, roughness: 0.7 }),
      400,
    );
    for (const m of [this.bodies, this.heads]) {
      m.castShadow = true;
      m.count = 0;
      m.frustumCulled = false;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.scene.add(m);
    }
    for (let i = 0; i < 400; i++) this.bodies.setColorAt(i, this.persColors[0]!);

    // ---- rain
    this.rainPos = new Float32Array(RAIN_DROPS * 6);
    this.rainVel = new Float32Array(RAIN_DROPS);
    for (let i = 0; i < RAIN_DROPS; i++) {
      const x = (Math.random() - 0.5) * (W_M + 30);
      const z = (Math.random() - 0.5) * (H_M + 30);
      const y = Math.random() * 40;
      this.rainVel[i] = 18 + Math.random() * 8;
      this.setDrop(i, x, y, z);
    }
    const rg = new THREE.BufferGeometry();
    rg.setAttribute("position", new THREE.BufferAttribute(this.rainPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.rainMat = new THREE.LineBasicMaterial({ color: 0xc8d6e6, transparent: true, opacity: 0, depthWrite: false });
    this.rain = new THREE.LineSegments(rg, this.rainMat);
    this.rain.frustumCulled = false;
    this.rain.visible = false;
    this.scene.add(this.rain);

    // ---- hover previews
    this.hoverRingMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthTest: false });
    this.hoverRing = new THREE.Mesh(new THREE.RingGeometry(0.88, 1, 48).rotateX(-Math.PI / 2), this.hoverRingMat);
    this.hoverRing.renderOrder = 10;
    this.hoverRing.visible = false;
    this.hoverBox = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)),
      new THREE.LineBasicMaterial({ color: 0xfff0c8, depthTest: false, transparent: true }),
    );
    this.hoverBox.renderOrder = 10;
    this.hoverBox.visible = false;
    this.scene.add(this.hoverRing, this.hoverBox);

    this.resetView();
  }

  private makeGlowTexture(): THREE.CanvasTexture {
    const c = document.createElement("canvas");
    c.width = c.height = 128;
    const g = c.getContext("2d")!;
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, "rgba(255,255,255,0.85)");
    grad.addColorStop(0.4, "rgba(255,255,255,0.35)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
    return new THREE.CanvasTexture(c);
  }

  private setDrop(i: number, x: number, y: number, z: number): void {
    const o = i * 6;
    this.rainPos[o] = x;
    this.rainPos[o + 1] = y;
    this.rainPos[o + 2] = z;
    this.rainPos[o + 3] = x + 0.08;
    this.rainPos[o + 4] = y + 0.75;
    this.rainPos[o + 5] = z + 0.04;
  }

  // ------------------------------------------------------------------ camera

  setLeftOrbit(on: boolean): void {
    // -1 disables the left button / one-finger touch so edit tools can paint.
    // Two-finger gestures still zoom and (in edit mode) orbit.
    this.controls.mouseButtons = {
      LEFT: on ? THREE.MOUSE.ROTATE : (-1 as THREE.MOUSE),
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: on ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE,
    };
    this.controls.touches = {
      ONE: on ? THREE.TOUCH.ROTATE : (-1 as THREE.TOUCH),
      TWO: on ? THREE.TOUCH.DOLLY_PAN : THREE.TOUCH.DOLLY_ROTATE,
    };
  }

  resetView(): void {
    this.topDown = false;
    this.controls.target.set(0, 0, 4);
    this.camera.position.set(-22, 78, 108);
    this.controls.update();
  }

  /** Straight down over the whole park, fitted to the canvas aspect. */
  setTopDown(): void {
    this.topDown = true;
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const dV = (H_M * 0.56) / Math.tan(fov / 2);
    const dH = (W_M * 0.56) / (Math.tan(fov / 2) * this.camera.aspect);
    this.controls.target.set(0, 0, 0);
    this.camera.position.set(0, Math.max(dV, dH), 0.01);
    this.controls.update();
  }

  toggleTopDown(): boolean {
    if (this.topDown) this.resetView();
    else this.setTopDown();
    return this.topDown;
  }

  resize(container: HTMLElement): void {
    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.renderer.setPixelRatio(this.maxPixelRatio);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.topDown) this.setTopDown();
  }

  /** Ground height (m) at fractional cell coordinates (cell centre = i + 0.5). */
  heightAt(cx: number, cy: number): number {
    const x = Math.max(0, Math.min(COLS - 1e-3, cx));
    const y = Math.max(0, Math.min(ROWS - 1e-3, cy));
    const i = Math.floor(x);
    const j = Math.floor(y);
    const fx = x - i;
    const fy = y - j;
    const H = this.heights;
    const s = COLS + 1;
    const a = H[j * s + i]! + (H[j * s + i + 1]! - H[j * s + i]!) * fx;
    const b = H[(j + 1) * s + i]! + (H[(j + 1) * s + i + 1]! - H[(j + 1) * s + i]!) * fx;
    return a + (b - a) * fy;
  }

  /** Raycast onto the ground mesh, then the height field as a fallback. */
  cellAtEvent(e: PointerEvent | MouseEvent): { x: number; y: number } | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const hit = this.raycaster.intersectObject(this.groundMesh, false)[0];
    if (hit) {
      const x = Math.floor(hit.point.x / CELL_M + COLS / 2);
      const y = Math.floor(hit.point.z / CELL_M + ROWS / 2);
      if (x >= 0 && y >= 0 && x < COLS && y < ROWS) return { x, y };
    }
    const o = this.raycaster.ray.origin;
    const d = this.raycaster.ray.direction;
    if (d.y > -1e-4) return null;
    let t = (0.5 - o.y) / d.y;
    for (let k = 0; k < 8; k++) {
      const px = o.x + d.x * t;
      const pz = o.z + d.z * t;
      const h = this.heightAt(px / CELL_M + COLS / 2, pz / CELL_M + ROWS / 2);
      t = (h - o.y) / d.y;
    }
    const x = Math.floor((o.x + d.x * t) / CELL_M + COLS / 2);
    const y = Math.floor((o.z + d.z * t) / CELL_M + ROWS / 2);
    if (x < 0 || y < 0 || x >= COLS || y >= ROWS) return null;
    return { x, y };
  }

  /** Screen position (CSS px, relative to the page) of a cell centre; used by headless tests. */
  cellToClient(cx: number, cy: number): { x: number; y: number } {
    const v = new THREE.Vector3(wx(cx + 0.5), this.heightAt(cx + 0.5, cy + 0.5), wz(cy + 0.5)).project(this.camera);
    const rect = this.canvas.getBoundingClientRect();
    return { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height };
  }

  get info(): { calls: number; triangles: number; pixelRatio: number } {
    const i = this.renderer.info.render;
    return { calls: i.calls, triangles: i.triangles, pixelRatio: this.renderer.getPixelRatio() };
  }

  // ------------------------------------------------------------------ static scene

  private rebuildHeights(w: World): void {
    // pond depression: blurred water mask
    const m = new Float32Array(COLS * ROWS);
    for (let i = 0; i < m.length; i++) m[i] = w.terrain[i] === T.WATER ? 1 : 0;
    const tmp = new Float32Array(COLS * ROWS);
    const R = 3;
    for (let pass = 0; pass < 2; pass++) {
      for (let y = 0; y < ROWS; y++) {
        for (let x = 0; x < COLS; x++) {
          let s = 0;
          let n = 0;
          for (let k = -R; k <= R; k++) {
            const xx = x + k;
            if (xx < 0 || xx >= COLS) continue;
            s += m[y * COLS + xx]!;
            n++;
          }
          tmp[y * COLS + x] = s / n;
        }
      }
      for (let y = 0; y < ROWS; y++) {
        for (let x = 0; x < COLS; x++) {
          let s = 0;
          let n = 0;
          for (let k = -R; k <= R; k++) {
            const yy = y + k;
            if (yy < 0 || yy >= ROWS) continue;
            s += tmp[yy * COLS + x]!;
            n++;
          }
          m[y * COLS + x] = s / n;
        }
      }
    }
    let seed = w.seed >>> 0;
    const rnd = (): number => {
      seed = (Math.imul(seed ^ (seed >>> 15), 2246822519) + 374761393) >>> 0;
      return seed / 4294967296;
    };
    const p = Array.from({ length: 8 }, () => rnd() * Math.PI * 2);
    const H = this.heights;
    const pos = this.groundGeo.getAttribute("position") as THREE.BufferAttribute;
    for (let j = 0; j <= ROWS; j++) {
      for (let i = 0; i <= COLS; i++) {
        const X = wx(i);
        const Z = wz(j);
        // gentle rolling lawn, at most ~1.1 m of relief
        let n =
          0.3 * Math.sin(X * 0.041 + p[0]!) * Math.cos(Z * 0.057 + p[1]!) +
          0.2 * Math.sin((X * 0.6 + Z) * 0.029 + p[2]!) +
          0.08 * Math.sin(X * 0.13 + p[3]!) * Math.sin(Z * 0.11 + p[4]!);
        n = 0.55 + n;
        // flatten toward the fence so the park meets the kerb
        const edge = Math.min(i, COLS - i, j, ROWS - j);
        n *= smooth(0, 14, edge);
        const ci = Math.min(COLS - 1, i);
        const cj = Math.min(ROWS - 1, j);
        const ci0 = Math.max(0, i - 1);
        const cj0 = Math.max(0, j - 1);
        const wm = (m[cj * COLS + ci]! + m[cj0 * COLS + ci]! + m[cj * COLS + ci0]! + m[cj0 * COLS + ci0]!) / 4;
        const h = n * (1 - wm) - 1.1 * smooth(0, 0.7, wm);
        H[j * (COLS + 1) + i] = h;
        pos.setY(j * (COLS + 1) + i, h);
      }
    }
    pos.needsUpdate = true;
    this.groundGeo.computeVertexNormals();
    this.groundGeo.computeBoundingSphere();
  }

  private wallMat(kind: number): THREE.MeshStandardMaterial {
    let m = this.wallMats.get(kind);
    if (!m) {
      const c = KINDS[kind]!.color;
      m = new THREE.MeshStandardMaterial({
        color: new THREE.Color(c[0] / 255, c[1] / 255, c[2] / 255).convertSRGBToLinear().multiplyScalar(1.25),
        map: this.facade.map,
        emissiveMap: this.facade.emissive,
        emissive: 0xffffff,
        emissiveIntensity: 0,
        roughness: 0.85,
      });
      this.wallMats.set(kind, m);
    }
    return m;
  }

  private footprintHeights(b: Building): [number, number] {
    let lo = Infinity;
    let hi = -Infinity;
    for (let y = b.y; y <= b.y + b.h; y += 2) {
      for (let x = b.x; x <= b.x + b.w; x += 2) {
        const h = this.heights[Math.min(ROWS, y) * (COLS + 1) + Math.min(COLS, x)]!;
        lo = Math.min(lo, h);
        hi = Math.max(hi, h);
      }
    }
    return [lo, hi];
  }

  private addBox(geo: THREE.BufferGeometry, mat: THREE.Material | THREE.Material[], x: number, y: number, z: number, shadow = true): THREE.Mesh {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = shadow;
    m.receiveShadow = true;
    this.buildingGroup.add(m);
    return m;
  }

  private rebuildBuildings(w: World): void {
    for (const c of this.buildingGroup.children) (c as THREE.Mesh).geometry?.dispose();
    this.buildingGroup.clear();
    for (const b of w.buildings) {
      if (b.kind === KIND.GATE) continue;
      const bw = b.w * CELL_M;
      const bd = b.h * CELL_M;
      const cx = wx(b.x + b.w / 2);
      const cz = wz(b.y + b.h / 2);
      const [lo, hi] = this.footprintHeights(b);
      const base = lo - 0.6;
      const plinth = hi + 0.15;
      const wall = this.wallMat(b.kind);
      // plinth that hides the slope
      this.addBox(new THREE.BoxGeometry(bw + 0.6, plinth - base, bd + 0.6), this.trimMat, cx, base + (plinth - base) / 2, cz, false);
      let top = plinth;
      if (b.kind === KIND.HOME) {
        const h = 5.6;
        this.addBox(wallBox(bw, h, bd), [wall, wall, this.flatRoofMat, this.flatRoofMat, wall, wall], cx, plinth + h / 2, cz);
        const along = bw >= bd;
        const roof = new THREE.Mesh(gableGeometry(along ? bw : bd, along ? bd : bw, 2.6), this.roofMat);
        roof.position.set(cx, plinth + h, cz);
        if (!along) roof.rotation.y = Math.PI / 2;
        roof.castShadow = true;
        roof.receiveShadow = true;
        this.buildingGroup.add(roof);
        top = plinth + h;
      } else if (b.kind === KIND.OFFICE) {
        const h = 15;
        this.addBox(wallBox(bw, h, bd), [wall, wall, this.flatRoofMat, this.flatRoofMat, wall, wall], cx, plinth + h / 2, cz);
        this.addBox(new THREE.BoxGeometry(bw * 0.3, 2.2, bd * 0.3), this.flatRoofMat, cx + bw * 0.15, plinth + h + 1.1, cz - bd * 0.1);
        top = plinth + h;
      } else if (b.kind === KIND.SCHOOL) {
        const h = 8.2;
        this.addBox(wallBox(bw, h, bd), [wall, wall, this.flatRoofMat, this.flatRoofMat, wall, wall], cx, plinth + h / 2, cz);
        this.addBox(new THREE.BoxGeometry(bw + 0.3, 0.7, bd + 0.3), this.trimMat, cx, plinth + h + 0.35, cz);
        // clock tower
        this.addBox(new THREE.BoxGeometry(2.2, 4, 2.2), wall, cx - bw * 0.3, plinth + h + 2, cz);
        top = plinth + h;
      } else if (b.kind === KIND.CAFE) {
        const h = 4.2;
        this.addBox(wallBox(bw, h, bd), [wall, wall, this.flatRoofMat, this.flatRoofMat, wall, wall], cx, plinth + h / 2, cz);
        top = plinth + h;
      } else if (b.kind === KIND.TRANSIT) {
        // open shelter: roof slab on posts with a glass back wall
        const h = 3.0;
        this.addBox(new THREE.BoxGeometry(bw + 0.8, 0.25, bd + 1.2), wall, cx, plinth + h, cz);
        for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
          this.addBox(new THREE.BoxGeometry(0.15, h, 0.15), this.trimMat, cx + sx * (bw / 2 - 0.2), plinth + h / 2, cz + sz * (bd / 2 - 0.2));
        }
        this.addBox(new THREE.BoxGeometry(bw - 0.4, h - 0.4, 0.06), this.glassMat, cx, plinth + h / 2, cz - bd / 2 + 0.25, false);
        this.addBox(new THREE.BoxGeometry(bw * 0.6, 0.45, 0.5), this.trimMat, cx, plinth + 0.45, cz - bd / 2 + 0.7);
        top = plinth + h;
      }
      // doors (plus a café awning over its door)
      for (const d of b.doors) {
        const dx = d.cell % COLS;
        const dy = Math.floor(d.cell / COLS);
        if (b.kind === KIND.TRANSIT) continue;
        const horizontal = d.side < 2;
        const x = horizontal ? wx(dx + 0.5) : d.side === 2 ? wx(b.x) - 0.04 : wx(b.x + b.w) + 0.04;
        const z = horizontal ? (d.side === 0 ? wz(b.y) - 0.04 : wz(b.y + b.h) + 0.04) : wz(dy + 0.5);
        const geo = horizontal ? new THREE.BoxGeometry(1.4, 2.3, 0.12) : new THREE.BoxGeometry(0.12, 2.3, 1.4);
        this.addBox(geo, this.doorMat, x, plinth + 1.15, z, false);
        if (b.kind === KIND.CAFE) {
          const out = 1.1;
          const ax = horizontal ? x : x + (d.side === 2 ? -out : out);
          const az = horizontal ? z + (d.side === 0 ? -out : out) : z;
          const ag = horizontal ? new THREE.BoxGeometry(5, 0.12, 2.2) : new THREE.BoxGeometry(2.2, 0.12, 5);
          const aw = this.addBox(ag, new THREE.MeshStandardMaterial({ color: 0xb8432f, roughness: 0.8 }), ax, plinth + 2.9, az);
          aw.rotation[horizontal ? "x" : "z"] = (d.side === 0 || d.side === 3 ? 1 : -1) * 0.18;
        }
      }
      void top;
    }
  }

  private rebuildInstances(w: World): void {
    const M = this.tmpM;
    const Q = this.tmpQ;
    const P = this.tmpV;
    const S = this.tmpS;
    const C = this.tmpC;
    // trees
    let nt = 0;
    let nc = 0;
    for (const t of w.trees) {
      if (nt >= MAX_TREES) break;
      const R = t.r * CELL_M; // canopy radius, m
      const h0 = this.heightAt(t.x + 0.5, t.y + 0.5);
      const trunkH = 2.4 + R * 0.55;
      Q.identity();
      M.compose(P.set(wx(t.x + 0.5), h0 - 0.2, wz(t.y + 0.5)), Q, S.set(1 + R * 0.08, trunkH + R * 0.4, 1 + R * 0.08));
      this.trunks.setMatrixAt(nt++, M);
      let s = (t.x * 73856093) ^ (t.y * 19349663);
      const rnd = (): number => {
        s = (Math.imul(s, 1664525) + 1013904223) | 0;
        return ((s >>> 8) & 0xffff) / 0xffff;
      };
      const blobs = 4;
      for (let k = 0; k < blobs && nc < MAX_TREES * 4; k++) {
        const main = k === 0;
        const ang = rnd() * Math.PI * 2;
        const dist = main ? 0 : R * (0.35 + rnd() * 0.25);
        const rr = main ? R * 0.72 : R * (0.42 + rnd() * 0.18);
        const y = h0 + trunkH + (main ? R * 0.35 : R * (0.05 + rnd() * 0.45));
        this.tmpE.set(rnd() * 3, rnd() * 3, rnd() * 3);
        Q.setFromEuler(this.tmpE);
        M.compose(P.set(wx(t.x + 0.5) + Math.cos(ang) * dist, y, wz(t.y + 0.5) + Math.sin(ang) * dist), Q, S.set(rr, rr * 0.82, rr));
        this.canopies.setMatrixAt(nc, M);
        const lit = 0.75 + rnd() * 0.35;
        C.setRGB(0.11 * lit, 0.27 * lit, 0.09 * lit);
        this.canopies.setColorAt(nc, C);
        nc++;
      }
    }
    this.trunks.count = nt;
    this.canopies.count = nc;
    this.trunks.instanceMatrix.needsUpdate = true;
    this.canopies.instanceMatrix.needsUpdate = true;
    if (this.canopies.instanceColor) this.canopies.instanceColor.needsUpdate = true;

    // hedges, fence, lamps
    Q.identity();
    let nh = 0;
    let nf = 0;
    let nr = 0;
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        const t = w.terrain[y * COLS + x];
        if (t === T.HEDGE && nh < MAX_HEDGE) {
          const v = 0.9 + (((x * 13 + y * 7) % 5) / 5) * 0.25;
          M.compose(P.set(wx(x + 0.5), this.heightAt(x + 0.5, y + 0.5) - 0.1, wz(y + 0.5)), Q, S.set(1, v, 1));
          this.hedges.setMatrixAt(nh++, M);
        } else if (t === T.FENCE) {
          const along = y === 0 || y === ROWS - 1;
          const px = wx(x + 0.5);
          const pz = wz(y + 0.5);
          const hy = this.heightAt(x + 0.5, y + 0.5) - 0.1;
          if ((along ? x : y) % 5 === 0 && nf < MAX_FENCE) {
            M.compose(P.set(px, hy, pz), Q, S.set(1, 1, 1));
            this.fencePosts.setMatrixAt(nf++, M);
          }
          for (const ry of [0.45, 0.95]) {
            if (nr >= MAX_FENCE * 2) break;
            const q2 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), along ? 0 : Math.PI / 2);
            M.compose(P.set(px, hy + ry, pz), q2, S.set(CELL_M + 0.02, 1, 1));
            this.fenceRails.setMatrixAt(nr++, M);
          }
        }
      }
    }
    this.hedges.count = nh;
    this.fencePosts.count = nf;
    this.fenceRails.count = nr;
    this.hedges.instanceMatrix.needsUpdate = true;
    this.fencePosts.instanceMatrix.needsUpdate = true;
    this.fenceRails.instanceMatrix.needsUpdate = true;

    // streetlights beside every door and gate
    let nl = 0;
    for (const b of w.buildings) {
      for (const d of b.doors) {
        if (nl >= MAX_LAMPS) break;
        const dx = d.cell % COLS;
        const dy = Math.floor(d.cell / COLS);
        const horizontal = d.side < 2;
        const off = b.kind === KIND.GATE ? 6 : 4;
        const lx = horizontal ? dx + off : dx + (d.side === 2 ? -3 : 3);
        const ly = horizontal ? dy + (d.side === 0 ? -3 : 3) : dy + off;
        const cx = Math.max(2, Math.min(COLS - 3, lx));
        const cy = Math.max(2, Math.min(ROWS - 3, ly));
        const h = this.heightAt(cx + 0.5, cy + 0.5);
        M.compose(P.set(wx(cx + 0.5), h - 0.05, wz(cy + 0.5)), Q, S.set(1, 1, 1));
        this.lampPosts.setMatrixAt(nl, M);
        this.lampHeads.setMatrixAt(nl, M);
        M.compose(P.set(wx(cx + 0.5), h + 0.12, wz(cy + 0.5)), Q, S.set(1, 1, 1));
        this.lampPools.setMatrixAt(nl, M);
        nl++;
      }
    }
    for (const m of [this.lampPosts, this.lampHeads, this.lampPools]) {
      m.count = nl;
      m.instanceMatrix.needsUpdate = true;
    }
  }

  // ------------------------------------------------------------------ per frame

  private updateLighting(hour: number, rain: number): { night: number } {
    const f = (hour - 6) / (20.25 - 6); // sunrise 06:00, sunset 20:15
    const sinEl = Math.sin(Math.PI * f) * Math.sin(THREE.MathUtils.degToRad(62));
    const dayK = smooth(-0.03, 0.14, sinEl);
    const ambK = smooth(-0.08, 0.06, sinEl);
    const night = 1 - smooth(-0.1, 0.05, sinEl);
    const dir = this.tmpV.set(Math.cos(Math.PI * Math.min(1, Math.max(0, f))), Math.max(0.06, sinEl), 0.45 + 0.2 * Math.sin(Math.PI * f)).normalize();
    const target = this.controls.target;
    this.sun.target.position.set(0, 0, 0);
    this.sun.position.copy(dir).multiplyScalar(200);
    this.sun.intensity = (2.8 * dayK + 0.6 * ambK * (1 - dayK)) * (1 - 0.55 * rain);
    lerpColor(this.sun.color, [[0, "#ff9850"], [0.12, "#ffc890"], [0.4, "#fff3e2"]], sinEl);
    this.sun.castShadow = dayK > 0.02;
    this.moon.intensity = 0.9 * night;
    this.hemi.intensity = 0.32 + 0.45 * ambK;
    lerpColor(this.hemi.color, [[-0.1, "#1d2848"], [0.05, "#d8a888"], [0.35, "#bcd4ee"]], sinEl);
    this.hemi.groundColor.set(night > 0.5 ? 0x141a14 : 0x4a5a30);
    const sky = lerpColor(new THREE.Color(), [[-0.12, "#0b1222"], [0.0, "#c07a5a"], [0.12, "#e8b48a"], [0.4, "#9ec3e0"]], sinEl);
    if (rain > 0) sky.lerp(this.tmpC.set(night > 0.5 ? 0x0e1218 : 0x7f8a94), 0.6 * rain);
    this.scene.background = sky;
    if (!this.scene.fog) this.scene.fog = new THREE.Fog(sky, 220, 700);
    const fog = this.scene.fog as THREE.Fog;
    fog.color.copy(sky);
    fog.near = 220 - 120 * rain;
    void target;
    return { night };
  }

  private updateWalkers(sim: Sim, dt: number): void {
    const a = sim.agents;
    const M = this.tmpM;
    const Q = this.tmpQ;
    const P = this.tmpV;
    const S = this.tmpS;
    let n = 0;
    for (let i = 0; i < a.count; i++) {
      if (!a.visible(i)) {
        this.lastX[i] = NaN;
        continue;
      }
      const x = a.x[i]!;
      const y = a.y[i]!;
      const lx = this.lastX[i]!;
      if (!Number.isNaN(lx)) {
        const dist = Math.hypot(x - lx, y - this.lastY[i]!) * CELL_M;
        if (dist < 3) this.walkPhase[i] = (this.walkPhase[i]! + (dist / 0.72) * Math.PI) % (Math.PI * 2);
      } else this.walkPhase[i] = (i * 1.7) % (Math.PI * 2);
      this.lastX[i] = x;
      this.lastY[i] = y;
      const ph = this.walkPhase[i]!;
      const bob = Math.abs(Math.sin(ph)) * 0.07;
      const h = this.heightAt(x, y);
      const yaw = -a.heading[i]! + Math.PI / 2;
      this.tmpE.set(0, yaw, Math.sin(ph) * 0.06, "YXZ");
      Q.setFromEuler(this.tmpE);
      const pers = PERSONALITIES[a.pers[i]!];
      const sc = pers && pers.speed > 0.3 ? 1.03 : 1;
      M.compose(P.set(wx(x), h + bob - 0.02, wz(y)), Q, S.set(sc, sc, sc));
      this.bodies.setMatrixAt(n, M);
      this.heads.setMatrixAt(n, M);
      this.bodies.setColorAt(n, this.persColors[a.pers[i]!] ?? this.persColors[0]!);
      n++;
    }
    void dt;
    this.bodies.count = n;
    this.heads.count = n;
    this.bodies.instanceMatrix.needsUpdate = true;
    this.heads.instanceMatrix.needsUpdate = true;
    if (this.bodies.instanceColor) this.bodies.instanceColor.needsUpdate = true;
  }

  private updateRain(level: number, dt: number): void {
    const on = level > 0.03;
    this.rain.visible = on;
    if (!on) return;
    this.rainMat.opacity = 0.3 * level;
    const active = Math.floor(RAIN_DROPS * Math.min(1, level));
    const pos = this.rainPos;
    for (let i = 0; i < RAIN_DROPS; i++) {
      const o = i * 6;
      if (i >= active) {
        pos[o + 1] = pos[o + 4] = -50;
        continue;
      }
      let y = pos[o + 1]!;
      if (y < -40) y = Math.random() * 40;
      y -= this.rainVel[i]! * dt;
      let x = pos[o]! + 1.2 * dt;
      let z = pos[o + 2]!;
      if (y < -0.5) {
        y = 30 + Math.random() * 10;
        x = (Math.random() - 0.5) * (W_M + 30);
        z = (Math.random() - 0.5) * (H_M + 30);
      }
      this.setDrop(i, x, y, z);
    }
    (this.rain.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
  }

  private updateHover(sim: Sim, h: Hover | null): void {
    this.hoverRing.visible = false;
    this.hoverBox.visible = false;
    if (!h) return;
    const gy = this.heightAt(h.x + 0.5, h.y + 0.5);
    if (h.tool === "pave" || h.tool === "tree") {
      const r = h.tool === "pave" ? Math.max(0.5, h.brush * CELL_M) : 5;
      const spent = h.tool === "pave" && sim.world.sidewalkCount >= sim.budgetCells;
      this.hoverRingMat.color.set(spent ? 0xff7864 : h.tool === "tree" ? 0xa0e68c : 0xffffff);
      this.hoverRing.position.set(wx(h.x + 0.5), gy + 0.1, wz(h.y + 0.5));
      this.hoverRing.scale.set(r, 1, r);
      this.hoverRing.visible = true;
    } else if (h.tool === "building") {
      const info = KINDS[h.kind]!;
      const x = Math.max(3, Math.min(COLS - info.w - 4, h.x - Math.floor(info.w / 2)));
      const y = Math.max(3, Math.min(ROWS - info.h - 4, h.y - Math.floor(info.h / 2)));
      this.hoverBox.position.set(wx(x + info.w / 2), gy, wz(y + info.h / 2));
      this.hoverBox.scale.set(info.w * CELL_M, 4, info.h * CELL_M);
      this.hoverBox.visible = true;
    } else if (h.tool === "hedge") {
      this.hoverBox.position.set(wx(h.x + 0.5), gy, wz(h.y + 0.5));
      this.hoverBox.scale.set(8.5, 1.3, 1);
      this.hoverBox.visible = true;
    }
  }

  draw(sim: Sim, hover: Hover | null): void {
    this.frameNo++;
    const now = performance.now();
    const rawDt = (now - this.lastClock) / 1000;
    const dt = Math.min(0.1, rawDt);
    this.lastClock = now;
    // Adaptive resolution: on a struggling GPU, drop a high-DPI canvas to 1x once.
    if (this.maxPixelRatio > 1 && rawDt > 0.028 && rawDt < 0.5) {
      if (++this.slowFrames > 90) {
        this.maxPixelRatio = 1;
        this.renderer.setPixelRatio(1);
        const c = this.canvas;
        this.renderer.setSize(c.clientWidth, c.clientHeight, false);
      }
    } else if (this.slowFrames > 0) this.slowFrames--;
    const w = sim.world;
    if (w !== this.world || w.structVersion !== this.structVersion) {
      this.world = w;
      this.structVersion = w.structVersion;
      this.rebuildHeights(w);
      this.rebuildBuildings(w);
      this.rebuildInstances(w);
      this.lastTick = -1;
    }
    // Refresh the ground when the sim has moved on (every other frame is plenty) or
    // immediately after the player paints or erases sidewalk.
    if (this.lastTick < 0 || w.groundRev !== this.lastGroundRev || (sim.tickCount !== this.lastTick && (this.frameNo & 1) === 0)) {
      this.lastTick = sim.tickCount;
      this.lastGroundRev = w.groundRev;
      paintGroundColors(sim, this.groundData, { canopyShade: 0.12, wetDarken: 0.2 });
      this.groundTex.needsUpdate = true;
    }
    const rain = sim.rainLevel;
    this.groundMat.roughness = 0.95 - 0.4 * rain;
    const { night } = this.updateLighting(sim.clockHour, rain);
    for (const m of this.wallMats.values()) m.emissiveIntensity = 1.1 * night;
    this.doorMat.emissiveIntensity = 0.25 * night;
    this.lampHeadMat.emissiveIntensity = 2.2 * night;
    this.lampPoolMat.opacity = 0.5 * night;
    this.lampPools.visible = night > 0.02;
    this.updateWalkers(sim, dt);
    this.updateRain(rain, dt);
    this.updateHover(sim, hover);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }
}
