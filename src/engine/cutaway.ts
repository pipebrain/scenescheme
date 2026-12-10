import * as THREE from 'three/webgpu';
import { float, max, positionWorld, step, texture, uniform, vec2 } from 'three/tsl';
import { clampOpening, edge } from '../model/geometry';
import type { Room, Vec2 } from '../model/types';
import { miter } from './roomMesh';

/**
 * Dollhouse walls, as in The Sims: all walls up; cutaway (the walls between
 * the camera and each room drop to a low stub, and ceilings go); or all walls
 * down to the stub.
 */
export type WallsMode = 'up' | 'cutaway' | 'down';

/** A feature standing out from a wall: it goes with its wall. */
export interface CutawayFeature {
  roomId: string;
  wall: number;
  u0: number;
  u1: number;
  depth: number;
}

/** Texels per side of the top-down mask. */
const N = 1024;
/** Ceiling heights in the mask's green channel, in steps of this many metres (255 steps: 10.2 m). */
const CEIL_STEP = 0.04;
/** Everything this far under a room's ceiling, inside the room, goes with the ceiling. */
const CEIL_BAND = 0.06;
/** The top of a cut wall, filled in as an architectural section fills cut walls. */
const CAP_COLOR = 0x3b3e45;

/**
 * The cutaway as a top-down mask over the model: red marks the footprint of
 * every cut wall (its thickness, a few centimetres either side for what lies
 * on it, and the features standing out from it), green the ceiling height
 * over each room's floor, blue just the cut walls themselves (less doorways)
 * for the cap on top of the stubs. Every layer's material asks `keep()` with its world
 * position, so walls, wall photos, scan textures, tiling materials, sky
 * surfaces, features, glass and the scan's own points all cut the same way,
 * from one texture redrawn only when the set of cut walls changes.
 */
export class Cutaway {
  mode: WallsMode = 'up';
  /** Called when the walls that are cut change (handles on them move down to the stub). */
  onChange: () => void = () => {};
  /** 1 while the cutaway applies (3D view, walls not up), else 0. */
  readonly on = uniform(0);
  /** Height of what's left of a cut wall (m). */
  readonly stub = uniform(0.3);
  /** minX, minZ, 1 / size, 1 / size of the mask (square texels). */
  private box = uniform(new THREE.Vector4(0, 0, 1, 1));
  private data = new Uint8Array(N * N * 4);
  private tex: THREE.DataTexture;
  private rooms: Room[] = [];
  private features: CutawayFeature[] = [];
  /** World size of a texel (m) and the mask's corner. */
  private cell = 1;
  private x0 = 0;
  private z0 = 0;
  /** What the mask shows now ('' = needs drawing). */
  private drawnKey = '';
  private ceilingsDrawn = false;
  /** Which walls are cut ("roomId#wall"), as drawn. */
  private cut = new Set<string>();
  /**
   * A lid over every stub, at the stub's height: walls are hollow prisms, and
   * without it you'd look down into them. Add it to the scene.
   */
  readonly cap: THREE.Mesh;

  constructor() {
    this.tex = new THREE.DataTexture(this.data, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.tex.magFilter = this.tex.minFilter = THREE.NearestFilter;
    this.tex.generateMipmaps = false;
    this.tex.wrapS = this.tex.wrapT = THREE.ClampToEdgeWrapping;
    this.tex.needsUpdate = true;
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicNodeMaterial({ color: CAP_COLOR });
    mat.opacityNode = step(0.5, this.sample(positionWorld as unknown as THREE.Node<'vec3'>).b) as unknown as THREE.Node<'float'>;
    mat.alphaTest = 0.5;
    this.cap = new THREE.Mesh(geo, mat);
    this.cap.name = 'cutaway cap';
    this.cap.visible = false;
    this.cap.frustumCulled = false;
  }

  /** The mask at a world position (x, z). */
  private sample(world: THREE.Node<'vec3'>) {
    const b = this.box;
    return texture(this.tex, vec2(world.x.sub(b.x).mul(b.z), world.z.sub(b.y).mul(b.w)));
  }

  setRooms(rooms: Room[]) {
    this.rooms = rooms;
    this.drawnKey = '';
    this.ceilingsDrawn = false;
  }

  setFeatures(features: CutawayFeature[]) {
    if (JSON.stringify(features) === JSON.stringify(this.features)) return;
    this.features = features;
    this.drawnKey = '';
  }

  /**
   * 1 where a fragment at `world` should show, 0 where the section cut
   * (`cutY`) or the cutaway takes it away.
   */
  keep(world: THREE.Node<'vec3'>, cutY: THREE.Node<'float'>): THREE.Node<'float'> {
    const m = this.sample(world);
    const wall = step(0.5, m.r).mul(step(this.stub, world.y));
    const ceiling = m.g.mul(255 * CEIL_STEP);
    const under = step(0.01, ceiling).mul(step(ceiling.sub(CEIL_BAND), world.y));
    const gone = max(wall, under).mul(this.on);
    return step(world.y, cutY).mul(float(1).sub(gone)) as unknown as THREE.Node<'float'>;
  }

  /** Does the cutaway take away the point (x, y, z)? (For picking: what isn't drawn can't be clicked.) */
  hides(x: number, y: number, z: number): boolean {
    if (!this.on.value || !this.drawnKey) return false;
    const i = Math.floor((x - this.x0) / this.cell);
    const j = Math.floor((z - this.z0) / this.cell);
    if (i < 0 || j < 0 || i >= N || j >= N) return false;
    const o = (j * N + i) * 4;
    if (this.data[o] > 127 && y > (this.stub.value as number)) return true;
    const ceiling = this.data[o + 1] * CEIL_STEP;
    return ceiling > 0.01 && y > ceiling - CEIL_BAND;
  }

  /** Is a room's wall cut down to the stub? */
  isCut(roomId: string, wall: number): boolean {
    return !!this.on.value && this.cut.has(`${roomId}#${wall}`);
  }

  /** Ceilings are gone while the cutaway applies. */
  get ceilingsHidden(): boolean {
    return !!this.on.value;
  }

  /**
   * Once a frame: decide which walls face `camera` (the camera is on their
   * outer side: they stand between it and their room) and redraw the mask if
   * that changed. `active`: the 3D view or play's dollhouse camera (the plan,
   * wall view and play's other cameras keep every wall). `capped`: the stubs'
   * lids show (the model is showing, and the section cut isn't lower).
   * `mode`: this frame's mode, when it isn't the user's (play's dollhouse
   * camera never has the walls up).
   */
  update(camera: THREE.Camera, active: boolean, capped = true, mode: WallsMode = this.mode) {
    const on = active && mode !== 'up' && this.rooms.length > 0;
    const was = this.on.value;
    this.on.value = on ? 1 : 0;
    this.cap.visible = on && capped;
    this.cap.position.y = (this.stub.value as number) + 0.001;
    if (!on) {
      if (was) this.onChange();
      return;
    }
    const cam = camera.getWorldPosition(new THREE.Vector3());
    const ortho = (camera as THREE.OrthographicCamera).isOrthographicCamera;
    const fwd = camera.getWorldDirection(new THREE.Vector3());
    const cut = new Set<string>();
    for (const r of this.rooms) {
      for (let i = 0; i < r.outline.length; i++) {
        const e = edge(r.outline, i);
        const facing =
          mode === 'down' ||
          (ortho ? -(e.normal.x * fwd.x + e.normal.z * fwd.z) > 0.02 : e.normal.x * (cam.x - e.a.x) + e.normal.z * (cam.z - e.a.z) > 0);
        if (facing) cut.add(`${r.id}#${i}`);
      }
    }
    const key = ([...cut].join(',') || '-') + `|${(this.stub.value as number).toFixed(3)}`;
    if (key === this.drawnKey) {
      if (!was) this.onChange();
      return;
    }
    const changed = !was || [...cut].join(',') !== [...this.cut].join(',');
    this.cut = cut;
    this.draw();
    this.drawnKey = key;
    if (changed) this.onChange();
  }

  // ------------------------------------------------------------------ drawing

  private draw() {
    if (!this.ceilingsDrawn) this.fit();
    const d = this.data;
    for (let o = 0; o < d.length; o += 4) d[o] = d[o + 2] = 0;
    const byId = new Map(this.rooms.map((r) => [r.id, r]));
    const stub = this.stub.value as number;
    for (const r of this.rooms) {
      for (let i = 0; i < r.outline.length; i++) {
        if (!this.cut.has(`${r.id}#${i}`)) continue;
        this.fillPoly(this.wallBand(r, i), 0);
        // The cap: the wall itself…
        this.fillPoly(this.wallBand(r, i, 0, r.thickness), 2);
      }
    }
    // …open where a door (or a low window) goes through the stub: any room's,
    // since back-to-back rooms build their shared wall once, with both rooms' doors.
    for (const r of this.rooms) {
      for (const raw of r.openings) {
        if (raw.wall >= r.outline.length) continue;
        const o = clampOpening(r, raw);
        if (o.sill >= stub) continue;
        const e = edge(r.outline, o.wall);
        const at = (u: number, v: number): Vec2 => ({ x: e.a.x + e.dir.x * u + e.normal.x * v, z: e.a.z + e.dir.z * u + e.normal.z * v });
        const u0 = o.offset - o.width / 2, u1 = o.offset + o.width / 2;
        this.fillPoly([at(u0, -0.02), at(u1, -0.02), at(u1, r.thickness + 0.02), at(u0, r.thickness + 0.02)], 2, 0);
      }
    }
    for (const f of this.features) {
      const r = byId.get(f.roomId);
      if (!r || f.wall >= r.outline.length || !this.cut.has(`${f.roomId}#${f.wall}`)) continue;
      const e = edge(r.outline, f.wall);
      const at = (u: number, v: number): Vec2 => ({ x: e.a.x + e.dir.x * u + e.normal.x * v, z: e.a.z + e.dir.z * u + e.normal.z * v });
      const m = 0.03, inward = -(f.depth + m);
      this.fillPoly([at(f.u0 - m, 0), at(f.u1 + m, 0), at(f.u1 + m, inward), at(f.u0 - m, inward)], 0);
    }
    if (!this.ceilingsDrawn) {
      for (let o = 1; o < d.length; o += 4) d[o] = 0;
      for (const r of this.rooms) this.fillCeiling(r);
      this.ceilingsDrawn = true;
    }
    this.tex.needsUpdate = true;
  }

  /** Square mask over every room, a metre to spare. */
  private fit() {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const r of this.rooms)
      for (const p of r.outline) {
        x0 = Math.min(x0, p.x);
        z0 = Math.min(z0, p.z);
        x1 = Math.max(x1, p.x);
        z1 = Math.max(z1, p.z);
      }
    if (!isFinite(x0)) (x0 = z0 = -1), (x1 = z1 = 1);
    // Texels no finer than 12 mm: a small project fills less of the texture, and draws faster.
    const size = Math.max(Math.max(x1 - x0, z1 - z0) + 2, N * 0.012);
    this.cell = size / N;
    this.x0 = (x0 + x1) / 2 - size / 2;
    this.z0 = (z0 + z1) / 2 - size / 2;
    this.box.value.set(this.x0, this.z0, 1 / size, 1 / size);
    this.cap.scale.set(size, 1, size);
    this.cap.position.x = this.x0 + size / 2;
    this.cap.position.z = this.z0 + size / 2;
  }

  /**
   * A wall's footprint, from a few centimetres inside the room to a few past
   * its outer face, its ends along the mitre lines: so neighbouring walls
   * meet on the bisector and a wall left standing isn't notched at the corner.
   */
  private wallBand(r: Room, i: number, inner = Math.max(0.06, this.cell * 1.5), outer = r.thickness + Math.max(0.05, this.cell * 1.5)): Vec2[] {
    const e = edge(r.outline, i);
    const n = r.outline.length;
    const along = (p: Vec2, m: Vec2, v: number): Vec2 => {
      const k = v / Math.max(1e-6, m.x * e.normal.x + m.z * e.normal.z);
      return { x: p.x + m.x * k, z: p.z + m.z * k };
    };
    const ma = miter(r.outline, i, r.thickness);
    const mb = miter(r.outline, (i + 1) % n, r.thickness);
    return [along(e.a, ma, -inner), along(e.b, mb, -inner), along(e.b, mb, outer), along(e.a, ma, outer)];
  }

  /** Set channel `ch` to `value` inside a polygon (even-odd, texel centres). */
  private fillPoly(poly: Vec2[], ch: number, value = 255) {
    const { cell, x0, z0, data } = this;
    let px0 = Infinity, pz0 = Infinity, px1 = -Infinity, pz1 = -Infinity;
    for (const p of poly) {
      px0 = Math.min(px0, p.x);
      pz0 = Math.min(pz0, p.z);
      px1 = Math.max(px1, p.x);
      pz1 = Math.max(pz1, p.z);
    }
    const i0 = Math.max(0, Math.floor((px0 - x0) / cell)), i1 = Math.min(N - 1, Math.ceil((px1 - x0) / cell));
    const j0 = Math.max(0, Math.floor((pz0 - z0) / cell)), j1 = Math.min(N - 1, Math.ceil((pz1 - z0) / cell));
    for (let j = j0; j <= j1; j++) {
      const z = z0 + (j + 0.5) * cell;
      for (let i = i0; i <= i1; i++) {
        const x = x0 + (i + 0.5) * cell;
        if (inside(poly, x, z)) data[(j * N + i) * 4 + ch] = value;
      }
    }
  }

  /** A room's ceiling height over its floor, kept a few centimetres off its walls. */
  private fillCeiling(r: Room) {
    if (r.outline.length < 3) return;
    const v = Math.min(255, Math.max(1, Math.round(r.height / CEIL_STEP)));
    this.fillPoly(r.outline, 1, v);
    // Then clear a band along each wall, so a wall's top edge never counts as ceiling.
    const d = Math.max(0.03, this.cell * 1.5);
    for (let i = 0; i < r.outline.length; i++) {
      const e = edge(r.outline, i);
      const at = (u: number, w: number): Vec2 => ({ x: e.a.x + e.dir.x * u + e.normal.x * w, z: e.a.z + e.dir.z * u + e.normal.z * w });
      this.fillPoly([at(-d, -d), at(e.length + d, -d), at(e.length + d, d), at(-d, d)], 1, 0);
    }
  }
}

function inside(poly: Vec2[], x: number, z: number): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) c = !c;
  }
  return c;
}

