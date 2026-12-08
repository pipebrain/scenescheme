// The scan's own colours on a room's walls, floor and ceiling ("scan texture").
//
// For each surface, the mesh scan is drawn face-on with an orthographic camera
// whose near and far planes keep only a thin slab around the surface (like
// the wall view's slice): things on the wall, the rug on the floor and the
// skirting stay; furniture standing in the room mostly doesn't. The image is
// read back, the gaps where nothing was scanned (behind furniture, outside
// the scan) are filled from their surroundings, and it becomes the texture
// of a thin decal over the surface, lit like the walls. Photos (wallPhotos.ts)
// sit in front of it, so a photo replaces the scan's colours where it covers.
//
// Nothing is stored: the textures are rebuilt from the scan whenever the room
// or the scan changes (a few tens of milliseconds a room).
import * as THREE from 'three/webgpu';
import { positionWorld, step } from 'three/tsl';
import { edge } from '../model/geometry';
import type { Project, Room } from '../model/types';
import { capGeometry, sharedWalls, wallOpenings, type WallShare } from './roomMesh';
import type { Viewer } from './viewer';
import { decalGeometry } from './wallPhotos';
import { surfaceMaterial } from './tiles';

/** Texture resolution (px per metre) and the largest side (px). */
export const SKIN_PX_PER_M = 200;
const SKIN_MAX_PX = 2048;
/** How much of the scan in front of a surface (into the room) is kept, and behind it (m). */
const SLAB_FRONT = 0.06;
const SLAB_BACK = 0.08;
/** Decals sit this far in front of their surface: behind photos (1 mm). */
const SKIN_INSET = 0.0005;
/** Below this share of scanned pixels a surface gets no texture (it would be all guesswork). */
const MIN_COVERAGE = 0.08;
/** Camera distance from the surface (anything; only the slab is drawn). */
const CAM_DIST = 1;

export type SkinKind = 'wall' | 'floor' | 'ceiling';

/** One textured surface of a room. */
export interface SkinPart {
  kind: SkinKind;
  /** Wall index (walls only). */
  wall?: number;
  geometry: THREE.BufferGeometry;
  /** The texture image, top row at the top (sRGB). */
  canvas: HTMLCanvasElement;
  /** Share of the image that came from the scan (the rest was filled in). */
  coverage: number;
}

/** UVs from where each vertex lands in `cam`'s image (0..1, v up). */
function projectUVs(g: THREE.BufferGeometry, cam: THREE.Camera) {
  const pos = g.getAttribute('position');
  const uv = new Float32Array(pos.count * 2);
  const p = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i).project(cam);
    uv[i * 2] = (p.x + 1) / 2;
    uv[i * 2 + 1] = (p.y + 1) / 2;
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

/**
 * Fill the transparent pixels of an RGBA image from their surroundings
 * (push-pull: average down a pyramid, then fill each level's gaps from the
 * coarser one, smoothly). Returns the share of pixels that were opaque.
 */
export function fillGaps(rgba: Uint8ClampedArray, w: number, h: number): number {
  type Level = { w: number; h: number; c: Float32Array; a: Float32Array };
  const base: Level = { w, h, c: new Float32Array(w * h * 3), a: new Float32Array(w * h) };
  let opaque = 0;
  for (let k = 0; k < w * h; k++) {
    if (rgba[k * 4 + 3] < 128) continue;
    opaque++;
    base.a[k] = 1;
    base.c[k * 3] = rgba[k * 4];
    base.c[k * 3 + 1] = rgba[k * 4 + 1];
    base.c[k * 3 + 2] = rgba[k * 4 + 2];
  }
  const share = opaque / (w * h);
  if (opaque === 0 || opaque === w * h) return share;

  // Push: premultiplied averages of 2 × 2 blocks, weight capped at 1.
  const levels: Level[] = [base];
  while (levels.at(-1)!.w > 1 || levels.at(-1)!.h > 1) {
    const f = levels.at(-1)!;
    const nw = Math.max(1, Math.ceil(f.w / 2)), nh = Math.max(1, Math.ceil(f.h / 2));
    const n: Level = { w: nw, h: nh, c: new Float32Array(nw * nh * 3), a: new Float32Array(nw * nh) };
    for (let y = 0; y < nh; y++) {
      for (let x = 0; x < nw; x++) {
        let a = 0, r = 0, g = 0, b = 0;
        for (let dy = 0; dy < 2; dy++) {
          const sy = Math.min(f.h - 1, y * 2 + dy);
          for (let dx = 0; dx < 2; dx++) {
            const sx = Math.min(f.w - 1, x * 2 + dx);
            const s = sy * f.w + sx;
            a += f.a[s];
            r += f.c[s * 3];
            g += f.c[s * 3 + 1];
            b += f.c[s * 3 + 2];
          }
        }
        const o = y * nw + x;
        const k = a > 1 ? 1 / a : 1;
        n.a[o] = Math.min(1, a);
        n.c[o * 3] = r * k;
        n.c[o * 3 + 1] = g * k;
        n.c[o * 3 + 2] = b * k;
      }
    }
    levels.push(n);
  }
  // Pull: from the top down, fill what's missing from the coarser level (bilinear).
  for (let li = levels.length - 2; li >= 0; li--) {
    const f = levels[li], cl = levels[li + 1];
    for (let y = 0; y < f.h; y++) {
      const cy = Math.min(cl.h - 1, Math.max(0, (y + 0.5) / 2 - 0.5));
      const y0 = Math.floor(cy), y1 = Math.min(cl.h - 1, y0 + 1), ty = cy - y0;
      for (let x = 0; x < f.w; x++) {
        const o = y * f.w + x;
        const a = f.a[o];
        if (a >= 1) continue;
        const cx = Math.min(cl.w - 1, Math.max(0, (x + 0.5) / 2 - 0.5));
        const x0 = Math.floor(cx), x1 = Math.min(cl.w - 1, x0 + 1), tx = cx - x0;
        for (let ch = 0; ch < 3; ch++) {
          const v00 = cl.c[(y0 * cl.w + x0) * 3 + ch], v10 = cl.c[(y0 * cl.w + x1) * 3 + ch];
          const v01 = cl.c[(y1 * cl.w + x0) * 3 + ch], v11 = cl.c[(y1 * cl.w + x1) * 3 + ch];
          const v = (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
          f.c[o * 3 + ch] += (1 - a) * v;
        }
        f.a[o] = 1;
      }
    }
  }
  for (let k = 0; k < w * h; k++) {
    rgba[k * 4] = base.c[k * 3];
    rgba[k * 4 + 1] = base.c[k * 3 + 1];
    rgba[k * 4 + 2] = base.c[k * 3 + 2];
    rgba[k * 4 + 3] = 255;
  }
  return share;
}

/** Pixel size for a surface `sw` × `sh` metres. */
function pixels(sw: number, sh: number, pxPerM = SKIN_PX_PER_M, maxPx = SKIN_MAX_PX): [number, number] {
  const k = Math.min(pxPerM, maxPx / Math.max(sw, sh));
  return [Math.max(8, Math.round(sw * k)), Math.max(8, Math.round(sh * k))];
}

/**
 * The camera that sees a surface face-on, keeping only the slab around it,
 * and the surface's size (m). Walls: image right along the wall, up is up.
 * Floor and ceiling: over the room's bounds, image up toward −Z (north).
 */
export function surfaceView(room: Room, kind: SkinKind, wall = 0): { cam: THREE.OrthographicCamera; sw: number; sh: number } | null {
  const H = room.height;
  if (kind === 'wall') {
    const e = edge(room.outline, wall);
    if (e.length < 0.05) return null;
    const L = e.length;
    const cam = new THREE.OrthographicCamera(-L / 2, L / 2, H / 2, -H / 2, CAM_DIST - SLAB_FRONT, CAM_DIST + SLAB_BACK);
    const cx = e.a.x + e.dir.x * L / 2, cz = e.a.z + e.dir.z * L / 2;
    cam.position.set(cx - e.normal.x * CAM_DIST, H / 2, cz - e.normal.z * CAM_DIST);
    cam.up.set(0, 1, 0);
    cam.lookAt(cx, H / 2, cz);
    return { cam, sw: L, sh: H };
  }
  const xs = room.outline.map((p) => p.x), zs = room.outline.map((p) => p.z);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
  const sx = x1 - x0 + 0.02, sz = z1 - z0 + 0.02, mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
  const y = kind === 'floor' ? 0 : H;
  const toward = kind === 'floor' ? -1 : 1;
  const cam = new THREE.OrthographicCamera(-sx / 2, sx / 2, sz / 2, -sz / 2, CAM_DIST - SLAB_FRONT, CAM_DIST + SLAB_BACK);
  cam.position.set(mx, y - toward * CAM_DIST, mz);
  cam.up.set(0, 0, -1);
  cam.lookAt(mx, y, mz);
  return { cam, sw: sx, sh: sz };
}

/** Draw the scan through `cam`, fill the gaps, and make the canvas (null if too little was scanned). */
export async function bakeSurface(viewer: Viewer, cam: THREE.OrthographicCamera, w: number, h: number, minCoverage = MIN_COVERAGE): Promise<{ canvas: HTMLCanvasElement; coverage: number } | null> {
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();
  const rgba = await viewer.bakeScan(cam, w, h);
  if (!rgba) return null;
  const coverage = fillGaps(rgba, w, h);
  if (coverage < minCoverage) return null;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d')!.putImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, w, h), 0, 0);
  return { canvas, coverage };
}

/** Resolution of captures from the scan (for tiling materials): px per metre, longest side. */
export const CAPTURE_PX_PER_M = 400;
const CAPTURE_MAX_PX = 4096;

/**
 * A picture of one surface taken from the mesh scan (face-on, gaps filled),
 * to cut a tiling material from. Null without a mesh scan or if almost
 * nothing of the surface was scanned.
 */
export async function captureSurface(viewer: Viewer, room: Room, kind: SkinKind, wall = 0): Promise<{ canvas: HTMLCanvasElement; pxPerM: number } | null> {
  const v = surfaceView(room, kind, wall);
  if (!v || !viewer.hasScanMesh) return null;
  const [w, h] = pixels(v.sw, v.sh, CAPTURE_PX_PER_M, CAPTURE_MAX_PX);
  const img = await bakeSurface(viewer, v.cam, w, h, 0.02);
  return img ? { canvas: img.canvas, pxPerM: w / v.sw } : null;
}

/**
 * Copy the scan's colours onto each surface of `room`. Without a mesh scan
 * in the viewer, where too little of a surface was scanned, or where `skip`
 * says so (the surface has a tiling material), that surface is left out.
 */
export async function bakeRoomSkin(viewer: Viewer, room: Room, share?: WallShare, skip: (kind: SkinKind, wall?: number) => boolean = () => false): Promise<SkinPart[]> {
  const parts: SkinPart[] = [];
  if (room.outline.length < 3 || !viewer.hasScanMesh) return parts;
  const H = room.height;

  for (let i = 0; i < room.outline.length; i++) {
    if (skip('wall', i)) continue;
    const v = surfaceView(room, 'wall', i);
    if (!v) continue;
    const [w, h] = pixels(v.sw, v.sh);
    const img = await bakeSurface(viewer, v.cam, w, h);
    if (!img) continue;
    const geometry = decalGeometry(room, i, { u: 0, v: 0, w: v.sw, h: H }, wallOpenings(room, share, i), SKIN_INSET);
    projectUVs(geometry, v.cam);
    parts.push({ kind: 'wall', wall: i, geometry, ...img });
  }

  for (const kind of ['floor', 'ceiling'] as const) {
    if (skip(kind)) continue;
    const v = surfaceView(room, kind)!;
    const [w, h] = pixels(v.sw, v.sh);
    const img = await bakeSurface(viewer, v.cam, w, h);
    if (!img) continue;
    const geometry = capGeometry(room.outline, kind === 'floor' ? SKIN_INSET : H - SKIN_INSET, kind === 'floor');
    projectUVs(geometry, v.cam);
    parts.push({ kind, geometry, ...img });
  }
  return parts;
}

interface Entry {
  key: string;
  parts: SkinPart[];
  meshes: THREE.Mesh[];
  textures: THREE.Texture[];
  materials: THREE.Material[];
}

/**
 * Keeps the viewer's scan textures in step with the rooms that ask for them
 * (`room.scanTexture`). Rebakes a room shortly after it or the scan changes;
 * until then its old textures are hidden (they'd no longer fit).
 */
export class ScanSkinLayer {
  private entries = new Map<string, Entry>();
  private project: Project | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | null = null;
  private again = false;
  /** Called after a bake with the rooms that wanted scan textures but got none. */
  onResult: (bare: Room[]) => void = () => {};

  constructor(private viewer: Viewer) {}

  private keyOf(room: Room, project: Project, share?: WallShare): string {
    return JSON.stringify([
      room.outline,
      room.height,
      room.openings.map((o) => [o.wall, o.offset, o.width, o.sill, o.height]),
      share ? [...share.extra].map(([w, ops]) => [w, ops.map((o) => [o.offset, o.width, o.sill, o.height])]) : null,
      project.scans.map((s) => s.alignment),
      this.viewer.scanMeshVersion,
      // Surfaces with a tiling material don't get the scan texture.
      room.outline.map((_, i) => !!surfaceMaterial(project, room, 'wall', i)),
      !!surfaceMaterial(project, room, 'floor'),
      !!surfaceMaterial(project, room, 'ceiling'),
    ]);
  }

  sync(project: Project) {
    this.project = project;
    const shares = sharedWalls(project.rooms);
    for (const [id, e] of this.entries) {
      const room = project.rooms.find((r) => r.id === id);
      if (!room?.scanTexture) {
        this.drop(id);
        continue;
      }
      const fresh = e.key === this.keyOf(room, project, shares.get(id));
      for (const m of e.meshes) m.visible = fresh;
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.run(), 250);
  }

  /** Resolves once every room's textures match the current project and scan. */
  async ready(): Promise<void> {
    clearTimeout(this.timer);
    await this.run();
  }

  private run(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        await this.bakeStale();
      } while (this.again);
    })().finally(() => (this.running = null));
    return this.running;
  }

  private async bakeStale() {
    const project = this.project;
    if (!project) return;
    const shares = sharedWalls(project.rooms);
    const bare: Room[] = [];
    for (const room of project.rooms) {
      if (!room.scanTexture) continue;
      const share = shares.get(room.id);
      const key = this.keyOf(room, project, share);
      const e = this.entries.get(room.id);
      if (e?.key === key) {
        if (!e.parts.length) bare.push(room);
        continue;
      }
      const parts = await bakeRoomSkin(this.viewer, room, share, (kind, wall) => !!surfaceMaterial(project, room, kind, wall));
      // The project moved on while this baked: the next pass takes it.
      if (this.project !== project) {
        for (const p of parts) p.geometry.dispose();
        this.again = true;
        return;
      }
      this.drop(room.id);
      this.add(room.id, key, parts);
      if (!parts.length) bare.push(room);
    }
    this.onResult(bare);
  }

  private add(roomId: string, key: string, parts: SkinPart[]) {
    const entry: Entry = { key, parts, meshes: [], textures: [], materials: [] };
    for (const p of parts) {
      const tex = new THREE.CanvasTexture(p.canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 8;
      tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
      // Lit like the room's own surfaces; behind photos (smaller depth offset than theirs).
      const mat = new THREE.MeshStandardNodeMaterial({
        map: tex,
        roughness: 0.9,
        metalness: 0,
        polygonOffset: true,
        polygonOffsetFactor: -0.5,
        polygonOffsetUnits: -2,
      });
      mat.opacityNode = step(positionWorld.y, this.viewer.cutUniform);
      mat.alphaTest = 0.5;
      const mesh = new THREE.Mesh(p.geometry, mat);
      mesh.name = `scan texture ${p.kind}${p.wall !== undefined ? ` ${p.wall + 1}` : ''}`;
      mesh.receiveShadow = true;
      mesh.userData.roomId = roomId;
      this.viewer.skins.add(mesh);
      entry.meshes.push(mesh);
      entry.textures.push(tex);
      entry.materials.push(mat);
    }
    this.entries.set(roomId, entry);
  }

  private drop(roomId: string) {
    const e = this.entries.get(roomId);
    if (!e) return;
    for (const m of e.meshes) this.viewer.skins.remove(m);
    for (const p of e.parts) p.geometry.dispose();
    for (const t of e.textures) t.dispose();
    for (const m of e.materials) m.dispose();
    this.entries.delete(roomId);
  }

  /** A room's current textured surfaces (for export), after any pending bake. */
  async partsFor(roomId: string): Promise<SkinPart[]> {
    await this.ready();
    return this.entries.get(roomId)?.parts ?? [];
  }
}
