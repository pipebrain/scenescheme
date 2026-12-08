// A Blender-style transform gizmo: arrows, plane squares and a view circle to
// move; axis rings, a view ring and a trackball to rotate; box-tipped axes,
// planes and an outer ring to scale. It is drawn on top of everything at a
// constant size on screen, and picked in screen space (distance to the
// projected handles), which needs no invisible picking meshes and gives the
// same feel at any zoom.
//
// The gizmo only says which handle is under the pointer; the drag itself is
// worked out by editor/transform.ts, shared with the G / R / S keys.
import * as THREE from 'three/webgpu';
import { AXIS_COLORS, BLENDER_AXES } from './axes';
import type { Viewer } from './viewer';

/** The active tool in the tool strip ('select': no gizmo). */
export type GizmoMode = 'select' | 'translate' | 'rotate' | 'scale' | 'all';
export type Orientation = 'global' | 'local';

/** Axes are Blender's: 0 = X, 1 = Y, 2 = Z (see engine/axes.ts). */
export type GizmoPart =
  | { op: 'translate'; axis: number }
  | { op: 'translate-plane'; normal: number }
  | { op: 'translate-view' }
  | { op: 'rotate'; axis: number }
  | { op: 'rotate-view' }
  | { op: 'trackball' }
  | { op: 'scale'; axis: number }
  | { op: 'scale-plane'; normal: number }
  | { op: 'scale-uniform' };

/** Gizmo radius on screen (px). */
const SIZE_PX = 85;
const WHITE = 0xffffff;
const ORDER = 1000;

type Space = 'oriented' | 'local' | 'bill';
type Shape = 'segment' | 'quad' | 'ring' | 'point' | 'disc';

interface PartDef {
  part: GizmoPart;
  space: Space;
  shape: Shape;
  /** Sample points in the space's local frame (units of the gizmo radius). */
  pts: THREE.Vector3[];
  /** Pick tolerance (px), or for discs the radius in gizmo units. */
  tol: number;
  /** Lower is picked first when several handles are under the pointer. */
  priority: number;
  modes: GizmoMode[];
  meshes: THREE.Mesh[];
  /** The axis (for hiding when it points at the camera) or plane normal. */
  axis?: number;
  color: number;
  baseOpacity: number;
}

const ring = (r: number, n = 48, axis = 2) => {
  const pts: THREE.Vector3[] = [];
  const u = BLENDER_AXES[(axis + 1) % 3], v = BLENDER_AXES[(axis + 2) % 3];
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push(u.clone().multiplyScalar(Math.cos(a) * r).addScaledVector(v, Math.sin(a) * r));
  }
  return pts;
};
/** Same in the billboard frame, which faces the camera (its XY plane is the screen). */
const billRing = (r: number, n = 48) => {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, 0));
  }
  return pts;
};

export class Gizmo {
  readonly root = new THREE.Group();
  private oriented = new THREE.Group();
  private local = new THREE.Group();
  private bill = new THREE.Group();
  private parts: PartDef[] = [];
  private mode: GizmoMode = 'translate';
  private attached = false;
  private hover: PartDef | null = null;
  private active: PartDef | null = null;
  private pivot = new THREE.Vector3();
  private frame = new THREE.Quaternion();
  private orientation: Orientation = 'global';
  private allowed = { translate: true, rotate: true, scale: true };

  constructor(private viewer: Viewer) {
    this.root.name = 'gizmo';
    this.root.add(this.oriented, this.local, this.bill);
    this.root.visible = false;
    viewer.scene.add(this.root);
    this.build();
  }

  /** Show the gizmo at a pivot with the target's own axes (for Local orientation). */
  attach(pivot: THREE.Vector3, frame: THREE.Quaternion, allowed = { translate: true, rotate: true, scale: true }) {
    this.pivot.copy(pivot);
    this.frame.copy(frame);
    this.allowed = allowed;
    this.attached = true;
  }

  detach() {
    this.attached = false;
    this.hover = this.active = null;
    this.root.visible = false;
  }

  get isAttached() {
    return this.attached;
  }

  setMode(m: GizmoMode) {
    this.mode = m;
  }

  setOrientation(o: Orientation) {
    this.orientation = o;
  }

  /** Axis directions (app space) the handles currently use: global or the target's own. */
  axesFor(part: GizmoPart): THREE.Vector3[] {
    const q = part.op.startsWith('scale') || this.orientation === 'local' ? this.frame : new THREE.Quaternion();
    return BLENDER_AXES.map((a) => a.clone().applyQuaternion(q));
  }

  /** Highlight the handle being dragged (and hide the others), or null when the drag ends. */
  setActive(part: GizmoPart | null) {
    this.active = part ? (this.parts.find((p) => sameAs(p.part, part) && p.modes.includes(this.mode)) ?? null) : null;
  }

  /** Call every frame (before rendering). */
  update() {
    const show = this.attached && this.mode !== 'select';
    this.root.visible = show;
    if (!show) return;
    const cam = this.viewer.camera;
    const s = SIZE_PX * this.viewer.pixelSizeAt(this.pivot);
    this.root.position.copy(this.pivot);
    this.root.scale.setScalar(s);
    this.oriented.quaternion.copy(this.orientation === 'local' ? this.frame : new THREE.Quaternion());
    this.local.quaternion.copy(this.frame);
    this.bill.quaternion.copy(cam.quaternion);
    this.root.updateMatrixWorld(true);

    const view = this.viewDir();
    for (const p of this.parts) {
      const on = this.visible(p, view);
      const hot = p === this.active || (!this.active && p === this.hover);
      for (const m of p.meshes) {
        m.visible = on && (!this.active || p === this.active);
        const mat = m.material as THREE.MeshBasicNodeMaterial;
        mat.color.set(hot ? 0xfff0a0 : p.color);
        mat.opacity = p.shape === 'disc' ? (hot ? 0.12 : 0) : hot ? 1 : p.baseOpacity;
      }
    }
  }

  /** Mark the handle under a canvas point as hovered; returns it. */
  hoverAt(x: number, y: number): GizmoPart | null {
    const p = this.pick(x, y);
    this.hover = p;
    return p?.part ?? null;
  }

  /** The handle under a canvas point (px), if any. */
  hit(x: number, y: number): GizmoPart | null {
    return this.pick(x, y)?.part ?? null;
  }

  private pick(x: number, y: number): PartDef | null {
    if (!this.attached || this.mode === 'select' || !this.root.visible) return null;
    const view = this.viewDir();
    const centre = this.screen(this.root, new THREE.Vector3());
    const unitPx = SIZE_PX;
    let best: { p: PartDef; score: number } | null = null;
    for (const p of this.parts) {
      if (!this.visible(p, view)) continue;
      const g = this.group(p.space);
      const pts = p.pts.map((v) => this.screen(g, v));
      let d = Infinity;
      if (p.shape === 'point') d = Math.hypot(pts[0].x - x, pts[0].y - y);
      else if (p.shape === 'segment' || p.shape === 'ring') {
        for (let i = 0; i + 1 < pts.length; i++) d = Math.min(d, segDist(x, y, pts[i], pts[i + 1]));
      } else if (p.shape === 'quad') d = inQuad(x, y, pts) ? 0 : Infinity;
      else if (p.shape === 'disc') d = Math.hypot(centre.x - x, centre.y - y) <= p.tol * unitPx ? 0 : Infinity;
      const tol = p.shape === 'disc' || p.shape === 'quad' ? 0.5 : p.tol;
      if (d > tol) continue;
      const score = p.priority * 100 + d;
      if (!best || score < best.score) best = { p, score };
    }
    return best?.p ?? null;
  }

  private group(space: Space) {
    return space === 'oriented' ? this.oriented : space === 'local' ? this.local : this.bill;
  }

  private screen(g: THREE.Object3D, v: THREE.Vector3) {
    const w = v.clone().applyMatrix4(g.matrixWorld);
    return this.viewer.toScreen(w.x, w.y, w.z);
  }

  private viewDir() {
    const cam = this.viewer.camera;
    if ((cam as THREE.OrthographicCamera).isOrthographicCamera) return cam.getWorldDirection(new THREE.Vector3());
    return this.pivot.clone().sub(cam.position).normalize();
  }

  private visible(p: PartDef, view: THREE.Vector3): boolean {
    if (!p.modes.includes(this.mode)) return false;
    const op = p.part.op;
    if (op.startsWith('translate') && !this.allowed.translate) return false;
    if ((op.startsWith('rotate') || op === 'trackball') && !this.allowed.rotate) return false;
    if (op.startsWith('scale') && !this.allowed.scale) return false;
    if (p.axis === undefined) return true;
    const a = BLENDER_AXES[p.axis].clone().applyQuaternion(this.group(p.space).quaternion);
    const facing = Math.abs(a.dot(view));
    if (op === 'translate' || op === 'scale') return facing < 0.97; // pointing at the camera
    if (op === 'translate-plane' || op === 'scale-plane') return facing > 0.2; // seen edge-on
    return facing > 0.03; // rings: hidden only exactly edge-on
  }

  // ------------------------------------------------------------- building

  private material(color: number, opacity = 1) {
    return new THREE.MeshBasicNodeMaterial({
      color,
      transparent: true,
      opacity,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
  }

  private add(def: Omit<PartDef, 'meshes'>, geos: { geo: THREE.BufferGeometry; at?: THREE.Vector3; dir?: THREE.Vector3; up?: THREE.Vector3 }[]) {
    const p: PartDef = { ...def, meshes: [] };
    for (const g of geos) {
      const m = new THREE.Mesh(g.geo, this.material(def.color, def.baseOpacity));
      if (g.dir) m.quaternion.setFromUnitVectors(g.up ?? new THREE.Vector3(0, 1, 0), g.dir);
      if (g.at) m.position.copy(g.at);
      m.renderOrder = ORDER;
      m.frustumCulled = false;
      this.group(def.space).add(m);
      p.meshes.push(m);
    }
    this.parts.push(p);
  }

  private build() {
    const T: GizmoMode[] = ['translate', 'all'];
    const zUp = new THREE.Vector3(0, 0, 1);
    const shaft = (from: number, to: number, a: THREE.Vector3) => ({
      geo: new THREE.CylinderGeometry(0.013, 0.013, to - from, 6),
      at: a.clone().multiplyScalar((from + to) / 2),
      dir: a,
    });

    for (let i = 0; i < 3; i++) {
      const a = BLENDER_AXES[i];
      const color = AXIS_COLORS[i];
      const u = BLENDER_AXES[(i + 1) % 3], v = BLENDER_AXES[(i + 2) % 3];

      // Move: arrow
      this.add(
        { part: { op: 'translate', axis: i }, space: 'oriented', shape: 'segment', pts: [a.clone().multiplyScalar(0.22), a.clone().multiplyScalar(1.06)], tol: 8, priority: 2, modes: T, axis: i, color, baseOpacity: 1 },
        [shaft(0.22, 0.9, a), { geo: new THREE.ConeGeometry(0.05, 0.17, 12), at: a.clone().multiplyScalar(0.97), dir: a }],
      );
      // Move: plane square in the plane of the two other axes, coloured like the axis it excludes (as Blender does)
      const c = u.clone().add(v).multiplyScalar(0.32);
      const h = 0.07;
      const corners = [
        c.clone().addScaledVector(u, -h).addScaledVector(v, -h),
        c.clone().addScaledVector(u, h).addScaledVector(v, -h),
        c.clone().addScaledVector(u, h).addScaledVector(v, h),
        c.clone().addScaledVector(u, -h).addScaledVector(v, h),
      ];
      this.add({ part: { op: 'translate-plane', normal: i }, space: 'oriented', shape: 'quad', pts: corners, tol: 0, priority: 1, modes: ['translate'], axis: i, color, baseOpacity: 0.55 }, [
        { geo: new THREE.PlaneGeometry(2 * h, 2 * h), at: c, dir: a, up: zUp },
      ]);

      // Rotate: ring around the axis
      for (const [mode, r] of [['rotate', 0.85], ['all', 0.72]] as const) {
        this.add({ part: { op: 'rotate', axis: i }, space: 'oriented', shape: 'ring', pts: ring(r, 64, i), tol: 7, priority: 3, modes: [mode], axis: i, color, baseOpacity: 1 }, [
          { geo: new THREE.TorusGeometry(r, 0.013, 6, 96), dir: a, up: zUp },
        ]);
      }

      // Scale: box-tipped axis (always in the target's own frame), and plane squares
      for (const [mode, tip, priority] of [['scale', 1.0, 2], ['all', 0.52, 0]] as const) {
        const geos: { geo: THREE.BufferGeometry; at?: THREE.Vector3; dir?: THREE.Vector3 }[] = [{ geo: new THREE.BoxGeometry(0.1, 0.1, 0.1), at: a.clone().multiplyScalar(tip), dir: a }];
        if (mode === 'scale') geos.push(shaft(0.22, tip - 0.05, a));
        this.add(
          {
            part: { op: 'scale', axis: i },
            space: 'local',
            shape: mode === 'scale' ? 'segment' : 'point',
            pts: mode === 'scale' ? [a.clone().multiplyScalar(0.22), a.clone().multiplyScalar(tip + 0.06)] : [a.clone().multiplyScalar(tip)],
            tol: mode === 'scale' ? 8 : 10,
            priority,
            modes: [mode],
            axis: i,
            color,
            baseOpacity: 1,
          },
          geos,
        );
      }
      this.add({ part: { op: 'scale-plane', normal: i }, space: 'local', shape: 'quad', pts: corners, tol: 0, priority: 1, modes: ['scale'], axis: i, color, baseOpacity: 0.55 }, [
        { geo: new THREE.PlaneGeometry(2 * h, 2 * h), at: c, dir: a, up: zUp },
      ]);
    }

    // Centre circle: move in the view plane (scale tool: uniform scale)
    for (const [mode, part] of [
      ['translate', { op: 'translate-view' }],
      ['all', { op: 'translate-view' }],
      ['scale', { op: 'scale-uniform' }],
    ] as const) {
      this.add({ part, space: 'bill', shape: 'ring', pts: billRing(0.13, 24), tol: 9, priority: 1, modes: [mode], color: WHITE, baseOpacity: 0.9 }, [
        { geo: new THREE.TorusGeometry(0.13, 0.014, 6, 48) },
      ]);
    }
    // Outer ring: rotate about the view direction (scale tool: uniform scale)
    for (const [mode, part] of [
      ['rotate', { op: 'rotate-view' }],
      ['scale', { op: 'scale-uniform' }],
    ] as const) {
      this.add({ part, space: 'bill', shape: 'ring', pts: billRing(1.12, 64), tol: 7, priority: 3, modes: [mode], color: WHITE, baseOpacity: 0.75 }, [
        { geo: new THREE.TorusGeometry(1.12, 0.012, 6, 96) },
      ]);
    }
    // Trackball: anywhere inside the rings (rotate tool only), shown faintly when hovered
    this.add({ part: { op: 'trackball' }, space: 'bill', shape: 'disc', pts: [], tol: 0.8, priority: 5, modes: ['rotate'], color: WHITE, baseOpacity: 0 }, [
      { geo: new THREE.CircleGeometry(0.85, 48) },
    ]);
  }
}

function sameAs(a: GizmoPart, b: GizmoPart) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function segDist(x: number, y: number, a: { x: number; y: number }, b: { x: number; y: number }) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy || 1e-9;
  const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l2));
  return Math.hypot(a.x + t * dx - x, a.y + t * dy - y);
}

function inQuad(x: number, y: number, q: { x: number; y: number }[]) {
  let inside = false;
  for (let i = 0, j = q.length - 1; i < q.length; j = i++) {
    const a = q[i], b = q[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
