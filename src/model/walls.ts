import { closestOnSegment, edge, fmtLen } from './geometry';
import { SKY_MATERIAL, type Project, type Room, type RoomMaterials, type SurfaceMaterial, type Vec2, type WallInfo } from './types';
import type { SurfaceRef } from './store.svelte';

/**
 * Walls one at a time: what they're called, which way they face, and what
 * they're painted with (a colour, a tiling material or the sky).
 *
 * Compass directions follow the top view: north is up on screen (−Z), east is
 * right (+X). A wall is named for the side of the room it's on, i.e. the way
 * its outer face looks.
 */

const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];

/** The side of the room wall `i` is on ("north", "south-west"…). */
export function wallFacing(room: Room, i: number): string {
  const n = edge(room.outline, i).normal;
  const deg = (Math.atan2(n.x, -n.z) * 180) / Math.PI; // 0 north, 90 east
  return COMPASS[((Math.round(deg / 45) % 8) + 8) % 8];
}

/** The wall's own name, or "Wall 3". */
export function wallName(room: Room, i: number): string {
  return room.wallInfo?.[i]?.name?.trim() || `Wall ${i + 1}`;
}

/** Which way it faces and how long it is: "north · 4.20 m". */
export function wallDetail(room: Room, i: number): string {
  return `${wallFacing(room, i)} · ${fmtLen(edge(room.outline, i).length)}`;
}

/** The full label: "Room 1 · Wall 3 · north · 4.20 m". */
export function wallTitle(room: Room, i: number): string {
  return `${room.name} · ${wallName(room, i)} · ${wallDetail(room, i)}`;
}

/** A surface's label: a wall's title, or "Room 1 · floor". */
export function surfaceTitle(room: Room, surface: SurfaceRef['surface']): string {
  return typeof surface === 'number' ? wallTitle(room, surface) : `${room.name} · ${surface}`;
}

// ---------------------------------------------------------------- re-homing

/**
 * After the outline changed (a corner added, moved or removed), which old
 * wall each new wall was: the one it lies along (same direction, nearest).
 * Both halves of a split wall come from it; a merged wall from the nearer one.
 */
export function wallOrigins(before: Vec2[], after: Vec2[]): number[] {
  if (before.length === after.length) return after.map((_, i) => i); // corners moved: same walls
  return after.map((_, j) => {
    const ne = edge(after, j);
    const mid = { x: (ne.a.x + ne.b.x) / 2, z: (ne.a.z + ne.b.z) / 2 };
    let best = -1, bd = Infinity;
    for (let i = 0; i < before.length; i++) {
      const oe = edge(before, i);
      const along = ne.dir.x * oe.dir.x + ne.dir.z * oe.dir.z;
      if (along < 0.7) continue;
      const d = closestOnSegment(mid, oe.a, oe.b).distance + (1 - along);
      if (d < bd) (bd = d), (best = i);
    }
    return bd < 0.75 ? best : -1;
  });
}

/** Per-wall settings, carried over to the new walls (see wallOrigins). Names go to the first piece only. */
export function rehomeWalls(room: Room, outline: Vec2[]): Pick<Room, 'wallInfo' | 'materials'> {
  const info = room.wallInfo, mats = room.materials?.wall;
  if (!info && !mats) return { wallInfo: info, materials: room.materials };
  const from = wallOrigins(room.outline, outline);
  const named = new Set<number>();
  const nextInfo: Record<number, WallInfo> = {};
  const nextMats: Record<number, SurfaceMaterial | null> = {};
  from.forEach((i, j) => {
    if (i < 0) return;
    const w = info?.[i];
    if (w) {
      const copy: WallInfo = { ...w };
      if (copy.name && named.has(i)) delete copy.name;
      if (copy.name) named.add(i);
      if (Object.keys(copy).length) nextInfo[j] = copy;
    }
    if (mats && i in mats) nextMats[j] = mats[i];
  });
  const materials: RoomMaterials | undefined = room.materials && { ...room.materials, ...(mats ? { wall: nextMats } : {}) };
  return { wallInfo: Object.keys(nextInfo).length ? nextInfo : undefined, materials };
}

// ---------------------------------------------------------------- painting

/** What the paint tool lays on a surface. `clear` takes a surface back to the room's. */
export type Paint = { kind: 'color'; color: string } | { kind: 'material'; materialId: string } | { kind: 'clear' };

export const samePaint = (a: Paint | null, b: Paint | null) =>
  !!a && !!b && a.kind === b.kind && (a.kind !== 'color' || a.color === (b as typeof a).color) && (a.kind !== 'material' || a.materialId === (b as typeof a).materialId);

const laid = (materialId: string, was?: SurfaceMaterial | null): SurfaceMaterial =>
  was?.materialId === materialId ? was : { materialId, rotation: 0, offset: [0, 0] };

/**
 * The room with `paint` on one surface; `allWalls` paints every wall (and
 * clears the walls' own colours and materials, so they all show it).
 */
export function paintRoom(room: Room, surface: SurfaceRef['surface'], paint: Paint, allWalls = false): Room {
  const mats: RoomMaterials = { ...room.materials };
  let colors = room.colors;
  let info = room.wallInfo;
  if (typeof surface === 'number' && allWalls) {
    // Every wall: the room's wall paint, no wall of its own.
    delete mats.wall;
    info = stripColors(info);
    if (paint.kind === 'color') {
      delete mats.walls;
      colors = { ...colors, walls: paint.color };
    } else if (paint.kind === 'material') {
      mats.walls = laid(paint.materialId, mats.walls);
    } else {
      delete mats.walls;
      if (colors) {
        const { walls: _, ...rest } = colors;
        colors = rest;
      }
    }
  } else if (typeof surface === 'number') {
    const own = { ...mats.wall };
    const w: WallInfo = { ...info?.[surface] };
    if (paint.kind === 'color') {
      w.color = paint.color;
      // A colour shows only without a tile over it: keep the room's walls' material off this one.
      if (mats.walls) own[surface] = null;
      else delete own[surface];
    } else if (paint.kind === 'material') {
      own[surface] = laid(paint.materialId, own[surface] ?? mats.walls);
    } else {
      delete w.color;
      delete own[surface];
    }
    mats.wall = own;
    if (!Object.keys(own).length) delete mats.wall;
    const all = { ...info };
    if (Object.keys(w).length) all[surface] = w;
    else delete all[surface];
    info = Object.keys(all).length ? all : undefined;
  } else {
    if (paint.kind === 'color') {
      delete mats[surface];
      colors = { ...colors, [surface]: paint.color };
    } else if (paint.kind === 'material') {
      mats[surface] = laid(paint.materialId, mats[surface]);
    } else {
      delete mats[surface];
      if (colors) {
        const { [surface]: _, ...rest } = colors;
        colors = rest;
      }
    }
  }
  const next: Room = { ...room, materials: Object.keys(mats).length ? mats : undefined, colors: colors && Object.keys(colors).length ? colors : undefined, wallInfo: info };
  for (const k of ['materials', 'colors', 'wallInfo'] as const) if (next[k] === undefined) delete next[k];
  return next;
}

function stripColors(info: Room['wallInfo']): Room['wallInfo'] {
  if (!info) return info;
  const out: Record<number, WallInfo> = {};
  for (const [k, w] of Object.entries(info)) {
    const { color: _, ...rest } = w;
    if (Object.keys(rest).length) out[+k] = rest;
  }
  return Object.keys(out).length ? out : undefined;
}

/** The project with `paint` on a surface (see paintRoom); the same project if that changes nothing. */
export function paintSurface(project: Project, ref: SurfaceRef, paint: Paint, allWalls = false): Project {
  const room = project.rooms.find((r) => r.id === ref.roomId);
  if (!room) return project;
  const next = paintRoom(room, ref.surface, paint, allWalls);
  if (JSON.stringify(next) === JSON.stringify(room)) return project;
  return { ...project, rooms: project.rooms.map((r) => (r === room ? next : r)) };
}

/** The tiling material a surface shows (its own, or the room's walls'), if any. */
export function surfaceMaterial(room: Room, surface: SurfaceRef['surface']): SurfaceMaterial | undefined {
  if (typeof surface !== 'number') return room.materials?.[surface];
  const own = room.materials?.wall?.[surface];
  return own === null ? undefined : (own ?? room.materials?.walls);
}

/** What a surface is painted with (the eyedropper): its material, or its colour. */
export function paintOf(room: Room, surface: SurfaceRef['surface'], color: string): Paint {
  const m = surfaceMaterial(room, surface);
  return m ? { kind: 'material', materialId: m.materialId } : { kind: 'color', color };
}

/** A paint's name: "#e9e5dc", "Oak", "Sky", "Room's own". */
export function paintName(project: Project, p: Paint): string {
  if (p.kind === 'color') return p.color;
  if (p.kind === 'clear') return "the room's paint";
  if (p.materialId === SKY_MATERIAL) return 'Sky';
  return project.materials.find((m) => m.id === p.materialId)?.name ?? 'a material';
}
