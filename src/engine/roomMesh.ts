import * as THREE from 'three/webgpu';
import { clampOpening, dot, edge, sub } from '../model/geometry';
import type { Opening, Room, RoomColors, Vec2 } from '../model/types';

/**
 * Build renderable geometry for a room shell.
 *
 * Walls are generated directly from the parametric description instead of with
 * mesh booleans: each wall is split along its length at the openings into
 * solid prisms (full-height piers, plus a sill below and a lintel above every
 * opening). Corners are mitred where neighbouring walls meet. This is exact,
 * fast enough to rebuild on every drag frame, and yields clean geometry for export.
 */

export interface RoomMaterials {
  wall: THREE.Material;
  wallSelected: THREE.Material;
  floor: THREE.Material;
  ceiling: THREE.Material;
  glass: THREE.Material;
}

/** Surface colours of a room with none of its own (sRGB). */
export const DEFAULT_ROOM_COLORS: Required<RoomColors> = { walls: '#e9e5dc', floor: '#a88a68', ceiling: '#f4f3ef' };

/** A room's colours with the defaults filled in. */
export function roomColors(room: Room): Required<RoomColors> {
  return { ...DEFAULT_ROOM_COLORS, ...room.colors };
}

/** The colour of wall `i`: its own, or the room's walls'. */
export function wallColor(room: Room, i: number): string {
  return room.wallInfo?.[i]?.color ?? roomColors(room).walls;
}

export function createRoomMaterials(): RoomMaterials {
  return {
    wall: new THREE.MeshStandardNodeMaterial({ color: DEFAULT_ROOM_COLORS.walls, roughness: 0.92 }),
    wallSelected: new THREE.MeshStandardNodeMaterial({ color: 0xc9dcff, roughness: 0.9 }),
    floor: new THREE.MeshStandardNodeMaterial({ color: DEFAULT_ROOM_COLORS.floor, roughness: 0.8 }),
    ceiling: new THREE.MeshStandardNodeMaterial({ color: DEFAULT_ROOM_COLORS.ceiling, roughness: 0.95 }),
    glass: new THREE.MeshStandardNodeMaterial({
      color: 0x9fc7e8,
      roughness: 0.1,
      metalness: 0,
      transparent: true,
      opacity: 0.25,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  };
}

/** Name tags so callers can find parts (e.g. to hide ceilings in plan view). */
export const PART = { walls: 'walls', floor: 'floor', ceiling: 'ceiling', glass: 'glass' } as const;

export interface BuildOptions {
  ceiling?: boolean;
  glass?: boolean;
  /** Wall stretches another room already builds (see sharedWalls). */
  share?: WallShare;
  /**
   * Wall material of a neighbouring room's wall, for the far side of walls
   * this room builds for both: that side faces into the neighbour. Without
   * it, both sides use this room's material.
   */
  neighbourWall?: (roomId: string, wall: number) => THREE.Material | undefined;
  /** Material of this room's wall `i` (one with its own colour); unset: the room's. */
  wallMaterial?: (wall: number) => THREE.Material | undefined;
}

/**
 * Where neighbouring rooms' walls occupy the same space (back to back, one
 * wall thickness apart, as linked rooms are), only one room builds that
 * stretch of wall: the taller one, or the first. It also gets the other
 * room's doors and windows cut into it.
 */
export interface WallShare {
  /** Per wall index: [u0, u1] intervals along the wall that are not built. */
  skip: Map<number, [number, number][]>;
  /** Per wall index: the neighbour's openings, in this wall's coordinates. */
  extra: Map<number, Opening[]>;
  /** Per wall index: [u0, u1, roomId, wall] stretches whose outer face is inside that neighbour, facing its wall. */
  backs: Map<number, [number, number, string, number][]>;
}

const emptyShare = (): WallShare => ({ skip: new Map(), extra: new Map(), backs: new Map() });

export function sharedWalls(rooms: Room[]): Map<string, WallShare> {
  const out = new Map<string, WallShare>(rooms.map((r) => [r.id, emptyShare()]));
  const valid = rooms.filter((r) => r.outline.length >= 3);
  for (let i = 0; i < valid.length; i++) {
    for (let j = i + 1; j < valid.length; j++) {
      const [keep, drop] = valid[j].height > valid[i].height + 1e-3 ? [valid[j], valid[i]] : [valid[i], valid[j]];
      shareBetween(keep, drop, out.get(keep.id)!, out.get(drop.id)!);
    }
  }
  return out;
}

function shareBetween(keep: Room, drop: Room, ks: WallShare, ds: WallShare) {
  for (let a = 0; a < keep.outline.length; a++) {
    const ek = edge(keep.outline, a);
    for (let b = 0; b < drop.outline.length; b++) {
      const ed = edge(drop.outline, b);
      if (ek.dir.x * ed.dir.x + ek.dir.z * ed.dir.z > -0.999) continue; // back to back only
      const gap = dot(sub(ed.a, ek.a), ek.normal); // the other room's inner face, out from ours
      if (gap < 0.005 || gap > keep.thickness + 0.03) continue;
      const u1 = dot(sub(ed.a, ek.a), ek.dir), u2 = dot(sub(ed.b, ek.a), ek.dir);
      const lo = Math.max(0, Math.min(u1, u2)), hi = Math.min(ek.length, Math.max(u1, u2));
      if (hi - lo < 0.05) continue;
      const at = (u: number): Vec2 => ({ x: ek.a.x + ek.dir.x * u, z: ek.a.z + ek.dir.z * u });
      const s0 = dot(sub(at(lo), ed.a), ed.dir), s1 = dot(sub(at(hi), ed.a), ed.dir);
      push(ds.skip, b, [Math.min(s0, s1), Math.max(s0, s1)]);
      push(ks.backs, a, [lo, hi, drop.id, b]);
      // The dropped wall's openings, cut into the kept wall unless it already has one there.
      for (const raw of drop.openings) {
        if (raw.wall !== b) continue;
        const o = clampOpening(drop, raw);
        const c = { x: ed.a.x + ed.dir.x * o.offset, z: ed.a.z + ed.dir.z * o.offset };
        const u = dot(sub(c, ek.a), ek.dir);
        if (u < lo || u > hi) continue;
        const dup = keep.openings.some((k) => k.wall === a && Math.abs(clampOpening(keep, k).offset - u) < Math.max(k.width, o.width) / 2);
        if (!dup) push(ks.extra, a, { ...o, id: `${o.id}@${drop.id}`, wall: a, offset: u });
      }
    }
  }
}

function push<T>(m: Map<number, T[]>, k: number, v: T) {
  const list = m.get(k);
  if (list) list.push(v);
  else m.set(k, [v]);
}

const skipped = (share: WallShare | undefined, wall: number, u: number) =>
  !!share?.skip.get(wall)?.some(([a, b]) => u > a + 1e-4 && u < b - 1e-4);

/** The openings to cut into a wall: its own (minus those in skipped stretches) plus neighbours'. */
export function wallOpenings(room: Room, share: WallShare | undefined, wall: number): Opening[] {
  const own = room.openings.filter((o) => o.wall === wall).map((o) => clampOpening(room, o)).filter((o) => !skipped(share, wall, o.offset));
  return [...own, ...(share?.extra.get(wall) ?? []).map((o) => clampOpening(room, o))];
}

export function buildRoom(room: Room, mats: RoomMaterials, selected: boolean, opts: BuildOptions = {}): THREE.Group {
  const group = new THREE.Group();
  group.name = room.name;
  group.userData.roomId = room.id;
  if (room.outline.length < 3) return group;

  const wg = wallGeometry(room, opts.share);
  // Groups: one per wall of this room, then the far sides facing into neighbours' walls (see wallGeometry).
  const own = room.outline.map((_, i) => (selected ? mats.wallSelected : (opts.wallMaterial?.(i) ?? mats.wall)));
  const neighbours = (wg.userData.neighbours as [string, number][]).map(([id, w]) => opts.neighbourWall?.(id, w) ?? mats.wall);
  const walls = new THREE.Mesh(wg, [...own, ...neighbours]);
  walls.name = PART.walls;
  group.add(walls);

  const floor = new THREE.Mesh(capGeometry(room.outline, 0, true, thresholds(room, opts.share)), mats.floor);
  floor.name = PART.floor;
  group.add(floor);

  if (opts.ceiling !== false) {
    const ceiling = new THREE.Mesh(capGeometry(room.outline, room.height, false), mats.ceiling);
    ceiling.name = PART.ceiling;
    group.add(ceiling);
  }

  const glass = opts.glass !== false ? windowGlass(room, opts.share) : null;
  if (glass) {
    const g = new THREE.Mesh(glass, mats.glass);
    g.name = PART.glass;
    group.add(g);
  }
  return group;
}

// ---------------------------------------------------------------------------

/** Offset of the outer wall corner at vertex i (mitre of the two adjacent walls). */
export function miter(outline: Vec2[], i: number, t: number): Vec2 {
  const n = outline.length;
  const n0 = edge(outline, (i - 1 + n) % n).normal;
  const n1 = edge(outline, i).normal;
  let mx = n0.x + n1.x;
  let mz = n0.z + n1.z;
  const ml = Math.hypot(mx, mz);
  if (ml < 1e-6) return { x: n1.x * t, z: n1.z * t };
  mx /= ml;
  mz /= ml;
  const k = Math.min(t / Math.max(1e-6, mx * n1.x + mz * n1.z), t * 3);
  return { x: mx * k, z: mz * k };
}

function wallGeometry(room: Room, share?: WallShare): THREE.BufferGeometry {
  const { outline, height: h, thickness: t } = room;
  /** Each wall's faces. */
  const wallPos: number[][] = outline.map(() => []);
  /** Outer faces that look into a neighbouring room, per neighbour's wall ("roomId#wall"). */
  const backPos = new Map<string, number[]>();

  for (let i = 0; i < outline.length; i++) {
    const pos = wallPos[i];
    const e = edge(outline, i);
    const mStart = miter(outline, i, t);
    const mEnd = miter(outline, (i + 1) % outline.length, t);
    const inner = (u: number): Vec2 => ({ x: e.a.x + e.dir.x * u, z: e.a.z + e.dir.z * u });
    const outer = (u: number): Vec2 => {
      if (u <= 1e-6) return { x: e.a.x + mStart.x, z: e.a.z + mStart.z };
      if (u >= e.length - 1e-6) return { x: e.b.x + mEnd.x, z: e.b.z + mEnd.z };
      const p = inner(u);
      return { x: p.x + e.normal.x * t, z: p.z + e.normal.z * t };
    };
    const skips = [...(share?.skip.get(i) ?? [])].sort((a, b) => a[0] - b[0]);
    const backs = share?.backs.get(i) ?? [];
    /** A solid stretch, split where its outer face changes between outside and a neighbour. */
    const solid = (u0: number, u1: number, y0: number, y1: number) => {
      const cuts = [u0, u1];
      for (const [b0, b1] of backs) for (const c of [b0, b1]) if (c > u0 + 1e-4 && c < u1 - 1e-4) cuts.push(c);
      cuts.sort((a, b) => a - b);
      for (let k = 0; k + 1 < cuts.length; k++) {
        const a = cuts[k], b = cuts[k + 1];
        const mid = (a + b) / 2;
        const back = backs.find(([b0, b1]) => mid > b0 && mid < b1);
        let outerOut = pos;
        if (back) {
          const key = `${back[2]}#${back[3]}`;
          outerOut = backPos.get(key) ?? [];
          backPos.set(key, outerOut);
        }
        prism(pos, [inner(a), inner(b), outer(b), outer(a)], y0, y1, outerOut);
      }
    };
    const piece = (u0: number, u1: number, y0: number, y1: number) => {
      if (y1 - y0 < 1e-4) return;
      // Leave out the stretches a neighbouring room builds.
      let from = u0;
      for (const [s0, s1] of skips) {
        if (s1 <= from || s0 >= u1) continue;
        if (s0 - from > 1e-4) solid(from, s0, y0, y1);
        from = Math.max(from, s1);
      }
      if (u1 - from > 1e-4) solid(from, u1, y0, y1);
    };

    // Openings on this wall, clamped and sorted, overlaps trimmed.
    const ops = wallOpenings(room, share, i).sort((a, b) => a.offset - b.offset);
    let cursor = 0;
    for (const o of ops) {
      const u0 = Math.max(cursor, o.offset - o.width / 2);
      const u1 = o.offset + o.width / 2;
      if (u1 <= u0) continue;
      piece(cursor, u0, 0, h); // pier
      piece(u0, u1, 0, o.sill); // below a window
      piece(u0, u1, Math.min(h, o.sill + o.height), h); // lintel
      cursor = u1;
    }
    piece(cursor, e.length, 0, h);
  }

  const g = new THREE.BufferGeometry();
  const keys = [...backPos.keys()];
  const all = [...wallPos, ...keys.map((k) => backPos.get(k)!)];
  g.setAttribute('position', new THREE.Float32BufferAttribute(all.flat(), 3));
  let start = 0;
  all.forEach((arr, k) => {
    if (arr.length) g.addGroup(start, arr.length / 3, k);
    start += arr.length / 3;
  });
  g.userData.neighbours = keys.map((k) => {
    const at = k.lastIndexOf('#');
    return [k.slice(0, at), +k.slice(at + 1)];
  });
  g.computeVertexNormals(); // non-indexed: flat normals per face
  planarUVs(g);
  return g;
}

/**
 * A prism over the quad `base` (4 floor points) from y0 to y1, faces wound
 * outward. The face over base[2]..base[3] (a wall's outer face) goes to
 * `outerOut` (default: with the rest).
 */
function prism(out: number[], base: Vec2[], y0: number, y1: number, outerOut: number[] = out) {
  const b = base.map((p) => new THREE.Vector3(p.x, y0, p.z));
  const t = base.map((p) => new THREE.Vector3(p.x, y1, p.z));
  const center = new THREE.Vector3();
  for (const v of [...b, ...t]) center.add(v);
  center.multiplyScalar(1 / 8);

  const quad = (a: THREE.Vector3, c1: THREE.Vector3, c2: THREE.Vector3, d: THREE.Vector3, to = out) => {
    const n = new THREE.Vector3().subVectors(c1, a).cross(new THREE.Vector3().subVectors(c2, a));
    const mid = new THREE.Vector3().add(a).add(c1).add(c2).add(d).multiplyScalar(0.25);
    const flip = n.dot(mid.sub(center)) < 0;
    const tri = flip ? [a, c2, c1, a, d, c2] : [a, c1, c2, a, c2, d];
    for (const v of tri) to.push(v.x, v.y, v.z);
  };
  quad(b[0], b[1], b[2], b[3]); // bottom
  quad(t[0], t[1], t[2], t[3]); // top
  for (let k = 0; k < 4; k++) {
    const k2 = (k + 1) % 4;
    quad(b[k], b[k2], t[k2], t[k], k === 2 ? outerOut : out);
  }
}

/** Floor under each doorway, across the wall's thickness, so the floor doesn't stop at the wall. */
function thresholds(room: Room, share?: WallShare): Vec2[][] {
  const quads: Vec2[][] = [];
  for (let i = 0; i < room.outline.length; i++) {
    const e = edge(room.outline, i);
    for (const o of wallOpenings(room, share, i)) {
      if (o.kind !== 'door' || o.sill > 0.01) continue;
      const u0 = o.offset - o.width / 2, u1 = o.offset + o.width / 2;
      const p = (u: number, out: number): Vec2 => ({
        x: e.a.x + e.dir.x * u + e.normal.x * out,
        z: e.a.z + e.dir.z * u + e.normal.z * out,
      });
      quads.push([p(u0, 0), p(u1, 0), p(u1, room.thickness), p(u0, room.thickness)]);
    }
  }
  return quads;
}

/** Floor (normal up) or ceiling (normal down) polygon, plus extra floor quads. */
export function capGeometry(outline: Vec2[], y: number, up: boolean, extra: Vec2[][] = []): THREE.BufferGeometry {
  const contour = outline.map((p) => new THREE.Vector2(p.x, p.z));
  const faces = THREE.ShapeUtils.triangulateShape(contour, []);
  const pos: number[] = [];
  for (const [a, b, c] of faces) {
    const pa = outline[a], pb = outline[b], pc = outline[c];
    // Normal y of triangle (a, b, c) is proportional to -cross2(ab, ac) in XZ.
    const ny = -((pb.x - pa.x) * (pc.z - pa.z) - (pb.z - pa.z) * (pc.x - pa.x));
    const tri = (ny > 0) === up ? [pa, pb, pc] : [pa, pc, pb];
    for (const p of tri) pos.push(p.x, y, p.z);
  }
  for (const q of extra) {
    for (const [a, b, c] of [[q[0], q[1], q[2]], [q[0], q[2], q[3]]]) {
      const ny = -((b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x));
      for (const p of (ny > 0) === up ? [a, b, c] : [a, c, b]) pos.push(p.x, y, p.z);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  planarUVs(g);
  return g;
}

/**
 * World-space planar UVs (1 unit = 1 m), projected along each triangle's
 * dominant normal axis. Lets tiling textures be applied in Blender or a game
 * engine without unwrapping.
 */
function planarUVs(g: THREE.BufferGeometry) {
  const pos = g.getAttribute('position');
  const nor = g.getAttribute('normal');
  const uv = new Float32Array(pos.count * 2);
  for (let t = 0; t < pos.count; t += 3) {
    const nx = Math.abs(nor.getX(t)), ny = Math.abs(nor.getY(t)), nz = Math.abs(nor.getZ(t));
    for (let k = t; k < t + 3; k++) {
      const x = pos.getX(k), y = pos.getY(k), z = pos.getZ(k);
      const [u, v] = ny >= nx && ny >= nz ? [x, -z] : nx >= nz ? [z, y] : [x, y];
      uv[k * 2] = u;
      uv[k * 2 + 1] = v;
    }
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

/** Thin panes in the middle of each window opening. */
function windowGlass(room: Room, share?: WallShare): THREE.BufferGeometry | null {
  const pos: number[] = [];
  const all = room.outline.flatMap((_, i) => wallOpenings(room, share, i));
  for (const o of all) {
    if (o.kind !== 'window') continue;
    const e = edge(room.outline, o.wall);
    const off = room.thickness / 2;
    const p = (u: number, y: number) => [
      e.a.x + e.dir.x * u + e.normal.x * off,
      y,
      e.a.z + e.dir.z * u + e.normal.z * off,
    ];
    const u0 = o.offset - o.width / 2, u1 = o.offset + o.width / 2;
    const y0 = o.sill, y1 = o.sill + o.height;
    pos.push(...p(u0, y0), ...p(u1, y0), ...p(u1, y1), ...p(u0, y0), ...p(u1, y1), ...p(u0, y1));
  }
  if (pos.length === 0) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  planarUVs(g);
  return g;
}
