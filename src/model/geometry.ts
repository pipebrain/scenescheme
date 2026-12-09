import type { Opening, Room, Vec2 } from './types';
import { rehomeWalls } from './walls';

export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, z: a.z - b.z });
export const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, z: a.z + b.z });
export const scale = (a: Vec2, s: number): Vec2 => ({ x: a.x * s, z: a.z * s });
export const dot = (a: Vec2, b: Vec2) => a.x * b.x + a.z * b.z;
export const len = (a: Vec2) => Math.hypot(a.x, a.z);
export const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.z - b.z);

/** Signed area; positive means counter-clockwise in our convention. */
export function signedArea(pts: Vec2[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p.x * q.z - q.x * p.z;
  }
  return a / 2;
}

export interface Edge {
  a: Vec2;
  b: Vec2;
  /** Unit direction a -> b. */
  dir: Vec2;
  /** Unit outward normal (away from the room interior). */
  normal: Vec2;
  length: number;
}

/** Wall `i` of a counter-clockwise outline. Outward normal is (dir.z, -dir.x). */
export function edge(outline: Vec2[], i: number): Edge {
  const a = outline[i];
  const b = outline[(i + 1) % outline.length];
  const d = sub(b, a);
  const length = len(d) || 1e-9;
  const dir = scale(d, 1 / length);
  return { a, b, dir, normal: { x: dir.z, z: -dir.x }, length };
}

/** Closest point on segment ab to p, with its parameter t in [0, 1]. */
export function closestOnSegment(p: Vec2, a: Vec2, b: Vec2): { point: Vec2; t: number; distance: number } {
  const ab = sub(b, a);
  const l2 = dot(ab, ab) || 1e-12;
  const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2));
  const point = add(a, scale(ab, t));
  return { point, t, distance: dist(p, point) };
}

export function pointInPolygon(p: Vec2, pts: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i];
    const b = pts[j];
    if (a.z > p.z !== b.z > p.z && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

/** Drop repeated / collinear vertices and make the outline counter-clockwise. */
export function cleanOutline(pts: Vec2[]): Vec2[] {
  let out = pts.filter((p, i) => dist(p, pts[(i + 1) % pts.length]) > 0.005);
  let changed = true;
  while (changed && out.length > 3) {
    changed = false;
    for (let i = 0; i < out.length; i++) {
      const a = out[(i - 1 + out.length) % out.length];
      const b = out[i];
      const c = out[(i + 1) % out.length];
      const cross = (b.x - a.x) * (c.z - b.z) - (b.z - a.z) * (c.x - b.x);
      if (Math.abs(cross) < 1e-6 && dot(sub(b, a), sub(c, b)) > 0) {
        out = out.filter((_, k) => k !== i);
        changed = true;
        break;
      }
    }
  }
  if (signedArea(out) < 0) out = out.slice().reverse();
  return out;
}

/** Keep an opening inside its wall and below the ceiling. */
export function clampOpening(room: Room, o: Opening): Opening {
  const e = edge(room.outline, o.wall);
  const margin = 0.05;
  const width = Math.max(0.2, Math.min(o.width, e.length - 2 * margin));
  const offset = Math.max(margin + width / 2, Math.min(e.length - margin - width / 2, o.offset));
  const sill = Math.max(0, Math.min(o.sill, room.height - 0.2));
  const height = Math.max(0.2, Math.min(o.height, room.height - sill - 0.02));
  return { ...o, width, offset, sill, height };
}

/**
 * Re-home openings after the outline changed (vertices moved, added or removed):
 * each opening keeps its world position and moves to the nearest wall.
 */
export function rehomeOpenings(before: Room, outline: Vec2[]): Opening[] {
  const result: Opening[] = [];
  for (const o of before.openings) {
    const e = before.outline.length > o.wall ? edge(before.outline, o.wall) : null;
    if (!e) continue;
    const center = add(e.a, scale(e.dir, o.offset));
    let best = { wall: -1, offset: 0, d: Infinity };
    for (let i = 0; i < outline.length; i++) {
      const ne = edge(outline, i);
      const c = closestOnSegment(center, ne.a, ne.b);
      if (c.distance < best.d) best = { wall: i, offset: c.t * ne.length, d: c.distance };
    }
    if (best.wall >= 0 && best.d < 0.5) {
      result.push(clampOpening({ ...before, outline }, { ...o, wall: best.wall, offset: best.offset }));
    }
  }
  return result;
}

/** Replace a room's outline, keeping its openings, and each wall's name, colour and material, on the right walls. */
export function withOutline(room: Room, outline: Vec2[]): Room {
  const next: Room = { ...room, outline, openings: rehomeOpenings(room, outline), ...rehomeWalls(room, outline) };
  if (!next.wallInfo) delete next.wallInfo;
  if (!next.materials) delete next.materials;
  return next;
}

export const fmtLen = (m: number) => (Math.abs(m) < 1 ? `${Math.round(m * 100)} cm` : `${m.toFixed(2)} m`);
