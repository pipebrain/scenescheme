// Tiling materials (step 2): a patch of a photo, straightened and made to
// repeat without seams, laid over a room's floor, ceiling or walls.
//
// The tile: the four pins mark one tile in the photo. It's straightened like
// a wall photo (same homography), with a margin beyond its right and bottom
// edges; then each edge band is cross-faded with what continues past the
// opposite edge, so the last column runs on into the first and the last row
// into the first. Real continuation (the next plank, the next tile) blends far
// better than a mirrored or shifted copy.
//
// Laying it: each surface with a material gets a thin decal just in front of
// it (like the scan texture: walls with holes at the openings, floor and
// ceiling as the room's outline). Its UVs are the surface's own coordinates
// in metres (walls: along the wall and up; floor and ceiling: plan X and −Z,
// so north is up), turned and shifted per surface and divided by the tile's
// size, with the texture repeating. The export uses the same geometry, so the
// tiling in Blender matches.
import * as THREE from 'three/webgpu';
import { positionWorld, step } from 'three/tsl';
import { edge } from '../model/geometry';
import { imageBitmap } from '../model/images';
import type { Project, Room, SurfaceMaterial, TileMaterial } from '../model/types';
import { capGeometry, sharedWalls, wallOpenings, type WallShare } from './roomMesh';
import type { Viewer } from './viewer';
import { decalGeometry, straighten } from './wallPhotos';

/** Tile resolution: pixels per metre, and the longest side (px) in the app and in the export. */
const TILE_PX_PER_M = 2000;
export const TILE_MAX_PX = 1024;
export const TILE_EXPORT_MAX_PX = 2048;
/** Decals sit this far in front of their surface: like the scan texture, behind photos (1 mm). */
const TILE_INSET = 0.0005;

/** Pixel size of a tile of `size` metres. */
export function tilePixels(size: [number, number], maxPx = TILE_MAX_PX): [number, number] {
  const k = Math.min(TILE_PX_PER_M, maxPx / Math.max(size[0], size[1]));
  return [Math.max(16, Math.round(size[0] * k)), Math.max(16, Math.round(size[1] * k))];
}

const smooth = (t: number) => t * t * (3 - 2 * t);

/**
 * Bake a material's tile: straightened, evened out, and blended at its edges
 * so it repeats seamlessly. Top row at the top of the tile.
 */
export function bakeTile(bmp: ImageBitmap, m: Pick<TileMaterial, 'pins' | 'size' | 'levelling' | 'blend'>, maxPx = TILE_MAX_PX): HTMLCanvasElement {
  const [W, H] = tilePixels(m.size, maxPx);
  const b = Math.min(0.5, Math.max(0, m.blend));
  const M = Math.round(W * b), N = Math.round(H * b);
  // The tile plus M columns past its right edge and N rows below its bottom.
  const E = straighten(bmp, m.pins, m.levelling, W + M, H + N, { u0: 0, u1: 1 + M / W, v0: -N / H, v1: 1 }).data;
  const EW = W + M;
  // Across: the first M columns fade in from the continuation past the right edge.
  const A = new Float32Array(W * (H + N) * 3);
  for (let j = 0; j < H + N; j++) {
    for (let i = 0; i < W; i++) {
      const o = (j * W + i) * 3, e = (j * EW + i) * 4;
      if (i < M) {
        const t = smooth((i + 0.5) / M), f = (j * EW + i + W) * 4;
        for (let c = 0; c < 3; c++) A[o + c] = E[f + c] * (1 - t) + E[e + c] * t;
      } else {
        for (let c = 0; c < 3; c++) A[o + c] = E[e + c];
      }
    }
  }
  // Up and down: the first N rows fade in from the continuation below the bottom edge.
  const out = new ImageData(W, H);
  const d = out.data;
  for (let j = 0; j < H; j++) {
    const t = j < N ? smooth((j + 0.5) / N) : 1;
    for (let i = 0; i < W; i++) {
      const o = (j * W + i) * 4, a = (j * W + i) * 3, f = ((j + H) * W + i) * 3;
      for (let c = 0; c < 3; c++) d[o + c] = t < 1 ? A[f + c] * (1 - t) + A[a + c] * t : A[a + c];
      d[o + 3] = 255;
    }
  }
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  canvas.getContext('2d')!.putImageData(out, 0, 0);
  return canvas;
}

/** What a tile bake depends on (its size only through its proportions and pixels). */
export const tileKey = (m: TileMaterial, maxPx = TILE_MAX_PX) => JSON.stringify([m.imageId, m.pins, tilePixels(m.size, maxPx), m.levelling, m.blend]);

const tileCache = new Map<string, Promise<HTMLCanvasElement | null>>();

/** A material's baked tile (shared by the 3D view and the material editor; the last few are kept). */
export function tileFor(m: TileMaterial): Promise<HTMLCanvasElement | null> {
  const key = tileKey(m);
  let p = tileCache.get(key);
  if (!p) {
    p = imageBitmap(m.imageId).then((bmp) => (bmp ? bakeTile(bmp, m) : null));
    tileCache.set(key, p);
    while (tileCache.size > 12) tileCache.delete(tileCache.keys().next().value!);
  }
  return p;
}

/** Pins for a square of `side` pixels in the middle of a `w` × `h` image: a starting tile. */
export function centredPins(w: number, h: number, side: number): [number, number][] {
  const hw = side / 2 / w, hh = side / 2 / h;
  return [[0.5 - hw, 0.5 + hh], [0.5 + hw, 0.5 + hh], [0.5 + hw, 0.5 - hh], [0.5 - hw, 0.5 - hh]];
}

/** The size of the quad the pins mark in a capture (m), from its pixels per metre. */
export function captureSize(pins: [number, number][], imgW: number, imgH: number, pxPerM: number): [number, number] {
  const px = (i: number) => [pins[i][0] * imgW, pins[i][1] * imgH];
  const len = (a: number, b: number) => Math.hypot(px(a)[0] - px(b)[0], px(a)[1] - px(b)[1]);
  const w = (len(0, 1) + len(3, 2)) / 2 / pxPerM, h = (len(0, 3) + len(1, 2)) / 2 / pxPerM;
  return [+Math.max(0.01, w).toFixed(3), +Math.max(0.01, h).toFixed(3)];
}

// ------------------------------------------------------------ surfaces

export type SurfaceKind = 'floor' | 'ceiling' | 'wall';

/** The material on a surface of a room, if it has one (and the material exists). */
export function surfaceMaterial(project: Pick<Project, 'materials'>, room: Room, kind: SurfaceKind, wall?: number): { sm: SurfaceMaterial; mat: TileMaterial } | null {
  const m = room.materials;
  if (!m) return null;
  let sm: SurfaceMaterial | null | undefined;
  if (kind === 'wall') {
    const own = m.wall?.[wall!];
    sm = own !== undefined ? own : m.walls;
  } else sm = m[kind];
  const mat = sm ? project.materials.find((x) => x.id === sm!.materialId) : undefined;
  return sm && mat ? { sm, mat } : null;
}

/**
 * Give a surface decal its tiling UVs. `st` maps a vertex to the surface's
 * coordinates in metres; the pattern is shifted, turned and divided by the tile size.
 */
function layUVs(g: THREE.BufferGeometry, st: (i: number) => [number, number], sm: SurfaceMaterial, size: [number, number]) {
  const pos = g.getAttribute('position');
  const uv = new Float32Array(pos.count * 2);
  const a = (-sm.rotation * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  for (let i = 0; i < pos.count; i++) {
    const [x, y] = st(i);
    const dx = x - sm.offset[0], dy = y - sm.offset[1];
    uv[i * 2] = (c * dx - s * dy) / size[0];
    uv[i * 2 + 1] = (s * dx + c * dy) / size[1];
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

/** One surface of a room with a material: its decal geometry (UVs laid) and what's on it. */
export interface TilePart {
  kind: SurfaceKind;
  wall?: number;
  geometry: THREE.BufferGeometry;
  material: TileMaterial;
  surface: SurfaceMaterial;
}

/** Decals for every surface of `room` that has a material. */
export function roomTileParts(project: Pick<Project, 'materials'>, room: Room, share?: WallShare): TilePart[] {
  const parts: TilePart[] = [];
  if (room.outline.length < 3 || !room.materials) return parts;
  const H = room.height;
  for (let i = 0; i < room.outline.length; i++) {
    const hit = surfaceMaterial(project, room, 'wall', i);
    if (!hit) continue;
    const L = edge(room.outline, i).length;
    if (L < 0.01) continue;
    const g = decalGeometry(room, i, { u: 0, v: 0, w: L, h: H }, wallOpenings(room, share, i), TILE_INSET);
    // decalGeometry's UVs are 0..1 over the wall: back to metres along it and up.
    const uv0 = g.getAttribute('uv');
    layUVs(g, (k) => [uv0.getX(k) * L, uv0.getY(k) * H], hit.sm, hit.mat.size);
    parts.push({ kind: 'wall', wall: i, geometry: g, material: hit.mat, surface: hit.sm });
  }
  for (const kind of ['floor', 'ceiling'] as const) {
    const hit = surfaceMaterial(project, room, kind);
    if (!hit) continue;
    const g = capGeometry(room.outline, kind === 'floor' ? TILE_INSET : H - TILE_INSET, kind === 'floor');
    const pos = g.getAttribute('position');
    layUVs(g, (k) => [pos.getX(k), -pos.getZ(k)], hit.sm, hit.mat.size);
    parts.push({ kind, geometry: g, material: hit.mat, surface: hit.sm });
  }
  return parts;
}

interface MatEntry {
  key: string | null;
  mat: THREE.MeshStandardNodeMaterial;
  tex: THREE.CanvasTexture | null;
  timer?: ReturnType<typeof setTimeout>;
}

/** Keeps the viewer's material decals in step with the project. */
export class TileLayer {
  private rooms = new Map<string, { key: string; meshes: THREE.Mesh[] }>();
  private mats = new Map<string, MatEntry>();

  constructor(private viewer: Viewer) {}

  private matFor(m: TileMaterial): THREE.MeshStandardNodeMaterial {
    let e = this.mats.get(m.id);
    if (!e) {
      const mat = new THREE.MeshStandardNodeMaterial({
        roughness: 0.85,
        metalness: 0,
        polygonOffset: true,
        polygonOffsetFactor: -0.5,
        polygonOffsetUnits: -2,
      });
      mat.opacityNode = step(positionWorld.y, this.viewer.cutUniform);
      mat.alphaTest = 0.5;
      mat.visible = false; // until its tile is baked
      e = { key: null, mat, tex: null };
      this.mats.set(m.id, e);
    }
    const key = tileKey(m);
    if (e.key !== key) {
      const first = e.key === null;
      e.key = key;
      const entry = e;
      // While pins or sliders are dragged, bake once things pause (the old tile stays meanwhile).
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => tileFor(m).then((canvas) => {
        if (entry.key !== key || !canvas) return;
        entry.tex?.dispose();
        const tex = new THREE.CanvasTexture(canvas);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
        tex.anisotropy = 8;
        entry.tex = tex;
        entry.mat.map = tex;
        entry.mat.visible = true;
        entry.mat.needsUpdate = true;
      }), first ? 0 : 150);
    }
    return e.mat;
  }

  sync(project: Project) {
    const shares = sharedWalls(project.rooms);
    // Materials in use: keep their tiles in step with their pins, blend and so on.
    const inUse = new Set<string>();
    for (const r of project.rooms) {
      const m = r.materials;
      if (!m) continue;
      for (const sm of [m.floor, m.ceiling, m.walls, ...Object.values(m.wall ?? {})]) if (sm) inUse.add(sm.materialId);
    }
    for (const m of project.materials) if (inUse.has(m.id)) this.matFor(m);
    const sizes = project.materials.filter((m) => inUse.has(m.id)).map((m) => [m.id, m.size]);
    for (const room of project.rooms) {
      const share = shares.get(room.id);
      const key = JSON.stringify([room.outline, room.height, room.openings, share ? [...share.extra] : null, room.materials ?? null, room.materials ? sizes : null]);
      if (this.rooms.get(room.id)?.key === key) continue;
      this.dropRoom(room.id);
      const meshes = roomTileParts(project, room, share).map((p) => {
        const mesh = new THREE.Mesh(p.geometry, this.matFor(p.material));
        mesh.name = `material ${p.kind}${p.wall !== undefined ? ` ${p.wall + 1}` : ''}`;
        mesh.receiveShadow = true;
        mesh.userData.roomId = room.id; // focus mode keeps a room's materials with it
        this.viewer.skins.add(mesh);
        return mesh;
      });
      this.rooms.set(room.id, { key, meshes });
    }
    for (const id of [...this.rooms.keys()]) if (!project.rooms.some((r) => r.id === id)) this.dropRoom(id);
    for (const [id, e] of this.mats) {
      if (inUse.has(id)) continue;
      clearTimeout(e.timer);
      e.tex?.dispose();
      e.mat.dispose();
      this.mats.delete(id);
    }
  }

  private dropRoom(id: string) {
    const r = this.rooms.get(id);
    if (!r) return;
    for (const m of r.meshes) {
      this.viewer.skins.remove(m);
      m.geometry.dispose();
    }
    this.rooms.delete(id);
  }
}
