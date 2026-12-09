// Feature planes: a fireplace, a framed picture, a mirror, a tabletop.
//
// A feature is its own object: a front face (a rectangle, an arch or an oval)
// with its own image, on a wall or free-standing. With a depth it's a box:
// on a wall it stands out from the wall by that much; free-standing it's that
// thick behind its front. The front's UVs run 0..1 over its bounding
// rectangle (v up) and go through the image's pins like a wall photo; the
// sides take the UVs of the front's edge with a blurred copy of the picture
// (material group 1), so its edge colours run smoothly along them.
//
// Relief (from the scan mesh) is a normal map on the front, or with
// `displace` a displaced grid in place of a rectangular front.
import * as THREE from 'three/webgpu';
import { float, normalMap, positionWorld, step, texture, uniform, vec2, vec3, vec4 } from 'three/tsl';
import { edge } from '../model/geometry';
import { squareToQuad } from '../model/homography';
import { cleanHeights, loadHeight, normalCanvas, RELIEF_RANGE, sampleHeight, type HeightMap } from '../model/relief';
import type { Feature, FeatureMask, FeatureOnWall, Project, Room, WallRect } from '../model/types';
import { quatOf } from './axes';
import { bakeSurface } from './scanSkin';
import { photoColor, type WallPhotoLayer } from './wallPhotos';
import type { Viewer } from './viewer';

/** A flat feature on a wall sits this far in front of it (over photos, at 1 mm). */
export const FLAT_INSET = 0.0015;
/** Below this depth a feature is flat (no sides). */
export const MIN_BOX = 0.005;
/** Colour of a feature without an image. */
export const PLAIN_COLOR = '#d9d4cb';
const UP = new THREE.Vector3(0, 1, 0);

export function onWall(f: Feature): f is Feature & { host: FeatureOnWall } {
  return 'roomId' in f.host;
}

/** Where a feature is: its front's centre and axes (x right, y up, z out of the front). */
export interface FeatureFrame {
  origin: THREE.Vector3;
  quat: THREE.Quaternion;
  w: number;
  h: number;
  /** From the front back to the back face (the wall, for a wall feature). */
  back: number;
  /** Free-standing (has a back face of its own). */
  free: boolean;
  room?: Room;
}

/** The feature's frame, or null if its wall no longer exists. */
export function featureFrame(project: Project, f: Feature): FeatureFrame | null {
  const host = f.host;
  if ('roomId' in host) {
    const room = project.rooms.find((r) => r.id === host.roomId);
    if (!room || room.outline.length < 3 || host.wall >= room.outline.length) return null;
    const e = edge(room.outline, host.wall);
    const dir = new THREE.Vector3(e.dir.x, 0, e.dir.z);
    const inward = new THREE.Vector3(-e.normal.x, 0, -e.normal.z);
    const front = Math.max(f.depth, FLAT_INSET);
    const r = host.rect;
    const origin = new THREE.Vector3(e.a.x, r.v + r.h / 2, e.a.z).addScaledVector(dir, r.u + r.w / 2).addScaledVector(inward, front);
    const quat = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(dir, UP, inward));
    return { origin, quat, w: r.w, h: r.h, back: front, free: false, room };
  }
  const p = host.position;
  return { origin: new THREE.Vector3(p.x, p.y, p.z), quat: quatOf(host.rotation), w: host.size[0], h: host.size[1], back: f.depth, free: true };
}

/** The front's outline, centred, anticlockwise seen from the front. */
export function maskOutline(mask: FeatureMask | undefined, w: number, h: number): [number, number][] {
  const hw = w / 2, hh = h / 2;
  if (mask === 'oval') {
    const n = 64;
    return Array.from({ length: n }, (_, i) => {
      const a = (i / n) * Math.PI * 2;
      return [hw * Math.cos(a), hh * Math.sin(a)] as [number, number];
    });
  }
  if (mask === 'arch') {
    // Straight sides up to the springing line, then a half ellipse (a semicircle when it fits).
    const ry = Math.min(hw, h);
    const ys = hh - ry;
    const pts: [number, number][] = [[-hw, -hh], [hw, -hh]];
    const n = 32;
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI;
      const p: [number, number] = [hw * Math.cos(a), ys + ry * Math.sin(a)];
      const last = pts[pts.length - 1];
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-5) pts.push(p);
    }
    const first = pts[0], end = pts[pts.length - 1];
    if (Math.hypot(first[0] - end[0], first[1] - end[1]) < 1e-5) pts.pop();
    return pts;
  }
  return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
}

/**
 * The feature's mesh in its own frame: the front at z = 0, the back face (if
 * it has one) at z = −back. Non-indexed, with normals and UVs.
 */
export function featureGeometry(f: Feature, fr: FeatureFrame, heights?: HeightMap | null): THREE.BufferGeometry {
  if (heights && displaced(f)) return displacedGeometry(f, fr, heights);
  const { w, h } = fr;
  const pts = maskOutline(f.mask, w, h);
  const pos: number[] = [];
  const nrm: number[] = [];
  const uvs: number[] = [];
  const uvOf = (x: number, y: number) => [(x + w / 2) / w, (y + h / 2) / h];
  const tri = (a: number[], b: number[], c: number[], n: number[][]) => {
    for (const [i, p] of [a, b, c].entries()) {
      pos.push(p[0], p[1], p[2]);
      nrm.push(...n[i]);
      uvs.push(...uvOf(p[0], p[1]));
    }
  };

  // Front (and back): ear-clipped, turned to face +z.
  const contour = pts.map(([x, y]) => new THREE.Vector2(x, y));
  const faces = THREE.ShapeUtils.triangulateShape(contour, []);
  const box = f.depth >= MIN_BOX;
  for (const [i, j, k] of faces) {
    let [a, b, c] = [pts[i], pts[j], pts[k]];
    const z = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (z < 0) [b, c] = [c, b];
    const F = [0, 0, 1];
    tri([a[0], a[1], 0], [b[0], b[1], 0], [c[0], c[1], 0], [F, F, F]);
    if (fr.free && box) {
      const B = [0, 0, -1];
      tri([a[0], a[1], -fr.back], [c[0], c[1], -fr.back], [b[0], b[1], -fr.back], [B, B, B]);
    }
  }

  // Sides: from the front's edge back to the wall (or the back face).
  const faceVerts = pos.length / 3;
  if (box) {
    const n = pts.length;
    const edgeN = pts.map((p, i) => {
      const q = pts[(i + 1) % n];
      const dx = q[0] - p[0], dy = q[1] - p[1];
      const l = Math.hypot(dx, dy) || 1;
      return [dy / l, -dx / l]; // outward for an anticlockwise outline
    });
    const smooth = f.mask === 'arch' || f.mask === 'oval';
    // A vertex's normal for edge i: shared with the neighbouring edge where the outline curves gently.
    const vn = (i: number, end: 0 | 1) => {
      const own = edgeN[i];
      if (!smooth) return [own[0], own[1], 0];
      const other = edgeN[end === 0 ? (i - 1 + n) % n : (i + 1) % n];
      if (own[0] * other[0] + own[1] * other[1] < 0.8) return [own[0], own[1], 0];
      const x = own[0] + other[0], y = own[1] + other[1], l = Math.hypot(x, y) || 1;
      return [x / l, y / l, 0];
    };
    const b = -fr.back;
    for (let i = 0; i < n; i++) {
      const p = pts[i], q = pts[(i + 1) % n];
      const np = vn(i, 0), nq = vn(i, 1);
      const p0 = [p[0], p[1], 0], q0 = [q[0], q[1], 0], p1 = [p[0], p[1], b], q1 = [q[0], q[1], b];
      tri(p0, p1, q1, [np, np, nq]);
      tri(p0, q1, q0, [np, nq, nq]);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  // Group 0: the front (and back); group 1: the sides.
  g.addGroup(0, faceVerts, 0);
  if (pos.length / 3 > faceVerts) g.addGroup(faceVerts, pos.length / 3 - faceVerts, 1);
  g.computeBoundingSphere();
  return g;
}

/** The front is a displaced grid: relief with `displace`, on a rectangle. */
export function displaced(f: Feature): boolean {
  return !!f.relief?.displace && !f.mask;
}

/** Grid spacing of a displaced front (m), and the most cells along a side. */
const GRID_STEP = 0.01;
const GRID_MAX = 200;

/**
 * A rectangular front as a grid displaced by the relief (times its
 * strength), with sides down to the wall or the back face (also for a flat
 * one on a wall, so a raised edge doesn't float). It never goes behind the
 * wall. Same groups as featureGeometry.
 */
function displacedGeometry(f: Feature, fr: FeatureFrame, heights: HeightMap): THREE.BufferGeometry {
  const { w, h } = fr;
  const nx = Math.max(1, Math.min(GRID_MAX, Math.round(w / GRID_STEP)));
  const ny = Math.max(1, Math.min(GRID_MAX, Math.round(h / GRID_STEP)));
  const k = f.relief!.strength;
  const floor = fr.free && fr.back <= 0 ? -Infinity : -fr.back + 0.0005;
  const Z = new Float32Array((nx + 1) * (ny + 1));
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) Z[j * (nx + 1) + i] = Math.max(floor, sampleHeight(heights, i / nx, j / ny) * k);
  const z = (i: number, j: number) => Z[j * (nx + 1) + i];
  const dx = w / nx, dy = h / ny;
  const N: number[][] = [];
  for (let j = 0; j <= ny; j++) {
    for (let i = 0; i <= nx; i++) {
      const gx = (z(Math.min(nx, i + 1), j) - z(Math.max(0, i - 1), j)) / ((Math.min(nx, i + 1) - Math.max(0, i - 1)) * dx);
      const gy = (z(i, Math.min(ny, j + 1)) - z(i, Math.max(0, j - 1))) / ((Math.min(ny, j + 1) - Math.max(0, j - 1)) * dy);
      const l = Math.hypot(gx, gy, 1);
      N.push([-gx / l, -gy / l, 1 / l]);
    }
  }
  const pos: number[] = [], nrm: number[] = [], uvs: number[] = [];
  const P = (i: number, j: number) => [-w / 2 + i * dx, -h / 2 + j * dy, z(i, j)];
  const put = (p: number[], n: number[]) => {
    pos.push(p[0], p[1], p[2]);
    nrm.push(n[0], n[1], n[2]);
    uvs.push((p[0] + w / 2) / w, (p[1] + h / 2) / h);
  };
  const vert = (i: number, j: number) => put(P(i, j), N[j * (nx + 1) + i]);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      vert(i, j), vert(i + 1, j), vert(i + 1, j + 1);
      vert(i, j), vert(i + 1, j + 1), vert(i, j + 1);
    }
  }
  const b = -fr.back;
  const box = f.depth >= MIN_BOX;
  if (fr.free && box) {
    const B = [0, 0, -1];
    const c = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];
    for (const [p, q, r] of [[0, 2, 1], [0, 3, 2]]) for (const v of [c[p], c[q], c[r]]) put([v[0], v[1], b], B);
  }
  const faceVerts = pos.length / 3;
  if (box || !fr.free) {
    // Round the edge anticlockwise (seen from the front): bottom, right, top, left.
    const ring: [number, number, number[]][] = [];
    for (let i = 0; i < nx; i++) ring.push([i, 0, [0, -1, 0]]);
    for (let j = 0; j < ny; j++) ring.push([nx, j, [1, 0, 0]]);
    for (let i = nx; i > 0; i--) ring.push([i, ny, [0, 1, 0]]);
    for (let j = ny; j > 0; j--) ring.push([0, j, [-1, 0, 0]]);
    for (let r = 0; r < ring.length; r++) {
      const [pi, pj, n] = ring[r];
      const [qi, qj] = ring[(r + 1) % ring.length];
      const p0 = P(pi, pj), q0 = P(qi, qj);
      const p1 = [p0[0], p0[1], b], q1 = [q0[0], q0[1], b];
      for (const v of [p0, p1, q1, p0, q1, q0]) put(v, n);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.addGroup(0, faceVerts, 0);
  if (pos.length / 3 > faceVerts) g.addGroup(faceVerts, pos.length / 3 - faceVerts, 1);
  g.computeBoundingSphere();
  return g;
}

/** The corners of a feature's front (world), for capturing and handles: BL, BR, TR, TL. */
export function frontCorners(fr: FeatureFrame): THREE.Vector3[] {
  const x = new THREE.Vector3(1, 0, 0).applyQuaternion(fr.quat).multiplyScalar(fr.w / 2);
  const y = new THREE.Vector3(0, 1, 0).applyQuaternion(fr.quat).multiplyScalar(fr.h / 2);
  return [
    fr.origin.clone().sub(x).sub(y),
    fr.origin.clone().add(x).sub(y),
    fr.origin.clone().add(x).add(y),
    fr.origin.clone().sub(x).add(y),
  ];
}

// ------------------------------------------------------------------ the scan

/** Captures from the scan: px per metre and the longest side. */
const CAPTURE_PX_PER_M = 400;
const CAPTURE_MAX_PX = 2048;
/** How much of the scan in front of the front face is kept, and behind the back (m). */
const SLAB_FRONT = 0.06;
const SLAB_BACK_WALL = 0.08;
const SLAB_BACK_FREE = 0.03;

/**
 * A face-on picture of the scan over the feature's front (gaps filled):
 * the image for "Capture from scan". Null without a mesh scan, or if almost
 * nothing there was scanned.
 */
export async function captureFeature(viewer: Viewer, fr: FeatureFrame): Promise<HTMLCanvasElement | null> {
  if (!viewer.hasScanMesh || fr.w < 0.02 || fr.h < 0.02) return null;
  const k = Math.min(CAPTURE_PX_PER_M, CAPTURE_MAX_PX / Math.max(fr.w, fr.h));
  const img = await bakeSurface(viewer, frontCamera(fr), Math.max(16, Math.round(fr.w * k)), Math.max(16, Math.round(fr.h * k)), 0.05);
  return img?.canvas ?? null;
}

/** Relief resolution: px per metre and the longest side (the scan's triangles are ~1 cm). */
const RELIEF_PX_PER_M = 200;
const RELIEF_MAX_PX = 1024;

/** The orthographic camera looking straight at a feature's front, keeping a slab of the scan around it. */
function frontCamera(fr: FeatureFrame): THREE.OrthographicCamera {
  const D = 1;
  const back = fr.back + (fr.free ? SLAB_BACK_FREE : SLAB_BACK_WALL);
  const cam = new THREE.OrthographicCamera(-fr.w / 2, fr.w / 2, fr.h / 2, -fr.h / 2, D - SLAB_FRONT, D + back);
  const z = new THREE.Vector3(0, 0, 1).applyQuaternion(fr.quat);
  cam.position.copy(fr.origin).addScaledVector(z, D);
  cam.up.set(0, 1, 0).applyQuaternion(fr.quat);
  cam.lookAt(fr.origin);
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();
  return cam;
}

/**
 * The scan's relief over the feature's front: heights out of the front
 * (levelled to its main surface, clipped to ±RELIEF_RANGE, cleaned). Null
 * without a mesh scan, or if almost nothing there was scanned.
 */
export async function captureRelief(viewer: Viewer, fr: FeatureFrame): Promise<HeightMap | null> {
  if (!viewer.hasScanMesh || fr.w < 0.02 || fr.h < 0.02) return null;
  const k = Math.min(RELIEF_PX_PER_M, RELIEF_MAX_PX / Math.max(fr.w, fr.h));
  const w = Math.max(16, Math.round(fr.w * k)), h = Math.max(16, Math.round(fr.h * k));
  const z = new THREE.Vector3(0, 0, 1).applyQuaternion(fr.quat);
  const raw = await viewer.bakeScanHeight(frontCamera(fr), w, h, fr.origin, z);
  return raw ? cleanHeights(raw, w, h, RELIEF_RANGE) : null;
}

/**
 * How far the scan stands out from a wall over a rectangle of it (m): the
 * distance most scan points there are at, from points within ~0.9 m of the
 * wall. 0 for something flat (under 2.5 cm: a picture, a mirror); null with
 * too few points to tell.
 */
export function estimateDepth(points: Float32Array | null, room: Room, wall: number, rect: WallRect): number | null {
  if (!points || wall >= room.outline.length) return null;
  const e = edge(room.outline, wall);
  // The middle of the rectangle: its edges catch the wall and the floor around it.
  const mu = rect.w * 0.1, mv = rect.h * 0.1;
  const u0 = rect.u + mu, u1 = rect.u + rect.w - mu, v0 = Math.max(rect.v + mv, 0.05), v1 = rect.v + rect.h - mv;
  const BIN = 0.01, N = 90;
  const hist = new Float64Array(N);
  let count = 0;
  for (let i = 0; i < points.length; i += 3) {
    const x = points[i] - e.a.x, y = points[i + 1], z = points[i + 2] - e.a.z;
    if (y < v0 || y > v1) continue;
    const u = x * e.dir.x + z * e.dir.z;
    if (u < u0 || u > u1) continue;
    const out = -(x * e.normal.x + z * e.normal.z); // into the room
    const b = Math.floor(out / BIN);
    if (b < 0 || b >= N) continue;
    hist[b]++;
    count++;
  }
  if (count < 30) return null;
  // The busiest 3 cm band.
  let best = 0, bestN = -1;
  for (let b = 0; b < N; b++) {
    const s = hist[b] + (hist[b - 1] ?? 0) + (hist[b + 1] ?? 0);
    if (s > bestN) (bestN = s), (best = b);
  }
  const d = (best + 0.5) * BIN;
  return d < 0.025 ? 0 : Math.round(d * 100) / 100;
}

// ------------------------------------------------------------------ the layer

interface Entry {
  mesh: THREE.Mesh;
  /** Lit and shadowed: 3D, play (and export). */
  lit: THREE.MeshStandardNodeMaterial;
  /** The sides: the picture blurred, so its edge runs along them without streaks. */
  side: THREE.MeshStandardNodeMaterial;
  /** Unlit, see-through and over the scan: the wall view, for lining it up. */
  flat: THREE.MeshBasicNodeMaterial;
  H: { value: THREE.Matrix3 };
  level: { value: number };
  geoKey: string;
  imageId: string | null;
  free: boolean;
  /** The relief's height map id (and range), and its heights once loaded. */
  reliefKey: string | null;
  heights: HeightMap | null;
  normal: THREE.Texture | null;
  strength: { value: THREE.Vector2 };
}

/** A relief's normal map (from its heights over the size it was captured at). */
export function reliefNormalTexture(heights: HeightMap, size: [number, number]): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(normalCanvas(heights, size[0], size[1]));
  t.colorSpace = THREE.NoColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Keeps the viewer's feature meshes in step with the project's features. */
export class FeatureLayer {
  private entries = new Map<string, Entry>();
  private inWall = false;
  private last: { project: Project; selectedId: string | null } | null = null;
  /** Called when a feature's image is missing from this browser. */
  onMissing: (f: Feature) => void = () => {};

  constructor(
    private viewer: Viewer,
    private photos: WallPhotoLayer,
  ) {}

  sync(project: Project, selectedId: string | null = null) {
    this.last = { project, selectedId };
    const keep = new Set<string>();
    for (const f of project.features) {
      const fr = featureFrame(project, f);
      if (!fr || fr.w < 0.01 || fr.h < 0.01) continue;
      keep.add(f.id);
      const imageId = f.image?.imageId ?? null;
      const reliefKey = f.relief ? `${f.relief.heightId}:${f.relief.range}:${f.relief.size}` : null;
      let e = this.entries.get(f.id);
      if (e && (e.imageId !== imageId || e.free !== fr.free || e.reliefKey !== reliefKey)) {
        this.drop(f.id);
        e = undefined;
      }
      if (!e) e = this.create(f, fr);
      const disp = displaced(f) && !!e.heights;
      const geoKey = JSON.stringify([fr.w, fr.h, fr.back, f.depth, f.mask ?? 'rect', fr.free, disp && f.relief!.strength]);
      if (e.geoKey !== geoKey) {
        e.mesh.geometry.dispose();
        e.mesh.geometry = featureGeometry(f, fr, disp ? e.heights : null);
        e.geoKey = geoKey;
      }
      // A displaced front has the relief in its shape: the normal map would add it again.
      const s = f.relief && !disp ? f.relief.strength : 0;
      e.strength.value.set(s, s);
      e.mesh.position.copy(fr.origin);
      e.mesh.quaternion.copy(fr.quat);
      e.mesh.castShadow = f.depth >= 0.02;
      if (f.image) {
        const m = squareToQuad(f.image.pins);
        e.H.value.set(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]);
        e.level.value = f.image.levelling;
      }
      e.mesh.userData.selected = f.id === selectedId;
      this.applyMode(e);
    }
    for (const id of [...this.entries.keys()]) if (!keep.has(id)) this.drop(id);
  }

  /** Wall view: features on walls show unlit and see-through over the scan; free ones hide. */
  setWallView(on: boolean) {
    this.inWall = on;
    for (const e of this.entries.values()) this.applyMode(e);
  }

  private applyMode(e: Entry) {
    e.mesh.material = this.inWall ? [e.flat, e.flat] : [e.lit, e.side];
    e.mesh.renderOrder = this.inWall ? 9 : 0;
    e.mesh.visible = e.mesh.userData.ready && !(this.inWall && e.free);
  }

  private create(f: Feature, fr: FeatureFrame): Entry {
    const H = uniform(new THREE.Matrix3());
    const level = uniform(0);
    const side = fr.free && f.depth < MIN_BOX ? THREE.DoubleSide : THREE.FrontSide;
    const lit = new THREE.MeshStandardNodeMaterial({ side, roughness: 0.85, metalness: 0 });
    const sideMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.85, metalness: 0 });
    const flat = new THREE.MeshBasicNodeMaterial({ side, toneMapped: false, depthTest: false, transparent: true, depthWrite: false });
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), lit);
    mesh.name = f.name;
    mesh.userData.featureId = f.id;
    mesh.receiveShadow = true;
    mesh.userData.ready = false;
    const strength = uniform(new THREE.Vector2(0, 0));
    const e: Entry = {
      mesh,
      lit,
      side: sideMat,
      flat,
      H: H as unknown as Entry['H'],
      level: level as unknown as Entry['level'],
      geoKey: '',
      imageId: f.image?.imageId ?? null,
      free: fr.free,
      reliefKey: f.relief ? `${f.relief.heightId}:${f.relief.range}:${f.relief.size}` : null,
      heights: null,
      normal: null,
      strength: strength as unknown as Entry['strength'],
    };
    this.entries.set(f.id, e);
    this.viewer.features.add(mesh);
    const cut = this.viewer.keep();
    const pc = new THREE.Color(PLAIN_COLOR);
    // A join (like photoColor's), so both kinds of colour have one node type.
    const plain = () => vec4(vec3(pc.r, pc.g, pc.b), float(1));
    const finish = (col: ReturnType<typeof photoColor>, sideCol = col) => {
      lit.colorNode = col;
      lit.opacityNode = cut;
      lit.maskShadowNode = cut.greaterThan(0.5);
      lit.alphaTest = 0.001;
      sideMat.colorNode = sideCol;
      sideMat.opacityNode = cut;
      sideMat.maskShadowNode = cut.greaterThan(0.5);
      sideMat.alphaTest = 0.001;
      sideMat.needsUpdate = true;
      flat.colorNode = col;
      flat.opacityNode = cut.mul(float(0.8));
      lit.needsUpdate = flat.needsUpdate = true;
      mesh.userData.ready = true;
      this.applyMode(e);
    };
    if (f.relief) {
      const size = f.relief.size;
      loadHeight(f.relief.heightId, f.relief.range).then((hm) => {
        if (this.entries.get(f.id) !== e) return;
        if (!hm) return this.onMissing(f);
        e.heights = hm;
        e.normal = reliefNormalTexture(hm, size);
        lit.normalNode = normalMap(texture(e.normal), vec2(strength));
        lit.needsUpdate = true;
        // Rebuild the geometry if the front is displaced.
        if (this.last) this.sync(this.last.project, this.last.selectedId);
      });
    }
    if (!f.image) finish(plain());
    else
      this.photos.photoTextures(f.image.imageId).then((t) => {
        if (this.entries.get(f.id) !== e) return;
        if (!t) {
          this.onMissing(f);
          finish(plain());
          return;
        }
        finish(photoColor(t, H, level), photoColor(t, H, level, true));
      });
    return e;
  }

  private drop(id: string) {
    const e = this.entries.get(id);
    if (!e) return;
    this.viewer.features.remove(e.mesh);
    e.mesh.geometry.dispose();
    e.lit.dispose();
    e.side.dispose();
    e.flat.dispose();
    e.normal?.dispose();
    this.entries.delete(id);
  }

  /** The feature under a ray (nearest), below the section cut. */
  pick(ray: THREE.Ray, cut: number, hidden?: (p: THREE.Vector3) => boolean): { id: string; distance: number } | null {
    if (!this.viewer.features.visible) return null;
    const rc = new THREE.Raycaster(ray.origin, ray.direction);
    const meshes = [...this.entries.values()].filter((e) => e.mesh.visible).map((e) => e.mesh);
    for (const hit of rc.intersectObjects(meshes, false)) {
      if (hit.point.y > cut || hidden?.(hit.point)) continue;
      return { id: hit.object.userData.featureId as string, distance: hit.distance };
    }
    return null;
  }
}
