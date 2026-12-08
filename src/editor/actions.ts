// One-shot modelling actions driven by the scan (each is a single undo step).
import { detectOpenings, type WallMapResult } from '../engine/scan';
import { clampOpening, edge } from '../model/geometry';
import { store } from '../model/store.svelte';
import { DEFAULTS, newId, type Opening, type Room } from '../model/types';

/**
 * A rectangular room from the scan's wall lines: of all rectangles the
 * detected lines can form, the one with wall behind most of its four edges.
 * (Not simply the outermost lines: real scans also catch walls of the next
 * room through doorways, and a rectangle reaching out to those has edges
 * with nothing behind them.) L-shapes and alcoves are then refined by hand.
 */
export function autoRoomFromScan(map: WallMapResult, height: number, scanId?: string): Room | null {
  const best = bestRectangle(map);
  if (!best) return null;
  const { x0, x1, z0, z1 } = best;
  const room: Room = {
    id: newId('room'),
    name: `Room ${store.project.rooms.length + 1}`,
    // Counter-clockwise in our convention (positive signed area).
    outline: [
      { x: x0, z: z0 },
      { x: x1, z: z0 },
      { x: x1, z: z1 },
      { x: x0, z: z1 },
    ],
    height: +height.toFixed(2),
    thickness: DEFAULTS.wallThickness,
    openings: [],
    scanId,
  };
  store.addRoom(room);
  store.select({ roomId: room.id });
  return room;
}

/** Fraction of a wall-map line segment with wall behind it (at any height). */
function coverage(map: WallMapResult, axis: 'x' | 'z', line: number, from: number, to: number): number {
  const at = (x: number, z: number) => {
    const i = Math.floor((x - map.originX) / map.cell), j = Math.floor((z - map.originZ) / map.cell);
    return i < 0 || j < 0 || i >= map.width || j >= map.height ? 0 : map.density[j * map.width + i];
  };
  const band = 0.06; // the line's position is good to a few cm
  let hit = 0, n = 0;
  for (let u = from + 0.05; u < to - 0.05; u += 0.05) {
    let max = 0;
    for (let d = -band; d <= band + 1e-9; d += map.cell) max = Math.max(max, axis === 'x' ? at(line + d, u) : at(u, line + d));
    n++;
    if (max >= 30) hit++;
  }
  return n ? hit / n : 0;
}

/** The best-supported rectangle from the wall lines (see autoRoomFromScan), or null. */
export function bestRectangle(map: WallMapResult): { x0: number; x1: number; z0: number; z1: number; score: number } | null {
  const lines = (ls: { pos: number; strength: number }[]) => ls.filter((l) => l.strength >= 0.1).map((l) => l.pos).sort((a, b) => a - b);
  const xs = lines(map.linesX), zs = lines(map.linesZ);
  const MIN = 1.2;
  let maxArea = 0;
  for (const x0 of xs) for (const x1 of xs) for (const z0 of zs) for (const z1 of zs) {
    if (x1 - x0 >= MIN && z1 - z0 >= MIN) maxArea = Math.max(maxArea, (x1 - x0) * (z1 - z0));
  }
  let best: { x0: number; x1: number; z0: number; z1: number; score: number } | null = null;
  for (let i = 0; i < xs.length; i++) for (let j = i + 1; j < xs.length; j++) {
    const x0 = xs[i], x1 = xs[j];
    if (x1 - x0 < MIN) continue;
    for (let k = 0; k < zs.length; k++) for (let l = k + 1; l < zs.length; l++) {
      const z0 = zs[k], z1 = zs[l];
      if (z1 - z0 < MIN) continue;
      const edges = [coverage(map, 'x', x0, z0, z1), coverage(map, 'x', x1, z0, z1), coverage(map, 'z', z0, x0, x1), coverage(map, 'z', z1, x0, x1)];
      // Mostly how well the walls are supported; a little for size, so a
      // cupboard front just inside a wall doesn't win a near tie.
      const score = edges.reduce((s, e) => s + e, 0) / 4 + (0.06 * (x1 - x0) * (z1 - z0)) / maxArea;
      if (!best || score > best.score) best = { x0, x1, z0, z1, score };
    }
  }
  return best && best.score >= 0.45 ? best : null;
}

/**
 * Doors and windows the scan suggests on wall `wall` of `room`, from gaps in
 * the points, leaving out any that overlap an opening already there (or one
 * in `also`).
 */
export function suggestOpenings(room: Room, wall: number, world: Float32Array, also: Opening[] = []): Opening[] {
  const out: Opening[] = [];
  const e = edge(room.outline, wall);
  for (const found of detectOpenings(world, e.a, e.b, room.height)) {
    // Points from the reveal edges leak into the boundary cells; widen by half a 5 cm cell per side.
    const d = { ...found, u0: Math.max(0, found.u0 - 0.025), u1: Math.min(e.length, found.u1 + 0.025) };
    const overlaps = [...room.openings, ...also, ...out].some(
      (o) => o.wall === wall && Math.abs(o.offset - (d.u0 + d.u1) / 2) < (o.width + (d.u1 - d.u0)) / 2,
    );
    if (overlaps) continue;
    const kind = d.sill === 0 ? 'door' : 'window';
    out.push(
      clampOpening(room, {
        id: newId(kind),
        kind,
        wall,
        offset: (d.u0 + d.u1) / 2,
        width: d.u1 - d.u0,
        height: d.top - d.sill,
        sill: d.sill,
      }),
    );
  }
  return out;
}

/**
 * Find doors and windows along every wall of `room` from gaps in the scan.
 * Openings overlapping existing ones are skipped. Returns how many were added.
 */
export function detectRoomOpenings(room: Room, world: Float32Array): number {
  const added: Opening[] = [];
  for (let i = 0; i < room.outline.length; i++) added.push(...suggestOpenings(room, i, world, added));
  if (added.length) store.updateRoom(room.id, (r) => ({ ...r, openings: [...r.openings, ...added] }));
  return added.length;
}
