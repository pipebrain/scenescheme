// Move / rotate / scale operations, shared by the gizmo and Blender's modal
// keys (G, R, S, then X / Y / Z to lock an axis, a typed number for an exact
// value, Enter or click to confirm, Esc or right-click to cancel).
//
// An operation turns pointer movement into a Delta (a translation, a rotation
// about the pivot, and scale factors along the target's own axes) measured
// from where it started, and hands it to a TransformTarget, which knows how
// that maps onto a model, an opening or a room. Each update replaces the last,
// so cancelling is just the store's gesture cancel.
import * as THREE from 'three/webgpu';
import { APP_AXIS_OF_BLENDER, AXIS_NAMES, BLENDER_AXES, eulerOf, quatOf, toBlender } from '../engine/axes';
import type { GizmoPart } from '../engine/gizmo';
import type { Viewer } from '../engine/viewer';
import { store } from '../model/store.svelte';
import { clampOpening, edge, fmtLen } from '../model/geometry';
import { alongLine } from './handles3d';
import type { Feature, Opening, PlacedObject, Project, Room } from '../model/types';
import { featureFrame } from '../engine/features';

export type OpKind = 'translate' | 'rotate' | 'scale' | 'trackball';

export interface Delta {
  /** World translation (m). */
  t: THREE.Vector3;
  /** World rotation about the pivot. */
  q: THREE.Quaternion;
  /** Scale factors along the target's own axes (app space: local x, y, z). */
  s: THREE.Vector3;
}

export interface Snap {
  on: boolean;
  /** Metres, degrees, and a scale step (0.05 = 5 %). */
  move: number;
  angle: number;
  scale: number;
}

export interface TransformTarget {
  label: string;
  pivot: THREE.Vector3;
  /** The target's own axes (for Local orientation and for scaling). */
  frame: THREE.Quaternion;
  can: { translate: boolean; rotate: boolean; scale: boolean };
  /** Set the target to its start state changed by `d` (called on every pointer move). */
  apply(d: Delta): void;
  /** The target's state after the change, for the readout (e.g. "W 0.90 m · H 2.05 m"). */
  status?(): string;
}

type Constraint = { type: 'none' } | { type: 'axis' | 'plane'; axis: number; local: boolean };

const r = (v: number, step: number) => +(Math.round(v / step) * step).toFixed(6);
const identity = (): Delta => ({ t: new THREE.Vector3(), q: new THREE.Quaternion(), s: new THREE.Vector3(1, 1, 1) });

// ----------------------------------------------------------------- targets

export function modelTarget(o: PlacedObject): TransformTarget {
  const p0 = new THREE.Vector3(o.position.x, o.position.y, o.position.z);
  const q0 = quatOf(o.rotation);
  const s0 = { ...o.scale };
  return {
    label: o.name,
    pivot: p0.clone(),
    frame: q0.clone(),
    can: { translate: true, rotate: true, scale: true },
    apply(d) {
      const p = p0.clone().add(d.t);
      const q = d.q.clone().multiply(q0);
      store.updateObject(o.id, (x) => ({
        ...x,
        // Never below the floor (a free move follows the view plane, which can point down).
        position: { x: r(p.x, 0.001), y: Math.max(0, r(p.y, 0.001)), z: r(p.z, 0.001) },
        rotation: eulerOf(q),
        scale: { x: Math.max(0.01, r(s0.x * d.s.x, 0.001)), y: Math.max(0.01, r(s0.y * d.s.y, 0.001)), z: Math.max(0.01, r(s0.z * d.s.z, 0.001)) },
      }));
    },
  };
}

/** An opening's frame: x along the wall, y up, z into the room. */
export function openingFrame(room: Room, o: Opening): { pivot: THREE.Vector3; frame: THREE.Quaternion; dir: THREE.Vector3 } {
  const e = edge(room.outline, o.wall);
  const dir = new THREE.Vector3(e.dir.x, 0, e.dir.z);
  const inward = new THREE.Vector3(-e.normal.x, 0, -e.normal.z);
  const m = new THREE.Matrix4().makeBasis(dir, new THREE.Vector3(0, 1, 0), inward);
  const pivot = new THREE.Vector3(e.a.x, o.sill + o.height / 2, e.a.z).addScaledVector(dir, o.offset);
  return { pivot, frame: new THREE.Quaternion().setFromRotationMatrix(m), dir };
}

export function openingTarget(room: Room, raw: Opening): TransformTarget {
  const o = clampOpening(room, raw);
  const { pivot, frame, dir } = openingFrame(room, o);
  const door = o.kind === 'door';
  const now = () => store.room(room.id)?.openings.find((x) => x.id === o.id);
  return {
    label: door ? 'Door' : 'Window',
    pivot,
    frame,
    can: { translate: true, rotate: false, scale: true },
    apply(d) {
      const width = o.width * d.s.x;
      const height = o.height * d.s.y;
      const centre = o.sill + o.height / 2 + (door ? 0 : d.t.y);
      const sill = door ? 0 : centre - height / 2;
      store.updateOpening(room.id, o.id, (x) =>
        clampOpening(room, { ...x, offset: r(o.offset + d.t.dot(dir), 0.01), width: r(width, 0.01), height: r(height, 0.01), sill: r(Math.max(0, sill), 0.01) }),
      );
    },
    status() {
      const x = now();
      if (!x) return '';
      const e = edge(room.outline, x.wall);
      const left = x.offset - x.width / 2, right = e.length - x.offset - x.width / 2;
      return `W ${fmtLen(x.width)} · H ${fmtLen(x.height)}${door ? '' : ` · sill ${fmtLen(x.sill)}`} · ${fmtLen(left)} | ${fmtLen(right)} from the corners`;
    },
  };
}

/**
 * A feature: on a wall it slides over the wall and resizes (X across, Y up,
 * Z how far it stands out); free-standing it moves, turns and resizes like a
 * model (Z scales its thickness).
 */
export function featureTarget(project: Project, f: Feature): TransformTarget | null {
  const fr = featureFrame(project, f);
  if (!fr) return null;
  const now = () => store.feature(f.id);
  const size = () => {
    const x = now();
    if (!x) return '';
    const s = 'roomId' in x.host ? [x.host.rect.w, x.host.rect.h] : x.host.size;
    return `W ${fmtLen(s[0])} · H ${fmtLen(s[1])}${x.depth > 0 ? ` · D ${fmtLen(x.depth)}` : ''}`;
  };
  const host = f.host;
  if ('roomId' in host) {
    const room = fr.room!;
    const e = edge(room.outline, host.wall);
    const dir = new THREE.Vector3(e.dir.x, 0, e.dir.z);
    const r0 = host.rect;
    return {
      label: f.name,
      pivot: fr.origin.clone(),
      frame: fr.quat.clone(),
      can: { translate: true, rotate: false, scale: true },
      apply(d) {
        const w = Math.max(0.05, Math.min(e.length, r(r0.w * d.s.x, 0.01)));
        const h = Math.max(0.05, Math.min(room.height, r(r0.h * d.s.y, 0.01)));
        const cu = r0.u + r0.w / 2 + d.t.dot(dir), cv = r0.v + r0.h / 2 + d.t.y;
        const u = r(Math.max(0, Math.min(e.length - w, cu - w / 2)), 0.01);
        const v = r(Math.max(0, Math.min(room.height - h, cv - h / 2)), 0.01);
        const depth = f.depth > 0 ? Math.max(0, r(f.depth * d.s.z, 0.005)) : f.depth;
        store.updateFeature(f.id, (x) => ({ ...x, depth, host: { ...host, rect: { u, v, w, h } } }));
      },
      status: size,
    };
  }
  const p0 = fr.origin.clone();
  const q0 = fr.quat.clone();
  return {
    label: f.name,
    pivot: p0.clone(),
    frame: q0.clone(),
    can: { translate: true, rotate: true, scale: true },
    apply(d) {
      const p = p0.clone().add(d.t);
      const q = d.q.clone().multiply(q0);
      const sz: [number, number] = [Math.max(0.02, r(host.size[0] * d.s.x, 0.001)), Math.max(0.02, r(host.size[1] * d.s.y, 0.001))];
      const depth = f.depth > 0 ? Math.max(0, r(f.depth * d.s.z, 0.001)) : f.depth;
      store.updateFeature(f.id, (x) => ({ ...x, depth, host: { position: { x: r(p.x, 0.001), y: Math.max(0, r(p.y, 0.001)), z: r(p.z, 0.001) }, rotation: eulerOf(q), size: sz } }));
    },
    status: size,
  };
}

export function roomTarget(room: Room): TransformTarget {
  const base = room.outline;
  const c = base.reduce((s, v) => ({ x: s.x + v.x / base.length, z: s.z + v.z / base.length }), { x: 0, z: 0 });
  return {
    label: room.name,
    pivot: new THREE.Vector3(c.x, 0, c.z),
    frame: new THREE.Quaternion(),
    can: { translate: true, rotate: true, scale: false },
    apply(d) {
      // Only turning about the vertical axis means anything for a room.
      const v = new THREE.Vector3(1, 0, 0).applyQuaternion(d.q);
      const a = Math.atan2(-v.z, v.x);
      const cos = Math.cos(a), sin = Math.sin(a);
      const outline = base.map((p) => {
        const x = p.x - c.x, z = p.z - c.z;
        // Rotation about +y: x' = x cos + z sin, z' = -x sin + z cos
        return { x: r(c.x + x * cos + z * sin + d.t.x, 0.001), z: r(c.z - x * sin + z * cos + d.t.z, 0.001) };
      });
      store.updateRoom(room.id, (x) => ({ ...x, outline }));
    },
  };
}

// --------------------------------------------------------------- operation

export interface OpOptions {
  snap: Snap;
  /** The header's orientation: what the first press of X / Y / Z locks to. */
  local: boolean;
  /** Started from a gizmo handle (its axis or plane is fixed). */
  part?: GizmoPart;
}

export class TransformOp {
  kind: OpKind;
  private constraint: Constraint = { type: 'none' };
  private typed = '';
  private m0: THREE.Vector2;
  private virtual: THREE.Vector2;
  private lastClient: THREE.Vector2;
  private angle = 0;
  private prevAngle: number | null = null;
  private mods = { shift: false, ctrl: false };
  private readonly fixed: boolean;

  constructor(
    private viewer: Viewer,
    readonly target: TransformTarget,
    kind: OpKind,
    clientX: number,
    clientY: number,
    private opts: OpOptions,
  ) {
    this.kind = kind;
    this.m0 = new THREE.Vector2(clientX, clientY);
    this.virtual = this.m0.clone();
    this.lastClient = this.m0.clone();
    this.fixed = !!opts.part;
    const p = opts.part;
    if (p) {
      const local = p.op.startsWith('scale') || opts.local;
      if ('axis' in p) this.constraint = { type: 'axis', axis: p.axis, local };
      else if ('normal' in p) this.constraint = { type: 'plane', axis: p.normal, local };
    }
  }

  /** Pointer moved (client px). Shift: fine control; Ctrl: invert snapping. */
  move(clientX: number, clientY: number, mods: { shift: boolean; ctrl: boolean }) {
    const k = mods.shift ? 0.1 : 1;
    this.virtual.x += (clientX - this.lastClient.x) * k;
    this.virtual.y += (clientY - this.lastClient.y) * k;
    this.lastClient.set(clientX, clientY);
    this.mods = mods;
    this.apply();
  }

  /**
   * A key while the operation runs (modal operations only, apart from Esc).
   * Returns what to do with the operation.
   */
  key(e: KeyboardEvent): 'confirm' | 'cancel' | 'handled' | 'ignored' {
    if (e.key === 'Escape') return 'cancel';
    if (e.key === 'Enter') return 'confirm';
    if (this.fixed) return 'ignored';
    const code = e.code;
    const axis = code === 'KeyX' ? 0 : code === 'KeyY' ? 1 : code === 'KeyZ' ? 2 : -1;
    if (axis >= 0) {
      const type = e.shiftKey ? 'plane' : 'axis';
      const c = this.constraint;
      // First press: the header's orientation; again: the other one; a third time: free.
      if (c.type !== type || c.axis !== axis) this.constraint = { type, axis, local: this.opts.local };
      else if (c.local === this.opts.local) this.constraint = { type, axis, local: !this.opts.local };
      else this.constraint = { type: 'none' };
      this.apply();
      return 'handled';
    }
    const digit = /^[0-9]$/.test(e.key) ? e.key : /^(Digit|Numpad)[0-9]$/.test(code) ? code.slice(-1) : null;
    if (digit !== null || e.key === '.' || e.key === ',' || code === 'Period' || code === 'Comma' || code === 'NumpadDecimal') {
      if (digit !== null) this.typed += digit;
      else if (!this.typed.includes('.')) this.typed += this.typed.replace('-', '') ? '.' : '0.';
      this.apply();
      return 'handled';
    }
    if (e.key === '-' || code === 'Minus' || code === 'NumpadSubtract') {
      this.typed = this.typed.startsWith('-') ? this.typed.slice(1) : '-' + this.typed;
      this.apply();
      return 'handled';
    }
    if (e.key === 'Backspace') {
      this.typed = this.typed.slice(0, -1);
      this.apply();
      return 'handled';
    }
    const kinds: Record<string, OpKind> = { KeyG: 'translate', KeyR: 'rotate', KeyS: 'scale' };
    const next = kinds[code];
    if (next && !e.altKey && !e.metaKey && !e.ctrlKey) {
      const can = this.target.can;
      if ((next === 'translate' && can.translate) || (next === 'rotate' && can.rotate) || (next === 'scale' && can.scale)) {
        if (next === 'rotate' && this.kind === 'rotate') this.kind = 'trackball';
        else this.kind = next;
        this.m0.copy(this.virtual);
        this.angle = 0;
        this.prevAngle = null;
        this.typed = '';
        this.constraint = { type: 'none' };
        this.apply();
      }
      return 'handled';
    }
    return 'ignored';
  }

  /** What the header shows while the operation runs. */
  readout(): string {
    const d = this.last;
    const typed = this.typed ? ` [${this.typed}|]` : '';
    const on = this.constraintText();
    let text = '';
    if (this.kind === 'translate') {
      const b = toBlender(d.t);
      if (this.constraint.type === 'axis') text = `D: ${d.t.length().toFixed(3)} m${typed} along ${on}`;
      else text = `Dx ${b.x.toFixed(3)}  Dy ${b.y.toFixed(3)}  Dz ${b.z.toFixed(3)} m${typed}${on ? ` on ${on}` : ''}`;
    } else if (this.kind === 'rotate') {
      text = `Rot: ${((this.lastAngle * 180) / Math.PI).toFixed(2)}°${typed} about ${on || 'the view'}`;
    } else if (this.kind === 'trackball') {
      text = 'Trackball';
    } else {
      text = `Scale: ${this.lastFactor.toFixed(3)}${typed}${on ? ` along ${on}` : ''}`;
    }
    const s = this.target.status?.();
    return s ? `${text}   ${s}` : text;
  }

  private lastAngle = 0;
  private lastFactor = 1;

  private constraintText(): string {
    const c = this.constraint;
    if (c.type === 'none') return '';
    const n = AXIS_NAMES[c.axis];
    const name = c.type === 'plane' ? AXIS_NAMES.filter((_, i) => i !== c.axis).join('') : n;
    return `${name}${c.local ? ' (local)' : ''}`;
  }

  private axisDir(c: Exclude<Constraint, { type: 'none' }>): THREE.Vector3 {
    const a = BLENDER_AXES[c.axis].clone();
    return c.local ? a.applyQuaternion(this.target.frame) : a;
  }

  private snapping() {
    return this.opts.snap.on !== this.mods.ctrl;
  }

  private last: Delta = identity();

  private apply() {
    this.last = this.delta();
    this.target.apply(this.last);
  }

  private screenPivot(): THREE.Vector2 {
    const p = this.target.pivot;
    const s = this.viewer.toScreen(p.x, p.y, p.z);
    const rect = this.viewer.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(s.x + rect.left, s.y + rect.top);
  }

  private typedValue(): number | null {
    if (!this.typed || this.typed === '-' || this.typed === '.') return null;
    const v = parseFloat(this.typed);
    return Number.isFinite(v) ? v : null;
  }

  private delta(): Delta {
    const d = identity();
    if (this.kind === 'translate') d.t.copy(this.translation());
    else if (this.kind === 'rotate') d.q.copy(this.rotation());
    else if (this.kind === 'trackball') d.q.copy(this.trackball());
    else d.s.copy(this.scaling());
    return d;
  }

  private translation(): THREE.Vector3 {
    const c = this.constraint;
    const typed = this.typedValue();
    const snap = this.snapping() ? this.opts.snap.move : 0;
    const pivot = this.target.pivot;
    const ray0 = this.viewer.rayAt(this.m0.x, this.m0.y);
    const ray = this.viewer.rayAt(this.virtual.x, this.virtual.y);
    const forward = this.viewer.camera.getWorldDirection(new THREE.Vector3());

    if (c.type === 'axis') {
      const dir = this.axisDir(c);
      if (typed !== null) return dir.multiplyScalar(typed);
      let s = alongLine(pivot, dir, ray) - alongLine(pivot, dir, ray0);
      if (Math.abs(dir.dot(ray.direction)) > 0.985) s = this.screenAlong(dir);
      if (snap) s = r(s, snap);
      return dir.multiplyScalar(s);
    }
    if (typed !== null) {
      const x = BLENDER_AXES[0].clone();
      if (this.opts.local) x.applyQuaternion(this.target.frame);
      return x.multiplyScalar(typed);
    }
    let normal = forward;
    if (c.type === 'plane') normal = this.axisDir(c);
    const edgeOn = Math.abs(normal.dot(ray.direction)) < 0.1;
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(edgeOn ? forward : normal, pivot);
    const a = ray0.intersectPlane(plane, new THREE.Vector3());
    const b = ray.intersectPlane(plane, new THREE.Vector3());
    if (!a || !b) return new THREE.Vector3();
    const t = b.sub(a);
    if (c.type === 'plane') t.addScaledVector(normal, -t.dot(normal));
    if (snap) {
      // Snap along the axes of the orientation in use.
      const q = this.opts.local || (c.type === 'plane' && c.local) ? this.target.frame : new THREE.Quaternion();
      const inv = q.clone().invert();
      t.applyQuaternion(inv);
      t.set(r(t.x, snap), r(t.y, snap), r(t.z, snap));
      t.applyQuaternion(q);
    }
    return t;
  }

  /** Movement along an axis from the pointer's screen movement (when the axis points at the camera). */
  private screenAlong(dir: THREE.Vector3): number {
    const p = this.target.pivot;
    const a = this.viewer.toScreen(p.x, p.y, p.z);
    const b = this.viewer.toScreen(p.x + dir.x, p.y + dir.y, p.z + dir.z);
    const sx = b.x - a.x, sy = b.y - a.y;
    const l2 = sx * sx + sy * sy;
    if (l2 < 1) return 0;
    return ((this.virtual.x - this.m0.x) * sx + (this.virtual.y - this.m0.y) * sy) / l2;
  }

  private rotation(): THREE.Quaternion {
    const c = this.constraint;
    const toViewer = this.viewer.camera.getWorldDirection(new THREE.Vector3()).negate();
    const axis = c.type === 'none' ? toViewer.clone() : this.axisDir(c);
    let angle: number;
    const typed = this.typedValue();
    if (typed !== null) angle = (typed * Math.PI) / 180;
    else {
      // Angle swept around the pivot on screen (counter-clockwise positive), unwrapped.
      const cp = this.screenPivot();
      const at = (m: THREE.Vector2) => Math.atan2(-(m.y - cp.y), m.x - cp.x);
      if (this.prevAngle === null) {
        this.prevAngle = at(this.m0);
        this.angle = 0;
      }
      const now = at(this.virtual);
      let step = now - this.prevAngle;
      if (step > Math.PI) step -= 2 * Math.PI;
      if (step < -Math.PI) step += 2 * Math.PI;
      this.angle += step;
      this.prevAngle = now;
      angle = this.angle * (axis.dot(toViewer) >= 0 ? 1 : -1);
      if (this.snapping()) {
        const s = (this.opts.snap.angle * Math.PI) / 180;
        angle = Math.round(angle / s) * s;
      }
    }
    this.lastAngle = angle;
    return new THREE.Quaternion().setFromAxisAngle(axis, angle);
  }

  private trackball(): THREE.Quaternion {
    const cam = this.viewer.camera;
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
    const dx = (this.virtual.x - this.m0.x) * 0.01, dy = (this.virtual.y - this.m0.y) * 0.01;
    return new THREE.Quaternion().setFromAxisAngle(up, dx).multiply(new THREE.Quaternion().setFromAxisAngle(right, dy));
  }

  private scaling(): THREE.Vector3 {
    const c = this.constraint;
    let f: number;
    const typed = this.typedValue();
    if (typed !== null) f = typed;
    else {
      const cp = this.screenPivot();
      const d0 = Math.max(4, this.m0.distanceTo(cp));
      f = this.virtual.distanceTo(cp) / d0;
      if (this.snapping()) f = r(f, this.opts.snap.scale);
    }
    f = Math.max(0.01, f);
    this.lastFactor = f;
    if (c.type === 'none') return new THREE.Vector3(f, f, f);
    // Which of the target's own axes the constraint means (nearest, for a global axis on a turned target).
    const dir = this.axisDir(c);
    const own = [0, 1, 2].map((k) => new THREE.Vector3().setComponent(k, 1).applyQuaternion(this.target.frame));
    let k = 0;
    own.forEach((a, i) => {
      if (Math.abs(a.dot(dir)) > Math.abs(own[k].dot(dir))) k = i;
    });
    if (c.local) k = APP_AXIS_OF_BLENDER[c.axis];
    const s = c.type === 'axis' ? new THREE.Vector3(1, 1, 1) : new THREE.Vector3(f, f, f);
    s.setComponent(k, c.type === 'axis' ? f : 1);
    return s;
  }
}
