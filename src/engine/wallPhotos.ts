// Photos projected onto walls (corner-pin projection).
//
// Each WallImage is drawn as a thin decal: a mesh 1 mm in front of the wall's
// inner face covering its rectangle, with holes where doors and windows are,
// so the wall itself never changes. The decal's texture coordinates run 0..1
// over the rectangle; a per-pixel homography (from the four pins) takes them
// into the photo, so the photo comes out straight and the preview follows the
// pins live while they're dragged. Export bakes the same mapping into a flat
// JPEG on the CPU (bakeWallImage).
import * as THREE from 'three/webgpu';
import { clamp, dot, float, max, mix, positionWorld, step, texture, uniform, uv, vec3, vec4 } from 'three/tsl';
import { edge } from '../model/geometry';
import { squareToQuad, type Mat3 } from '../model/homography';
import { imageBitmap } from '../model/images';
import type { Opening, Project, Room, WallImage, WallRect } from '../model/types';
import { sharedWalls, wallOpenings, type WallShare } from './roomMesh';
import type { Viewer } from './viewer';

/** How far in front of the wall face decals sit (m). */
export const DECAL_INSET = 0.001;

/** The part of the wall a photo covers: its rectangle, or the whole wall. */
export function wallRect(room: Room, w: Pick<WallImage, 'wall' | 'rect'>): WallRect {
  if (w.rect) return w.rect;
  return { u: 0, v: 0, w: edge(room.outline, w.wall).length, h: room.height };
}

/** A photo's wall exists (walls can be removed after a photo was pinned). */
export function photoValid(project: Project, w: WallImage): Room | null {
  const room = project.rooms.find((r) => r.id === w.roomId);
  return room && w.wall < room.outline.length && room.outline.length >= 3 ? room : null;
}

/**
 * The decal mesh: the rectangle on wall `wall`'s inner face, minus the
 * openings, `inset` metres into the room, facing into the room. UVs are 0..1
 * over the rectangle (v up).
 */
export function decalGeometry(room: Room, wall: number, rect: WallRect, openings: Opening[], inset = DECAL_INSET): THREE.BufferGeometry {
  const e = edge(room.outline, wall);
  const u0 = rect.u, u1 = rect.u + rect.w, v0 = rect.v, v1 = rect.v + rect.h;
  const holes = openings
    .map((o) => ({ a: o.offset - o.width / 2, b: o.offset + o.width / 2, lo: o.sill, hi: o.sill + o.height }))
    .filter((h) => h.b > u0 && h.a < u1 && h.hi > v0 && h.lo < v1);
  const cuts = (vals: number[], lo: number, hi: number) =>
    [...new Set([lo, hi, ...vals.filter((x) => x > lo + 1e-4 && x < hi - 1e-4)].map((x) => +x.toFixed(5)))].sort((a, b) => a - b);
  const us = cuts(holes.flatMap((h) => [h.a, h.b]), u0, u1);
  const vs = cuts(holes.flatMap((h) => [h.lo, h.hi]), v0, v1);

  const pos: number[] = [];
  const uvs: number[] = [];
  const nrm: number[] = [];
  const P = (u: number, v: number) => {
    pos.push(e.a.x + e.dir.x * u - e.normal.x * inset, v, e.a.z + e.dir.z * u - e.normal.z * inset);
    uvs.push((u - u0) / rect.w, (v - v0) / rect.h);
    nrm.push(-e.normal.x, 0, -e.normal.z);
  };
  for (let i = 0; i + 1 < us.length; i++) {
    for (let j = 0; j + 1 < vs.length; j++) {
      const cu = (us[i] + us[i + 1]) / 2, cv = (vs[j] + vs[j + 1]) / 2;
      if (holes.some((h) => cu > h.a && cu < h.b && cv > h.lo && cv < h.hi)) continue;
      const [a, b, c, d] = [[us[i], vs[j]], [us[i + 1], vs[j]], [us[i + 1], vs[j + 1]], [us[i], vs[j + 1]]];
      // Counter-clockwise seen from inside the room (u to the right, v up).
      for (const [u, v] of [a, b, c, a, c, d]) P(u, v);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  return g;
}

/** Openings to cut out of a photo on a wall (the room's own and those of a neighbour sharing it). */
export function photoOpenings(room: Room, wall: number, share?: WallShare): Opening[] {
  return wallOpenings(room, share, wall);
}

const LUMA = vec3(0.2126, 0.7152, 0.0722);

/** sRGB byte to linear 0..1. */
const LINEAR = Float32Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
});

const LEVEL_PX = 32;

/** A photo's textures: the image, and a tiny blurred copy for brightness evening. */
export interface PhotoTextures {
  tex: THREE.Texture;
  low: THREE.Texture;
  /** Mean luminance of the low copy (linear). */
  avg: number;
  /** Low copy's pixels (sRGB bytes) for the CPU bake. */
  lowData: ImageData;
}

/** The small copy used to even out brightness, and its mean luminance (linear). */
function lowCopy(bmp: ImageBitmap): { canvas: HTMLCanvasElement; data: ImageData; avg: number } {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = LEVEL_PX;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  // Two steps down so it's an average, not a sample.
  const mid = document.createElement('canvas');
  mid.width = mid.height = LEVEL_PX * 4;
  mid.getContext('2d')!.drawImage(bmp, 0, 0, mid.width, mid.height);
  ctx.filter = 'blur(2px)';
  ctx.drawImage(mid, 0, 0, LEVEL_PX, LEVEL_PX);
  const data = ctx.getImageData(0, 0, LEVEL_PX, LEVEL_PX);
  let s = 0;
  for (let k = 0; k < data.data.length; k += 4) s += 0.2126 * LINEAR[data.data[k]] + 0.7152 * LINEAR[data.data[k + 1]] + 0.0722 * LINEAR[data.data[k + 2]];
  return { canvas, data, avg: s / (LEVEL_PX * LEVEL_PX) };
}

interface Entry {
  mesh: THREE.Mesh;
  /** Unlit, drawn over the scan: the wall view, for lining the photo up. */
  mat: THREE.MeshBasicNodeMaterial;
  /** Lit and shadowed like the walls: the 3D view and play (and what export uses). */
  lit: THREE.MeshStandardNodeMaterial;
  H: { value: THREE.Matrix3 };
  level: { value: number };
  opacity: { value: number };
  geoKey: string;
  imageId: string;
}

/** Keeps the viewer's decals in step with the project's wall photos. */
export class WallPhotoLayer {
  private entries = new Map<string, Entry>();
  private textures = new Map<string, Promise<PhotoTextures | null>>();
  private last: Project | null = null;
  private onTop = false;
  /** Called when a photo's image is missing from this browser. */
  onMissing: (w: WallImage) => void = () => {};

  constructor(private viewer: Viewer) {}

  private texturesFor(imageId: string): Promise<PhotoTextures | null> {
    let p = this.textures.get(imageId);
    if (!p) {
      p = imageBitmap(imageId).then((bmp) => {
        if (!bmp) return null;
        const tex = new THREE.Texture(bmp);
        tex.flipY = false; // sampled with y down, like the pins
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 8;
        tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.needsUpdate = true;
        const lc = lowCopy(bmp);
        const low = new THREE.CanvasTexture(lc.canvas);
        low.flipY = false;
        low.colorSpace = THREE.SRGBColorSpace;
        low.wrapS = low.wrapT = THREE.ClampToEdgeWrapping;
        return { tex, low, avg: lc.avg, lowData: lc.data };
      });
      this.textures.set(imageId, p);
    }
    return p;
  }

  sync(project: Project) {
    this.last = project;
    const shares = sharedWalls(project.rooms);
    const keep = new Set<string>();
    for (const w of project.wallImages) {
      const room = photoValid(project, w);
      if (!room) continue;
      keep.add(w.id);
      const rect = wallRect(room, w);
      const ops = photoOpenings(room, w.wall, shares.get(room.id));
      const e = edge(room.outline, w.wall);
      const geoKey = JSON.stringify([rect, ops.map((o) => [o.offset, o.width, o.sill, o.height]), e.a, e.b]);
      let entry = this.entries.get(w.id);
      if (entry && entry.imageId !== w.imageId) {
        this.drop(w.id);
        entry = undefined;
      }
      if (!entry) {
        this.create(w, decalGeometry(room, w.wall, rect, ops), geoKey);
        continue;
      }
      if (entry.geoKey !== geoKey) {
        entry.mesh.geometry.dispose();
        entry.mesh.geometry = decalGeometry(room, w.wall, rect, ops);
        entry.geoKey = geoKey;
      }
      this.setUniforms(entry, w);
    }
    for (const id of [...this.entries.keys()]) if (!keep.has(id)) this.drop(id);
  }

  /**
   * Wall view: unlit and drawn over everything (the scan's furniture and
   * picture frames stand in front of the wall), so the photo can be lined up
   * with the scan. Elsewhere: lit, shadowed and depth-tested like the walls.
   */
  setOnTop(on: boolean) {
    this.onTop = on;
    for (const e of this.entries.values()) this.applyOnTop(e);
  }

  private applyOnTop(e: Entry) {
    e.mesh.renderOrder = this.onTop ? 8 : 0;
    e.mesh.material = this.onTop ? e.mat : e.lit;
  }

  private setUniforms(entry: Entry, w: WallImage) {
    const m = squareToQuad(w.pins);
    entry.H.value.set(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]);
    entry.level.value = w.levelling;
    entry.opacity.value = w.opacity ?? 1;
    const t = entry.opacity.value < 0.999;
    for (const m of [entry.mat, entry.lit]) {
      if (m.transparent === t) continue;
      m.transparent = t;
      m.depthWrite = !t;
      m.needsUpdate = true;
    }
  }

  private create(w: WallImage, geo: THREE.BufferGeometry, geoKey: string) {
    const H = uniform(new THREE.Matrix3());
    const level = uniform(0);
    const opacity = uniform(1);
    const offset = { polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 };
    const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.FrontSide, toneMapped: false, depthTest: false, ...offset });
    // Like the export's material: the photo is the surface colour, under the scene's lights.
    const lit = new THREE.MeshStandardNodeMaterial({ side: THREE.FrontSide, roughness: 0.9, metalness: 0, ...offset });
    const mesh = new THREE.Mesh(geo, lit);
    mesh.name = 'wall photo';
    mesh.userData.wallImageId = w.id;
    mesh.userData.roomId = w.roomId; // focus mode keeps a room's photos with it
    mesh.receiveShadow = true; // the wall behind casts; a 1 mm sliver needn't
    mesh.visible = false; // until the image has loaded
    const entry: Entry = { mesh, mat, lit, H: H as unknown as Entry['H'], level: level as unknown as Entry['level'], opacity: opacity as unknown as Entry['opacity'], geoKey, imageId: w.imageId };
    this.entries.set(w.id, entry);
    this.viewer.decals.add(mesh);
    this.setUniforms(entry, w);
    this.applyOnTop(entry);
    this.texturesFor(w.imageId).then((t) => {
      if (this.entries.get(w.id) !== entry) return;
      if (!t) {
        this.onMissing(w);
        return;
      }
      const color = photoColor(t, H, level);
      const alpha = opacity.mul(step(positionWorld.y, this.viewer.cutUniform));
      for (const m of [mat, lit]) {
        m.colorNode = color;
        m.opacityNode = alpha;
        m.alphaTest = 0.001;
        m.needsUpdate = true;
      }
      mesh.visible = true;
    });
  }

  private drop(id: string) {
    const e = this.entries.get(id);
    if (!e) return;
    this.viewer.decals.remove(e.mesh);
    e.mesh.geometry.dispose();
    e.mat.dispose();
    e.lit.dispose();
    this.entries.delete(id);
  }

  /** Textures for a photo (for the pin editor and the export bake). */
  photoTextures(imageId: string) {
    return this.texturesFor(imageId);
  }

  get project() {
    return this.last;
  }
}

/**
 * The colour of a pinned photo at this fragment: its uv (0..1 over the
 * pinned rectangle, v up) goes through the homography `H` into the photo,
 * evened out by `level` like the export bake.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function photoColor(t: PhotoTextures, H: any, level: any, blurred = false) {
  // Photo coordinates (x right, y down) of this fragment.
  const q = H.mul(vec3(uv(), 1));
  const st = clamp(q.xy.div(q.z), 0, 1);
  const c = texture(blurred ? t.low : t.tex, st);
  const lowL = max(dot(texture(t.low, st).rgb, LUMA), float(0.02));
  const k = mix(float(1), float(t.avg).div(lowL), level);
  return vec4(c.rgb.mul(k), 1);
}

/** The photo's pixels (decoded once per image: tile bakes resample it often). */
const sourcePixels = new WeakMap<ImageBitmap, ImageData>();
const lowCopies = new WeakMap<ImageBitmap, ReturnType<typeof lowCopy>>();

function pixelsOf(bmp: ImageBitmap): ImageData {
  let d = sourcePixels.get(bmp);
  if (!d) {
    const src = document.createElement('canvas');
    src.width = bmp.width;
    src.height = bmp.height;
    const ctx = src.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(bmp, 0, 0);
    d = ctx.getImageData(0, 0, bmp.width, bmp.height);
    sourcePixels.set(bmp, d);
  }
  return d;
}

const TO_SRGB = (() => {
  const t = new Uint8Array(4096);
  for (let i = 0; i < 4096; i++) {
    const c = i / 4095;
    t[i] = Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055));
  }
  return t;
})();

/** A region of the pins' unit square: u to the right, v up (0..1 is the pinned quad). */
export interface QuadRegion {
  u0: number;
  u1: number;
  v0: number;
  v1: number;
}

/**
 * Straighten part of a pinned photo: a `wPx` × `hPx` image of `region` of the
 * pins' unit square (top row at v1). Bilinear sampling; outside the photo the
 * edge pixels repeat. `levelling` evens out brightness like the preview does.
 */
export function straighten(bmp: ImageBitmap, pins: [number, number][], levelling: number, wPx: number, hPx: number, region: QuadRegion = { u0: 0, u1: 1, v0: 0, v1: 1 }): ImageData {
  const sw = bmp.width, sh = bmp.height;
  const s = pixelsOf(bmp).data;
  let low: ReturnType<typeof lowCopy> | null = null;
  if (levelling > 0) {
    low = lowCopies.get(bmp) ?? lowCopy(bmp);
    lowCopies.set(bmp, low);
  }
  const img = new ImageData(wPx, hPx);
  const d = img.data;
  const m: Mat3 = squareToQuad(pins);
  const sample = (data: Uint8ClampedArray, w: number, h: number, x: number, y: number, ch: number) => {
    const fx = Math.min(w - 1, Math.max(0, x * w - 0.5)), fy = Math.min(h - 1, Math.max(0, y * h - 0.5));
    const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
    const tx = fx - x0, ty = fy - y0;
    const a = data[(y0 * w + x0) * 4 + ch], b = data[(y0 * w + x1) * 4 + ch], c = data[(y1 * w + x0) * 4 + ch], e = data[(y1 * w + x1) * 4 + ch];
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + e * tx) * ty;
  };
  const { u0, u1, v0, v1 } = region;
  for (let j = 0; j < hPx; j++) {
    const v = v1 - ((j + 0.5) / hPx) * (v1 - v0);
    for (let i = 0; i < wPx; i++) {
      const u = u0 + ((i + 0.5) / wPx) * (u1 - u0);
      const w = m[6] * u + m[7] * v + m[8];
      const x = Math.min(1, Math.max(0, (m[0] * u + m[1] * v + m[2]) / w));
      const y = Math.min(1, Math.max(0, (m[3] * u + m[4] * v + m[5]) / w));
      const o = (j * wPx + i) * 4;
      let r = sample(s, sw, sh, x, y, 0), g = sample(s, sw, sh, x, y, 1), b = sample(s, sw, sh, x, y, 2);
      if (low) {
        const L = (ch: number) => LINEAR[Math.round(sample(low!.data.data, LEVEL_PX, LEVEL_PX, x, y, ch))];
        const lowL = Math.max(0.02, 0.2126 * L(0) + 0.7152 * L(1) + 0.0722 * L(2));
        const k = 1 + (low.avg / lowL - 1) * levelling;
        const lin = (c: number) => Math.min(4095, Math.round(Math.min(1, LINEAR[Math.round(c)] * k) * 4095));
        r = TO_SRGB[lin(r)];
        g = TO_SRGB[lin(g)];
        b = TO_SRGB[lin(b)];
      }
      d[o] = r;
      d[o + 1] = g;
      d[o + 2] = b;
      d[o + 3] = 255;
    }
  }
  return img;
}

/**
 * Straighten a pinned photo into a flat image of the wall rectangle, `wPx` ×
 * `hPx`, top row at the top of the rectangle.
 */
export function bakeWallImage(bmp: ImageBitmap, pins: [number, number][], levelling: number, wPx: number, hPx: number): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = wPx;
  out.height = hPx;
  out.getContext('2d')!.putImageData(straighten(bmp, pins, levelling, wPx, hPx), 0, 0);
  return out;
}
