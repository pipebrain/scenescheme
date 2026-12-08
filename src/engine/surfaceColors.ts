// Room surface colours from a coloured scan.
//
// For each surface we gather the scan points lying on it (floor: a thin band
// at y = 0 inside the outline; ceiling: a band at the room height; walls: near
// each wall's inner face, clear of corners, openings, skirting and the
// ceiling line) and take the per-channel median. The median ignores what
// sits in front of or on a surface (pictures, sockets, a plant against the
// wall) as long as most of the surface is visible, which a mean would not.
import { edge, pointInPolygon } from '../model/geometry';
import type { Room, RoomColors } from '../model/types';

/** Fewest points to trust a surface's colour. */
const MIN_POINTS = 40;

class Median {
  private bins = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  count = 0;

  add(r: number, g: number, b: number) {
    this.bins[0][to8(r)]++;
    this.bins[1][to8(g)]++;
    this.bins[2][to8(b)]++;
    this.count++;
  }

  /** sRGB hex of the per-channel median, or undefined with too few points. */
  hex(): string | undefined {
    if (this.count < MIN_POINTS) return undefined;
    const half = this.count / 2;
    const ch = this.bins.map((bins) => {
      let acc = 0;
      for (let i = 0; i < 256; i++) if ((acc += bins[i]) >= half) return i;
      return 255;
    });
    return '#' + ch.map((c) => c.toString(16).padStart(2, '0')).join('');
  }
}

/** Linear-light 0..1 (how three.js' PLY loader stores colours) to an sRGB byte. */
const to8 = (v: number) => {
  const c = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(c * 255)));
};

/**
 * Colours of a room's walls, floor and ceiling from world-frame scan points
 * (packed XYZ) and their colours (packed RGB, 0..1 linear). Surfaces with too
 * few points are left out.
 */
export function sampleRoomColors(room: Room, positions: Float32Array, colors: Float32Array): RoomColors {
  const out = room.outline;
  if (out.length < 3) return {};
  const h = room.height;
  const walls = new Median(), floor = new Median(), ceiling = new Median();

  // Bounds of the room, a little beyond the walls, to skip far points quickly.
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const v of out) {
    minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x);
    minZ = Math.min(minZ, v.z); maxZ = Math.max(maxZ, v.z);
  }
  const pad = 0.1;
  const edges = out.map((_, i) => edge(out, i));
  // Stretches of each wall to skip: its ends (corners) and its openings, with a margin.
  const skip = edges.map((e, i) => {
    const s: [number, number][] = [[-Infinity, 0.15], [e.length - 0.15, Infinity]];
    for (const o of room.openings) if (o.wall === i) s.push([o.offset - o.width / 2 - 0.1, o.offset + o.width / 2 + 0.1]);
    return s;
  });

  for (let i = 0, n = positions.length / 3; i < n; i++) {
    const x = positions[3 * i], y = positions[3 * i + 1], z = positions[3 * i + 2];
    if (x < minX - pad || x > maxX + pad || z < minZ - pad || z > maxZ + pad || y < -0.05 || y > h + 0.08) continue;
    const r = colors[3 * i], g = colors[3 * i + 1], b = colors[3 * i + 2];

    if (y < 0.03 || y > h - 0.05) {
      // Floor or ceiling, away from the walls (where skirting and cornices are).
      const p = { x, z };
      if (!pointInPolygon(p, out)) continue;
      let near = false;
      for (const e of edges) {
        const t = (x - e.a.x) * e.dir.x + (z - e.a.z) * e.dir.z;
        const d = (x - e.a.x) * e.normal.x + (z - e.a.z) * e.normal.z;
        if (t > -0.2 && t < e.length + 0.2 && d > -0.2) near = true;
      }
      if (near) continue;
      (y < 0.03 ? floor : ceiling).add(r, g, b);
      continue;
    }

    // Walls: between skirting and ceiling, within a few cm of an inner face.
    if (y < 0.25 || y > h - 0.25) continue;
    for (let k = 0; k < edges.length; k++) {
      const e = edges[k];
      const d = (x - e.a.x) * e.normal.x + (z - e.a.z) * e.normal.z; // < 0 inside the room
      if (d < -0.06 || d > 0.06) continue;
      const t = (x - e.a.x) * e.dir.x + (z - e.a.z) * e.dir.z;
      if (t < 0 || t > e.length || skip[k].some(([a, b2]) => t > a && t < b2)) continue;
      walls.add(r, g, b);
      break;
    }
  }

  const res: RoomColors = {};
  const w = walls.hex(), f = floor.hex(), c = ceiling.hex();
  if (w) res.walls = w;
  if (f) res.floor = f;
  if (c) res.ceiling = c;
  return res;
}
