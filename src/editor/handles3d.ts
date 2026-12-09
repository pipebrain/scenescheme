// Handles for editing rooms and openings in the 3D view: corners on the floor,
// a handle on each wall face to push it in or out, one on the ceiling for the
// height, and a frame on a selected door or window whose edges set its width,
// height and sill. Also picking rooms and openings with a camera ray, and the
// opening resize rules shared with the plan view.
import * as THREE from 'three/webgpu';
import { clampOpening, edge, fmtLen, pointInPolygon } from '../model/geometry';
import type { Opening, Project, Room } from '../model/types';
import { FLAT_INSET } from '../engine/features';
import type { Selection } from '../model/store.svelte';

export type OpeningSide = 'left' | 'right' | 'top' | 'bottom' | 'body';

export type Handle3 =
  | { kind: 'corner'; roomId: string; index: number; pos: THREE.Vector3 }
  | { kind: 'wall'; roomId: string; index: number; pos: THREE.Vector3; normal: THREE.Vector3 }
  | { kind: 'height'; roomId: string; pos: THREE.Vector3 }
  | { kind: 'opening'; side: OpeningSide; roomId: string; openingId: string; pos: THREE.Vector3 }
  | { kind: 'feature'; side: OpeningSide; roomId: string; featureId: string; pos: THREE.Vector3 };

export interface Line3 {
  pts: THREE.Vector3[];
  color: number;
}

export interface Label3 {
  pos: THREE.Vector3;
  text: string;
  strong?: boolean;
}

export const HANDLE_COLORS = {
  corner: 0xffffff,
  wall: 0x5b9dff,
  height: 0x5b9dff,
  frame: 0xffffff,
  door: 0xffa94d,
  window: 0x4dd0e1,
  dims: 0xffd166,
  feature: 0xc58bff,
  hover: 0xfff0a0,
};

/** Handle size on screen (px). */
export function handlePx(h: Handle3): number {
  if (h.kind === 'corner') return 11;
  if (h.kind === 'opening' || h.kind === 'feature') return h.side === 'body' ? 14 : 11;
  return 13;
}

export function handleColor(h: Handle3, room: Room | undefined): number {
  if (h.kind === 'corner') return HANDLE_COLORS.corner;
  if (h.kind === 'feature') return h.side === 'body' ? HANDLE_COLORS.frame : HANDLE_COLORS.feature;
  if (h.kind === 'opening') {
    if (h.side === 'body') return HANDLE_COLORS.frame;
    const o = room?.openings.find((x) => x.id === h.openingId);
    return o?.kind === 'window' ? HANDLE_COLORS.window : HANDLE_COLORS.door;
  }
  return HANDLE_COLORS.wall;
}

/** A point on a room's wall i: `u` along the inner face, at height `y`, `inset` metres into the room. */
export function wallPoint(room: Room, i: number, u: number, y: number, inset = 0.02): THREE.Vector3 {
  const e = edge(room.outline, i);
  return new THREE.Vector3(e.a.x + e.dir.x * u - e.normal.x * inset, y, e.a.z + e.dir.z * u - e.normal.z * inset);
}

/** Where a ray meets the plane of wall i's inner face: distance along the wall, height, and ray distance. */
export function wallHit(room: Room, i: number, ray: THREE.Ray): { u: number; y: number; t: number } | null {
  const e = edge(room.outline, i);
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(e.normal.x, 0, e.normal.z), new THREE.Vector3(e.a.x, 0, e.a.z));
  const p = ray.intersectPlane(plane, new THREE.Vector3());
  if (!p) return null;
  return { u: (p.x - e.a.x) * e.dir.x + (p.z - e.a.z) * e.dir.z, y: p.y, t: p.distanceTo(ray.origin) };
}

/** Parameter along a line (p, dir) of the point nearest to a ray. */
export function alongLine(p: THREE.Vector3, dir: THREE.Vector3, ray: THREE.Ray): number {
  const w = p.clone().sub(ray.origin);
  const b = dir.dot(ray.direction);
  const denom = 1 - b * b;
  if (Math.abs(denom) < 1e-6) return 0;
  return (b * ray.direction.dot(w) - dir.dot(w)) / denom;
}

export function centroid(room: Room) {
  const n = room.outline.length;
  return room.outline.reduce((s, v) => ({ x: s.x + v.x / n, z: s.z + v.z / n }), { x: 0, z: 0 });
}

/** The handles, frame lines and dimension labels for the selection. */
export function buildHandles(project: Project, sel: Selection | null, cut: number, wallTop?: (room: Room, wall: number) => number): { handles: Handle3[]; lines: Line3[]; labels: Label3[] } {
  const handles: Handle3[] = [];
  const lines: Line3[] = [];
  const labels: Label3[] = [];
  const feat = sel?.featureId ? project.features.find((f) => f.id === sel.featureId) : undefined;
  if (feat && 'roomId' in feat.host) {
    // A feature on a wall: its edges resize it, its middle slides it over the wall.
    const host = feat.host;
    const fr = project.rooms.find((r) => r.id === host.roomId);
    if (!fr || host.wall >= fr.outline.length) return { handles, lines, labels };
    const { u, v, w, h: fh } = host.rect;
    const e = edge(fr.outline, host.wall);
    const inset = Math.max(feat.depth, FLAT_INSET) + 0.02;
    const at = (uu: number, y: number, d = inset) => wallPoint(fr, host.wall, uu, y, d);
    const um = u + w / 2, vm = v + fh / 2;
    lines.push({ pts: [at(u, v), at(u + w, v), at(u + w, v + fh), at(u, v + fh), at(u, v)], color: HANDLE_COLORS.feature });
    const add = (side: OpeningSide, pos: THREE.Vector3) => handles.push({ kind: 'feature', side, roomId: fr.id, featureId: feat.id, pos });
    add('left', at(u, vm));
    add('right', at(u + w, vm));
    add('top', at(um, v + fh));
    add('bottom', at(um, v));
    add('body', at(um, vm));
    const dimY = Math.min(vm, cut - 0.05);
    lines.push({ pts: [at(0, dimY, 0.04), at(u, dimY, 0.04)], color: HANDLE_COLORS.dims });
    lines.push({ pts: [at(u + w, dimY, 0.04), at(e.length, dimY, 0.04)], color: HANDLE_COLORS.dims });
    labels.push({ pos: at(u / 2, dimY, 0.04), text: fmtLen(u) });
    labels.push({ pos: at((u + w + e.length) / 2, dimY, 0.04), text: fmtLen(e.length - u - w) });
    labels.push({ pos: at(um, v + fh + 0.12), text: `W ${fmtLen(w)}`, strong: true });
    labels.push({ pos: at(u + w + 0.18, vm + 0.15), text: `H ${fmtLen(fh)}` });
    if (v > 0.02) labels.push({ pos: at(um, Math.max(0.05, v / 2)), text: `${fmtLen(v)} up` });
    if (feat.depth > 0) labels.push({ pos: at(u + w + 0.18, vm - 0.12), text: `D ${fmtLen(feat.depth)}` });
    return { handles, lines, labels };
  }
  const room = sel?.roomId ? project.rooms.find((r) => r.id === sel.roomId) : undefined;
  if (!room) return { handles, lines, labels };
  const raw = sel?.openingId ? room.openings.find((o) => o.id === sel.openingId) : undefined;

  if (raw && raw.wall < room.outline.length) {
    const o = clampOpening(room, raw);
    const e = edge(room.outline, o.wall);
    const u0 = o.offset - o.width / 2, u1 = o.offset + o.width / 2;
    const y0 = o.sill, y1 = o.sill + o.height;
    const at = (u: number, y: number, inset = 0.02) => wallPoint(room, o.wall, u, y, inset);
    const ym = (y0 + y1) / 2;
    lines.push({ pts: [at(u0, y0), at(u1, y0), at(u1, y1), at(u0, y1), at(u0, y0)], color: HANDLE_COLORS.frame });
    const add = (side: OpeningSide, pos: THREE.Vector3) => handles.push({ kind: 'opening', side, roomId: room.id, openingId: o.id, pos });
    add('left', at(u0, ym));
    add('right', at(u1, ym));
    add('top', at(o.offset, y1));
    if (o.kind === 'window') add('bottom', at(o.offset, y0));
    add('body', at(o.offset, ym));

    // Distances to the corners, along the wall at mid-height, plus the size.
    const dimY = Math.min(ym, cut - 0.05);
    lines.push({ pts: [at(0, dimY, 0.04), at(u0, dimY, 0.04)], color: HANDLE_COLORS.dims });
    lines.push({ pts: [at(u1, dimY, 0.04), at(e.length, dimY, 0.04)], color: HANDLE_COLORS.dims });
    labels.push({ pos: at(u0 / 2, dimY, 0.04), text: fmtLen(u0) });
    labels.push({ pos: at((u1 + e.length) / 2, dimY, 0.04), text: fmtLen(e.length - u1) });
    labels.push({ pos: at(o.offset, y1 + 0.12), text: `W ${fmtLen(o.width)}`, strong: true });
    labels.push({ pos: at(u1 + 0.18, ym + 0.15), text: `H ${fmtLen(o.height)}` });
    if (o.kind === 'window') labels.push({ pos: at(o.offset, Math.max(0.05, y0 / 2)), text: `sill ${fmtLen(o.sill)}` });
    return { handles, lines, labels };
  }

  // Room: corners, walls, height.
  const h = room.height;
  const wallY = Math.min(h, cut) / 2;
  room.outline.forEach((v, i) => {
    handles.push({ kind: 'corner', roomId: room.id, index: i, pos: new THREE.Vector3(v.x, 0.01, v.z) });
    const e = edge(room.outline, i);
    handles.push({ kind: 'wall', roomId: room.id, index: i, pos: wallPoint(room, i, e.length / 2, wallTop ? wallTop(room, i) / 2 : wallY), normal: new THREE.Vector3(e.normal.x, 0, e.normal.z) });
    labels.push({ pos: wallPoint(room, i, e.length / 2, 0.02, 0.25), text: fmtLen(e.length) });
  });
  lines.push({ pts: [...room.outline, room.outline[0]].map((v) => new THREE.Vector3(v.x, 0.01, v.z)), color: HANDLE_COLORS.wall });
  const c = centroid(room);
  const top = new THREE.Vector3(c.x, h, c.z);
  lines.push({ pts: [new THREE.Vector3(c.x, 0.01, c.z), top], color: HANDLE_COLORS.height });
  handles.push({ kind: 'height', roomId: room.id, pos: top });
  labels.push({ pos: new THREE.Vector3(c.x, h + 0.18, c.z), text: `${fmtLen(h)} high`, strong: true });
  return { handles, lines, labels };
}

/** Is a point not drawn (cut away)? Picking skips what isn't there. */
export type Hidden = (p: THREE.Vector3) => boolean;

/** The room (and wall, and opening) a ray points at, nearest first. Walls above `cut` (or `hidden`) don't count. */
export function pick3d(rooms: Room[], ray: THREE.Ray, cut: number, hidden?: Hidden): { room: Room; opening?: Opening; wall?: number } | null {
  let best: { room: Room; t: number; wall?: number; u?: number; y?: number } | null = null;
  for (const room of rooms) {
    const top = Math.min(room.height, cut);
    for (let i = 0; i < room.outline.length; i++) {
      const hit = wallHit(room, i, ray);
      if (!hit || hit.t <= 0) continue;
      const len = edge(room.outline, i).length;
      if (hit.u < 0 || hit.u > len || hit.y < 0 || hit.y > top) continue;
      if (hidden?.(wallPoint(room, i, hit.u, hit.y, 0.01))) continue;
      if (!best || hit.t < best.t) best = { room, t: hit.t, wall: i, u: hit.u, y: hit.y };
    }
    const f = ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
    if (f && pointInPolygon({ x: f.x, z: f.z }, room.outline)) {
      const t = f.distanceTo(ray.origin);
      if (!best || t < best.t) best = { room, t };
    }
  }
  if (!best) return null;
  if (best.wall !== undefined) {
    for (const raw of best.room.openings) {
      if (raw.wall !== best.wall) continue;
      const o = clampOpening(best.room, raw);
      if (Math.abs(best.u! - o.offset) <= o.width / 2 && best.y! >= o.sill && best.y! <= o.sill + o.height) return { room: best.room, opening: raw, wall: best.wall };
    }
  }
  return { room: best.room, wall: best.wall };
}

/**
 * The surface a ray meets first: a wall (seen from inside or out: the outer
 * face counts as its wall), the floor, or the ceiling (if it's showing).
 * Doors and windows are holes: the ray goes on through them.
 */
export function pickSurface(rooms: Room[], ray: THREE.Ray, cut: number, ceilings = true, hidden?: Hidden): { room: Room; surface: number | 'floor' | 'ceiling'; t: number; u?: number; y?: number } | null {
  let best: { room: Room; surface: number | 'floor' | 'ceiling'; t: number; u?: number; y?: number } | null = null;
  const take = (room: Room, surface: number | 'floor' | 'ceiling', t: number, u?: number, y?: number) => {
    if (t > 0 && (!best || t < best.t)) best = { room, surface, t, u, y };
  };
  for (const room of rooms) {
    if (room.outline.length < 3) continue;
    const top = Math.min(room.height, cut);
    for (let i = 0; i < room.outline.length; i++) {
      const hit = wallHit(room, i, ray);
      if (!hit) continue;
      const len = edge(room.outline, i).length;
      if (hit.u < 0 || hit.u > len || hit.y < 0 || hit.y > top) continue;
      if (hidden?.(wallPoint(room, i, hit.u, hit.y, 0.01))) continue;
      const inHole = room.openings.some((raw) => {
        if (raw.wall !== i) return false;
        const o = clampOpening(room, raw);
        return Math.abs(hit.u - o.offset) <= o.width / 2 && hit.y >= o.sill && hit.y <= o.sill + o.height;
      });
      if (!inHole) take(room, i, hit.t, hit.u, hit.y);
    }
    for (const [y, surface] of [[0, 'floor'], [room.height, 'ceiling']] as const) {
      if (surface === 'ceiling' && (!ceilings || room.height > cut)) continue;
      const f = ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -y), new THREE.Vector3());
      if (f && pointInPolygon({ x: f.x, z: f.z }, room.outline) && !(surface === 'ceiling' && hidden?.(f))) take(room, surface, f.distanceTo(ray.origin));
    }
  }
  return best;
}

/**
 * Resize an opening by one of its edges: `u` is the new position along the
 * wall (left / right), `y` the new height above the floor (top / bottom).
 * `symmetric` (Alt) moves both sides about the centre.
 */
export function resizeOpening(room: Room, base: Opening, side: OpeningSide, u: number, y: number, symmetric: boolean, step = 0.01): Opening {
  const r = (v: number) => +(Math.round(v / step) * step).toFixed(6);
  const MIN = 0.2;
  const u0 = base.offset - base.width / 2, u1 = base.offset + base.width / 2;
  let o: Opening = { ...base };
  if (side === 'left' || side === 'right') {
    if (symmetric) {
      const w = Math.max(MIN, 2 * Math.abs(u - base.offset));
      o = { ...o, width: r(w) };
    } else if (side === 'left') {
      const nu = Math.min(r(u), u1 - MIN);
      o = { ...o, width: r(u1 - nu), offset: r((nu + u1) / 2) };
    } else {
      const nu = Math.max(r(u), u0 + MIN);
      o = { ...o, width: r(nu - u0), offset: r((u0 + nu) / 2) };
    }
  } else if (side === 'top') {
    o = { ...o, height: r(Math.max(MIN, y - base.sill)) };
  } else if (side === 'bottom') {
    const top = base.sill + base.height;
    const sill = Math.max(0, Math.min(r(y), top - MIN));
    o = { ...o, sill: r(sill), height: r(top - sill) };
  }
  return clampOpening(room, o);
}
