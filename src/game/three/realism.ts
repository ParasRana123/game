import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

/**
 * Shared "realistic look" setup for every three.js view of the fighters
 * (fight canvas, 3D inspector, portrait renderer):
 *  - filmic tone mapping + soft shadows
 *  - image-based lighting from a studio environment so surfaces pick up soft reflections
 *  - physically based materials per surface type: skin with a warm sub-surface sheen and
 *    pore normal map, cloth with fabric sheen and weave normal map, anisotropic hair,
 *    glossy eyes and clear-coated lenses
 */

export function configureRealisticRenderer(renderer: THREE.WebGLRenderer, exposure = 1.0): void {
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = exposure;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
}

/** Soft, higher resolution shadows for a key light. */
export function softenShadow(light: THREE.DirectionalLight, mapSize = 2048, radius = 4): void {
  light.castShadow = true;
  light.shadow.mapSize.set(mapSize, mapSize);
  light.shadow.radius = radius;
  light.shadow.blurSamples = 16;
  light.shadow.bias = -0.0004;
  light.shadow.normalBias = 0.02;
}

const envCache = new WeakMap<THREE.WebGLRenderer, THREE.Texture>();

/** Studio image-based lighting; lighting only, the scene background is left untouched. */
export function applyStudioEnvironment(renderer: THREE.WebGLRenderer, scene: THREE.Scene, intensity = 0.55): void {
  let env = envCache.get(renderer);
  if (!env) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    env = pmrem.fromScene(room, 0.04).texture;
    room.dispose();
    pmrem.dispose();
    envCache.set(renderer, env);
  }
  scene.environment = env;
  scene.environmentIntensity = intensity;
}

export function disposeStudioEnvironment(renderer: THREE.WebGLRenderer): void {
  const env = envCache.get(renderer);
  if (env) {
    env.dispose();
    envCache.delete(renderer);
  }
}

// ---------------------------------------------------------------------------
// Procedural normal maps (generated once, shared by every material)
// ---------------------------------------------------------------------------

function heightToNormalTexture(size: number, height: (x: number, y: number) => number, strength: number): THREE.DataTexture {
  const h = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) h[y * size + x] = height(x, y);
  const data = new Uint8Array(size * size * 4);
  const at = (x: number, y: number) => h[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      const len = Math.hypot(dx, dy, 1);
      const i = (y * size + x) * 4;
      data[i] = Math.round((-dx / len * 0.5 + 0.5) * 255);
      data[i + 1] = Math.round((-dy / len * 0.5 + 0.5) * 255);
      data[i + 2] = Math.round((1 / len * 0.5 + 0.5) * 255);
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

function seededRandom(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Tileable value noise built from a small random lattice. */
function tileNoise(size: number, cells: number, seed: number) {
  const rnd = seededRandom(seed);
  const lattice = Array.from({ length: cells * cells }, () => rnd());
  const L = (i: number, j: number) => lattice[((j % cells) + cells) % cells * cells + (((i % cells) + cells) % cells)];
  return (x: number, y: number) => {
    const fx = (x / size) * cells;
    const fy = (y / size) * cells;
    const i = Math.floor(fx);
    const j = Math.floor(fy);
    const tx = fx - i;
    const ty = fy - j;
    const sx = tx * tx * (3 - 2 * tx);
    const sy = ty * ty * (3 - 2 * ty);
    const a = L(i, j) + (L(i + 1, j) - L(i, j)) * sx;
    const b = L(i, j + 1) + (L(i + 1, j + 1) - L(i, j + 1)) * sx;
    return a + (b - a) * sy;
  };
}

let skinNormal: THREE.DataTexture | null = null;
let clothNormal: THREE.DataTexture | null = null;

function getSkinNormal(): THREE.DataTexture {
  if (!skinNormal) {
    const size = 256;
    const n1 = tileNoise(size, 64, 11);
    const n2 = tileNoise(size, 24, 29);
    const n3 = tileNoise(size, 8, 47);
    // Pores (sharp pits) + fine creases + broad undulation
    skinNormal = heightToNormalTexture(size, (x, y) => {
      const pores = Math.pow(n1(x, y), 6) * -1.0;
      return pores * 0.9 + n2(x, y) * 0.35 + n3(x, y) * 0.25;
    }, 2.2);
  }
  return skinNormal;
}

function getClothNormal(): THREE.DataTexture {
  if (!clothNormal) {
    const size = 256;
    const slub = tileNoise(size, 32, 71);
    const threads = 32;
    // Plain weave: alternating over/under warp and weft threads with slubby variation
    clothNormal = heightToNormalTexture(size, (x, y) => {
      const u = (x / size) * threads * Math.PI * 2;
      const v = (y / size) * threads * Math.PI * 2;
      const over = Math.sign(Math.sin(u * 0.5) * Math.sin(v * 0.5));
      const warp = Math.abs(Math.sin(u)) * (over > 0 ? 1 : 0.55);
      const weft = Math.abs(Math.sin(v)) * (over > 0 ? 0.55 : 1);
      return Math.max(warp, weft) * 0.8 + slub(x, y) * 0.4;
    }, 1.6);
  }
  return clothNormal;
}

// ---------------------------------------------------------------------------
// Material upgrade
// ---------------------------------------------------------------------------

type SurfaceKind = 'skin' | 'cloth' | 'hair' | 'eye' | 'lens' | 'metal' | 'leather' | 'other';

function classify(name: string): SurfaceKind {
  const n = name.toLowerCase();
  if (n.includes('skin')) return 'skin';
  if (n === 'eye' || n.includes('iris')) return 'eye';
  if (n.includes('hair') || n.includes('brow') || n.includes('beard')) return 'hair';
  if (n.includes('lens') || n.includes('glass_lens')) return 'lens';
  if (n.includes('footwear') || n.includes('shoe') || n.includes('leather')) return 'leather';
  if (n.includes('metal') || n.includes('button') || n.includes('pin') || n === 'dark_glass') return 'metal';
  if (
    n.includes('garment') || n.includes('kurta') || n.includes('jacket') || n.includes('cloth') ||
    n.includes('muffler') || n.includes('saree') || n.includes('fabric') || n.includes('seam')
  ) return 'cloth';
  return 'other';
}

const UPGRADED = '__realismUpgraded';

function toPhysical(src: THREE.MeshStandardMaterial): THREE.MeshPhysicalMaterial {
  const dst = new THREE.MeshPhysicalMaterial();
  THREE.MeshStandardMaterial.prototype.copy.call(dst, src);
  dst.name = src.name;
  return dst;
}

function upgradeMaterial(mat: THREE.Material): THREE.Material {
  if ((mat.userData as Record<string, unknown>)[UPGRADED]) return mat;
  if (!(mat instanceof THREE.MeshStandardMaterial)) return mat;

  const kind = classify(mat.name || '');
  let out: THREE.MeshStandardMaterial = mat;

  switch (kind) {
    case 'skin': {
      const m = toPhysical(mat);
      m.roughness = 0.5;
      m.metalness = 0.0;
      m.specularIntensity = 0.45;
      // Warm back-scatter at grazing angles: a cheap stand-in for sub-surface scattering
      m.sheen = 0.35;
      m.sheenRoughness = 0.55;
      m.sheenColor = new THREE.Color(0.55, 0.2, 0.14);
      m.clearcoat = 0.08;
      m.clearcoatRoughness = 0.45;
      m.normalMap = getSkinNormal();
      m.normalMap.repeat.set(10, 10);
      m.normalScale = new THREE.Vector2(0.22, 0.22);
      m.envMapIntensity = 0.55;
      out = m;
      break;
    }
    case 'cloth': {
      const m = toPhysical(mat);
      m.roughness = Math.max(0.82, mat.roughness);
      m.metalness = 0.0;
      m.specularIntensity = 0.25;
      // Soft fabric fuzz at grazing angles; kept dim so white cotton does not blow out
      m.sheen = 0.6;
      m.sheenRoughness = 0.8;
      m.sheenColor = mat.color.clone().multiplyScalar(0.22);
      m.normalMap = getClothNormal();
      m.normalMap.repeat.set(14, 14);
      m.normalScale = new THREE.Vector2(0.35, 0.35);
      m.envMapIntensity = 0.4;
      out = m;
      break;
    }
    case 'hair': {
      const m = toPhysical(mat);
      m.roughness = 0.55;
      m.metalness = 0.0;
      m.specularIntensity = 0.6;
      m.sheen = 0.3;
      m.sheenRoughness = 0.4;
      m.sheenColor = new THREE.Color(0.35, 0.35, 0.38);
      m.anisotropy = 0.6;
      m.envMapIntensity = 0.6;
      out = m;
      break;
    }
    case 'eye': {
      const m = toPhysical(mat);
      m.roughness = 0.25;
      m.clearcoat = 1.0;
      m.clearcoatRoughness = 0.04;
      m.envMapIntensity = 1.0;
      out = m;
      break;
    }
    case 'lens': {
      const m = toPhysical(mat);
      m.roughness = 0.04;
      m.clearcoat = 1.0;
      m.clearcoatRoughness = 0.02;
      m.envMapIntensity = 1.4;
      out = m;
      break;
    }
    case 'leather': {
      const m = toPhysical(mat);
      m.roughness = 0.42;
      m.clearcoat = 0.35;
      m.clearcoatRoughness = 0.3;
      m.envMapIntensity = 0.8;
      out = m;
      break;
    }
    case 'metal':
      mat.envMapIntensity = 1.1;
      break;
    default:
      mat.envMapIntensity = 0.6;
  }

  out.userData[UPGRADED] = true;
  out.needsUpdate = true;
  if (out !== mat) mat.dispose();
  return out;
}

/** Replace every mesh material under root with its physically based, realistic version. */
export function upgradeMaterialsForRealism(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.material) return;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.material = Array.isArray(mesh.material)
      ? mesh.material.map(upgradeMaterial)
      : upgradeMaterial(mesh.material);
  });
}

/**
 * Cinematic lighting rig used for fighters: warm key with soft shadows, cool sky fill,
 * a warm bounce from the floor and a bright rim to separate the silhouette.
 */
export function addCinematicLights(
  scene: THREE.Scene,
  opts: { scale?: number; rimColor?: THREE.ColorRepresentation; shadowBox?: [number, number, number, number] } = {}
): THREE.DirectionalLight {
  const s = opts.scale ?? 1;
  scene.add(new THREE.HemisphereLight(0xdbe8ff, 0x6b4a32, 0.35));

  const key = new THREE.DirectionalLight(0xffe2c2, 2.0);
  key.position.set(3.5 * s, 6.5 * s, 5.0 * s);
  softenShadow(key);
  if (opts.shadowBox) {
    const [l, r, t, b] = opts.shadowBox;
    key.shadow.camera.left = l;
    key.shadow.camera.right = r;
    key.shadow.camera.top = t;
    key.shadow.camera.bottom = b;
    key.shadow.camera.near = 0.5;
    key.shadow.camera.far = 30 * s;
  }
  scene.add(key);

  const fill = new THREE.DirectionalLight(0xcfe0ff, 0.4);
  fill.position.set(-4.0 * s, 2.5 * s, 4.0 * s);
  scene.add(fill);

  const bounce = new THREE.DirectionalLight(0xffb27a, 0.35);
  bounce.position.set(0, -3.0 * s, 2.0 * s);
  scene.add(bounce);

  const rim = new THREE.DirectionalLight(opts.rimColor ?? 0xfff1dc, 1.3);
  rim.position.set(-3.0 * s, 4.0 * s, -5.0 * s);
  scene.add(rim);

  return key;
}
