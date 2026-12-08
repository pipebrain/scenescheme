// How much scan lies on one wall, as a grid over the wall's face: doors and
// windows are the empty rectangles. Used for the wall view's density image
// and to snap opening edges to door and window frames (sharp changes).
import { edge } from '../model/geometry';
import type { Room } from '../model/types';

export interface WallDensity {
  cell: number;
  /** Columns along the wall, rows up from the floor. */
  nu: number;
  nv: number;
  /** Points per cell (averaged with its neighbours), row-major from the floor up. */
  counts: Float32Array;
  /** 1 where a cell has enough points to count as wall. */
  occ: Uint8Array;
}

/**
 * Bin the points within a slab around wall `wall`'s inner face (`inside`
 * metres into the room, `beyond` into the wall) into `cell`-sized squares.
 */
export function wallDensity(world: Float32Array, room: Room, wall: number, cell = 0.02, inside = 0.1, beyond = 0.08): WallDensity {
  const e = edge(room.outline, wall);
  const nu = Math.max(1, Math.ceil(e.length / cell));
  const nv = Math.max(1, Math.ceil(room.height / cell));
  const counts = new Float32Array(nu * nv);
  for (let i = 0; i < world.length; i += 3) {
    const x = world[i] - e.a.x, y = world[i + 1], z = world[i + 2] - e.a.z;
    const d = x * e.normal.x + z * e.normal.z;
    if (d < -inside || d > beyond) continue;
    const u = x * e.dir.x + z * e.dir.z;
    const cu = Math.floor(u / cell), cv = Math.floor(y / cell);
    if (cu < 0 || cu >= nu || cv < 0 || cv >= nv) continue;
    counts[cv * nu + cu]++;
  }
  // Mesh scans give only a point or two per cell: average each cell with its
  // neighbours (3 × 3) before deciding what is wall.
  const smooth = new Float32Array(nu * nv);
  for (let v = 0; v < nv; v++) {
    for (let u = 0; u < nu; u++) {
      let sum = 0, n = 0;
      for (let dv = -1; dv <= 1; dv++) {
        const vv = v + dv;
        if (vv < 0 || vv >= nv) continue;
        for (let du = -1; du <= 1; du++) {
          const uu = u + du;
          if (uu < 0 || uu >= nu) continue;
          sum += counts[vv * nu + uu];
          n++;
        }
      }
      smooth[v * nu + u] = sum / n;
    }
  }
  // Wall where a cell has a good share of a typical filled cell's points.
  const filled = [...smooth].filter((c) => c > 0).sort((a, b) => a - b);
  const median = filled.length ? filled[filled.length >> 1] : 1;
  const min = median * 0.35;
  const occ = new Uint8Array(nu * nv);
  for (let k = 0; k < smooth.length; k++) occ[k] = smooth[k] >= min ? 1 : 0;
  return { cell, nu, nv, counts: smooth, occ };
}

/** The density as an RGBA image (row 0 at the floor): wall cells light blue, gaps clear. */
export function densityImage(d: WallDensity): Uint8Array {
  const rgba = new Uint8Array(d.nu * d.nv * 4);
  const filled = [...d.counts].filter((c) => c > 0).sort((a, b) => a - b);
  const top = filled.length ? filled[Math.floor(filled.length * 0.95)] : 1;
  for (let k = 0; k < d.counts.length; k++) {
    const t = Math.min(1, d.counts[k] / top);
    const o = k * 4;
    rgba[o] = 120 + 100 * t;
    rgba[o + 1] = 190 + 50 * t;
    rgba[o + 2] = 255;
    rgba[o + 3] = d.counts[k] === 0 ? 0 : d.occ[k] ? 90 + Math.round(150 * t) : 45;
  }
  return rgba;
}

/** Share of wall cells in each column between heights y0..y1 (or each row between u0..u1). */
function profile(d: WallDensity, axis: 'u' | 'v', from: number, to: number): Float32Array {
  const n = axis === 'u' ? d.nu : d.nv;
  const out = new Float32Array(n);
  const lim = axis === 'u' ? d.nv : d.nu;
  const a = Math.max(0, Math.floor(Math.min(from, to) / d.cell)), b = Math.min(lim, Math.ceil(Math.max(from, to) / d.cell));
  if (b <= a) return out;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = a; j < b; j++) s += axis === 'u' ? d.occ[j * d.nu + i] : d.occ[i * d.nu + j];
    out[i] = s / (b - a);
  }
  return out;
}

/** The sharpest edge in a profile within `tol` of `at` (metres), if it's sharp enough. */
function sharpest(p: Float32Array, cell: number, at: number, tol: number): number | null {
  const lo = Math.max(2, Math.floor((at - tol) / cell)), hi = Math.min(p.length - 2, Math.ceil((at + tol) / cell));
  let best: number | null = null;
  let bs = 0.35;
  for (let i = lo; i <= hi; i++) {
    // Mean of two cells after the boundary minus two before it.
    const s = Math.abs((p[i] + p[i + 1]) / 2 - (p[i - 1] + p[i - 2]) / 2);
    if (s > bs) {
      bs = s;
      best = i * cell;
    }
  }
  return best;
}

/**
 * Snap an opening's vertical edge at `u` (along the wall) to a frame in the
 * scan: the sharpest change in wall coverage across heights y0..y1, within `tol`.
 */
export function snapEdgeU(d: WallDensity, u: number, y0: number, y1: number, tol: number): number | null {
  return sharpest(profile(d, 'u', y0, y1), d.cell, u, tol);
}

/** Snap an opening's horizontal edge at height `y` to the scan, across u0..u1. */
export function snapEdgeY(d: WallDensity, y: number, u0: number, u1: number, tol: number): number | null {
  return sharpest(profile(d, 'v', u0, u1), d.cell, y, tol);
}
