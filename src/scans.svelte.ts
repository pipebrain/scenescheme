// The scans loaded in this session: parsing, analysis (WASM), display and
// keeping each scan's derived data in step with its placement in the project.
import { parsePly, type RawCloud, type UpAxis } from './engine/ply';
import { isGltf, parseMeshScan } from './engine/meshScan';
import { analyzeRoom, downsample, toWorld, wallMap, type RoomResult, type WallMapResult } from './engine/scan';
import type { Viewer } from './engine/viewer';
import type { Editor } from './editor/editor';
import { store } from './model/store.svelte';
import { pointInPolygon } from './model/geometry';
import { centroid } from './model/cluster';
import { deleteScanLocal, saveScanLocal } from './model/persist';
import { sampleRoomColors } from './engine/surfaceColors';
import { newId, type Alignment, type Room, type RoomColors, type ScanFingerprint, type ScanRef, type Vec2 } from './model/types';
import { hashId } from './model/images';

/** A scan file's size and hash (see ScanRef.fingerprint). */
export async function scanFingerprint(buffer: ArrayBuffer): Promise<ScanFingerprint> {
  return { bytes: buffer.byteLength, hash: await hashId(new Uint8Array(buffer)) };
}

/** Whether a file is the one a scan was made from: unknown (true) for scans saved before fingerprints. */
export function sameScanFile(ref: ScanRef, fp: ScanFingerprint): boolean {
  return !ref.fingerprint || (ref.fingerprint.bytes === fp.bytes && ref.fingerprint.hash === fp.hash);
}

export interface ScanRuntime {
  id: string;
  name: string;
  upAxis: UpAxis;
  buffer: ArrayBuffer;
  raw: RawCloud;
  /** Fixed 2 cm downsample (raw frame) used for analysis and detection. */
  analysis: Float32Array;
  result: RoomResult;
  /** `analysis` in the world frame, for the placement in `placedAt`. */
  world: Float32Array | null;
  walls: WallMapResult | null;
  placedAt: Alignment | null;
  shown: number;
  downsampleMs: number;
  /** A mesh scan with its own triangles (and texture) in the viewer. */
  textured: boolean;
}

const tick = () => new Promise((r) => requestAnimationFrame(() => r(null)));
const sameAlignment = (a: Alignment | null, b: Alignment) =>
  !!a && a.yawDeg === b.yawDeg && a.offsetX === b.offsetX && a.offsetZ === b.offsetZ && a.floor === b.floor && a.ceilingHeight === b.ceilingHeight;

class Scans {
  list = $state.raw<ScanRuntime[]>([]);
  activeId = $state<string | null>(null);
  voxelCm = 2;

  private viewer: Viewer | null = null;
  private editor: Editor | null = null;
  private recomputeTimer: ReturnType<typeof setTimeout> | undefined;

  attach(viewer: Viewer, editor: Editor) {
    this.viewer = viewer;
    this.editor = editor;
  }

  get active(): ScanRuntime | undefined {
    return this.list.find((s) => s.id === this.activeId);
  }

  get(id: string | undefined) {
    return id ? this.list.find((s) => s.id === id) : undefined;
  }

  /**
   * Load a scan file. With `id` of a scan already in the project (restoring a
   * session, or re-opening its file) the stored placement is kept; otherwise
   * it is a new scan, squared to its walls and set down beside the model.
   */
  async add(
    name: string,
    buffer: ArrayBuffer,
    /**
     * `reattach`: the file for scan `id` (whatever it's called): it keeps the
     * project's placement. `fingerprint`: the file's, if already worked out.
     */
    opts: { id?: string; upAxis?: UpAxis; persist?: boolean; reset?: boolean; reattach?: boolean; fingerprint?: ScanFingerprint } = {},
  ): Promise<ScanRuntime> {
    await tick();
    const existing = store.scan(opts.id);
    const upAxis = opts.upAxis ?? existing?.upAxis ?? 'y';
    const id = existing?.id ?? opts.id ?? newId('scan');
    // A PLY point cloud (or mesh: its vertices), or a glTF mesh scan sampled into points.
    const raw = isGltf(name, buffer) ? await parseMeshScan(name, buffer, upAxis) : parsePly(name, buffer, upAxis);
    const analysis = downsample(raw.positions, null, 0.02).positions;
    const result = analyzeRoom(analysis);
    const keep = existing && (existing.fileName === name || opts.reattach) && existing.upAxis === upAxis && !opts.reset;
    let alignment = keep ? existing.alignment : this.freshPlacement(result, id);
    const prior = this.get(id)?.walls;
    if (opts.reset && prior) {
      // Re-analysed: stay centred where the scan was.
      alignment = {
        ...alignment,
        offsetX: +(-(result.minX + result.maxX) / 2 + prior.originX + (prior.width * prior.cell) / 2).toFixed(3),
        offsetZ: +(-(result.minZ + result.maxZ) / 2 + prior.originZ + (prior.height * prior.cell) / 2).toFixed(3),
      };
    }
    // The same file as before keeps its fingerprint; a new or re-attached one gets its own.
    const fingerprint = opts.fingerprint ?? (existing?.fingerprint && existing.fileName === name && !opts.reattach ? existing.fingerprint : await scanFingerprint(buffer));
    const ref: ScanRef = { id, fileName: name, upAxis, alignment, fingerprint };
    store.putScan(ref);

    const rt: ScanRuntime = { id, name, upAxis, buffer, raw, analysis, result, world: null, walls: null, placedAt: null, shown: 0, downsampleMs: 0, textured: !!raw.mesh };
    this.list = [...this.list.filter((s) => s.id !== id), rt];
    this.activeId = id;
    this.place(rt, ref.alignment);
    this.display(rt);
    // A mesh scan's triangles go straight to the viewer (for the wall view); they're not state.
    this.viewer?.setScanMesh(id, raw.mesh ?? null);
    delete raw.mesh;
    this.publish();
    if (opts.persist !== false) saveScanLocal(id, { name, data: buffer }).catch((e) => console.warn('Could not store the scan locally', e));
    return rt;
  }

  /** Parse a scan again with another up axis (its placement starts over). */
  async setUpAxis(id: string, upAxis: UpAxis) {
    const rt = this.get(id);
    if (!rt || rt.upAxis === upAxis) return;
    await this.add(rt.name, rt.buffer, { id, upAxis, persist: false, reset: true });
  }

  /** Change the wall angle of a scan by hand (not undoable, like re-analysis). */
  setYaw(id: string, deg: number) {
    const ref = store.scan(id);
    if (!ref || !Number.isFinite(deg)) return;
    store.putScan({ ...ref, alignment: { ...ref.alignment, yawDeg: deg } });
  }

  remove(id: string) {
    this.viewer?.removeCloud(id);
    this.list = this.list.filter((s) => s.id !== id);
    store.removeScan(id);
    deleteScanLocal(id).catch(() => {});
    if (this.activeId === id) this.activeId = this.list[0]?.id ?? null;
    this.publish();
  }

  /** Forget all loaded scans (new or opened project). */
  clear() {
    this.viewer?.clearClouds();
    this.list = [];
    this.activeId = null;
    this.publish();
  }

  /**
   * Bring scans in line with their placement in the project (after a move,
   * undo or redo). The points move at once; the world-frame copy used for
   * snapping and detection is recomputed shortly after, once moves settle.
   */
  sync(refs: ScanRef[]) {
    let stale = false;
    for (const ref of refs) {
      const rt = this.get(ref.id);
      if (!rt) continue;
      this.viewer?.setCloudAlignment(ref.id, ref.alignment);
      if (!sameAlignment(rt.placedAt, ref.alignment)) stale = true;
    }
    if (!stale) return;
    clearTimeout(this.recomputeTimer);
    this.recomputeTimer = setTimeout(() => {
      for (const ref of store.project.scans) {
        const rt = this.get(ref.id);
        if (rt && !sameAlignment(rt.placedAt, ref.alignment)) this.place(rt, ref.alignment);
      }
      this.list = [...this.list];
      this.publish();
    }, 120);
  }

  /** Display downsample (WASM) of every scan at the given voxel size. */
  setVoxel(cm: number) {
    this.voxelCm = cm;
    for (const rt of this.list) this.display(rt);
    this.list = [...this.list];
  }

  /** World-frame points near a room, for door and window detection. */
  worldFor(room: Room): Float32Array | null {
    const own = this.get(room.scanId)?.world;
    if (own) return own;
    const all = this.list.map((s) => s.world).filter((w): w is Float32Array => !!w);
    if (all.length <= 1) return all[0] ?? null;
    const out = new Float32Array(all.reduce((n, w) => n + w.length, 0));
    let o = 0;
    for (const w of all) {
      out.set(w, o);
      o += w.length;
    }
    return out;
  }

  /**
   * Full-resolution scan points (world frame) within a slab around wall
   * `wall`'s inner face: `inside` metres into the room, `beyond` into the wall.
   * From the room's own scan, or every loaded scan for a room without one.
   */
  wallPoints(room: Room, wall: number, inside = 0.1, beyond = 0.08): Float32Array | null {
    const own = this.get(room.scanId);
    const sources = own ? [own] : this.list;
    if (!sources.length || room.outline.length < 3) return null;
    const n = room.outline.length;
    const a = room.outline[wall], b = room.outline[(wall + 1) % n];
    const L = Math.hypot(b.x - a.x, b.z - a.z) || 1e-9;
    const dx = (b.x - a.x) / L, dz = (b.z - a.z) / L;
    const nx = dz, nz = -dx; // outward
    const out: number[] = [];
    for (const rt of sources) {
      const al = store.scan(rt.id)?.alignment;
      if (!al) continue;
      const c = Math.cos((al.yawDeg * Math.PI) / 180), sn = Math.sin((al.yawDeg * Math.PI) / 180);
      const p = rt.raw.positions;
      for (let i = 0; i < p.length; i += 3) {
        const x = p[i] * c + p[i + 2] * sn + al.offsetX;
        const z = -p[i] * sn + p[i + 2] * c + al.offsetZ;
        const rx = x - a.x, rz = z - a.z;
        const d = rx * nx + rz * nz;
        if (d < -inside || d > beyond) continue;
        const u = rx * dx + rz * dz;
        if (u < -0.05 || u > L + 0.05) continue;
        out.push(x, p[i + 1] - al.floor, z);
      }
    }
    return new Float32Array(out);
  }

  /** The scan a newly drawn room belongs to: the one under its centre (the active one first). */
  scanAt(outline: Vec2[]): string | undefined {
    const c = centroid(outline);
    const order = [this.active, ...this.list.filter((s) => s.id !== this.activeId)];
    for (const s of order) {
      const w = s?.walls;
      if (!s || !w) continue;
      const box: Vec2[] = [
        { x: w.originX, z: w.originZ },
        { x: w.originX + w.width * w.cell, z: w.originZ },
        { x: w.originX + w.width * w.cell, z: w.originZ + w.height * w.cell },
        { x: w.originX, z: w.originZ + w.height * w.cell },
      ];
      if (pointInPolygon(c, box)) return s.id;
    }
    return undefined;
  }

  /**
   * Wall, floor and ceiling colours for a room from its scan (or every loaded
   * scan, for a room drawn without one). Null if no scan with colours covers it.
   */
  roomColors(room: Room): RoomColors | null {
    const own = this.get(room.scanId);
    const sources = (own ? [own] : this.list).filter((s) => s.raw.colors);
    const res: RoomColors = {};
    for (const rt of sources) {
      const ref = store.scan(rt.id);
      if (!ref) continue;
      const ds = downsample(rt.raw.positions, rt.raw.colors, 0.02);
      if (!ds.colors) continue;
      const c = sampleRoomColors(room, toWorld(ds.positions, ref.alignment), ds.colors);
      res.walls ??= c.walls;
      res.floor ??= c.floor;
      res.ceiling ??= c.ceiling;
    }
    for (const k of Object.keys(res) as (keyof RoomColors)[]) if (!res[k]) delete res[k];
    return Object.keys(res).length ? res : null;
  }

  /** All scans in the world frame at the display density, for export. */
  exportPoints(): { positions: Float32Array; colors: Float32Array | null } | null {
    const parts: { positions: Float32Array; colors: Float32Array | null }[] = [];
    for (const rt of this.list) {
      const ref = store.scan(rt.id);
      if (!ref) continue;
      const ds = downsample(rt.raw.positions, rt.raw.colors, this.voxelCm / 100);
      parts.push({ positions: toWorld(ds.positions, ref.alignment), colors: ds.colors });
    }
    if (!parts.length) return null;
    const n = parts.reduce((s, p) => s + p.positions.length, 0);
    const positions = new Float32Array(n);
    const withColors = parts.every((p) => p.colors);
    const colors = withColors ? new Float32Array(n) : null;
    let o = 0;
    for (const p of parts) {
      positions.set(p.positions, o);
      if (colors && p.colors) colors.set(p.colors, o);
      o += p.positions.length;
    }
    return { positions, colors };
  }

  // ---------------------------------------------------------------- internals

  private place(rt: ScanRuntime, a: Alignment) {
    this.viewer?.setCloudAlignment(rt.id, a);
    rt.world = toWorld(rt.analysis, a);
    rt.walls = wallMap(rt.world, a.ceilingHeight);
    rt.placedAt = a;
  }

  private display(rt: ScanRuntime) {
    const ds = downsample(rt.raw.positions, rt.raw.colors, this.voxelCm / 100);
    rt.shown = ds.positions.length / 3;
    rt.downsampleMs = ds.ms;
    this.viewer?.setCloud(rt.id, ds.positions, ds.colors);
  }

  /** Share derived data with the viewer (underlays) and editor (snap lines). */
  private publish() {
    const maps = this.list.map((s) => s.walls).filter((w): w is WallMapResult => !!w);
    this.viewer?.setWallMaps(maps);
    if (this.editor) {
      this.editor.wallLinesX = maps.flatMap((w) => w.linesX.filter((l) => l.strength >= 0.1).map((l) => l.pos));
      this.editor.wallLinesZ = maps.flatMap((w) => w.linesZ.filter((l) => l.strength >= 0.1).map((l) => l.pos));
      const a = store.scan(this.activeId ?? undefined)?.alignment;
      if (a) this.editor.defaultHeight = a.ceilingHeight;
      this.editor.scanVersion++;
      this.editor.refresh();
    }
  }

  /** Square a new scan to its walls and set it beside whatever is already there. */
  private freshPlacement(r: RoomResult, id: string): Alignment {
    const a: Alignment = {
      yawDeg: r.yawDeg,
      offsetX: -(r.minX + r.maxX) / 2,
      offsetZ: -(r.minZ + r.maxZ) / 2,
      floor: r.floor,
      ceilingHeight: +(r.ceiling - r.floor).toFixed(2),
    };
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    const grow = (x: number, z: number) => {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    };
    for (const room of store.project.rooms) for (const v of room.outline) grow(v.x, v.z);
    for (const s of this.list) {
      if (s.id === id || !s.walls) continue;
      grow(s.walls.originX, s.walls.originZ);
      grow(s.walls.originX + s.walls.width * s.walls.cell, s.walls.originZ + s.walls.height * s.walls.cell);
    }
    if (minX <= maxX) {
      // One metre to the right of the existing model, centred on it front to back.
      a.offsetX = +(maxX + 1 - r.minX).toFixed(3);
      a.offsetZ = +((minZ + maxZ) / 2 - (r.minZ + r.maxZ) / 2).toFixed(3);
    }
    return a;
  }
}

export const scans = new Scans();
