import * as THREE from 'three';
import { ARENAS } from '@shared/arenas';
import { ArenaId } from '@shared/types';
import {
  canvasTexture,
  drawChakra,
  rng,
  signTexture,
  speckle,
  tricolourTexture,
  verticalGradient,
} from './stageTextures';

/**
 * Full 3D sets for every arena. Fighters stand on the z = 0 plane between x = -6.3 and +6.3 m;
 * everything here is placed behind (z < -1.5) or to the sides of that lane so it never blocks play.
 */

type Updater = (timeSec: number, specialActive: boolean) => void;

interface BuildCtx {
  root: THREE.Group;
  updaters: Updater[];
  disposables: Array<{ dispose(): void }>;
  scene: THREE.Scene;
}

const tmpM = new THREE.Matrix4();
const tmpQ = new THREE.Quaternion();
const tmpS = new THREE.Vector3();
const tmpP = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

function track<T extends { dispose(): void }>(ctx: BuildCtx, obj: T): T {
  ctx.disposables.push(obj);
  return obj;
}

function std(ctx: BuildCtx, params: THREE.MeshStandardMaterialParameters): THREE.MeshStandardMaterial {
  return track(ctx, new THREE.MeshStandardMaterial(params));
}

function mesh(ctx: BuildCtx, geo: THREE.BufferGeometry, mat: THREE.Material): THREE.Mesh {
  track(ctx, geo);
  const m = new THREE.Mesh(geo, mat);
  // Perf: soft-shadow sampling on every background pixel is the dominant cost, so stage props
  // neither cast nor receive; only the floors receive the fighters' shadows (see floorMesh)
  m.castShadow = false;
  m.receiveShadow = false;
  ctx.root.add(m);
  return m;
}

function instanced(
  ctx: BuildCtx,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  transforms: Array<{ p: readonly number[]; s?: readonly number[]; ry?: number; color?: THREE.ColorRepresentation }>,
  castShadow = false
): THREE.InstancedMesh {
  track(ctx, geo);
  const im = new THREE.InstancedMesh(geo, mat, transforms.length);
  transforms.forEach((t, i) => {
    tmpQ.setFromAxisAngle(UP, t.ry ?? 0);
    const sc = t.s ?? [1, 1, 1];
    tmpS.set(sc[0], sc[1], sc[2]);
    tmpP.set(t.p[0], t.p[1], t.p[2]);
    im.setMatrixAt(i, tmpM.compose(tmpP, tmpQ, tmpS));
    if (t.color !== undefined) im.setColorAt(i, new THREE.Color(t.color));
  });
  im.instanceMatrix.needsUpdate = true;
  if (im.instanceColor) im.instanceColor.needsUpdate = true;
  im.castShadow = castShadow;
  im.receiveShadow = false;
  ctx.root.add(im);
  return im;
}

/** A floor plane that receives the fighters' soft shadows. */
function floorMesh(ctx: BuildCtx, geo: THREE.BufferGeometry, mat: THREE.Material): THREE.Mesh {
  const m = mesh(ctx, geo, mat);
  m.receiveShadow = true;
  return m;
}

/** Points along an arc centred at (cx, cz) that wraps behind the fighting lane (angle 0 = straight back). */
function arcPoints(cx: number, cz: number, radius: number, fromDeg: number, toDeg: number, count: number) {
  const out: Array<{ x: number; z: number; ry: number }> = [];
  for (let i = 0; i < count; i++) {
    const t = count === 1 ? 0.5 : i / (count - 1);
    const a = THREE.MathUtils.degToRad(fromDeg + (toDeg - fromDeg) * t);
    out.push({ x: cx + Math.sin(a) * radius, z: cz - Math.cos(a) * radius, ry: -a });
  }
  return out;
}

/** Seated / standing people as instanced torso + head, gently bobbing (more when a super fires). */
function crowd(
  ctx: BuildCtx,
  spots: Array<{ x: number; y: number; z: number; ry?: number }>,
  palette: string[],
  seed: number,
  standing = false
): void {
  const r = rng(seed);
  const torsoH = standing ? 0.95 : 0.62;
  const torso = new THREE.CylinderGeometry(0.17, 0.21, torsoH, 10);
  torso.translate(0, torsoH / 2, 0);
  const head = new THREE.SphereGeometry(0.13, 12, 10);
  const torsoMat = std(ctx, { roughness: 0.85 });
  const headMat = std(ctx, { roughness: 0.6 });
  const skins = ['#8d5a3b', '#a8714f', '#c48a62', '#6f4430'];
  const hairs = ['#1b1b1b', '#e8e8e8', '#2b2118'];
  const base = spots.map((s) => ({ ...s, phase: r() * Math.PI * 2, scale: 0.92 + r() * 0.16 }));
  const torsos = instanced(ctx, torso, torsoMat, base.map((s) => ({
    p: [s.x, s.y, s.z] as [number, number, number], ry: s.ry, s: [s.scale, s.scale, s.scale] as [number, number, number],
    color: palette[Math.floor(r() * palette.length)],
  })));
  const heads = instanced(ctx, head, headMat, base.map((s) => ({
    p: [s.x, s.y + torsoH * s.scale + 0.1, s.z] as [number, number, number],
    color: r() < 0.3 ? hairs[Math.floor(r() * hairs.length)] : skins[Math.floor(r() * skins.length)],
  })));
  ctx.updaters.push((t, special) => {
    const amp = special ? 0.09 : 0.018;
    const speed = special ? 9 : 2.2;
    base.forEach((s, i) => {
      const bob = Math.max(0, Math.sin(t * speed + s.phase)) * amp;
      tmpQ.setFromAxisAngle(UP, s.ry ?? 0);
      tmpS.setScalar(s.scale);
      torsos.setMatrixAt(i, tmpM.compose(tmpP.set(s.x, s.y + bob, s.z), tmpQ, tmpS));
      heads.setMatrixAt(i, tmpM.compose(tmpP.set(s.x, s.y + bob + torsoH * s.scale + 0.1, s.z), tmpQ, tmpS.setScalar(1)));
    });
    torsos.instanceMatrix.needsUpdate = true;
    heads.instanceMatrix.needsUpdate = true;
  });
}

/** Cloth flag on a pole, waved by displacing the plane's vertices. */
function flag(ctx: BuildCtx, tex: THREE.Texture, x: number, z: number, poleH: number, w = 1.8, h = 1.2, phase = 0): void {
  mesh(ctx, new THREE.CylinderGeometry(0.04, 0.05, poleH, 8).translate(0, poleH / 2, 0), std(ctx, { color: 0xc9c9c9, metalness: 0.8, roughness: 0.3 })).position.set(x, 0, z);
  const geo = new THREE.PlaneGeometry(w, h, 16, 6).translate(w / 2, 0, 0);
  const rest = (geo.attributes.position.array as Float32Array).slice();
  const m = mesh(ctx, geo, std(ctx, { map: track(ctx, tex), side: THREE.DoubleSide, roughness: 0.9 }));
  m.position.set(x + 0.04, poleH - h / 2 - 0.05, z);
  ctx.updaters.push((t) => {
    const pos = geo.attributes.position.array as Float32Array;
    for (let i = 0; i < pos.length; i += 3) {
      const u = rest[i] / w;
      pos[i + 2] = Math.sin(t * 3.2 + rest[i] * 2.6 + phase) * 0.12 * u;
      pos[i + 1] = rest[i + 1] - u * u * 0.08;
    }
    geo.attributes.position.needsUpdate = true;
    geo.computeVertexNormals();
  });
}

// ---------------------------------------------------------------------------
// Sansad Bhavan rotunda
// ---------------------------------------------------------------------------

function buildParliament(ctx: BuildCtx): void {
  const sandstone = canvasTexture(256, 512, (c, w, h) => {
    c.fillStyle = '#b8653f';
    c.fillRect(0, 0, w, h);
    for (let i = 0; i < 8; i++) {
      // Vertical fluting
      const x = (i / 8) * w;
      const g = c.createLinearGradient(x, 0, x + w / 8, 0);
      g.addColorStop(0, 'rgba(60,20,10,0.35)');
      g.addColorStop(0.5, 'rgba(255,210,170,0.18)');
      g.addColorStop(1, 'rgba(60,20,10,0.35)');
      c.fillStyle = g;
      c.fillRect(x, 0, w / 8, h);
    }
    speckle(c, w, h, 26, 3);
  });
  const stoneMat = std(ctx, { map: track(ctx, sandstone), roughness: 0.82 });
  const trimMat = std(ctx, { color: 0xd9a06a, roughness: 0.7 });

  // Green Lok Sabha carpet with a gold border band
  const carpet = canvasTexture(512, 512, (c, w, h) => {
    c.fillStyle = '#1d5a37';
    c.fillRect(0, 0, w, h);
    c.strokeStyle = 'rgba(255,255,255,0.05)';
    for (let i = 0; i < w; i += 32) {
      c.beginPath(); c.moveTo(i, 0); c.lineTo(i, h); c.stroke();
    }
    speckle(c, w, h, 22, 5);
  }, { repeat: [8, 6] });
  const floor = floorMesh(ctx, new THREE.PlaneGeometry(60, 36), std(ctx, { map: track(ctx, carpet), roughness: 0.95 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.z = -6;
  for (const z of [1.6, -1.9]) {
    const band = floorMesh(ctx, new THREE.PlaneGeometry(60, 0.14), std(ctx, { color: 0xd4a017, metalness: 0.6, roughness: 0.4 }));
    band.rotation.x = -Math.PI / 2;
    band.position.set(0, 0.005, z);
  }

  // Colonnade: 30 fluted columns on a wide arc wrapping behind the lane
  const arcC = { x: 0, z: 4, r: 15 };
  const cols = arcPoints(arcC.x, arcC.z, arcC.r, -78, 78, 30);
  instanced(ctx, new THREE.CylinderGeometry(0.42, 0.48, 7.2, 20).translate(0, 4.15, 0), stoneMat, cols.map((p) => ({ p: [p.x, 0, p.z] })), true);
  instanced(ctx, new THREE.BoxGeometry(1.2, 0.55, 1.2).translate(0, 0.275, 0), trimMat, cols.map((p) => ({ p: [p.x, 0, p.z], ry: p.ry })));
  instanced(ctx, new THREE.BoxGeometry(1.15, 0.45, 1.15).translate(0, 7.95, 0), trimMat, cols.map((p) => ({ p: [p.x, 0, p.z], ry: p.ry })));

  // Curved red-sandstone wall with jali lattice behind the colonnade, entablature and dark dome
  const jali = canvasTexture(256, 256, (c, w, h) => {
    c.fillStyle = '#4a1c12';
    c.fillRect(0, 0, w, h);
    c.strokeStyle = '#7d3520';
    c.lineWidth = 6;
    for (let i = -h; i < w; i += 32) {
      c.beginPath(); c.moveTo(i, 0); c.lineTo(i + h, h); c.stroke();
      c.beginPath(); c.moveTo(i + h, 0); c.lineTo(i, h); c.stroke();
    }
    speckle(c, w, h, 20, 9);
  }, { repeat: [24, 3] });
  const wallGeo = new THREE.CylinderGeometry(arcC.r + 2.2, arcC.r + 2.2, 9, 64, 1, true, Math.PI - 1.55, 3.1);
  const wall = mesh(ctx, wallGeo, std(ctx, { map: track(ctx, jali), side: THREE.BackSide, roughness: 0.9 }));
  wall.position.set(arcC.x, 4.5, arcC.z);
  const ent = mesh(ctx, new THREE.CylinderGeometry(arcC.r + 0.6, arcC.r + 0.6, 1.0, 64, 1, true, Math.PI - 1.5, 3.0), std(ctx, { map: sandstone, side: THREE.DoubleSide, roughness: 0.8 }));
  ent.position.set(arcC.x, 8.65, arcC.z);
  const dome = mesh(ctx, new THREE.SphereGeometry(arcC.r + 2.4, 48, 16, 0, Math.PI * 2, 0, Math.PI / 2), std(ctx, { color: 0x3a1a12, side: THREE.BackSide, roughness: 1 }));
  dome.position.set(arcC.x, 9, arcC.z);

  // Three curved tiers of green benches with wooden desks, filled with members
  const benchSpots: Array<{ x: number; y: number; z: number; ry: number }> = [];
  const benchMat = std(ctx, { color: 0x2f7a4a, roughness: 0.6 });
  const deskMat = std(ctx, { color: 0x6b3b1f, roughness: 0.55 });
  for (let row = 0; row < 3; row++) {
    const radius = 6.8 + row * 1.25;
    const y = row * 0.38;
    // Own, tighter arc centre: front row sits ~5.8 m behind the fighters, tiers stay wide
    const pts = arcPoints(0, 1, radius, -56, 56, 13 + row * 3).filter((p) => p.z < -2.9);
    instanced(ctx, new THREE.BoxGeometry(1.35, 0.45, 0.55).translate(0, 0.225, 0), benchMat, pts.map((p) => ({ p: [p.x, y, p.z], ry: p.ry })));
    instanced(ctx, new THREE.BoxGeometry(1.35, 0.55, 0.1).translate(0, 0.275, 0.42), deskMat, pts.map((p) => ({ p: [p.x + Math.sin(-p.ry) * 0, y, p.z], ry: p.ry })));
    // Riser under the tier
    instanced(ctx, new THREE.BoxGeometry(1.4, y + 0.001, 1.25).translate(0, (y + 0.001) / 2, 0), deskMat, pts.map((p) => ({ p: [p.x, 0, p.z], ry: p.ry })));
    pts.forEach((p, i) => { if ((i + row) % 3 !== 0) benchSpots.push({ x: p.x, y: y + 0.45, z: p.z - 0.05, ry: p.ry }); });
  }
  crowd(ctx, benchSpots, ['#f4f1ea', '#f4f1ea', '#e8dcc0', '#ff9933', '#d9d2c3', '#3f6e9b'], 17);

  // Speaker's dais and the Ashoka chakra emblem
  const dais = mesh(ctx, new THREE.BoxGeometry(4.2, 0.9, 1.6), deskMat);
  dais.position.set(0, 0.45, -12.2);
  const chair = mesh(ctx, new THREE.BoxGeometry(1.0, 2.6, 0.3), std(ctx, { color: 0x1f4f33, roughness: 0.5 }));
  chair.position.set(0, 2.2, -12.8);
  const emblem = canvasTexture(512, 512, (c, w, h) => {
    c.clearRect(0, 0, w, h);
    c.fillStyle = '#e0a63a';
    c.beginPath(); c.arc(w / 2, h / 2, w * 0.48, 0, Math.PI * 2); c.fill();
    drawChakra(c, w / 2, h / 2, w * 0.4, '#5a2a0c', 10);
  });
  const em = mesh(ctx, new THREE.CircleGeometry(1.1, 48), std(ctx, { map: track(ctx, emblem), transparent: true, metalness: 0.6, roughness: 0.35, emissive: 0x3a1c00 }));
  em.position.set(0, 5.4, -12.95);

  // Tricolours either side and warm lamps
  const tri = tricolourTexture();
  flag(ctx, tri, -12.5, -8.5, 6.2, 2.0, 1.33, 0);
  flag(ctx, tri.clone(), 10.5, -8.5, 6.2, 2.0, 1.33, 1.7);
}

// ---------------------------------------------------------------------------
// Jantar Mantar protest square
// ---------------------------------------------------------------------------

function buildJantarMantar(ctx: BuildCtx): void {
  const plaster = std(ctx, { color: 0xc05a45, roughness: 0.9 });
  const trim = std(ctx, { color: 0xf1e6d2, roughness: 0.8 });

  const paving = canvasTexture(512, 512, (c, w, h) => {
    const r = rng(4);
    const n = 8;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const v = 170 + r() * 40;
      c.fillStyle = `rgb(${v},${v * 0.82},${v * 0.62})`;
      c.fillRect((x * w) / n, (y * h) / n, w / n, h / n);
    }
    c.strokeStyle = 'rgba(90,60,40,0.45)';
    c.lineWidth = 2;
    for (let i = 0; i <= n; i++) {
      c.beginPath(); c.moveTo((i * w) / n, 0); c.lineTo((i * w) / n, h); c.stroke();
      c.beginPath(); c.moveTo(0, (i * h) / n); c.lineTo(w, (i * h) / n); c.stroke();
    }
    speckle(c, w, h, 24, 8);
  }, { repeat: [10, 6] });
  const floor = floorMesh(ctx, new THREE.PlaneGeometry(70, 40), std(ctx, { map: track(ctx, paving), roughness: 0.9 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.z = -8;

  // Samrat Yantra: the giant triangular sundial gnomon, its stepped slope facing the arena
  const tri = new THREE.Shape();
  tri.moveTo(0, 0); tri.lineTo(11, 0); tri.lineTo(0, 9); tri.lineTo(0, 0);
  const gnomon = mesh(ctx, new THREE.ExtrudeGeometry(tri, { depth: 1.6, bevelEnabled: false }), plaster);
  gnomon.rotation.y = -Math.PI / 2; // shape x -> world +z, extrusion -> world -x
  gnomon.position.set(-2.9, 0, -21);
  const steps = 24;
  instanced(ctx, new THREE.BoxGeometry(1.62, 0.07, 0.14), trim, Array.from({ length: steps }, (_, i) => {
    const t = (i + 0.5) / steps;
    return { p: [-3.7, 9 * (1 - t) + 0.03, -21 + 11 * t] };
  }));
  // Semicircular quadrant arches flanking the gnomon
  for (const side of [-1, 1]) {
    const arch = mesh(ctx, new THREE.TorusGeometry(4.2, 0.45, 10, 40, Math.PI), plaster);
    arch.rotation.y = Math.PI / 2;
    arch.position.set(-3.7 + side * 2.4, 0, -15.5);
  }

  // Ram Yantra: circular colonnaded drum
  const ramPts = Array.from({ length: 12 }, (_, i) => {
    const a = (i / 12) * Math.PI * 2;
    return { x: 9 + Math.cos(a) * 4, z: -12 + Math.sin(a) * 4, ry: -a };
  });
  instanced(ctx, new THREE.BoxGeometry(1.3, 4.2, 0.7).translate(0, 2.1, 0), plaster, ramPts.map((p) => ({ p: [p.x, 0, p.z], ry: p.ry + Math.PI / 2 })), true);
  instanced(ctx, new THREE.BoxGeometry(1.4, 0.2, 0.8).translate(0, 4.3, 0), trim, ramPts.map((p) => ({ p: [p.x, 0, p.z], ry: p.ry + Math.PI / 2 })));
  mesh(ctx, new THREE.CylinderGeometry(0.5, 0.6, 4.5, 16).translate(0, 2.25, 0), plaster).position.set(9, 0, -12);

  // Trees and a distant skyline silhouette
  const foliage = std(ctx, { color: 0x2f5a2a, roughness: 1 });
  const trunk = std(ctx, { color: 0x4a3222, roughness: 1 });
  for (const [x, z, s] of [[-14, -16, 1.4], [-9, -20, 1.1], [15, -17, 1.3], [3, -22, 1.2], [19, -10, 1.0], [-18, -9, 1.2]] as const) {
    mesh(ctx, new THREE.CylinderGeometry(0.2 * s, 0.3 * s, 3 * s, 8).translate(0, 1.5 * s, 0), trunk).position.set(x, 0, z);
    mesh(ctx, new THREE.SphereGeometry(2.0 * s, 14, 10), foliage).position.set(x, 3.8 * s, z);
  }
  const skyline = canvasTexture(1024, 256, (c, w, h) => {
    c.clearRect(0, 0, w, h);
    const r = rng(12);
    c.fillStyle = '#2a1420';
    for (let x = 0; x < w; x += 18 + r() * 30) {
      const bh = 40 + r() * 140;
      c.fillRect(x, h - bh, 16 + r() * 40, bh);
    }
  });
  const sky = mesh(ctx, new THREE.PlaneGeometry(90, 22), new THREE.MeshBasicMaterial({ map: track(ctx, skyline), transparent: true, fog: true }));
  sky.position.set(0, 8, -30);

  // Protest camp: tents, barricades, placards and a crowd of activists
  const tentCols = [0xf59e0b, 0x2563eb, 0xdc2626, 0x16a34a];
  tentCols.forEach((col, i) => {
    const t = mesh(ctx, new THREE.ConeGeometry(1.6, 2.0, 4), std(ctx, { color: col, roughness: 0.85 }));
    t.position.set(-13 + i * 2.4 + (i > 1 ? 18 : 0), 1.0, -5.5 - (i % 2) * 1.5);
    t.rotation.y = Math.PI / 4;
  });
  const fence = std(ctx, { color: 0x9ca3af, metalness: 0.7, roughness: 0.4 });
  for (const x0 of [-12, 4.5]) {
    for (let i = 0; i < 4; i++) {
      const f = mesh(ctx, new THREE.BoxGeometry(1.9, 0.08, 0.05), fence);
      f.position.set(x0 + i * 2, 1.0, -3.2);
      const f2 = mesh(ctx, new THREE.BoxGeometry(1.9, 0.08, 0.05), fence);
      f2.position.set(x0 + i * 2, 0.5, -3.2);
      mesh(ctx, new THREE.BoxGeometry(0.06, 1.1, 0.06).translate(0, 0.55, 0), fence).position.set(x0 + i * 2 - 0.95, 0, -3.2);
    }
  }
  const slogans: Array<[string, string, string]> = [
    ['VIKAS KAHAN?', '#fff7e6', '#b91c1c'], ['DHARNA ON!', '#fde047', '#1e3a8a'], ['SANSAD CHALO', '#ffffff', '#065f46'],
    ['NO MORE JUMLA', '#fecaca', '#111827'], ['BIJLI PAANI DO', '#e0f2fe', '#9a3412'], ['INQUILAB!', '#fef3c7', '#7c2d12'],
  ];
  const r = rng(31);
  const protesters: Array<{ x: number; y: number; z: number; ry: number }> = [];
  for (let i = 0; i < 26; i++) {
    const x = (i < 13 ? -12 : 4.5) + (i % 13) * 0.62 + r() * 0.2;
    protesters.push({ x, y: 0, z: -4.0 - r() * 1.6, ry: (r() - 0.5) * 0.5 });
  }
  crowd(ctx, protesters, ['#f8fafc', '#fb923c', '#60a5fa', '#facc15', '#f472b6', '#a3e635'], 23, true);
  slogans.forEach(([text, bg, fg], i) => {
    const p = protesters[(i * 4 + 1) % protesters.length];
    const stick = mesh(ctx, new THREE.CylinderGeometry(0.02, 0.02, 1.6, 6).translate(0, 0.8, 0), trunk);
    stick.position.set(p.x + 0.25, 1.1, p.z);
    const board = mesh(ctx, new THREE.PlaneGeometry(1.3, 0.5), std(ctx, { map: track(ctx, signTexture(text, bg, fg)), side: THREE.DoubleSide, roughness: 0.9 }));
    board.position.set(p.x + 0.25, 2.75, p.z + 0.02);
    const phase = i * 1.3;
    ctx.updaters.push((t, special) => {
      board.position.y = 2.75 + Math.sin(t * (special ? 8 : 2.4) + phase) * (special ? 0.15 : 0.05);
      board.rotation.z = Math.sin(t * 1.7 + phase) * 0.06;
    });
  });
}

// ---------------------------------------------------------------------------
// Chandni Chowk bazaar street
// ---------------------------------------------------------------------------

function facadeTexture(seed: number, base: string, sign: string, signBg: string): THREE.CanvasTexture {
  return canvasTexture(256, 512, (c, w, h) => {
    const r = rng(seed);
    c.fillStyle = base;
    c.fillRect(0, 0, w, h);
    speckle(c, w, h, 30, seed);
    // Grime streaks
    for (let i = 0; i < 10; i++) {
      c.fillStyle = `rgba(30,20,10,${0.05 + r() * 0.08})`;
      c.fillRect(r() * w, 0, 3 + r() * 8, h * (0.4 + r() * 0.6));
    }
    // Windows with shutters and balconies on two floors
    for (const fy of [0.12, 0.38]) {
      for (const fx of [0.12, 0.56]) {
        const lit = r() > 0.45;
        c.fillStyle = lit ? '#ffcf7a' : '#2b2b3a';
        c.fillRect(fx * w, fy * h, w * 0.32, h * 0.15);
        c.strokeStyle = '#3b2a1a';
        c.lineWidth = 5;
        c.strokeRect(fx * w, fy * h, w * 0.32, h * 0.15);
        c.fillStyle = '#4a3a2a';
        for (let b = 0; b < 7; b++) c.fillRect(fx * w + (b * w * 0.32) / 7, fy * h + h * 0.15, 3, h * 0.05);
        c.fillRect(fx * w - 4, fy * h + h * 0.2, w * 0.32 + 8, 5);
      }
    }
    // Shop: signboard + rolling shutter / lit interior
    c.fillStyle = '#d6d3cf';
    c.fillRect(w * 0.06, h * 0.72, w * 0.88, h * 0.28);
    const open = r() > 0.3;
    c.fillStyle = open ? '#f6b65b' : '#8b8f96';
    c.fillRect(w * 0.1, h * 0.75, w * 0.8, h * 0.25);
    if (!open) {
      c.strokeStyle = '#6b7078';
      for (let y = h * 0.76; y < h; y += 6) { c.beginPath(); c.moveTo(w * 0.1, y); c.lineTo(w * 0.9, y); c.stroke(); }
    }
    c.fillStyle = signBg;
    c.fillRect(w * 0.04, h * 0.62, w * 0.92, h * 0.09);
    c.fillStyle = sign === '' ? signBg : '#ffffff';
    c.font = `900 ${h * 0.05}px "Chakra Petch", "Arial Black", sans-serif`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(sign, w / 2, h * 0.665);
  });
}

function buildStreet(ctx: BuildCtx): void {
  const asphalt = canvasTexture(512, 512, (c, w, h) => {
    c.fillStyle = '#3a3a40';
    c.fillRect(0, 0, w, h);
    speckle(c, w, h, 40, 6);
    const r = rng(9);
    c.strokeStyle = 'rgba(15,15,18,0.8)';
    c.lineWidth = 2;
    for (let i = 0; i < 6; i++) {
      c.beginPath();
      let x = r() * w; let y = r() * h;
      c.moveTo(x, y);
      for (let k = 0; k < 6; k++) { x += (r() - 0.5) * 60; y += (r() - 0.5) * 60; c.lineTo(x, y); }
      c.stroke();
    }
  }, { repeat: [10, 6] });
  const floor = floorMesh(ctx, new THREE.PlaneGeometry(70, 40), std(ctx, { map: track(ctx, asphalt), roughness: 0.85 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.z = -6;
  // Raised footpath along the shopfronts
  floorMesh(ctx, new THREE.BoxGeometry(70, 0.22, 3), std(ctx, { color: 0x8d8478, roughness: 0.9 })).position.set(0, 0.11, -7.2);

  // Row of old-city shopfronts
  const shops: Array<[string, string, string]> = [
    ['CHAI CORNER', '#c97b4a', '#b91c1c'], ['MITHAI BHANDAR', '#d9b26f', '#9a3412'], ['PAAN HOUSE', '#7aa38a', '#14532d'],
    ['SAREE PALACE', '#c86f8f', '#831843'], ['MOBILE REPAIR', '#6f8fb5', '#1e3a8a'], ['PARATHE WALI', '#d4a75a', '#7c2d12'],
    ['XEROX & STD', '#9c8bb5', '#4c1d95'], ['JAN SEVA KENDRA', '#b8a07a', '#0f766e'],
  ];
  let x = -26;
  shops.concat(shops.slice(0, 3)).forEach(([sign, base, signBg], i) => {
    const w = 4 + (i % 3) * 0.8;
    const hgt = 8 + ((i * 7) % 5);
    const b = mesh(ctx, new THREE.BoxGeometry(w, hgt, 3), std(ctx, { map: track(ctx, facadeTexture(40 + i, base, sign, signBg)), roughness: 0.9 }));
    b.position.set(x + w / 2, hgt / 2, -10.2);
    // Balcony slab + awning
    mesh(ctx, new THREE.BoxGeometry(w * 0.9, 0.12, 0.8), std(ctx, { color: 0x5b4a3a, roughness: 0.8 })).position.set(x + w / 2, hgt * 0.58, -8.3);
    const awn = mesh(ctx, new THREE.BoxGeometry(w * 0.95, 0.06, 1.3), std(ctx, { color: [0xdc2626, 0x2563eb, 0x16a34a, 0xf59e0b][i % 4], roughness: 0.8 }));
    awn.position.set(x + w / 2, 2.9, -8.1);
    awn.rotation.x = 0.25;
    x += w + 0.05;
  });

  // Tangled power lines between leaning poles
  const poleMat = std(ctx, { color: 0x6b6b6b, roughness: 0.7 });
  const polesX = [-15, -5, 5, 15];
  polesX.forEach((px) => mesh(ctx, new THREE.CylinderGeometry(0.1, 0.14, 9, 8).translate(0, 4.5, 0), poleMat).position.set(px, 0, -6.4));
  const wireMat = std(ctx, { color: 0x111111, roughness: 0.6 });
  for (let i = 0; i < polesX.length - 1; i++) {
    for (let k = 0; k < 5; k++) {
      const a = new THREE.Vector3(polesX[i], 8.6 - k * 0.25, -6.4);
      const b = new THREE.Vector3(polesX[i + 1], 8.5 - k * 0.3, -6.4 + (k % 2) * 0.3);
      const mid = a.clone().lerp(b, 0.5).add(new THREE.Vector3(0, -1.0 - k * 0.2, 0.3));
      mesh(ctx, new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(a, mid, b), 20, 0.018, 4), wireMat);
    }
  }

  // Marigold garlands and string lights across the street
  const marigold = std(ctx, { color: 0xff8c00, roughness: 0.8, emissive: 0x401800 });
  const bulbs = std(ctx, { color: 0xfff2b0, emissive: 0xffd27a, emissiveIntensity: 2 });
  const garlandPts: Array<{ p: [number, number, number] }> = [];
  const bulbPts: Array<{ p: [number, number, number] }> = [];
  for (let span = 0; span < 6; span++) {
    const x0 = -18 + span * 6;
    for (let i = 0; i <= 24; i++) {
      const t = i / 24;
      garlandPts.push({ p: [x0 + t * 6, 6.2 - Math.sin(t * Math.PI) * 0.9, -8.0] });
      if (i % 3 === 0) bulbPts.push({ p: [x0 + t * 6, 7.0 - Math.sin(t * Math.PI) * 0.7, -8.6] });
    }
  }
  instanced(ctx, new THREE.SphereGeometry(0.09, 8, 6), marigold, garlandPts);
  instanced(ctx, new THREE.SphereGeometry(0.07, 8, 6), bulbs, bulbPts);

  // Auto-rickshaw parked at the kerb
  const auto = new THREE.Group();
  const green = std(ctx, { color: 0x15803d, roughness: 0.5, metalness: 0.2 });
  const yellow = std(ctx, { color: 0xfacc15, roughness: 0.5, metalness: 0.2 });
  const black = std(ctx, { color: 0x111111, roughness: 0.7 });
  const addPart = (geo: THREE.BufferGeometry, mat: THREE.Material, px: number, py: number, pz: number) => {
    track(ctx, geo);
    const m = new THREE.Mesh(geo, mat);
    m.position.set(px, py, pz);
    auto.add(m);
  };
  addPart(new THREE.BoxGeometry(2.4, 0.8, 1.3), green, 0, 0.75, 0);
  addPart(new THREE.BoxGeometry(2.0, 0.08, 1.35), yellow, -0.1, 1.95, 0);
  addPart(new THREE.BoxGeometry(0.08, 0.85, 1.25), black, 0.95, 1.5, 0);
  addPart(new THREE.BoxGeometry(0.6, 1.0, 1.1), green, 1.2, 1.1, 0);
  for (const [wx, wz] of [[-0.8, 0.62], [-0.8, -0.62], [1.25, 0]] as const) {
    const wg = new THREE.CylinderGeometry(0.32, 0.32, 0.18, 16).rotateX(Math.PI / 2);
    addPart(wg, black, wx, 0.32, wz);
  }
  auto.position.set(-10.5, 0, -4.2);
  auto.rotation.y = 0.35;
  ctx.root.add(auto);

  // Chai stall with a steaming kettle
  const stall = mesh(ctx, new THREE.BoxGeometry(2.2, 1.0, 0.9), std(ctx, { color: 0x7c4a26, roughness: 0.8 }));
  stall.position.set(10.5, 0.5, -4.6);
  mesh(ctx, new THREE.CylinderGeometry(0.22, 0.28, 0.4, 16), std(ctx, { color: 0xb0b4ba, metalness: 0.85, roughness: 0.3 })).position.set(10.2, 1.2, -4.6);
  const sign = mesh(ctx, new THREE.PlaneGeometry(2.0, 0.5), std(ctx, { map: track(ctx, signTexture('GARAM CHAI 10/-', '#fef08a', '#7f1d1d')), roughness: 0.9 }));
  sign.position.set(10.5, 2.2, -4.2);
  const steamMat = new THREE.SpriteMaterial({
    map: track(ctx, canvasTexture(64, 64, (c, w, h) => {
      const g = c.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w / 2);
      g.addColorStop(0, 'rgba(255,255,255,0.55)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = g;
      c.fillRect(0, 0, w, h);
    })),
    transparent: true,
    depthWrite: false,
  });
  track(ctx, steamMat);
  const puffs = Array.from({ length: 6 }, (_, i) => {
    const s = new THREE.Sprite(steamMat);
    s.userData.phase = i / 6;
    ctx.root.add(s);
    return s;
  });
  ctx.updaters.push((t) => {
    puffs.forEach((s) => {
      const k = (t * 0.35 + s.userData.phase) % 1;
      s.position.set(10.2 + Math.sin(k * 6 + s.userData.phase * 9) * 0.15, 1.45 + k * 1.6, -4.6);
      s.scale.setScalar(0.3 + k * 0.7);
      s.material.opacity = 1 - k;
    });
  });

  // Passers-by on the footpath
  const r = rng(77);
  crowd(ctx, Array.from({ length: 22 }, (_, i) => ({ x: -17 + i * 1.6 + r() * 0.5, y: 0.22, z: -6.6 - r() * 1.2, ry: (r() - 0.5) * 1.2 })),
    ['#f8fafc', '#0ea5e9', '#e11d48', '#f59e0b', '#84cc16', '#a855f7', '#334155'], 61, true);
}

// ---------------------------------------------------------------------------
// Maha Rally night stage
// ---------------------------------------------------------------------------

function buildRally(ctx: BuildCtx): void {
  const planks = canvasTexture(512, 512, (c, w, h) => {
    const r = rng(14);
    for (let y = 0; y < h; y += 32) {
      const v = 60 + r() * 25;
      c.fillStyle = `rgb(${v},${v * 0.7},${v * 0.5})`;
      c.fillRect(0, y, w, 32);
      c.fillStyle = 'rgba(0,0,0,0.5)';
      c.fillRect(0, y, w, 2);
      c.fillRect(r() * w, y, 2, 32);
    }
    speckle(c, w, h, 18, 14);
  }, { repeat: [12, 6] });
  const deck = floorMesh(ctx, new THREE.PlaneGeometry(36, 16), std(ctx, { map: track(ctx, planks), roughness: 0.55, metalness: 0.05 }));
  deck.rotation.x = -Math.PI / 2;
  deck.position.z = -4;
  const ground = mesh(ctx, new THREE.PlaneGeometry(120, 60), std(ctx, { color: 0x101418, roughness: 1 }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(0, -0.6, -20);

  // Giant LED wall: animated canvas
  const ledCanvas = document.createElement('canvas');
  ledCanvas.width = 1024;
  ledCanvas.height = 448;
  const led = track(ctx, new THREE.CanvasTexture(ledCanvas));
  led.colorSpace = THREE.SRGBColorSpace;
  const lctx = ledCanvas.getContext('2d')!;
  const screen = mesh(ctx, new THREE.PlaneGeometry(18, 7.9), new THREE.MeshBasicMaterial({ map: led, color: new THREE.Color(0.5, 0.5, 0.5) }));
  screen.position.set(0, 5.2, -11.9);
  mesh(ctx, new THREE.BoxGeometry(18.6, 8.5, 0.4), std(ctx, { color: 0x0b0b0f, roughness: 0.6 })).position.set(0, 5.2, -12.2);
  let lastLed = -1;
  ctx.updaters.push((t, special) => {
    if (t - lastLed < 1 / 20) return;
    lastLed = t;
    const w = ledCanvas.width; const h = ledCanvas.height;
    const g = lctx.createLinearGradient(0, 0, w, h);
    const hue = special ? (t * 220) % 360 : 28 + Math.sin(t * 0.6) * 12;
    g.addColorStop(0, `hsl(${hue},90%,${special ? 55 : 42}%)`);
    g.addColorStop(1, `hsl(${(hue + 40) % 360},85%,22%)`);
    lctx.fillStyle = g;
    lctx.fillRect(0, 0, w, h);
    lctx.save();
    lctx.translate(w / 2, h / 2);
    lctx.rotate(t * (special ? 2.5 : 0.4));
    drawChakra(lctx, 0, 0, h * 0.42, 'rgba(255,255,255,0.18)', 6);
    lctx.restore();
    lctx.fillStyle = '#ffffff';
    lctx.textAlign = 'center';
    lctx.textBaseline = 'middle';
    lctx.font = `900 ${h * 0.2}px "Chakra Petch", "Arial Black", sans-serif`;
    lctx.fillText(special ? 'MASTERSTROKE!' : 'MAHA RALLY', w / 2, h * 0.45);
    lctx.font = `700 ${h * 0.07}px "Chakra Petch", sans-serif`;
    lctx.fillText('JANATA KI AWAAZ · LIVE', w / 2, h * 0.68);
    // LED pixel grid
    lctx.fillStyle = 'rgba(0,0,0,0.28)';
    for (let x = 0; x < w; x += 6) lctx.fillRect(x, 0, 1, h);
    for (let y = 0; y < h; y += 6) lctx.fillRect(0, y, w, 1);
    led.needsUpdate = true;
  });

  // Truss towers and the top truss
  const truss = std(ctx, { color: 0x9aa3ad, metalness: 0.85, roughness: 0.35 });
  for (const tx of [-10.5, 10.5]) {
    for (const [dx, dz] of [[-0.35, -0.35], [0.35, -0.35], [-0.35, 0.35], [0.35, 0.35]]) {
      mesh(ctx, new THREE.CylinderGeometry(0.05, 0.05, 11, 6).translate(0, 5.5, 0), truss).position.set(tx + dx, 0, -10 + dz);
    }
    for (let y = 0.5; y < 11; y += 0.9) {
      const rung = mesh(ctx, new THREE.BoxGeometry(0.75, 0.04, 0.04), truss);
      rung.position.set(tx, y, -9.65);
      rung.rotation.z = (y * 10) % 2 > 1 ? 0.7 : -0.7;
    }
  }
  mesh(ctx, new THREE.BoxGeometry(21.7, 0.5, 0.7), truss).position.set(0, 10.8, -10);

  // Sweeping spotlights faked with additive beams and floor pools (real spot lights cost too much per pixel)
  const coneMat = new THREE.MeshBasicMaterial({ color: 0xfff1c4, transparent: true, opacity: 0.035, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
  track(ctx, coneMat);
  const poolTex = track(ctx, canvasTexture(128, 128, (c, w, h) => {
    const g = c.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    g.addColorStop(0, 'rgba(255,240,210,0.9)');
    g.addColorStop(0.6, 'rgba(255,230,190,0.35)');
    g.addColorStop(1, 'rgba(255,230,190,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
  }));
  const spots = [-7, -2.5, 2.5, 7].map((sx, i) => {
    const origin = new THREE.Vector3(sx, 10.4, -9.6);
    const coneGeo = track(ctx, new THREE.ConeGeometry(2.4, 11, 24, 1, true).translate(0, -5.5, 0));
    const cone = new THREE.Mesh(coneGeo, coneMat);
    cone.position.copy(origin);
    ctx.root.add(cone);
    const poolMat = track(ctx, new THREE.MeshBasicMaterial({ map: poolTex, color: i % 2 ? 0xbfe3ff : 0xffd9a0, transparent: true, opacity: 0.5, depthWrite: false, blending: THREE.AdditiveBlending }));
    const pool = new THREE.Mesh(track(ctx, new THREE.CircleGeometry(1.9, 32)), poolMat);
    pool.rotation.x = -Math.PI / 2;
    ctx.root.add(pool);
    return { origin, cone, pool, poolMat, phase: i * 1.3 };
  });
  const aim = new THREE.Vector3();
  const down = new THREE.Vector3(0, -1, 0);
  ctx.updaters.push((t, special) => {
    spots.forEach(({ origin, cone, pool, poolMat, phase }) => {
      const sweep = Math.sin(t * (special ? 2.4 : 0.7) + phase);
      aim.set(sweep * 6, 0, -2 + Math.cos(t * 0.5 + phase) * 2);
      pool.position.set(aim.x, 0.015, aim.z);
      poolMat.opacity = special ? 0.8 : 0.45;
      cone.quaternion.setFromUnitVectors(down, aim.sub(origin).normalize());
    });
  });

  // Party flags on the wings and a cheering crowd at both sides of the stage
  const flagTex: Array<[string, string, string]> = [['#ff9933', '#ffffff', '#138808'], ['#2563eb', '#ffffff', '#2563eb'], ['#16a34a', '#ffffff', '#facc15'], ['#dc2626', '#ffffff', '#dc2626']];
  [-15, -13, 13, 15].forEach((fx, i) => {
    const [a, b, c] = flagTex[i];
    flag(ctx, canvasTexture(240, 160, (g, w, h) => {
      g.fillStyle = a; g.fillRect(0, 0, w, h / 3);
      g.fillStyle = b; g.fillRect(0, h / 3, w, h / 3);
      g.fillStyle = c; g.fillRect(0, (2 * h) / 3, w, h / 3);
    }), fx, -7 + (i % 2), 6.5, 1.8, 1.2, i);
  });
  const r = rng(91);
  const fans: Array<{ x: number; y: number; z: number; ry: number }> = [];
  for (let i = 0; i < 70; i++) {
    const side = i % 2 ? 1 : -1;
    fans.push({ x: side * (12.5 + r() * 7), y: -0.6, z: -3 - r() * 12, ry: side * -0.9 + (r() - 0.5) * 0.4 });
  }
  crowd(ctx, fans, ['#ff9933', '#f8fafc', '#16a34a', '#facc15', '#0ea5e9'], 44, true);

  // Confetti that bursts when a super lands
  const confettiCount = 260;
  const confetti = new THREE.InstancedMesh(track(ctx, new THREE.PlaneGeometry(0.08, 0.05)), std(ctx, { side: THREE.DoubleSide, roughness: 0.6 }), confettiCount);
  const cols = [0xff9933, 0xffffff, 0x16a34a, 0xfacc15, 0xec4899, 0x38bdf8];
  const seeds = Array.from({ length: confettiCount }, (_, i) => {
    confetti.setColorAt(i, new THREE.Color(cols[i % cols.length]));
    return { x: (r() - 0.5) * 24, z: -1 - r() * 10, speed: 0.6 + r() * 0.8, phase: r() * 10, spin: r() * 6 };
  });
  ctx.root.add(confetti);
  ctx.updaters.push((t, special) => {
    seeds.forEach((s, i) => {
      const fall = ((t * s.speed + s.phase) % 10) / 10;
      const y = special ? 11 - fall * 11 : 11 - fall * 11 + 30; // parked out of view unless a super is active
      tmpQ.setFromEuler(new THREE.Euler(t * s.spin, t * s.spin * 0.7, 0));
      confetti.setMatrixAt(i, tmpM.compose(tmpP.set(s.x + Math.sin(t + s.phase) * 0.4, y, s.z), tmpQ, tmpS.setScalar(1)));
    });
    confetti.instanceMatrix.needsUpdate = true;
  });
}

// ---------------------------------------------------------------------------

export class Stage3D {
  readonly group = new THREE.Group();
  private updaters: Updater[] = [];
  private disposables: Array<{ dispose(): void }> = [];
  private accentColor: THREE.Color;
  private keyBase: { color: THREE.Color; intensity: number } | null = null;
  private prevBackground: THREE.Color | THREE.Texture | null;
  private prevFog: THREE.Fog | THREE.FogExp2 | null;

  constructor(
    private scene: THREE.Scene,
    arenaId: ArenaId,
    private isBossFight: boolean,
    private keyLight?: THREE.DirectionalLight
  ) {
    const arena = ARENAS[arenaId];
    const ctx: BuildCtx = { root: this.group, updaters: this.updaters, disposables: this.disposables, scene };
    this.prevBackground = scene.background as THREE.Color | THREE.Texture | null;
    this.prevFog = scene.fog;
    this.accentColor = new THREE.Color(isBossFight ? 0xff3b30 : arena.accentColor);
    if (keyLight) this.keyBase = { color: keyLight.color.clone(), intensity: keyLight.intensity };

    const bg = verticalGradient([[0, arena.skyTop], [0.65, arena.skyBottom], [1, arena.skyBottom]]);
    this.disposables.push(bg);
    scene.background = bg;
    scene.fog = new THREE.Fog(new THREE.Color(arena.skyBottom).lerp(new THREE.Color(0x000000), 0.35), 18, 48);

    switch (arenaId) {
      case 'parliament': buildParliament(ctx); break;
      case 'jantar_mantar': buildJantarMantar(ctx); break;
      case 'indian_street': buildStreet(ctx); break;
      case 'rally_stage': buildRally(ctx); break;
      default: buildParliament(ctx);
    }
    scene.add(this.group);
  }

  update(timeSec: number, specialActive: boolean): void {
    for (const u of this.updaters) u(timeSec, specialActive);
    if (!this.keyLight || !this.keyBase) return;
    // Supers flash the key light toward the arena accent; boss fights keep a slow red pulse.
    // (Reusing the key light avoids an extra per-pixel light in every shader.)
    let tint = 0;
    let boost = 1;
    if (specialActive) {
      tint = 0.55;
      boost = 1.35 + Math.sin(timeSec * 18) * 0.25;
    } else if (this.isBossFight) {
      tint = 0.25 + Math.sin(timeSec * 2.5) * 0.08;
    }
    this.keyLight.color.copy(this.keyBase.color).lerp(this.accentColor, tint);
    this.keyLight.intensity = this.keyBase.intensity * boost;
  }

  dispose(): void {
    this.scene.remove(this.group);
    this.scene.background = this.prevBackground;
    this.scene.fog = this.prevFog;
    if (this.keyLight && this.keyBase) {
      this.keyLight.color.copy(this.keyBase.color);
      this.keyLight.intensity = this.keyBase.intensity;
    }
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
    this.updaters = [];
  }
}
