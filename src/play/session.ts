// Play mode: walk around the model with simple rigid-body physics (Rapier).
//
// The world is built from the project when play starts and thrown away when it
// stops: rooms become static triangle meshes (the same geometry that's drawn,
// so doorways are real gaps and shared walls exist once), placed models become
// dynamic convex hulls with an estimated or user-set mass, and the player is a
// capsule moved by Rapier's kinematic character controller, which climbs small
// steps and shoves light things out of the way.
import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three/webgpu';
import type { LoadedAsset } from '../assets/library';
import { buildRoom, PART, sharedWalls, type RoomMaterials } from '../engine/roomMesh';
import { featureFrame, featureGeometry } from '../engine/features';
import type { ObjectLayer } from '../engine/objectLayer';
import type { Viewer } from '../engine/viewer';
import { centroid } from '../model/cluster';
import { pointInPolygon } from '../model/geometry';
import type { Project, Vec3 } from '../model/types';
import { PlayInput } from './input';
import { estimateMass } from './mass';

const RADIUS = 0.25;
const HALF = 0.6; // capsule: 1.7 m tall
const CENTRE = HALF + RADIUS; // centre height when standing on the floor
const EYE = 0.75; // eyes 1.6 m above the floor
const WALK = 1.6; // m/s
const RUN = 3.6;
const JUMP = 4.0; // m/s up: ~0.8 m
const GRAVITY = 9.81;
const STEP = 1 / 60;
const THIRD_DISTANCE = 3;
const DOLL_DISTANCE = 7; // the dollhouse camera's default distance from the player
const DOLL_MIN = 3;
const DOLL_MAX = 18;
const REACH = 2.5; // how far away you can push things
const DEG = Math.PI / 180;

/** first: through the player's eyes. third: just behind them. doll: high up and back, walls cut away (a dollhouse). */
export type CameraMode = 'first' | 'third' | 'doll';
const NEXT_CAMERA: Record<CameraMode, CameraMode> = { first: 'third', third: 'doll', doll: 'first' };

export interface PlayState {
  camera: CameraMode;
  /** The model in front of you, if any. */
  aim: { name: string; mass: number; fixed: boolean } | null;
  grounded: boolean;
  /** Pointer lock held (the mouse looks around freely). */
  locked: boolean;
  /** Pointer lock can be asked for here (false in some embedded browsers). */
  canLock: boolean;
}

/** Where models ended up, to write back into the project. */
export type PlayResult = Map<string, { position: Vec3; rotation: Vec3 }>;

interface BodyInfo {
  id: string;
  name: string;
  mass: number;
  fixed: boolean;
}

let rapierReady: Promise<void> | null = null;
const hulls = new Map<string, Float32Array>();

/** Vertices of a model (template space, unscaled), thinned out for the convex hull. */
function hullPoints(a: LoadedAsset): Float32Array {
  const cached = hulls.get(a.info.id);
  if (cached) return cached;
  a.template.updateMatrixWorld(true);
  const all: number[] = [];
  const v = new THREE.Vector3();
  a.template.traverse((n) => {
    const m = n as THREE.Mesh;
    if (!m.isMesh) return;
    const pos = m.geometry.getAttribute('position');
    const stride = Math.max(1, Math.ceil(pos.count / 2500));
    for (let i = 0; i < pos.count; i += stride) {
      v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
      all.push(v.x, v.y, v.z);
    }
  });
  const pts = new Float32Array(all);
  hulls.set(a.info.id, pts);
  return pts;
}

export class PlaySession {
  onState: (s: PlayState) => void = () => {};
  /** Keys play doesn't use itself (the keyboard is play's while it runs). */
  onKey: (code: string) => void = () => {};
  /** Play ended: with the models' resting places (Enter), or null (Esc: reset). */
  onEnd: (result: PlayResult | null) => void = () => {};

  private world!: RAPIER.World;
  private player!: RAPIER.RigidBody;
  private playerCollider!: RAPIER.Collider;
  private kcc!: RAPIER.KinematicCharacterController;
  private bodies = new Map<string, RAPIER.RigidBody>();
  private info = new Map<number, BodyInfo>(); // collider handle -> model
  private input: PlayInput;
  private avatar: THREE.Group;
  private spawn = { x: 0, y: CENTRE + 0.05, z: 0 };
  private vel = new THREE.Vector2(); // horizontal velocity (x, z)
  private vy = 0;
  private grounded = false;
  private jumpQueued = false;
  /** Seconds left in which the ground doesn't count (just after jumping). */
  private liftoff = 0;
  private acc = 0;
  private cameraMode: CameraMode = 'first';
  private dollDistance = DOLL_DISTANCE;
  private aim: { body: RAPIER.RigidBody; info: BodyInfo; point: RAPIER.Vector } | null = null;
  private lastState = 0;
  private offFrame: (() => void) | null = null;
  private ended = false;

  private constructor(
    private viewer: Viewer,
    private layer: ObjectLayer,
  ) {
    this.input = new PlayInput(viewer.renderer.domElement);
    this.avatar = makeAvatar();
  }

  /** Build the world from the project and hand the camera to the player. */
  static async start(viewer: Viewer, layer: ObjectLayer, project: Project, assets: Map<string, LoadedAsset>): Promise<PlaySession> {
    await (rapierReady ??= RAPIER.init());
    const s = new PlaySession(viewer, layer);
    s.build(project, assets);
    s.begin();
    return s;
  }

  /** End play: keep = write back where models ended up. */
  stop(keep: boolean) {
    if (this.ended) return;
    this.ended = true;
    const result = keep ? this.result() : null;
    this.input.stop();
    this.offFrame?.();
    this.viewer.scene.remove(this.avatar);
    this.viewer.dollhouse = false;
    this.layer.freeze(false);
    this.world.free();
    this.onEnd(result);
  }

  // ------------------------------------------------------------------ build

  private build(project: Project, assets: Map<string, LoadedAsset>) {
    const world = new RAPIER.World({ x: 0, y: -GRAVITY, z: 0 });
    world.timestep = STEP;
    this.world = world;

    // Ground under and around the rooms, so nothing falls forever outside
    // them. Sized to the rooms: a vast box costs the character controller
    // precision (it slowly sinks into it).
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const r of project.rooms) for (const v of r.outline) {
      minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x);
      minZ = Math.min(minZ, v.z); maxZ = Math.max(maxZ, v.z);
    }
    if (minX > maxX) minX = maxX = minZ = maxZ = 0;
    const margin = 20;
    world.createCollider(
      RAPIER.ColliderDesc.cuboid((maxX - minX) / 2 + margin, 0.5, (maxZ - minZ) / 2 + margin)
        .setTranslation((minX + maxX) / 2, -0.5, (minZ + maxZ) / 2)
        .setFriction(0.8),
    );

    // Rooms: static triangle meshes from the same geometry that's drawn. Not
    // the floors: every floor is at y = 0, where the ground already is, and two
    // coincident surfaces double the friction on whatever stands on both.
    const m = new THREE.MeshBasicMaterial();
    const mats: RoomMaterials = { wall: m, wallSelected: m, floor: m, ceiling: m, glass: m };
    const shares = sharedWalls(project.rooms);
    for (const room of project.rooms) {
      const g = buildRoom(room, mats, false, { share: shares.get(room.id), ceiling: true, glass: true });
      g.traverse((n) => {
        const mesh = n as THREE.Mesh;
        if (!mesh.isMesh) return;
        if (mesh.name === PART.floor) return mesh.geometry.dispose();
        const pos = mesh.geometry.getAttribute('position').array as Float32Array;
        if (pos.length >= 9) {
          const idx = Uint32Array.from({ length: pos.length / 3 }, (_, i) => i);
          world.createCollider(RAPIER.ColliderDesc.trimesh(new Float32Array(pos), idx).setFriction(0.8));
        }
        mesh.geometry.dispose();
      });
    }
    m.dispose();

    // Features that stand out (a fireplace, a TV): fixed convex hulls. Flat ones are just pictures.
    for (const f of project.features ?? []) {
      const fr = f.depth >= 0.02 ? featureFrame(project, f) : null;
      if (!fr) continue;
      const g = featureGeometry(f, fr);
      const mtx = new THREE.Matrix4().compose(fr.origin, fr.quat, new THREE.Vector3(1, 1, 1));
      g.applyMatrix4(mtx);
      const desc = RAPIER.ColliderDesc.convexHull(new Float32Array(g.getAttribute('position').array));
      if (desc) world.createCollider(desc.setFriction(0.8));
      g.dispose();
    }

    // Models: convex hulls (a box if the hull fails), dynamic unless fixed.
    for (const o of project.objects) {
      const a = assets.get(o.assetId);
      if (!a) continue;
      const base = hullPoints(a);
      const pts = new Float32Array(base.length);
      for (let i = 0; i < base.length; i += 3) {
        pts[i] = base[i] * o.scale.x;
        pts[i + 1] = base[i + 1] * o.scale.y;
        pts[i + 2] = base[i + 2] * o.scale.z;
      }
      const size = { x: a.size.x * o.scale.x, y: a.size.y * o.scale.y, z: a.size.z * o.scale.z };
      const desc =
        RAPIER.ColliderDesc.convexHull(pts) ??
        RAPIER.ColliderDesc.cuboid(size.x / 2, size.y / 2, size.z / 2).setTranslation(0, size.y / 2, 0);
      const mass = o.physics?.mass ?? estimateMass(a.info.category, size);
      const fixed = !!o.physics?.fixed;
      desc.setMass(mass).setFriction(0.6).setRestitution(o.physics?.bounce ?? 0.1);
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(o.rotation.x * DEG, o.rotation.y * DEG, o.rotation.z * DEG, 'YXZ'));
      const bd = (fixed ? RAPIER.RigidBodyDesc.fixed() : RAPIER.RigidBodyDesc.dynamic())
        .setTranslation(o.position.x, o.position.y + 0.002, o.position.z)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
        .setLinearDamping(0.1)
        .setAngularDamping(0.4)
        .setCcdEnabled(true);
      const body = world.createRigidBody(bd);
      const col = world.createCollider(desc, body);
      this.bodies.set(o.id, body);
      this.info.set(col.handle, { id: o.id, name: o.name, mass, fixed });
    }

    this.settle();

    // Player: where the 3D view was looking if that's inside a room, else the first room.
    const look = this.viewer.lookTarget();
    const inside = project.rooms.find((r) => r.outline.length >= 3 && pointInPolygon(look, r.outline));
    const at = inside ? look : project.rooms[0] ? centroid(project.rooms[0].outline) : { x: 0, z: 0 };
    this.spawn = { x: at.x, y: CENTRE + 0.05, z: at.z };
    this.player = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(this.spawn.x, this.spawn.y, this.spawn.z));
    this.playerCollider = world.createCollider(RAPIER.ColliderDesc.capsule(HALF, RADIUS).setFriction(0), this.player);
    const kcc = world.createCharacterController(0.02);
    kcc.enableAutostep(0.25, 0.15, false); // thresholds, low steps
    kcc.enableSnapToGround(0.3);
    kcc.setMaxSlopeClimbAngle(45 * DEG);
    kcc.setSlideEnabled(true);
    kcc.setApplyImpulsesToDynamicBodies(true);
    kcc.setCharacterMass(75);
    this.kcc = kcc;
    this.input.start(look.yaw);
  }

  /**
   * Models placed overlapping each other (easy to do in the editor) would be
   * flung apart on the first step. Let them separate slowly under heavy
   * damping before play begins, then start everything at rest.
   */
  private settle() {
    const dynamic = [...this.bodies.values()].filter((b) => b.isDynamic());
    for (const b of dynamic) {
      b.setLinearDamping(25);
      b.setAngularDamping(25);
    }
    for (let i = 0; i < 45; i++) this.world.step();
    for (const b of dynamic) {
      b.setLinearDamping(0.1);
      b.setAngularDamping(0.4);
      b.setLinvel({ x: 0, y: 0, z: 0 }, false);
      b.setAngvel({ x: 0, y: 0, z: 0 }, false);
    }
  }

  private begin() {
    this.layer.freeze(true);
    this.viewer.scene.add(this.avatar);
    this.input.onExit = () => this.stop(false);
    this.input.onKeep = () => this.stop(true);
    this.input.onAction = () => this.push();
    this.input.onLockState = () => this.emit(true);
    this.input.onKey = (code) => {
      if (code === 'Space' && this.grounded) this.jumpQueued = true;
      else if (code === 'KeyC') this.nextCamera();
      else if (code === 'KeyR') this.respawn();
      else this.onKey(code);
    };
    this.input.onWheel = (dy) => {
      if (this.cameraMode !== 'doll') return;
      this.dollDistance = Math.max(DOLL_MIN, Math.min(DOLL_MAX, this.dollDistance * Math.exp(dy * 0.001)));
    };
    this.setCamera('first');
    this.offFrame = this.viewer.onFrame(() => this.frame());
  }

  setCamera(mode: CameraMode) {
    const was = this.cameraMode;
    this.cameraMode = mode;
    // The dollhouse camera always looks down on the player (up to straight down, as near level as 17°).
    const [min, max] = mode === 'first' ? [-1.45, 1.45] : mode === 'third' ? [-1.2, 0.6] : [-1.5, -0.3];
    this.input.minPitch = min;
    this.input.maxPitch = max;
    if (mode === 'doll' && was !== 'doll') this.input.pitch = -0.75;
    this.input.pitch = Math.max(min, Math.min(max, this.input.pitch));
    this.viewer.dollhouse = mode === 'doll';
    this.emit(true);
  }

  /** First person, third person, dollhouse, round again (C). */
  nextCamera() {
    this.setCamera(NEXT_CAMERA[this.cameraMode]);
  }

  /** Ask for pointer lock again (after the browser refused or it was released). */
  capture() {
    this.input.tryLock();
  }

  respawn() {
    this.player.setTranslation(this.spawn, true);
    this.vel.set(0, 0);
    this.vy = 0;
  }

  // ------------------------------------------------------------------ loop

  private frame() {
    this.acc += this.viewer.dt;
    let n = 0;
    while (this.acc >= STEP && n < 5) {
      this.stepPlayer();
      this.world.step();
      this.acc -= STEP;
      n++;
    }
    if (n === 5) this.acc = 0; // fell behind: drop time rather than spiral

    for (const [id, body] of this.bodies) {
      const c = this.layer.container(id);
      if (!c) continue;
      const t = body.translation(), r = body.rotation();
      c.position.set(t.x, t.y, t.z);
      c.quaternion.set(r.x, r.y, r.z, r.w);
    }
    this.placeCamera();
    this.updateAim();
    this.emit(false);
  }

  private stepPlayer() {
    const k = this.input;
    const f = (k.pressed('KeyW', 'ArrowUp') ? 1 : 0) - (k.pressed('KeyS', 'ArrowDown') ? 1 : 0);
    const r = (k.pressed('KeyD', 'ArrowRight') ? 1 : 0) - (k.pressed('KeyA', 'ArrowLeft') ? 1 : 0);
    let tx = 0, tz = 0;
    if (f || r) {
      const len = Math.hypot(f, r);
      const speed = k.pressed('ShiftLeft', 'ShiftRight') ? RUN : WALK;
      const s = Math.sin(k.yaw), c = Math.cos(k.yaw);
      tx = ((-s * f + c * r) / len) * speed;
      tz = ((-c * f - s * r) / len) * speed;
    }
    // Quick to start and stop on the ground, little control in the air.
    const blend = 1 - Math.exp(-(this.grounded ? 14 : 2) * STEP);
    this.vel.x += (tx - this.vel.x) * blend;
    this.vel.y += (tz - this.vel.y) * blend;

    if (this.grounded && this.jumpQueued) {
      this.vy = JUMP;
      this.grounded = false;
      // Right after take-off the controller still reports ground (it's within
      // its skin distance), which would cancel the jump on the next step.
      this.liftoff = 0.15;
    } else if (this.grounded) this.vy = -1; // keeps it pressed onto slopes and steps down
    else this.vy -= GRAVITY * STEP;
    this.jumpQueued = false;
    this.liftoff = Math.max(0, this.liftoff - STEP);

    const want = { x: this.vel.x * STEP, y: this.vy * STEP, z: this.vel.y * STEP };
    this.kcc.computeColliderMovement(this.playerCollider, want, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS);
    const mv = this.kcc.computedMovement();
    this.grounded = this.liftoff === 0 && this.vy <= 0 && this.kcc.computedGrounded();
    if (this.vy > 0 && mv.y < want.y * 0.5) this.vy = 0; // hit the ceiling
    const p = this.player.translation();
    this.player.setNextKinematicTranslation({ x: p.x + mv.x, y: p.y + mv.y, z: p.z + mv.z });
    if (p.y < -5) this.respawn();
  }

  private forward(): THREE.Vector3 {
    const { yaw, pitch } = this.input;
    return new THREE.Vector3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
  }

  private placeCamera() {
    const cam = this.viewer.perspective;
    const p = this.player.translation();
    const { yaw, pitch } = this.input;
    cam.rotation.set(pitch, yaw, 0, 'YXZ');
    if (this.cameraMode === 'first') {
      cam.position.set(p.x, p.y + EYE, p.z);
      this.avatar.visible = false;
      return;
    }
    const back = this.forward().negate();
    let target: THREE.Vector3Like, d: number;
    if (this.cameraMode === 'doll') {
      // Dollhouse: high up and back, looking down on the player. Walls don't
      // pull it in: the viewer cuts away the ones in front (and the ceilings).
      target = { x: p.x, y: p.y + 0.3, z: p.z };
      d = this.dollDistance;
    } else {
      // Third person: behind and above, pulled in so walls don't get between.
      target = { x: p.x, y: p.y + 0.6, z: p.z };
      const hit = this.world.castRay(new RAPIER.Ray(target, back), THIRD_DISTANCE, true, undefined, undefined, this.playerCollider);
      d = hit ? Math.max(0.3, hit.timeOfImpact - 0.2) : THIRD_DISTANCE;
    }
    cam.position.set(target.x + back.x * d, target.y + back.y * d, target.z + back.z * d);
    this.avatar.visible = d > 0.6;
    this.avatar.position.set(p.x, p.y, p.z);
    this.avatar.rotation.set(0, yaw, 0);
  }

  /** What's in the middle of the view, within reach of the player. */
  private updateAim() {
    let dir = this.forward();
    let origin: THREE.Vector3Like = this.viewer.perspective.position;
    let extra = this.cameraMode === 'third' ? this.viewer.perspective.position.distanceTo(this.player.translation() as THREE.Vector3Like) : 0;
    if (this.cameraMode === 'doll') {
      // Looking down from above, the middle of the view is the player: aim from
      // the player's chest along the way they face instead.
      const p = this.player.translation();
      origin = { x: p.x, y: p.y + 0.2, z: p.z };
      dir = new THREE.Vector3(dir.x, 0, dir.z).normalize();
      extra = 0;
    }
    const hit = this.world.castRay(new RAPIER.Ray(origin, dir), REACH + extra, true, undefined, undefined, this.playerCollider);
    const info = hit ? this.info.get(hit.collider.handle) : undefined;
    const body = info ? this.bodies.get(info.id) : undefined;
    if (hit && info && body) {
      const t = hit.timeOfImpact;
      this.aim = { body, info, point: { x: origin.x + dir.x * t, y: origin.y + dir.y * t, z: origin.z + dir.z * t } };
    } else this.aim = null;
  }

  /** Shove what you're looking at: light things fly, heavy things budge. */
  private push() {
    const a = this.aim;
    if (!a || !a.body.isDynamic()) return;
    // Mostly level, as if shoved by hand, even when looking down at it.
    const f = this.forward();
    const h = Math.hypot(f.x, f.z) || 1;
    // N·s: light things leave at 3 m/s, from 20 kg on the same shove moves them less and less.
    const k = Math.min(3 * a.info.mass, 60);
    a.body.applyImpulseAtPoint({ x: (f.x / h) * k, y: 0.15 * k, z: (f.z / h) * k }, a.point, true);
  }

  private emit(force: boolean) {
    const now = performance.now();
    if (!force && now - this.lastState < 100) return;
    this.lastState = now;
    this.onState({
      camera: this.cameraMode,
      aim: this.aim ? { name: this.aim.info.name, mass: this.aim.info.mass, fixed: this.aim.info.fixed } : null,
      grounded: this.grounded,
      locked: this.input.locked,
      canLock: !this.input.lockUnavailable,
    });
  }

  private result(): PlayResult {
    const out: PlayResult = new Map();
    const q = (v: number, step: number) => +(Math.round(v / step) * step).toFixed(6);
    const tilt = (deg: number) => (Math.abs(deg) < 0.5 ? 0 : deg);
    for (const [id, body] of this.bodies) {
      if (!body.isDynamic()) continue;
      const t = body.translation(), r = body.rotation();
      const e = new THREE.Euler().setFromQuaternion(new THREE.Quaternion(r.x, r.y, r.z, r.w), 'YXZ');
      out.set(id, {
        position: { x: q(t.x, 0.001), y: q(Math.max(0, t.y), 0.001), z: q(t.z, 0.001) },
        // Things left standing come back exactly upright, not tilted by solver jitter.
        rotation: { x: tilt(q(e.x / DEG, 0.01)), y: q(e.y / DEG, 0.01), z: tilt(q(e.z / DEG, 0.01)) },
      });
    }
    return out;
  }
}

/** A simple stand-in for the player in third person: a capsule with a visor showing which way it faces. */
function makeAvatar(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'player';
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(RADIUS, HALF * 2, 6, 16), new THREE.MeshStandardNodeMaterial({ color: 0x5b9dff, roughness: 0.6 }));
  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.09, 0.12), new THREE.MeshStandardNodeMaterial({ color: 0x15171c, roughness: 0.3 }));
  visor.position.set(0, 0.62, -0.2);
  body.castShadow = true;
  g.add(body, visor);
  return g;
}
