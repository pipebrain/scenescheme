// The sky: surfaces marked with the Sky material, the background in play
// mode, and the sky room.
//
// 2D sky: an equirectangular panorama looked up by the direction from the
// camera to the point drawn, so a sky surface is a window onto something
// infinitely far away (no parallax), and the background dome (any shape will
// do: only the direction counts) matches it exactly at its edges.
//
// 3D sky (a sky room): a room of the project built at 1/scale. In play it's
// drawn first, from a camera at the player's position ÷ scale, turned the same
// way; then the world is drawn over it with sky surfaces writing depth only, so
// the sky room shows through them and through windows and doorways. The sky
// room's own sky surfaces show the panorama: one level, never a sky room
// inside a sky room.
import * as THREE from 'three/webgpu';
import { cameraPosition, cos, equirectUV, normalize, positionWorld, sin, step, texture, uniform, vec3 } from 'three/tsl';
import { edge, pointInPolygon } from '../model/geometry';
import { imageBitmap } from '../model/images';
import { centroid } from '../model/cluster';
import { SKY_MATERIAL, type FeatureFree, type Project, type Room, type Sky, type SurfaceMaterial } from '../model/types';
import { capGeometry, sharedWalls, wallOpenings, type WallShare } from './roomMesh';
import { onWall } from './features';
import type { Viewer } from './viewer';
import { decalGeometry } from './wallPhotos';

/** Sky decals sit this far in front of their surface, like tiling materials (behind photos). */
const SKY_INSET = 0.0005;
/** Default scale of a sky room: a metre in it stands for 16 outside (as Source-engine 3D skyboxes). */
export const SKY_SCALE = 16;
/** Eye height used when a sky surface is baked for export (m). */
const EYE = 1.6;

export type SkyKind = 'floor' | 'ceiling' | 'wall';

/** Does this surface of `room` show the sky? */
export function isSkySurface(room: Room, kind: SkyKind, wall?: number): SurfaceMaterial | null {
  const m = room.materials;
  if (!m) return null;
  let sm: SurfaceMaterial | null | undefined;
  if (kind === 'wall') {
    const own = m.wall?.[wall!];
    sm = own !== undefined ? own : m.walls;
  } else sm = m[kind];
  return sm?.materialId === SKY_MATERIAL ? sm : null;
}

export interface SkyPart {
  kind: SkyKind;
  wall?: number;
  geometry: THREE.BufferGeometry;
}

/** Decals for every surface of `room` that shows the sky (walls with holes at their openings). */
export function roomSkyParts(room: Room, share?: WallShare): SkyPart[] {
  const parts: SkyPart[] = [];
  if (room.outline.length < 3 || !room.materials) return parts;
  for (let i = 0; i < room.outline.length; i++) {
    if (!isSkySurface(room, 'wall', i)) continue;
    const L = edge(room.outline, i).length;
    if (L < 0.01) continue;
    parts.push({ kind: 'wall', wall: i, geometry: decalGeometry(room, i, { u: 0, v: 0, w: L, h: room.height }, wallOpenings(room, share, i), SKY_INSET) });
  }
  for (const kind of ['floor', 'ceiling'] as const) {
    if (!isSkySurface(room, kind)) continue;
    parts.push({ kind, geometry: capGeometry(room.outline, kind === 'floor' ? SKY_INSET : room.height - SKY_INSET, kind === 'floor') });
  }
  return parts;
}

/** How many surfaces show the sky (each wall counted on its own). */
export function skySurfaceCount(project: Project): number {
  let n = 0;
  for (const r of project.rooms) {
    if (!r.materials) continue;
    for (let i = 0; i < r.outline.length; i++) if (isSkySurface(r, 'wall', i)) n++;
    if (isSkySurface(r, 'floor')) n++;
    if (isSkySurface(r, 'ceiling')) n++;
  }
  return n;
}

/** Anything in the project shows the sky (a sky surface, or a sky room). */
export function usesSky(project: Project): boolean {
  if (project.sky?.roomId && project.rooms.some((r) => r.id === project.sky!.roomId)) return true;
  return project.rooms.some((r) => {
    const m = r.materials;
    return !!m && [m.floor, m.ceiling, m.walls, ...Object.values(m.wall ?? {})].some((s) => s?.materialId === SKY_MATERIAL);
  });
}

/** The sky room, if the project has one. */
export function skyRoom(project: Project): Room | undefined {
  const id = project.sky?.roomId;
  return id ? project.rooms.find((r) => r.id === id && r.outline.length >= 3) : undefined;
}

/** What stands in the sky room: its models and features (by where they are). */
export function skyMembers(project: Project): { room: Room; objects: Set<string>; features: Set<string> } | null {
  const room = skyRoom(project);
  if (!room) return null;
  const inRoom = (x: number, z: number) => pointInPolygon({ x, z }, room.outline);
  const objects = new Set(project.objects.filter((o) => inRoom(o.position.x, o.position.z)).map((o) => o.id));
  const features = new Set(
    (project.features ?? [])
      .filter((f) => (onWall(f) ? f.host.roomId === room.id : inRoom((f.host as FeatureFree).position.x, (f.host as FeatureFree).position.z)))
      .map((f) => f.id),
  );
  return { room, objects, features };
}

/** The project without its sky room and what stands in it: the world play walks in. */
export function withoutSkyRoom(project: Project): Project {
  const m = skyMembers(project);
  if (!m) return project;
  return {
    ...project,
    rooms: project.rooms.filter((r) => r.id !== m.room.id),
    portals: project.portals.filter((x) => x.a.roomId !== m.room.id && x.b.roomId !== m.room.id),
    objects: project.objects.filter((o) => !m.objects.has(o.id)),
    features: (project.features ?? []).filter((f) => !m.features.has(f.id)),
  };
}

/**
 * The camera position in the sky room for a position in the world: the
 * world's origin is at the sky room's middle, `height` above its floor.
 */
export function skyOrigin(project: Project): { origin: THREE.Vector3; scale: number } | null {
  const room = skyRoom(project);
  if (!room) return null;
  const c = centroid(room.outline);
  return { origin: new THREE.Vector3(c.x, project.sky?.height ?? 0, c.z), scale: Math.max(1, project.sky?.scale ?? SKY_SCALE) };
}

// ------------------------------------------------------------ the panorama

/**
 * A plain painted sky (no photo): deep blue overhead, pale at the horizon, a
 * soft grey-green ground below. Equirectangular, 2:1.
 */
export function paintedSky(w = 1024): HTMLCanvasElement {
  const h = w / 2;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, '#2f6fb8');
  g.addColorStop(0.32, '#6fa6dc');
  g.addColorStop(0.49, '#d9e8f2');
  g.addColorStop(0.5, '#c9cdbf');
  g.addColorStop(0.56, '#8d9784');
  g.addColorStop(1, '#4d5547');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  return canvas;
}

/** Pixels of the sky's panorama (the painted sky without one), for baking. */
async function skyPixels(sky: Sky | undefined, maxW = 4096): Promise<ImageData> {
  const bmp = sky?.imageId ? await imageBitmap(sky.imageId) : null;
  const src: CanvasImageSource = bmp ?? paintedSky(2048);
  const sw = bmp ? bmp.width : 2048, sh = bmp ? bmp.height : 1024;
  const k = Math.min(1, maxW / sw);
  const w = Math.max(2, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k));
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d')!;
  ctx.drawImage(src, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h);
}

/**
 * The equirectangular lookup, as three.js's equirectUV does it (u from
 * atan2(z, x), v from asin(y), v up), turned by `rotation` degrees about Y.
 */
function lookup(img: ImageData, dx: number, dy: number, dz: number, rotation: number, out: number[]) {
  const a = (rotation * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const x = dx * c - dz * s, z = dx * s + dz * c;
  const len = Math.hypot(x, dy, z) || 1;
  const u = Math.atan2(z / len, x / len) / (2 * Math.PI) + 0.5;
  const v = Math.asin(Math.max(-1, Math.min(1, dy / len))) / Math.PI + 0.5;
  // Bilinear, wrapping across the seam.
  const fx = u * img.width - 0.5, fy = (1 - v) * img.height - 0.5;
  const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
  const W = img.width, H = img.height, d = img.data;
  const px = (i: number, j: number, ch: number) => d[(Math.max(0, Math.min(H - 1, j)) * W + (((i % W) + W) % W)) * 4 + ch];
  for (let ch = 0; ch < 3; ch++) {
    const top = px(x0, y0, ch) * (1 - tx) + px(x0 + 1, y0, ch) * tx;
    const bot = px(x0, y0 + 1, ch) * (1 - tx) + px(x0 + 1, y0 + 1, ch) * tx;
    out[ch] = top * (1 - ty) + bot * ty;
  }
}

/**
 * Bake what a sky surface shows from the middle of its room at eye height
 * into a flat picture laid over the surface's UVs: for the export, where
 * nothing can look the sky up by viewing direction.
 */
export async function bakeSkyParts(project: Project, room: Room, parts: SkyPart[], pxPerM = 256, maxPx = 2048): Promise<Map<SkyPart, HTMLCanvasElement>> {
  const out = new Map<SkyPart, HTMLCanvasElement>();
  if (!parts.length) return out;
  const img = await skyPixels(project.sky);
  const c = centroid(room.outline);
  const eye = new THREE.Vector3(c.x, EYE, c.z);
  const rot = project.sky?.rotation ?? 0, gain = project.sky?.exposure ?? 1;
  const rgb = [0, 0, 0];
  for (const part of parts) {
    // The surface's frame: a point for (u, v) in 0..1 over it.
    let W: number, H: number, at: (u: number, v: number, p: THREE.Vector3) => void;
    if (part.kind === 'wall') {
      const e = edge(room.outline, part.wall!);
      W = e.length;
      H = room.height;
      at = (u, v, p) => p.set(e.a.x + e.dir.x * u * W, v * H, e.a.z + e.dir.z * u * W);
    } else {
      // Floor and ceiling: their UVs are plan X and −Z over the outline's bounds.
      const xs = room.outline.map((q) => q.x), zs = room.outline.map((q) => q.z);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
      W = x1 - x0;
      H = z1 - z0;
      const y = part.kind === 'floor' ? 0 : room.height;
      at = (u, v, p) => p.set(x0 + u * W, y, z1 - v * H);
      // Lay the geometry's UVs to match (capGeometry has none that fit).
      const pos = part.geometry.getAttribute('position');
      const uv = new Float32Array(pos.count * 2);
      for (let i = 0; i < pos.count; i++) {
        uv[i * 2] = (pos.getX(i) - x0) / (W || 1);
        uv[i * 2 + 1] = (z1 - pos.getZ(i)) / (H || 1);
      }
      part.geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    }
    const k = Math.min(pxPerM, maxPx / Math.max(W, H, 0.01));
    const w = Math.max(8, Math.round(W * k)), h = Math.max(8, Math.round(H * k));
    const data = new ImageData(w, h);
    const p = new THREE.Vector3();
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        at((i + 0.5) / w, 1 - (j + 0.5) / h, p);
        lookup(img, p.x - eye.x, p.y - eye.y, p.z - eye.z, rot, rgb);
        const o = (j * w + i) * 4;
        data.data[o] = Math.min(255, rgb[0] * gain);
        data.data[o + 1] = Math.min(255, rgb[1] * gain);
        data.data[o + 2] = Math.min(255, rgb[2] * gain);
        data.data[o + 3] = 255;
      }
    }
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d')!.putImageData(data, 0, 0);
    out.set(part, canvas);
  }
  return out;
}

// ------------------------------------------------------------ in the viewer

/** What the viewer needs to draw the sky in play (see Viewer.setSky). */
export interface SkyHooks {
  /** The background: drawn first, wherever nothing else is. */
  dome: THREE.Mesh;
  /** The decals of sky surfaces. */
  surfaces: THREE.Mesh[];
  /** Sky surfaces while the sky room shows through them: depth only. */
  hole: THREE.Material;
  /** The sky room, if there is one. */
  room: {
    /** Is this top-level object (under the viewer's roots) part of the sky room? */
    has: (o: THREE.Object3D) => boolean;
    origin: THREE.Vector3;
    scale: number;
  } | null;
}

/** Keeps the sky in the viewer in step with the project. */
export class SkyLayer {
  private turn = uniform(0);
  private gain = uniform(1);
  private tex: THREE.Texture;
  private texKey = '';
  private mat: THREE.MeshBasicNodeMaterial;
  private domeMat: THREE.MeshBasicNodeMaterial;
  private hole: THREE.MeshBasicNodeMaterial;
  private dome: THREE.Mesh;
  private rooms = new Map<string, { key: string; meshes: THREE.Mesh[] }>();
  private texNode: ReturnType<typeof texture>;

  constructor(private viewer: Viewer) {
    this.tex = this.makeTexture(paintedSky());
    // The direction from the eye to the point drawn, turned about Y.
    const d = normalize(positionWorld.sub(cameraPosition));
    const c = cos(this.turn), s = sin(this.turn);
    const dir = vec3(d.x.mul(c).sub(d.z.mul(s)), d.y, d.x.mul(s).add(d.z.mul(c)));
    this.texNode = texture(this.tex, equirectUV(dir));
    const color = (this.texNode as unknown as THREE.Node<'vec4'>).xyz.mul(this.gain);

    this.mat = new THREE.MeshBasicNodeMaterial({ polygonOffset: true, polygonOffsetFactor: -0.5, polygonOffsetUnits: -2, toneMapped: false });
    this.mat.colorNode = color;
    this.mat.opacityNode = step(positionWorld.y, viewer.cutUniform);
    this.mat.alphaTest = 0.5;
    this.mat.name = 'sky';

    this.domeMat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, depthTest: false, toneMapped: false });
    this.domeMat.colorNode = color;
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), this.domeMat);
    this.dome.name = 'sky dome';
    this.dome.renderOrder = -1000;
    this.dome.frustumCulled = false;
    this.dome.visible = false;
    viewer.scene.add(this.dome);

    this.hole = new THREE.MeshBasicNodeMaterial({ colorWrite: false, polygonOffset: true, polygonOffsetFactor: -0.5, polygonOffsetUnits: -2 });
    this.hole.colorNode = vec3(0, 0, 0);
    this.hole.name = 'sky hole';
  }

  private makeTexture(src: HTMLCanvasElement | ImageBitmap): THREE.Texture {
    const tex = src instanceof HTMLCanvasElement ? new THREE.CanvasTexture(src) : new THREE.Texture(src);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    // No mipmaps: the lookup jumps across the panorama's seam, which would pick the smallest level there.
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return tex;
  }

  sync(project: Project) {
    const sky = project.sky;
    this.turn.value = ((sky?.rotation ?? 0) * Math.PI) / 180;
    this.gain.value = sky?.exposure ?? 1;
    const key = sky?.imageId ?? '';
    if (key !== this.texKey) {
      this.texKey = key;
      const swap = (t: THREE.Texture) => {
        if (this.texKey !== key) return t.dispose();
        const old = this.tex;
        this.tex = t;
        this.texNode.value = t;
        old.dispose();
      };
      if (!key) swap(this.makeTexture(paintedSky()));
      else imageBitmap(key).then((bmp) => swap(this.makeTexture(bmp ?? paintedSky())));
    }

    // Sky surfaces.
    const shares = sharedWalls(project.rooms);
    for (const room of project.rooms) {
      const share = shares.get(room.id);
      const key = JSON.stringify([room.outline, room.height, room.openings, share ? [...share.extra] : null, room.materials ?? null]);
      if (this.rooms.get(room.id)?.key === key) continue;
      this.dropRoom(room.id);
      const meshes = roomSkyParts(room, share).map((p) => {
        const mesh = new THREE.Mesh(p.geometry, this.mat);
        mesh.name = `sky ${p.kind}${p.wall !== undefined ? ` ${p.wall + 1}` : ''}`;
        mesh.userData.roomId = room.id;
        mesh.userData.sky = true;
        this.viewer.skins.add(mesh);
        return mesh;
      });
      this.rooms.set(room.id, { key, meshes });
    }
    for (const id of [...this.rooms.keys()]) if (!project.rooms.some((r) => r.id === id)) this.dropRoom(id);

    // The sky room: what belongs to it, and where its camera goes.
    const members = skyMembers(project);
    const at = skyOrigin(project);
    const scanId = members?.room.scanId;
    const room =
      members && at
        ? {
            has: (o: THREE.Object3D) =>
              o.userData.roomId === members.room.id ||
              (o.userData.objectId !== undefined && members.objects.has(o.userData.objectId)) ||
              (o.userData.featureId !== undefined && members.features.has(o.userData.featureId)) ||
              (scanId !== undefined && o.userData.scanId === scanId),
            origin: at.origin,
            scale: at.scale,
          }
        : null;
    const show = usesSky(project) || !!sky;
    this.viewer.setSky(show ? { dome: this.dome, surfaces: [...this.rooms.values()].flatMap((r) => r.meshes), hole: this.hole, room } : null);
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
