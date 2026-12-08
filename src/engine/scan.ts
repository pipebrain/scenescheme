// Thin wrapper over the Rust/WASM scan-core module (wasm/scan-core).
import init, { analyze_room, detect_openings, to_world, voxel_downsample, wall_map } from '../wasm/scan-core/scan_core.js';
import wasmUrl from '../wasm/scan-core/scan_core_bg.wasm?url';

let ready: Promise<unknown> | null = null;

export function initScanCore(): Promise<unknown> {
  ready ??= init({ module_or_path: wasmUrl });
  return ready;
}

export interface Downsampled {
  positions: Float32Array;
  colors: Float32Array | null;
  ms: number;
}

export function downsample(positions: Float32Array, colors: Float32Array | null, voxel: number): Downsampled {
  const t0 = performance.now();
  const set = voxel_downsample(positions, colors ?? new Float32Array(0), voxel);
  const out = {
    positions: set.positions,
    colors: colors ? set.colors : null,
    ms: performance.now() - t0,
  };
  set.free();
  return out;
}

export interface RoomResult {
  floor: number;
  ceiling: number;
  /** Rotation about +Y (three.js convention) that squares the walls to X/Z. */
  yawDeg: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  planeSupport: number;
  histogram: Uint32Array;
  histMin: number;
  histBin: number;
  ms: number;
}

export function analyzeRoom(positions: Float32Array): RoomResult {
  const t0 = performance.now();
  const r = analyze_room(positions);
  const out: RoomResult = {
    floor: r.floor,
    ceiling: r.ceiling,
    yawDeg: r.yaw_deg,
    minX: r.min_x,
    maxX: r.max_x,
    minZ: r.min_z,
    maxZ: r.max_z,
    planeSupport: r.plane_support,
    histogram: r.histogram,
    histMin: r.hist_min,
    histBin: r.hist_bin,
    ms: performance.now() - t0,
  };
  r.free();
  return out;
}

/** Raw scan positions -> world frame (squared to the walls, floor at y = 0). */
export function toWorld(positions: Float32Array, a: { yawDeg: number; offsetX: number; floor: number; offsetZ: number }): Float32Array {
  return to_world(positions, a.yawDeg, a.offsetX, -a.floor, a.offsetZ);
}

export interface WallLine {
  /** x for lines along Z, z for lines along X. */
  pos: number;
  /** 0..1 relative to the strongest wall. */
  strength: number;
}

export interface WallMapResult {
  width: number;
  height: number;
  originX: number;
  originZ: number;
  cell: number;
  /** Row j is z = originZ + j * cell. */
  density: Uint8Array;
  linesX: WallLine[];
  linesZ: WallLine[];
}

const pairs = (a: Float32Array): WallLine[] => {
  const out: WallLine[] = [];
  for (let i = 0; i + 1 < a.length; i += 2) out.push({ pos: a[i], strength: a[i + 1] });
  return out;
};

export function wallMap(world: Float32Array, roomHeight: number, cell = 0.02): WallMapResult {
  const m = wall_map(world, roomHeight, cell);
  const out: WallMapResult = {
    width: m.width,
    height: m.height,
    originX: m.origin_x,
    originZ: m.origin_z,
    cell: m.cell,
    density: m.density,
    linesX: pairs(m.lines_x),
    linesZ: pairs(m.lines_z),
  };
  m.free();
  return out;
}

export interface DetectedOpening {
  u0: number;
  u1: number;
  sill: number;
  top: number;
}

/** Gaps in the scan along the wall a -> b (world frame). */
export function detectOpenings(
  world: Float32Array,
  a: { x: number; z: number },
  b: { x: number; z: number },
  roomHeight: number,
  tolerance = 0.12,
): DetectedOpening[] {
  const r = detect_openings(world, a.x, a.z, b.x, b.z, roomHeight, tolerance);
  const out: DetectedOpening[] = [];
  for (let i = 0; i + 3 < r.length; i += 4) out.push({ u0: r[i], u1: r[i + 1], sill: r[i + 2], top: r[i + 3] });
  return out;
}
