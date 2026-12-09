import * as THREE from 'three/webgpu';
import type { Viewer, WallFrame } from '../engine/viewer';
import { densityImage, snapEdgeU, snapEdgeY, wallDensity, type WallDensity } from '../engine/wallDensity';
import { suggestOpenings } from './actions';
import type { ObjectLayer } from '../engine/objectLayer';
import { Gizmo, type GizmoMode, type GizmoPart, type Orientation } from '../engine/gizmo';
import { quatOf } from '../engine/axes';
import { featureTarget, modelTarget, openingTarget, roomTarget, TransformOp, type OpKind, type Snap, type TransformTarget } from './transform';
import { alongLine, buildHandles, handleColor, handlePx, pick3d, pickSurface, resizeOpening, wallHit, wallPoint, HANDLE_COLORS, type Handle3, type OpeningSide } from './handles3d';
import { paintName, paintOf, paintSurface, surfaceTitle, type Paint } from '../model/walls';
import { roomColors, wallColor } from '../engine/roomMesh';
import { assetInfo } from '../assets/library';
import { featureFrame, type FeatureLayer } from '../engine/features';
import { doorFrame, groupOf, isAligned, moveGroup, portalMisfit, translation, type Group } from '../model/cluster';
import { sameSurface, store, type SurfaceRef } from '../model/store.svelte';
import {
  add,
  cleanOutline,
  clampOpening,
  closestOnSegment,
  dist,
  dot,
  edge,
  fmtLen,
  pointInPolygon,
  scale,
  signedArea,
  sub,
  withOutline,
} from '../model/geometry';
import { DEFAULTS, newId, type Feature, type Opening, type OpeningKind, type PlacedObject, type Project, type Room, type Vec2, type Vec3, type WallRect } from '../model/types';

export type Tool = 'select' | 'room' | 'door' | 'window' | 'place' | 'paint';

const SNAP_PX = 10;
const HANDLE_PX = 9;
const COLORS = {
  outline: 0x9aa3b5,
  selected: 0x5b9dff,
  draft: 0xffd166,
  guide: 0xff5ca8,
  door: 0xffa94d,
  window: 0x4dd0e1,
  handle: 0xffffff,
  linked: 0x5ee08a,
  unlinked: 0xffa94d,
  /** The surface under the pointer (warm, so it shows on a selected, blue-tinted room). */
  hover: 0xffa62b,
};

type Drag =
  | { kind: 'vertex'; roomId: string; index: number }
  | { kind: 'edge'; roomId: string; index: number; start: Vec2; base: Vec2[]; line?: { o: THREE.Vector3; d: THREE.Vector3 } }
  | { kind: 'room'; roomId: string; start: Vec2; base: Vec2[] }
  | { kind: 'opening'; roomId: string; openingId: string; grab: number }
  | { kind: 'openingEnd'; roomId: string; openingId: string; side: 'left' | 'right'; base: Opening }
  | { kind: 'height'; roomId: string; o: THREE.Vector3; s0: number; h0: number }
  | { kind: 'opening3'; roomId: string; side: OpeningSide; base: Opening; grabU: number; grabY: number }
  | { kind: 'object'; id: string; offset: Vec2 | null }
  | { kind: 'photoRect'; start: { u: number; y: number }; cur: { u: number; y: number }; roomId?: string; wall?: number }
  | { kind: 'feature3'; featureId: string; roomId: string; wall: number; side: OpeningSide; base: WallRect; grabU: number; grabY: number }
  | { kind: 'group'; start: Vec2; base: Project; group: Group };

interface Guide {
  axis: 'x' | 'z';
  value: number;
}

interface Label {
  x: number;
  /** Height (3D view labels); plan labels sit on the floor. */
  y?: number;
  z: number;
  text: string;
  strong?: boolean;
  /** A ruler number (small, no box). */
  ruler?: boolean;
}

/**
 * The plan editor: tools that act on the project in the top-down view.
 *
 * Snapping, in priority order: existing vertices; then for each free axis the
 * detected wall lines and the x/z of every other vertex (SketchUp-style
 * inference); then a 1 cm grid. While drawing, segments are kept horizontal or
 * vertical unless Shift is held. Alt disables snapping.
 */
export class Editor {
  tool: Tool = 'select';
  onToolChange: (t: Tool) => void = () => {};
  onHint: (text: string) => void = () => {};
  onGizmoModeChange: (m: GizmoMode) => void = () => {};
  /** Which scan a newly drawn room belongs to (set by the app). */
  scanFor: (outline: Vec2[]) => string | undefined = () => undefined;

  /** What the paint tool lays on (set by the app). */
  paint: Paint = { kind: 'color', color: '#e9e5dc' };
  /** Alt-click with the paint tool picked up a surface's paint. */
  onPaintPick: (p: Paint) => void = () => {};
  /** The next paint-tool click picks up a surface's paint (like Alt-click). */
  pickOnce = false;
  onPickOnceChange: (on: boolean) => void = () => {};
  /** The surface under the pointer, labelled, at the pointer (client px); null when there's none. */
  onSurfaceHover: (h: { title: string; action: string; x: number; y: number } | null) => void = () => {};
  /** The paint tool is showing its paint on the surface under the pointer (an open gesture). */
  private previewing = false;
  private paintKey = '';

  /** Model being placed by the 'place' tool, and its yaw (degrees). */
  placeAsset: string | null = null;
  ghostYaw = 0;
  /** The tool strip's tool: which gizmo a selected model shows. */
  gizmoMode: GizmoMode = (localStorage.getItem('scan2scene.gizmo') as GizmoMode | null) ?? 'translate';
  orientation: Orientation = 'global';
  snapSettings: Snap = { on: true, move: 0.05, angle: 15, scale: 0.05 };
  /** The running operation's readout (null when none runs). */
  onReadout: (text: string | null) => void = () => {};
  readonly gizmo: Gizmo;

  /** Detected wall lines (world x of walls along Z, world z of walls along X). */
  wallLinesX: number[] = [];
  wallLinesZ: number[] = [];
  /** Height new rooms start with. */
  defaultHeight: number = DEFAULTS.roomHeight;

  /** The wall the wall view faces (null outside the wall view). */
  wallView: { roomId: string; wall: number } | null = null;
  onWallChange: (w: { roomId: string; wall: number } | null) => void = () => {};
  /** Full-resolution scan points near a wall, and the scan points near a room (set by the app). */
  wallPoints: (room: Room, wall: number) => Float32Array | null = () => null;
  worldPoints: (room: Room) => Float32Array | null = () => null;
  /** Bumped when scans are added, removed or moved (so the wall view recomputes). */
  scanVersion = 0;
  /** Show the doors and windows the scan suggests in the wall view. */
  showSuggestions = true;
  /** The photo whose rectangle the wall view highlights. */
  photoSel: string | null = null;
  private density: WallDensity | null = null;
  private densityKey = '';
  private suggestKey = '';
  private suggestions: Opening[] = [];
  /** Where a door or window would go (wall view, door / window tool). */
  private wallCursor: { u: number; y: number } | null = null;
  /** The scan edge an opening's side snapped to (wall view). */
  private snapLine: { u?: number; y?: number } | null = null;
  /** Drawing a rectangle on a wall: called with it and its wall when done (null if cancelled). */
  private rectDone: ((r: WallRect | null, at?: { roomId: string; wall: number }) => void) | null = null;
  /** What the rectangle is for, in the hint ("photo", "feature"). */
  private rectWhat = 'photo';
  /** The feature meshes (set by the app), for picking them. */
  features: FeatureLayer | null = null;
  private segMats = new Map<string, THREE.LineBasicNodeMaterial>();

  private draft: Vec2[] = [];
  private cursor: Vec2 | null = null;
  private guides: Guide[] = [];
  private drag: Drag | null = null;
  private downAt: { x: number; y: number; button: number } | null = null;
  private hoverWall: { roomId: string; wall: number; offset: number } | null = null;
  private mods = { shift: false, alt: false, ctrl: false };

  private labelLayer: HTMLDivElement;
  private labels: Label[] = [];
  private lastWpp = 0;
  private dirty = true;
  private disposers: (() => void)[] = [];

  private lineMats = new Map<number, THREE.LineBasicNodeMaterial>();
  private fillMats = new Map<string, THREE.MeshBasicNodeMaterial>();

  /** A move / rotate / scale in progress (from the gizmo or the G / R / S keys). */
  private op: TransformOp | null = null;
  private opSource: 'gizmo' | 'modal' = 'modal';
  /** Last pointer position over the view (client px), where G / R / S start from. */
  private pointer: { x: number; y: number } | null = null;
  /** A click confirmed a key operation: ignore its pointerup. */
  private swallowUp = false;
  /** The pointerdown in the 3D view hit something (so its click doesn't deselect). */
  private downPicked = false;
  private h3: Handle3[] = [];
  private h3Meshes: { mesh: THREE.Mesh; handle: Handle3 }[] = [];
  private hoverHandle: Handle3 | null = null;
  private lastMode: string = '';
  private handleGeos = {
    sphere: new THREE.SphereGeometry(0.5, 16, 12),
    box: new THREE.BoxGeometry(0.8, 0.8, 0.8),
    cone: new THREE.ConeGeometry(0.5, 1, 16),
  };

  constructor(
    private viewer: Viewer,
    stage: HTMLElement,
    private objects: ObjectLayer,
  ) {
    this.labelLayer = document.createElement('div');
    this.labelLayer.className = 'labels';
    stage.appendChild(this.labelLayer);
    this.gizmo = new Gizmo(viewer);
    this.gizmo.setMode(this.gizmoMode);

    const el = viewer.renderer.domElement;
    const on = <K extends keyof HTMLElementEventMap>(t: EventTarget, type: K, fn: (e: HTMLElementEventMap[K]) => void) => {
      t.addEventListener(type, fn as EventListener);
      this.disposers.push(() => t.removeEventListener(type, fn as EventListener));
    };
    on(el, 'pointerdown', (e) => this.onDown(e));
    on(el, 'pointermove', (e) => this.onMove(e));
    on(el, 'pointerup', (e) => this.onUp(e));
    on(el, 'dblclick', (e) => this.onDouble(e));
    on(el, 'contextmenu', (e) => {
      if (this.op) e.preventDefault();
    });
    on(el, 'pointerleave', () => {
      this.objects.moveGhost(null, this.ghostYaw);
      this.cursor = null;
      this.hoverWall = null;
      this.pointer = null;
      this.endPreview();
      this.setHover(null);
      this.onSurfaceHover(null);
      this.dirty = true;
    });
    on(window, 'keydown', (e) => this.onKey(e));
    on(window, 'keyup', (e) => this.trackMods(e));
    this.disposers.push(viewer.onFrame(() => this.frame()));
  }

  dispose() {
    this.disposers.forEach((d) => d());
    this.labelLayer.remove();
  }

  /** A move / rotate / scale is running (the app should leave keys alone). */
  get busy(): boolean {
    return this.op !== null;
  }

  /** Call after the project or selection changed. */
  refresh() {
    this.dirty = true;
    this.hint();
  }

  setTool(t: Tool) {
    this.endPreview();
    if (this.pickOnce) {
      this.pickOnce = false;
      this.onPickOnceChange(false);
    }
    this.setHover(null);
    this.onSurfaceHover(null);
    if (store.inGesture) store.cancel();
    this.drag = null;
    this.draft = [];
    this.hoverWall = null;
    this.guides = [];
    this.tool = t;
    if (t !== 'place') this.placeAsset = null;
    this.objects.showGhost(t === 'place' ? this.placeAsset : null);
    const inWall = this.viewer.viewMode === 'wall' && (t === 'door' || t === 'window');
    if (t !== 'select' && t !== 'place' && t !== 'paint' && this.viewer.viewMode !== 'plan' && !inWall) this.viewer.setView('plan');
    if (t === 'paint' && this.viewer.viewMode === 'play') this.viewer.setView('orbit');
    this.wallCursor = null;
    this.dirty = true;
    this.onToolChange(t);
    this.hint();
  }

  /** Start placing a model: it follows the pointer until clicked into place. */
  startPlacing(assetId: string) {
    this.placeAsset = assetId;
    if (store.selection?.objectId) store.select(null); // so the gizmo doesn't get in the way
    if (this.viewer.viewMode === 'play' || this.viewer.viewMode === 'wall') this.viewer.setView('orbit');
    this.setTool('place');
  }

  setGizmoMode(m: GizmoMode) {
    this.gizmoMode = m;
    this.gizmo.setMode(m);
    localStorage.setItem('scan2scene.gizmo', m);
    this.onGizmoModeChange(m);
  }

  setOrientation(o: Orientation) {
    this.orientation = o;
    this.gizmo.setOrientation(o);
  }

  setSnap(s: Snap) {
    this.snapSettings = { ...s };
  }

  // ---------------------------------------------------------------- wall view

  /** Look straight at wall `wall` of a room (the wall view). */
  viewWall(roomId: string, wall: number) {
    const room = store.room(roomId);
    if (!room || wall < 0 || wall >= room.outline.length) return;
    if (this.op) this.finishOp(false);
    const sel = store.selection;
    const keepOpening = sel?.roomId === roomId && sel.openingId && room.openings.find((o) => o.id === sel.openingId)?.wall === wall;
    if (!keepOpening) store.select({ roomId, wall });
    if (this.tool !== 'select' && this.tool !== 'door' && this.tool !== 'window' && this.tool !== 'paint') this.setTool('select');
    this.wallView = { roomId, wall };
    this.densityKey = this.suggestKey = '';
    this.viewer.setWallFrame(wallFrameOf(room, wall));
    this.viewer.setView('wall');
    this.updateWallData();
    this.dirty = true;
    this.hint();
    this.onWallChange(this.wallView);
  }

  /** The next (+1) or previous (−1) wall of the same room. */
  stepWall(d: number) {
    const w = this.wallView;
    const room = w && store.room(w.roomId);
    if (!w || !room) return;
    const n = room.outline.length;
    this.viewWall(room.id, (((w.wall + d) % n) + n) % n);
  }

  /** Back to the 3D view. */
  exitWall() {
    if (this.viewer.viewMode === 'wall') this.viewer.setView('orbit');
  }

  /**
   * Draw a rectangle on a wall: the viewed one in the wall view, any wall
   * (the one dragged on) in 3D. `done` gets it and its wall, or null if cancelled.
   */
  drawPhotoRect(done: (r: WallRect | null, at?: { roomId: string; wall: number }) => void, what = 'photo') {
    this.cancelPhotoRect();
    if (this.tool !== 'select') this.setTool('select');
    if (this.viewer.viewMode === 'plan' || this.viewer.viewMode === 'play') this.viewer.setView('orbit');
    this.rectDone = done;
    this.rectWhat = what;
    this.hint();
  }

  /** Is a rectangle being drawn (or waiting to be)? */
  get drawingRect(): boolean {
    return this.rectDone !== null;
  }

  cancelPhotoRect() {
    const cb = this.rectDone;
    this.rectDone = null;
    if (this.drag?.kind === 'photoRect') {
      this.drag = null;
      this.viewer.suspendControls(false);
    }
    cb?.(null);
    this.dirty = true;
    this.hint();
  }

  /** Recompute the scan density and suggestions after the wall, its openings or the scans changed. */
  private updateWallData() {
    const w = this.wallView;
    const room = w && store.room(w.roomId);
    if (!w || !room || w.wall >= room.outline.length) {
      this.exitWall();
      return;
    }
    const e = edge(room.outline, w.wall);
    const key = JSON.stringify([e.a, e.b, room.height, room.scanId, this.scanVersion]);
    if (key !== this.densityKey) {
      const first = this.densityKey === '';
      this.densityKey = key;
      if (!first) this.viewer.setWallFrame(wallFrameOf(room, w.wall), true);
      const pts = this.wallPoints(room, w.wall);
      this.density = pts && pts.length ? wallDensity(pts, room, w.wall) : null;
      const d = this.density;
      this.viewer.setWallDensity(d ? { rgba: densityImage(d), nu: d.nu, nv: d.nv, cell: d.cell } : null);
    }
    const skey = key + JSON.stringify(room.openings);
    if (skey !== this.suggestKey && !store.inGesture) {
      this.suggestKey = skey;
      const world = this.worldPoints(room);
      this.suggestions = world ? suggestOpenings(room, w.wall, world) : [];
    }
  }

  private leaveWall() {
    this.wallView = null;
    this.density = null;
    this.suggestions = [];
    this.densityKey = this.suggestKey = '';
    this.wallCursor = null;
    this.snapLine = null;
    this.viewer.setWallDensity(null);
    if (this.rectDone) this.cancelPhotoRect();
    if (this.tool === 'door' || this.tool === 'window') this.setTool('select');
    this.onWallChange(null);
    this.hint();
  }

  /** Wall view: the point on the viewed wall under the pointer. */
  private wallAt(e: { clientX: number; clientY: number }): { room: Room; wall: number; u: number; y: number } | null {
    const w = this.wallView;
    const room = w && store.room(w.roomId);
    if (!w || !room || w.wall >= room.outline.length) return null;
    const hit = wallHit(room, w.wall, this.viewer.rayAt(e.clientX, e.clientY));
    return hit ? { room, wall: w.wall, u: hit.u, y: hit.y } : null;
  }

  /** Wall view pointerdown: draw a photo rectangle, pick an opening or a suggestion, or select the room. */
  private wallDown(e: PointerEvent) {
    const at = this.wallAt(e);
    if (!at) return;
    const { room, wall, u, y } = at;
    if (this.rectDone) {
      this.downPicked = true;
      this.drag = { kind: 'photoRect', start: { u, y }, cur: { u, y } };
      this.viewer.suspendControls(true);
      this.capture(e);
      return;
    }
    if (this.tool !== 'select') return;
    // Features on this wall (in front of everything else on it), the last drawn on top.
    for (const f of [...store.project.features].reverse()) {
      if (!('roomId' in f.host) || f.host.roomId !== room.id || f.host.wall !== wall) continue;
      const r = f.host.rect;
      if (u < r.u || u > r.u + r.w || y < r.v || y > r.v + r.h) continue;
      this.downPicked = true;
      const already = store.selection?.featureId === f.id;
      store.select({ featureId: f.id });
      if (already) this.startFeatureDrag(f, 'body', e);
      return;
    }
    const len = edge(room.outline, wall).length;
    const inside = (o: Opening) => Math.abs(u - o.offset) <= o.width / 2 && y >= o.sill && y <= o.sill + o.height;
    for (const raw of room.openings) {
      if (raw.wall !== wall || !inside(clampOpening(room, raw))) continue;
      this.downPicked = true;
      const already = store.selection?.openingId === raw.id;
      store.select({ roomId: room.id, openingId: raw.id });
      if (already) this.startOpeningDrag(room, raw, 'body', e);
      return;
    }
    if (this.showSuggestions) {
      const s = this.suggestions.find(inside);
      if (s) {
        this.downPicked = true;
        const o = { ...s, id: newId(s.kind) };
        store.updateRoom(room.id, (r) => ({ ...r, openings: [...r.openings, o] }));
        store.select({ roomId: room.id, openingId: o.id });
        return;
      }
    }
    if (u >= 0 && u <= len && y >= 0 && y <= room.height) {
      this.downPicked = true;
      store.select({ roomId: room.id, wall });
    }
  }

  /** Wall view, door / window tool: add one where the pointer is. */
  private placeWallOpening(e: PointerEvent, kind: OpeningKind) {
    const at = this.wallAt(e);
    if (!at) return;
    const o = this.wallOpeningAt(at.room, at.wall, at.u, at.y, kind);
    if (!o) return;
    store.updateRoom(at.room.id, (r) => ({ ...r, openings: [...r.openings, o] }));
    store.select({ roomId: at.room.id, openingId: o.id });
    if (!e.shiftKey) this.setTool('select');
  }

  private wallOpeningAt(room: Room, wall: number, u: number, y: number, kind: OpeningKind): Opening | null {
    const len = edge(room.outline, wall).length;
    if (u < 0 || u > len) return null;
    const d = DEFAULTS[kind];
    const sill = kind === 'door' ? 0 : round(Math.max(0.05, Math.min(room.height - d.height - 0.05, y - d.height / 2)), 0.01);
    return clampOpening(room, { id: newId(kind), kind, wall, offset: round(u, 0.01), width: d.width, height: d.height, sill });
  }

  /** What G / R / S act on: the selected model, opening or room. */
  private targetFor(): TransformTarget | null {
    const sel = store.selection;
    if (sel?.objectId) {
      const o = store.object(sel.objectId);
      return o ? modelTarget(o) : null;
    }
    if (sel?.featureId) {
      const f = store.feature(sel.featureId);
      return f ? featureTarget(store.project, f) : null;
    }
    if (sel?.roomId) {
      const room = store.room(sel.roomId);
      if (!room) return null;
      if (sel.openingId) {
        const o = room.openings.find((x) => x.id === sel.openingId);
        return o && o.wall < room.outline.length ? openingTarget(room, o) : null;
      }
      return roomTarget(room);
    }
    return null;
  }

  private startOp(target: TransformTarget, kind: OpKind, clientX: number, clientY: number, part?: GizmoPart) {
    store.begin();
    this.op = new TransformOp(this.viewer, target, kind, clientX, clientY, { snap: this.snapSettings, local: this.orientation === 'local', part });
    this.opSource = part ? 'gizmo' : 'modal';
    this.gizmo.setActive(part ?? null);
    this.viewer.suspendControls(true);
    this.onReadout(this.op.readout());
    this.hint();
  }

  private finishOp(confirm: boolean) {
    if (!this.op) return;
    this.op = null;
    if (confirm) store.end();
    else store.cancel();
    this.gizmo.setActive(null);
    this.viewer.suspendControls(false);
    this.onReadout(null);
    this.dirty = true;
    this.hint();
  }

  /** Alt+G / Alt+R / Alt+S on a model: back on the floor / no rotation / original size. */
  private resetTransform(code: string) {
    const o = store.selectedObject;
    if (!o) return;
    if (code === 'KeyG') store.updateObject(o.id, (x) => ({ ...x, position: { ...x.position, y: 0 } }));
    else if (code === 'KeyR') store.updateObject(o.id, (x) => ({ ...x, rotation: { x: 0, y: 0, z: 0 } }));
    else if (code === 'KeyS') store.updateObject(o.id, (x) => ({ ...x, scale: { x: 1, y: 1, z: 1 } }));
  }

  /** Copy the selected model (or feature) a little to the side and select the copy. */
  duplicateSelection() {
    const f = store.selectedFeature;
    if (f) {
      let copy: Feature;
      if ('roomId' in f.host) {
        const room = store.room(f.host.roomId);
        const len = room && f.host.wall < room.outline.length ? edge(room.outline, f.host.wall).length : 0;
        const r = f.host.rect;
        const u = r.u + r.w + 0.1 + r.w <= len ? r.u + r.w + 0.1 : Math.max(0, r.u - r.w - 0.1);
        copy = { ...f, id: newId('feat'), name: `${f.name} copy`, host: { ...f.host, rect: { ...r, u: round(u, 0.01) } } };
      } else {
        const p = f.host.position;
        copy = { ...f, id: newId('feat'), name: `${f.name} copy`, host: { ...f.host, position: { ...p, x: round(p.x + 0.25, 0.001), z: round(p.z + 0.25, 0.001) } } };
      }
      store.addFeature(copy);
      store.select({ featureId: copy.id });
      return;
    }
    const o = store.selectedObject;
    if (!o) return;
    const copy: PlacedObject = { ...o, id: newId('obj'), position: { ...o.position, x: round(o.position.x + 0.25, 0.001), z: round(o.position.z + 0.25, 0.001) } };
    store.addObject(copy);
    store.select({ objectId: copy.id });
  }

  /** Room-drawing tools work in the plan view only. */
  private get planActive() {
    return this.viewer.viewMode === 'plan';
  }

  /** Models can be selected, dragged and placed in the plan and orbit views. */
  private get sceneActive() {
    return this.viewer.viewMode !== 'play';
  }

  private hint() {
    if (this.op && this.opSource === 'modal') {
      this.onHint('X / Y / Z lock an axis (Shift: a plane; twice: local) · type a number · Shift: fine · Ctrl: snapping · Enter or click to finish · Esc or right-click cancels');
      return;
    }
    const sel = store.selection;
    const plan = this.planActive;
    if (this.rectDone) {
      this.onHint(`Drag a rectangle on ${this.viewer.viewMode === 'wall' ? 'the wall' : 'a wall'} for the ${this.rectWhat} · Esc cancels`);
      return;
    }
    const feat = store.selectedFeature;
    if (feat && this.tool === 'select') {
      this.onHint(
        'roomId' in feat.host
          ? "Drag the feature's edges to resize it, its middle to slide it over the wall · G move · S resize (Z: how far it stands out) · ⌘D duplicate · Delete removes it"
          : 'G move · R rotate · S scale (Z: thickness) · or drag the gizmo · ⌘D duplicate · Delete removes it',
      );
      return;
    }
    if (this.viewer.viewMode === 'wall' && this.tool === 'select') {
      this.onHint(
        sel?.openingId
          ? 'Drag the edges to resize: they snap to frames in the scan (Ctrl: no snapping, Alt: both sides) · drag the middle to slide · Delete removes it · Esc: back'
          : 'Click a door or window to edit it, or a faint suggestion to add it · D / W add a door / window · scroll to zoom, right-drag to pan · Esc: back to 3D',
      );
      return;
    }
    const h: Record<Tool, string> = {
      select: store.selectedObject
        ? 'G move · R rotate · S scale (then X / Y / Z for an axis, or type a number) · or drag the gizmo or the model · ⌘D duplicate · Alt+R / Alt+S reset rotation / size · Delete removes it'
        : sel?.openingId
          ? plan
            ? 'Drag the opening to slide it, or its ends to resize it (Alt: both ends) · G move · S resize · Delete removes it'
            : "Drag the frame's edges to resize (Alt: both sides), its middle to slide it, even onto the next wall · G move · S resize · Delete removes it"
          : sel?.roomId && sel.wall !== undefined
            ? 'Wall selected: name it, colour it or give it a material on the right · click another wall of the room · double-click to face it · Esc: back to the room'
            : sel?.roomId && !plan
            ? 'Click a wall to select just that wall · drag the corners, the handles on the walls, or the height handle · G move · R turn · Delete removes it'
            : 'Click a room, wall, corner, opening or model · Shift+A adds a room, door, window or model · Shift-drag a room to move it with its scan and connected rooms · double-click a wall to add a corner · Alt-click a corner to remove it',
      room: this.draft.length
        ? `Click to add corners · click the first corner or press Enter to finish · Backspace undoes a corner · Shift: any angle · Alt: no snapping`
        : 'Click the first corner of the room. Corners snap to detected walls (pink guides).',
      door: this.viewer.viewMode === 'wall' ? 'Click on the wall to add a door (Shift: several) · Esc when done' : 'Click on a wall to add a door · Esc when done',
      window: this.viewer.viewMode === 'wall' ? 'Click on the wall to add a window (Shift: several) · Esc when done' : 'Click on a wall to add a window · Esc when done',
      place: 'Click to place the model (on the floor or on top of another model) · Q / E rotate 15° · Shift-click to place several · Esc to stop',
      paint: `Painting with ${paintName(store.project, this.paint)}: click a wall, floor or ceiling · Shift-click: every wall of the room · Alt-click: pick up a surface's paint · the scan is hidden meanwhile · Esc when done`,
    };
    this.onHint(h[this.tool]);
  }

  // ------------------------------------------------------------------ snapping

  private snap(p: Vec2, opts: { from?: Vec2; skipRoom?: string; skipVertex?: { roomId: string; index: number } } = {}) {
    const tol = SNAP_PX * this.viewer.worldPerPixel();
    const guides: Guide[] = [];
    if (this.mods.alt) return { p: { x: round(p.x, 0.001), z: round(p.z, 0.001) }, guides };

    const verts: Vec2[] = [];
    for (const r of store.project.rooms) {
      if (r.id === opts.skipRoom) continue;
      r.outline.forEach((v, i) => {
        if (opts.skipVertex && opts.skipVertex.roomId === r.id && opts.skipVertex.index === i) return;
        verts.push(v);
      });
    }
    verts.push(...this.draft);

    // 1. vertices
    let best: Vec2 | null = null;
    let bd = tol;
    for (const v of verts) {
      const d = dist(v, p);
      if (d < bd) {
        bd = d;
        best = v;
      }
    }
    if (best) return { p: { ...best }, guides };

    // 2. axis constraint while drawing
    const out = { ...p };
    let freeX = true;
    let freeZ = true;
    if (opts.from && !this.mods.shift) {
      if (Math.abs(p.x - opts.from.x) >= Math.abs(p.z - opts.from.z)) {
        out.z = opts.from.z;
        freeZ = false;
      } else {
        out.x = opts.from.x;
        freeX = false;
      }
    }

    // 3. inference lines, then grid
    const pick = (value: number, cands: number[]) => {
      let b: number | null = null;
      let d = tol;
      for (const c of cands) {
        if (Math.abs(c - value) < d) {
          d = Math.abs(c - value);
          b = c;
        }
      }
      return b;
    };
    if (freeX) {
      const c = pick(out.x, [...this.wallLinesX, ...verts.map((v) => v.x)]);
      if (c !== null) {
        out.x = c;
        guides.push({ axis: 'x', value: c });
      } else out.x = round(out.x, 0.01);
    }
    if (freeZ) {
      const c = pick(out.z, [...this.wallLinesZ, ...verts.map((v) => v.z)]);
      if (c !== null) {
        out.z = c;
        guides.push({ axis: 'z', value: c });
      } else out.z = round(out.z, 0.01);
    }
    return { p: out, guides };
  }

  // -------------------------------------------------------------- hit testing

  private hitVertex(p: Vec2, room: Room | undefined): number {
    if (!room) return -1;
    const tol = (HANDLE_PX / 2 + 3) * this.viewer.worldPerPixel();
    let best = -1;
    let bd = tol;
    room.outline.forEach((v, i) => {
      const d = dist(v, p);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    return best;
  }

  private hitOpening(p: Vec2): { room: Room; opening: Opening; u: number } | null {
    const tol = 4 * this.viewer.worldPerPixel();
    for (const room of [...store.project.rooms].reverse()) {
      for (const raw of room.openings) {
        if (raw.wall >= room.outline.length) continue;
        const o = clampOpening(room, raw);
        const e = edge(room.outline, o.wall);
        const rel = sub(p, e.a);
        const u = dot(rel, e.dir);
        const n = dot(rel, e.normal);
        if (u > o.offset - o.width / 2 - tol && u < o.offset + o.width / 2 + tol && n > -tol - 0.05 && n < room.thickness + tol) {
          return { room, opening: o, u };
        }
      }
    }
    return null;
  }

  private hitEdge(p: Vec2, px = 6): { room: Room; index: number; point: Vec2; t: number } | null {
    const tol = px * this.viewer.worldPerPixel();
    let best: { room: Room; index: number; point: Vec2; t: number } | null = null;
    let bd = tol;
    const rooms = [...store.project.rooms];
    // Prefer the selected room when edges overlap.
    const sel = store.selectedRoom;
    if (sel) rooms.push(sel);
    for (const room of rooms) {
      for (let i = 0; i < room.outline.length; i++) {
        const e = edge(room.outline, i);
        const c = closestOnSegment(p, e.a, e.b);
        if (c.distance <= bd) {
          bd = c.distance;
          best = { room, index: i, point: c.point, t: c.t };
        }
      }
    }
    return best;
  }

  private hitRoom(p: Vec2): Room | null {
    const rooms = store.project.rooms;
    for (let i = rooms.length - 1; i >= 0; i--) if (pointInPolygon(p, rooms[i].outline)) return rooms[i];
    return null;
  }

  // ------------------------------------------------------------------- events

  private floor(e: PointerEvent | MouseEvent): Vec2 | null {
    return this.viewer.pickFloor(e.clientX, e.clientY);
  }

  private canvasPoint(e: { clientX: number; clientY: number }) {
    const rect = this.viewer.renderer.domElement.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private onDown(e: PointerEvent) {
    this.trackMods(e);
    if (this.op) {
      // Click confirms a G / R / S operation; right-click (or any other button) cancels it.
      e.preventDefault();
      this.finishOp(e.button === 0);
      this.swallowUp = true;
      return;
    }
    if (!this.sceneActive || e.button !== 0) return;
    this.downAt = { x: e.clientX, y: e.clientY, button: e.button };
    this.downPicked = false;
    if (this.tool === 'place' || this.tool === 'paint') return; // placed / painted on click (pointerup)

    if (this.rectDone && this.viewer.viewMode === 'orbit') {
      // Drawing a rectangle in 3D: on the wall under the pointer.
      const hit = pick3d(store.project.rooms, this.viewer.rayAt(e.clientX, e.clientY), this.viewer.sectionCut, this.viewer.hidden);
      if (hit?.wall === undefined) return;
      const at = wallHit(hit.room, hit.wall, this.viewer.rayAt(e.clientX, e.clientY));
      if (!at) return;
      this.downPicked = true;
      this.drag = { kind: 'photoRect', start: { u: at.u, y: at.y }, cur: { u: at.u, y: at.y }, roomId: hit.room.id, wall: hit.wall };
      this.viewer.suspendControls(true);
      this.capture(e);
      return;
    }

    if (this.tool === 'select') {
      const c = this.canvasPoint(e);
      const part = this.gizmo.hit(c.x, c.y);
      const target = part ? this.targetFor() : null;
      if (part && target) {
        this.startOp(target, opKindOf(part), e.clientX, e.clientY, part);
        this.capture(e);
        return;
      }
      if (!this.planActive) {
        const h = this.hitHandle3(c.x, c.y);
        if (h) {
          this.startHandleDrag(h, e);
          return;
        }
      }
      const fh = this.viewer.viewMode === 'wall' ? null : this.features?.pick(this.viewer.rayAt(e.clientX, e.clientY), this.viewer.sectionCut, this.viewer.hidden);
      if (fh) {
        this.downPicked = true;
        const already = store.selection?.featureId === fh.id;
        store.select({ featureId: fh.id });
        const f = store.feature(fh.id);
        if (already && f && 'roomId' in f.host) {
          this.startFeatureDrag(f, 'body', e);
          return;
        }
        return;
      }
      const id = this.viewer.viewMode === 'wall' ? null : this.objects.pick(e.clientX, e.clientY);
      if (id) {
        store.select({ objectId: id });
        const o = store.object(id);
        const p = this.objects.surfaceAt(e.clientX, e.clientY, id);
        this.drag = { kind: 'object', id, offset: o && p ? { x: o.position.x - p.x, z: o.position.z - p.z } : null };
        this.viewer.suspendControls(true);
        store.begin();
        this.capture(e);
        return;
      }
    }
    if (!this.planActive) {
      if (this.viewer.viewMode === 'wall') this.wallDown(e);
      else if (this.tool === 'select') this.pick3dDown(e);
      return;
    }
    const p = this.floor(e);
    if (!p) return;

    if (this.tool !== 'select') return; // other tools act on click (pointerup)

    if (e.shiftKey) {
      // Move a room together with its scan, connected rooms and their models.
      const room = this.hitRoom(p) ?? this.hitEdge(p)?.room;
      if (room) {
        store.select({ roomId: room.id });
        const base = store.project;
        this.drag = { kind: 'group', start: p, base, group: groupOf(base, { roomId: room.id }) };
        store.begin();
        this.capture(e);
        return;
      }
    }

    const sel = store.selectedRoom;
    const vi = this.hitVertex(p, sel);
    if (sel && vi >= 0) {
      if (e.altKey) {
        if (sel.outline.length > 3) {
          store.updateRoom(sel.id, (r) => withOutline(r, cleanOutline(r.outline.filter((_, k) => k !== vi))));
        }
        return;
      }
      this.drag = { kind: 'vertex', roomId: sel.id, index: vi };
      store.begin();
      this.capture(e);
      return;
    }
    const op = this.hitOpening(p);
    if (op) {
      store.select({ roomId: op.room.id, openingId: op.opening.id });
      const end = this.openingEndAt(op.opening, op.u);
      this.drag = end
        ? { kind: 'openingEnd', roomId: op.room.id, openingId: op.opening.id, side: end, base: op.opening }
        : { kind: 'opening', roomId: op.room.id, openingId: op.opening.id, grab: op.u - op.opening.offset };
      store.begin();
      this.capture(e);
      return;
    }
    const ed = this.hitEdge(p);
    if (ed) {
      // A wall of the selected room: that wall (it can still be dragged).
      const same = store.selection?.roomId === ed.room.id && !store.selection.openingId;
      store.select(same ? { roomId: ed.room.id, wall: ed.index } : { roomId: ed.room.id });
      this.drag = { kind: 'edge', roomId: ed.room.id, index: ed.index, start: p, base: ed.room.outline };
      store.begin();
      this.capture(e);
      return;
    }
    const room = this.hitRoom(p);
    if (room) {
      store.select({ roomId: room.id });
      this.drag = { kind: 'room', roomId: room.id, start: p, base: room.outline };
      store.begin();
      this.capture(e);
      return;
    }
    store.select(null);
  }

  private capture(e: PointerEvent) {
    this.viewer.renderer.domElement.setPointerCapture(e.pointerId);
  }

  /** Near an end of an opening in the plan (to resize it rather than slide it)? */
  private openingEndAt(o: Opening, u: number): 'left' | 'right' | null {
    const tol = 6 * this.viewer.worldPerPixel();
    if (Math.abs(u - (o.offset - o.width / 2)) < tol) return 'left';
    if (Math.abs(u - (o.offset + o.width / 2)) < tol) return 'right';
    return null;
  }

  /** 3D view: select the room or opening under the pointer; drag an opening that is already selected. */
  private pick3dDown(e: PointerEvent) {
    const hit = pick3d(store.project.rooms, this.viewer.rayAt(e.clientX, e.clientY), this.viewer.sectionCut, this.viewer.hidden);
    if (!hit) return;
    this.downPicked = true;
    const sel = store.selection;
    if (hit.opening) {
      const already = sel?.openingId === hit.opening.id;
      store.select({ roomId: hit.room.id, openingId: hit.opening.id });
      if (already) this.startOpeningDrag(hit.room, hit.opening, 'body', e);
    } else if (sel?.roomId === hit.room.id && hit.wall !== undefined) {
      // The room is selected already: this click picks one of its walls.
      if (sel.wall !== hit.wall || sel.openingId) store.select({ roomId: hit.room.id, wall: hit.wall });
    } else if (sel?.roomId !== hit.room.id || sel.openingId || sel.wall !== undefined) {
      store.select({ roomId: hit.room.id });
    }
  }

  private hitHandle3(x: number, y: number): Handle3 | null {
    let best: Handle3 | null = null;
    let bd = Infinity;
    for (const h of this.h3) {
      const s = this.viewer.toScreen(h.pos.x, h.pos.y, h.pos.z);
      if (s.behind) continue;
      const d = Math.hypot(s.x - x, s.y - y);
      if (d <= handlePx(h) / 2 + 5 && d < bd) {
        bd = d;
        best = h;
      }
    }
    return best;
  }

  private startHandleDrag(h: Handle3, e: PointerEvent) {
    const room = store.room(h.roomId);
    if (!room) return;
    this.downPicked = true;
    const ray = this.viewer.rayAt(e.clientX, e.clientY);
    if (h.kind === 'opening') {
      const o = room.openings.find((x) => x.id === h.openingId);
      if (o) this.startOpeningDrag(room, o, h.side, e);
      return;
    }
    if (h.kind === 'feature') {
      const f = store.feature(h.featureId);
      if (f) this.startFeatureDrag(f, h.side, e);
      return;
    }
    if (h.kind === 'corner') this.drag = { kind: 'vertex', roomId: room.id, index: h.index };
    else if (h.kind === 'wall') {
      const o = h.pos.clone(), d = h.normal.clone();
      const s0 = alongLine(o, d, ray);
      this.drag = { kind: 'edge', roomId: room.id, index: h.index, start: { x: o.x + d.x * s0, z: o.z + d.z * s0 }, base: room.outline, line: { o, d } };
    } else {
      const o = h.pos.clone();
      this.drag = { kind: 'height', roomId: room.id, o, s0: alongLine(o, UP, ray), h0: room.height };
    }
    this.viewer.suspendControls(true);
    store.begin();
    this.capture(e);
  }

  private startOpeningDrag(room: Room, raw: Opening, side: OpeningSide, e: PointerEvent) {
    const base = clampOpening(room, raw);
    const hit = wallHit(room, base.wall, this.viewer.rayAt(e.clientX, e.clientY));
    if (!hit) return;
    this.drag = { kind: 'opening3', roomId: room.id, side, base, grabU: hit.u - base.offset, grabY: hit.y - base.sill };
    this.viewer.suspendControls(true);
    store.begin();
    this.capture(e);
  }

  private startFeatureDrag(f: Feature, side: OpeningSide, e: PointerEvent) {
    if (!('roomId' in f.host)) return;
    const room = store.room(f.host.roomId);
    if (!room || f.host.wall >= room.outline.length) return;
    const base = f.host.rect;
    const hit = wallHit(room, f.host.wall, this.viewer.rayAt(e.clientX, e.clientY));
    if (!hit) return;
    this.downPicked = true;
    this.drag = { kind: 'feature3', featureId: f.id, roomId: room.id, wall: f.host.wall, side, base, grabU: hit.u - base.u, grabY: hit.y - base.v };
    this.viewer.suspendControls(true);
    store.begin();
    this.capture(e);
  }

  /** Slide (middle) or resize (an edge) a feature on its wall. */
  private dragFeature3(d: Extract<Drag, { kind: 'feature3' }>, ray: THREE.Ray) {
    const room = store.room(d.roomId);
    if (!room) return;
    const hit = wallHit(room, d.wall, ray);
    if (!hit) return;
    const len = edge(room.outline, d.wall).length, H = room.height;
    const step = this.mods.ctrl ? 0.001 : 0.01;
    const b = d.base;
    let { u, v, w, h } = b;
    const MIN = 0.05;
    if (d.side === 'body') {
      u = round(Math.max(0, Math.min(len - w, hit.u - d.grabU)), step);
      v = round(Math.max(0, Math.min(H - h, hit.y - d.grabY)), step);
    } else if (d.side === 'left') {
      const nu = round(Math.max(0, Math.min(b.u + b.w - MIN, hit.u)), step);
      (w = round(b.u + b.w - nu, step)), (u = nu);
    } else if (d.side === 'right') {
      w = round(Math.max(MIN, Math.min(len, hit.u) - b.u), step);
    } else if (d.side === 'top') {
      h = round(Math.max(MIN, Math.min(H, hit.y) - b.v), step);
    } else {
      const nv = round(Math.max(0, Math.min(b.v + b.h - MIN, hit.y)), step);
      (h = round(b.v + b.h - nv, step)), (v = nv);
    }
    store.updateFeature(d.featureId, (f) => ('roomId' in f.host ? { ...f, host: { ...f.host, rect: { u, v, w, h } } } : f));
  }

  /** A drag of a 3D handle (corner, wall, height, opening frame). */
  private apply3dDrag(d: Drag, e: PointerEvent) {
    const ray = this.viewer.rayAt(e.clientX, e.clientY);
    if (d.kind === 'photoRect') {
      const room = d.roomId ? store.room(d.roomId) : undefined;
      const at = room && d.wall !== undefined ? wallHit(room, d.wall, ray) : this.wallAt(e);
      if (at) d.cur = { u: at.u, y: at.y };
    } else if (d.kind === 'feature3') {
      this.dragFeature3(d, ray);
    } else if (d.kind === 'vertex') {
      const raw = this.viewer.pickFloor(e.clientX, e.clientY, 0);
      if (raw) this.applyDrag(d, raw);
    } else if (d.kind === 'edge' && d.line) {
      const s = alongLine(d.line.o, d.line.d, ray);
      this.applyDrag(d, { x: d.line.o.x + d.line.d.x * s, z: d.line.o.z + d.line.d.z * s });
    } else if (d.kind === 'height') {
      const s = alongLine(d.o, UP, ray);
      const h = Math.max(1.5, Math.min(6, round(d.h0 + s - d.s0, this.mods.alt ? 0.001 : 0.01)));
      store.updateRoom(d.roomId, (r) => ({ ...r, height: h }));
    } else if (d.kind === 'opening3') {
      this.dragOpening3(d, ray);
    }
  }

  private dragOpening3(d: Extract<Drag, { kind: 'opening3' }>, ray: THREE.Ray) {
    const room = store.room(d.roomId);
    if (!room) return;
    const base = d.base;
    if (d.side !== 'body') {
      const hit = wallHit(room, base.wall, ray);
      if (!hit) return;
      let { u, y } = hit;
      // Wall view: snap the edge to a door or window frame in the scan.
      this.snapLine = null;
      const dens = this.density;
      if (this.viewer.viewMode === 'wall' && dens && !this.mods.ctrl && !this.mods.alt) {
        const tol = 10 * this.viewer.worldPerPixel();
        const u0 = base.offset - base.width / 2, u1 = base.offset + base.width / 2;
        if (d.side === 'left' || d.side === 'right') {
          const s = snapEdgeU(dens, u, base.sill + 0.1, base.sill + base.height - 0.1, tol);
          if (s !== null) (u = s), (this.snapLine = { u: s });
        } else {
          const s = snapEdgeY(dens, y, u0 + 0.05, u1 - 0.05, tol);
          if (s !== null) (y = s), (this.snapLine = { y: s });
        }
      }
      store.updateOpening(room.id, base.id, () => resizeOpening(room, base, d.side, u, y, this.mods.alt));
      return;
    }
    // Slide along the wall; past a corner it moves onto the next wall.
    const n = room.outline.length;
    const len = (i: number) => edge(room.outline, i).length;
    let wall = base.wall;
    let hit = wallHit(room, wall, ray);
    if (hit && (hit.u < -0.05 || hit.u > len(wall) + 0.05)) {
      const next = hit.u > len(wall) ? (wall + 1) % n : (wall - 1 + n) % n;
      const h2 = wallHit(room, next, ray);
      if (h2 && h2.t > 0 && h2.u >= 0 && h2.u <= len(next)) {
        wall = next;
        hit = h2;
      }
    }
    if (!hit) return;
    const offset = round(hit.u - (wall === base.wall ? d.grabU : 0), 0.01);
    const sill = base.kind === 'door' ? 0 : round(hit.y - d.grabY, 0.01);
    store.updateOpening(room.id, base.id, (x) => clampOpening(room, { ...x, wall, offset, sill }));
  }

  private onMove(e: PointerEvent) {
    this.trackMods(e);
    this.pointer = { x: e.clientX, y: e.clientY };
    if (!this.sceneActive) return;

    if (this.op) {
      this.op.move(e.clientX, e.clientY, { shift: e.shiftKey, ctrl: e.ctrlKey });
      this.onReadout(this.op.readout());
      return;
    }
    if (this.drag?.kind === 'object') {
      const down = this.downAt;
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) <= 4) return; // still a click
      this.dragObject(this.drag, e);
      return;
    }
    if (this.drag && !this.planActive) {
      this.apply3dDrag(this.drag, e);
      this.dirty = true;
      return;
    }
    if (this.tool === 'place') {
      this.objects.moveGhost(this.objects.surfaceAt(e.clientX, e.clientY), this.ghostYaw);
      return;
    }
    if (this.tool === 'paint') {
      if (e.buttons === 0) this.paintHover(e);
      return;
    }
    const el = this.viewer.renderer.domElement;
    if (this.tool === 'select' && e.buttons === 0) {
      const c = this.canvasPoint(e);
      this.selectHover(e);
      if (this.gizmo.hoverAt(c.x, c.y)) {
        el.style.cursor = 'pointer';
        return;
      }
      if (!this.planActive) {
        const h = this.hitHandle3(c.x, c.y);
        if (h !== this.hoverHandle) {
          this.hoverHandle = h;
          this.dirty = true;
        }
        if (h) {
          const framed = h.kind === 'opening' || h.kind === 'feature';
          el.style.cursor = h.kind === 'height' || (framed && (h.side === 'top' || h.side === 'bottom')) ? 'ns-resize' : framed && h.side !== 'body' ? 'ew-resize' : 'move';
          return;
        }
      }
      if (this.viewer.viewMode !== 'wall' && this.objects.pick(e.clientX, e.clientY)) {
        el.style.cursor = 'move';
        return;
      }
    }
    if (!this.planActive) {
      el.style.cursor = '';
      if (this.viewer.viewMode === 'wall' && e.buttons === 0) this.wallHover(e);
      return;
    }
    const raw = this.floor(e);
    if (!raw) return;

    if (this.drag) {
      if (this.drag.kind === 'group') {
        const d = this.drag;
        const mv = sub(raw, d.start);
        store.set(moveGroup(d.base, d.group, translation(round(mv.x, 0.01), round(mv.z, 0.01))));
      } else if (this.drag.kind !== 'photoRect') this.applyDrag(this.drag, raw);
      this.dirty = true;
      return;
    }

    if (this.tool === 'room') {
      const s = this.snap(raw, { from: this.draft[this.draft.length - 1] });
      this.cursor = s.p;
      this.guides = s.guides;
    } else if (this.tool === 'door' || this.tool === 'window') {
      const ed = this.hitEdge(raw, 22);
      this.hoverWall = ed ? { roomId: ed.room.id, wall: ed.index, offset: ed.t * edge(ed.room.outline, ed.index).length } : null;
      this.cursor = raw;
      this.guides = [];
    } else {
      this.cursor = raw;
      this.guides = [];
      this.updateCursorStyle(raw);
    }
    this.dirty = true;
  }

  /** Wall view hover: the door / window preview, and a pointer over suggestions and photo rectangles to draw. */
  private wallHover(e: PointerEvent) {
    const at = this.wallAt(e);
    const el = this.viewer.renderer.domElement;
    if (this.rectDone) {
      el.style.cursor = 'crosshair';
      return;
    }
    if (this.tool === 'door' || this.tool === 'window') {
      this.wallCursor = at ? { u: at.u, y: at.y } : null;
      el.style.cursor = 'copy';
      this.dirty = true;
      return;
    }
    if (!at || this.tool !== 'select') return;
    const inside = (o: Opening) => Math.abs(at.u - o.offset) <= o.width / 2 && at.y >= o.sill && at.y <= o.sill + o.height;
    if (this.showSuggestions && this.suggestions.some(inside)) el.style.cursor = 'copy';
    else if (at.room.openings.some((o) => o.wall === at.wall && inside(clampOpening(at.room, o)))) el.style.cursor = 'pointer';
  }

  private updateCursorStyle(p: Vec2) {
    const el = this.viewer.renderer.domElement;
    const sel = store.selectedRoom;
    let c = 'default';
    const op = this.hitOpening(p);
    if (sel && this.hitVertex(p, sel) >= 0) c = this.mods.alt ? 'not-allowed' : 'move';
    else if (op) c = this.openingEndAt(op.opening, op.u) ? 'col-resize' : 'ew-resize';
    else if (this.hitEdge(p)) c = 'grab';
    else if (this.hitRoom(p)) c = 'pointer';
    el.style.cursor = c;
  }

  /** Move a model with the pointer, over the floor or onto other models' tops. */
  private dragObject(d: Extract<Drag, { kind: 'object' }>, e: PointerEvent) {
    const p = this.objects.surfaceAt(e.clientX, e.clientY, d.id);
    if (!p) return;
    const off = d.offset ?? { x: 0, z: 0 };
    const step = this.mods.alt ? 0.001 : 0.01;
    const pos: Vec3 = { x: round(p.x + off.x, step), y: round(p.y, 0.001), z: round(p.z + off.z, step) };
    store.updateObject(d.id, (o) => ({ ...o, position: pos }));
  }

  private applyDrag(d: Exclude<Drag, { kind: 'object' } | { kind: 'group' } | { kind: 'photoRect' }>, raw: Vec2) {
    const room = store.room(d.roomId);
    if (!room) return;
    if (d.kind === 'vertex') {
      const s = this.snap(raw, { skipVertex: { roomId: room.id, index: d.index } });
      this.guides = s.guides;
      const outline = room.outline.map((v, i) => (i === d.index ? s.p : v));
      store.updateRoom(room.id, (r) => withOutline(r, outline));
    } else if (d.kind === 'edge') {
      const e = edge(d.base, d.index);
      let delta = dot(sub(raw, d.start), e.normal);
      // Snap the moved wall's line when it is axis-aligned.
      this.guides = [];
      const axis = Math.abs(e.normal.x) > 0.999 ? 'x' : Math.abs(e.normal.z) > 0.999 ? 'z' : null;
      if (axis && !this.mods.alt) {
        const tol = SNAP_PX * this.viewer.worldPerPixel();
        const current = (axis === 'x' ? e.a.x : e.a.z) + delta * (axis === 'x' ? e.normal.x : e.normal.z);
        const others = store.project.rooms.flatMap((r) =>
          r.outline.filter((_, i) => !(r.id === room.id && (i === d.index || i === (d.index + 1) % d.base.length))),
        );
        const cands = [...(axis === 'x' ? this.wallLinesX : this.wallLinesZ), ...others.map((v) => (axis === 'x' ? v.x : v.z))];
        let best: number | null = null;
        let bd = tol;
        for (const c of cands) if (Math.abs(c - current) < bd) (bd = Math.abs(c - current)), (best = c);
        const target = best ?? round(current, 0.01);
        if (best !== null) this.guides = [{ axis, value: best }];
        delta = (target - (axis === 'x' ? e.a.x : e.a.z)) / (axis === 'x' ? e.normal.x : e.normal.z);
      }
      const off = scale(e.normal, delta);
      const j = (d.index + 1) % d.base.length;
      const outline = d.base.map((v, i) => (i === d.index || i === j ? add(v, off) : v));
      store.updateRoom(room.id, (r) => withOutline(r, outline));
    } else if (d.kind === 'room') {
      const mv = sub(raw, d.start);
      const off = { x: round(mv.x, 0.01), z: round(mv.z, 0.01) };
      store.updateRoom(room.id, (r) => ({ ...r, outline: d.base.map((v) => add(v, off)) }));
    } else if (d.kind === 'opening') {
      const o = room.openings.find((x) => x.id === d.openingId);
      if (!o) return;
      const e = edge(room.outline, o.wall);
      const u = dot(sub(raw, e.a), e.dir) - d.grab;
      store.updateOpening(room.id, o.id, (x) => clampOpening(room, { ...x, offset: round(u, 0.01) }));
    } else if (d.kind === 'openingEnd') {
      const e = edge(room.outline, d.base.wall);
      const u = dot(sub(raw, e.a), e.dir);
      store.updateOpening(room.id, d.openingId, () => resizeOpening(room, d.base, d.side, u, 0, this.mods.alt));
    }
  }

  private onUp(e: PointerEvent) {
    this.trackMods(e);
    const down = this.downAt;
    this.downAt = null;
    const el = this.viewer.renderer.domElement;
    if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    if (this.swallowUp) {
      this.swallowUp = false;
      return;
    }
    if (this.op && this.opSource === 'gizmo') {
      this.finishOp(true);
      return;
    }

    if (this.drag?.kind === 'photoRect') {
      const d = this.drag;
      this.drag = null;
      this.viewer.suspendControls(false);
      const w = d.roomId && d.wall !== undefined ? { roomId: d.roomId, wall: d.wall } : this.wallView;
      const room = w && store.room(w.roomId);
      const cb = this.rectDone;
      this.rectDone = null;
      if (room && w && cb) {
        const len = edge(room.outline, w.wall).length;
        const cu = (v: number) => round(Math.max(0, Math.min(len, v)), 0.01);
        const cv = (v: number) => round(Math.max(0, Math.min(room.height, v)), 0.01);
        const u0 = cu(Math.min(d.start.u, d.cur.u)), u1 = cu(Math.max(d.start.u, d.cur.u));
        const v0 = cv(Math.min(d.start.y, d.cur.y)), v1 = cv(Math.max(d.start.y, d.cur.y));
        cb(u1 - u0 >= 0.05 && v1 - v0 >= 0.05 ? { u: u0, v: v0, w: round(u1 - u0, 0.01), h: round(v1 - v0, 0.01) } : null, { roomId: room.id, wall: w.wall });
      } else cb?.(null);
      this.dirty = true;
      this.hint();
      return;
    }
    if (this.drag) {
      const d = this.drag;
      this.drag = null;
      this.snapLine = null;
      this.viewer.suspendControls(false);
      // Tidy the outline once the gesture ends (merges collinear corners, fixes winding).
      if (d.kind === 'vertex' || d.kind === 'edge') {
        const room = store.room(d.roomId);
        if (room) store.updateRoom(room.id, (r) => withOutline(r, cleanOutline(r.outline)));
      }
      store.end();
      this.guides = [];
      this.dirty = true;
      return;
    }
    if (!this.sceneActive || !down || e.button !== 0) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4;
    if (moved) return;
    if (this.tool === 'paint') return this.paintClick(e);
    if (this.tool === 'place') return this.placeObject(e);
    if (!this.planActive) {
      if (this.viewer.viewMode === 'wall' && (this.tool === 'door' || this.tool === 'window')) return this.placeWallOpening(e, this.tool);
      // A click on empty space in the 3D view clears the selection.
      if (this.tool === 'select' && !this.downPicked) store.select(null);
      return;
    }
    const raw = this.floor(e);
    if (!raw) return;

    if (this.tool === 'room') this.addDraftPoint(raw);
    else if (this.tool === 'door' || this.tool === 'window') this.placeOpening(this.tool);
  }

  private onDouble(e: MouseEvent) {
    if (this.viewer.viewMode === 'orbit' && this.tool === 'select' && !this.op) {
      // Double-click a wall: look straight at it.
      const hit = pick3d(store.project.rooms, this.viewer.rayAt(e.clientX, e.clientY), this.viewer.sectionCut, this.viewer.hidden);
      if (hit?.wall !== undefined) {
        if (store.inGesture) store.end();
        this.drag = null;
        this.viewer.suspendControls(false);
        this.viewWall(hit.room.id, hit.wall);
      }
      return;
    }
    if (!this.planActive) return;
    if (this.tool === 'room') {
      this.finishRoom();
      return;
    }
    if (this.tool !== 'select') return;
    const p = this.floor(e);
    const sel = store.selectedRoom;
    if (!p || !sel) return;
    const ed = this.hitEdge(p);
    if (!ed || ed.room.id !== sel.id || ed.t < 0.02 || ed.t > 0.98) return;
    const outline = [...sel.outline];
    outline.splice(ed.index + 1, 0, { x: round(ed.point.x, 0.01), z: round(ed.point.z, 0.01) });
    store.updateRoom(sel.id, (r) => withOutline(r, outline));
  }

  private addDraftPoint(raw: Vec2) {
    const s = this.snap(raw, { from: this.draft[this.draft.length - 1] });
    const p = s.p;
    const tol = SNAP_PX * this.viewer.worldPerPixel();
    if (this.draft.length >= 3 && dist(p, this.draft[0]) < tol) {
      this.finishRoom();
      return;
    }
    const last = this.draft[this.draft.length - 1];
    if (last && dist(last, p) < 0.01) return;
    this.draft.push(p);
    this.dirty = true;
    this.hint();
  }

  private finishRoom() {
    const outline = cleanOutline(this.draft);
    this.draft = [];
    this.dirty = true;
    if (outline.length < 3 || Math.abs(signedArea(outline)) < 0.25) {
      this.onHint('A room needs at least three corners and some floor area.');
      return;
    }
    const room: Room = {
      id: newId('room'),
      name: `Room ${store.project.rooms.length + 1}`,
      outline,
      height: +this.defaultHeight.toFixed(2),
      thickness: DEFAULTS.wallThickness,
      openings: [],
      scanId: this.scanFor(outline),
    };
    store.addRoom(room);
    store.select({ roomId: room.id });
    this.setTool('select');
  }

  private placeObject(e: PointerEvent) {
    const assetId = this.placeAsset;
    const p = this.objects.surfaceAt(e.clientX, e.clientY);
    if (!assetId || !p) return;
    const info = assetInfo(assetId);
    const o: PlacedObject = {
      id: newId('obj'),
      assetId,
      name: info?.name ?? 'Model',
      position: { x: round(p.x, 0.01), y: round(p.y, 0.001), z: round(p.z, 0.01) },
      rotation: { x: 0, y: this.ghostYaw, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    };
    store.addObject(o);
    store.select({ objectId: o.id });
    if (!e.shiftKey) this.setTool('select');
  }

  private placeOpening(kind: OpeningKind) {
    const hw = this.hoverWall;
    const room = hw && store.room(hw.roomId);
    if (!hw || !room) return;
    const d = DEFAULTS[kind];
    const o = clampOpening(room, {
      id: newId(kind),
      kind,
      wall: hw.wall,
      offset: round(hw.offset, 0.01),
      width: d.width,
      height: d.height,
      sill: d.sill,
    });
    store.updateRoom(room.id, (r) => ({ ...r, openings: [...r.openings, o] }));
    store.select({ roomId: room.id, openingId: o.id });
  }

  private trackMods(e: KeyboardEvent | PointerEvent | MouseEvent) {
    const changed = this.mods.shift !== e.shiftKey || this.mods.alt !== e.altKey || this.mods.ctrl !== e.ctrlKey;
    this.mods.shift = e.shiftKey;
    this.mods.alt = e.altKey;
    this.mods.ctrl = e.ctrlKey;
    if (changed) {
      this.dirty = true;
      if (this.tool === 'paint' && this.pointer && !(e instanceof PointerEvent)) this.paintHover({ clientX: this.pointer.x, clientY: this.pointer.y });
    }
  }

  private onKey(e: KeyboardEvent) {
    this.trackMods(e);
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
    if (this.viewer.viewMode === 'play') return;
    const mod = e.metaKey || e.ctrlKey;
    // The paint preview is an open gesture: other keys must not land in it.
    if (this.previewing && !['Shift', 'Alt', 'Control', 'Meta'].includes(e.key)) this.endPreview();

    if (this.op) {
      // Everything goes to the running operation (no undo, delete or tool keys meanwhile).
      const res = this.op.key(e);
      if (res === 'confirm') this.finishOp(true);
      else if (res === 'cancel') this.finishOp(false);
      else if (res === 'handled') this.onReadout(this.op.readout());
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (!mod && this.tool === 'select' && ['KeyG', 'KeyR', 'KeyS', 'KeyE'].includes(e.code)) {
      if (e.altKey) {
        if (e.code !== 'KeyE') this.resetTransform(e.code);
        e.preventDefault();
        return;
      }
      const target = e.shiftKey ? null : this.targetFor();
      if (target) {
        const kind: OpKind = e.code === 'KeyG' ? 'translate' : e.code === 'KeyS' ? 'scale' : 'rotate';
        if (target.can[kind]) {
          const rect = this.viewer.renderer.domElement.getBoundingClientRect();
          const p = this.pointer ?? { x: rect.left + rect.width * 0.6, y: rect.top + rect.height * 0.4 };
          this.startOp(target, kind, p.x, p.y);
        } else {
          this.onHint(`${target.label}: ${kind === 'rotate' ? 'turning' : kind === 'scale' ? 'resizing' : 'moving'} doesn't apply here.`);
        }
        e.preventDefault();
        return;
      }
    }

    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) store.redo();
      else store.undo();
      return;
    }
    if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      store.redo();
      return;
    }
    if (mod && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      this.duplicateSelection();
      return;
    }
    if (mod || e.altKey) return;
    const k = e.key.toLowerCase();

    if (this.tool === 'place' && (k === 'q' || k === 'e')) {
      this.ghostYaw = (((this.ghostYaw + (k === 'q' ? 15 : -15)) % 360) + 360) % 360;
      this.objects.moveGhostYaw(this.ghostYaw);
      return;
    }

    if (this.tool === 'room' && this.draft.length) {
      if (e.key === 'Enter') return this.finishRoom();
      if (e.key === 'Backspace') {
        e.preventDefault();
        this.draft.pop();
        this.dirty = true;
        return this.hint();
      }
      if (e.key === 'Escape') {
        this.draft = [];
        this.dirty = true;
        return this.hint();
      }
    }
    if (e.key === 'Escape') {
      if (this.rectDone) this.cancelPhotoRect();
      else if (this.tool !== 'select') this.setTool('select');
      else if (this.viewer.viewMode === 'wall') {
        // Opening → its wall → back to 3D.
        const wv = this.wallView;
        if ((store.selection?.openingId || store.selection?.featureId) && wv) store.select({ roomId: wv.roomId, wall: wv.wall });
        else this.exitWall();
      } else if (store.selection?.roomId && (store.selection.wall !== undefined || store.selection.openingId)) {
        // Wall or opening → its room.
        store.select({ roomId: store.selection.roomId });
      } else store.select(null);
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && store.selection) {
      e.preventDefault();
      store.deleteSelection();
      return;
    }
    if (k === 'v') this.setTool('select');
    else if (k === 'b') this.setTool(this.tool === 'paint' ? 'select' : 'paint');
    else if (k === 'd') this.setTool('door');
    else if (k === 'w') this.setTool('window');
  }

  // ------------------------------------------------------------- surfaces

  /** The highlighted surface (shared with the outliner). */
  private setHover(ref: SurfaceRef | null) {
    if (sameSurface(store.hover, ref)) return;
    store.hover = ref;
    this.dirty = true;
  }

  private label(ref: SurfaceRef | null, e: { clientX: number; clientY: number }, action: string) {
    const room = ref && store.room(ref.roomId);
    this.onSurfaceHover(room ? { title: surfaceTitle(room, ref.surface), action, x: e.clientX, y: e.clientY } : null);
  }

  /** The surface under the pointer, for the paint tool. */
  private surfaceAt(e: { clientX: number; clientY: number }): SurfaceRef | null {
    const mode = this.viewer.viewMode;
    if (mode === 'plan') {
      const p = this.viewer.pickFloor(e.clientX, e.clientY);
      if (!p) return null;
      const ed = this.hitEdge(p, 10);
      if (ed) return { roomId: ed.room.id, surface: ed.index };
      const room = this.hitRoom(p);
      return room ? { roomId: room.id, surface: 'floor' } : null;
    }
    if (mode === 'wall') {
      const at = this.wallAt(e);
      if (!at || at.u < 0 || at.u > edge(at.room.outline, at.wall).length || at.y < 0 || at.y > at.room.height) return null;
      return { roomId: at.room.id, surface: at.wall };
    }
    if (mode !== 'orbit') return null;
    const hit = pickSurface(store.project.rooms, this.viewer.rayAt(e.clientX, e.clientY), this.viewer.sectionCut, !this.viewer.cutaway.ceilingsHidden, this.viewer.hidden);
    return hit ? { roomId: hit.room.id, surface: hit.surface } : null;
  }

  /** Select tool, 3D view: light up the wall of the selected room a click would select. */
  private selectHover(e: PointerEvent) {
    const sel = store.selection;
    let ref: SurfaceRef | null = null;
    if (this.viewer.viewMode === 'orbit' && sel?.roomId && !this.rectDone) {
      const hit = pick3d(store.project.rooms, this.viewer.rayAt(e.clientX, e.clientY), this.viewer.sectionCut, this.viewer.hidden);
      if (hit && hit.room.id === sel.roomId && hit.wall !== undefined && !hit.opening) ref = { roomId: hit.room.id, surface: hit.wall };
    }
    this.setHover(ref);
    const picked = ref && sel?.wall === ref.surface;
    this.label(ref, e, picked ? 'Selected · double-click to face it' : 'Click to select this wall');
  }

  /** Paint tool: highlight the surface under the pointer and show the paint on it (not yet an undo step). */
  private paintHover(e: { clientX: number; clientY: number }) {
    if (this.previewing && !store.inGesture) this.previewing = false; // undone meanwhile
    const ref = this.surfaceAt(e);
    const room = ref && store.room(ref.roomId);
    this.setHover(ref);
    const all = !!ref && typeof ref.surface === 'number' && this.mods.shift;
    const what = paintName(store.project, this.paint);
    const picking = this.mods.alt || this.pickOnce;
    this.label(ref, e, picking ? 'Click: pick up its paint' : all ? `Click: paint every wall with ${what}` : `Click: paint with ${what}`);
    const key = ref && room && !picking ? JSON.stringify([ref, all, this.paint]) : '';
    if (key === this.paintKey && (this.previewing || !key)) return;
    this.endPreview();
    this.paintKey = key;
    if (!key || !ref) return;
    const next = paintSurface(store.project, ref, this.paint, all);
    if (next === store.project) return;
    store.begin();
    store.set(next);
    this.previewing = true;
  }

  /** Take the preview off again. */
  private endPreview() {
    if (this.previewing && store.inGesture) store.cancel();
    this.previewing = false;
    this.paintKey = '';
  }

  /** Paint tool click: keep the preview (one undo step), or Alt: pick up the surface's paint. */
  private paintClick(e: PointerEvent) {
    const ref = this.surfaceAt(e);
    if (!ref) return;
    if (e.altKey || this.pickOnce) {
      this.endPreview();
      if (this.pickOnce) {
        this.pickOnce = false;
        this.onPickOnceChange(false);
      }
      const room = store.room(ref.roomId);
      if (!room) return;
      const color = typeof ref.surface === 'number' ? wallColor(room, ref.surface) : roomColors(room)[ref.surface];
      this.paint = paintOf(room, ref.surface, color);
      this.onPaintPick(this.paint);
      this.hint();
      return;
    }
    this.paintHover(e);
    if (this.previewing) {
      store.end();
      this.previewing = false;
    }
  }

  /** Surfaces to light up: the selected wall, and the one under the pointer (every wall with Shift while painting). */
  private surfaceMarks(): { room: Room; surface: SurfaceRef['surface']; hot: boolean }[] {
    const out: { room: Room; surface: SurfaceRef['surface']; hot: boolean }[] = [];
    const sel = store.selection;
    const sr = sel?.roomId && sel.wall !== undefined ? store.room(sel.roomId) : undefined;
    if (sr && sel!.wall! < sr.outline.length) out.push({ room: sr, surface: sel!.wall!, hot: false });
    const h = store.hover;
    const hr = h && store.room(h.roomId);
    if (h && hr) {
      if (this.tool === 'paint' && this.mods.shift && !this.mods.alt && !this.pickOnce && typeof h.surface === 'number') hr.outline.forEach((_, i) => out.push({ room: hr, surface: i, hot: true }));
      else if (typeof h.surface !== 'number' || h.surface < hr.outline.length) out.push({ room: hr, surface: h.surface, hot: true });
    }
    return out;
  }

  private markMats = new Map<string, THREE.Material>();
  private markMat(kind: 'fill' | 'line', color: number, opacity = 1) {
    const key = `${kind}/${color}/${opacity}`;
    let m = this.markMats.get(key);
    if (!m) {
      m =
        kind === 'fill'
          ? new THREE.MeshBasicNodeMaterial({ color, opacity, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide, toneMapped: false })
          : new THREE.LineBasicNodeMaterial({ color, transparent: true, depthTest: false, depthWrite: false, toneMapped: false });
      this.markMats.set(key, m);
    }
    return m;
  }

  /**
   * 3D view: a tint and an outline over each marked surface. Drawn over
   * everything: scan points lie on the walls and would hide it, and the
   * surface under the pointer is the nearest there anyway.
   */
  private drawSurfaceMarks() {
    const g = this.viewer.overlay3d;
    const painting = this.tool === 'paint';
    for (const m of this.surfaceMarks()) {
      const { room } = m;
      const top = typeof m.surface === 'number' ? this.viewer.wallTop(room, m.surface) : Math.min(room.height, this.viewer.sectionCut);
      let ring: THREE.Vector3[];
      let tris: THREE.Vector3[];
      if (typeof m.surface === 'number') {
        const i = m.surface, len = edge(room.outline, i).length;
        const P = (u: number, y: number) => wallPoint(room, i, u, y, 0.004);
        ring = [P(0, 0), P(len, 0), P(len, top), P(0, top)];
        tris = [ring[0], ring[1], ring[2], ring[0], ring[2], ring[3]];
      } else {
        const y = m.surface === 'floor' ? 0.004 : top - 0.004;
        ring = room.outline.map((v) => new THREE.Vector3(v.x, y, v.z));
        const idx = THREE.ShapeUtils.triangulateShape(room.outline.map((v) => new THREE.Vector2(v.x, v.z)), []);
        tris = idx.flat().map((k) => ring[k]);
      }
      const fill = new THREE.Mesh(new THREE.BufferGeometry().setFromPoints(tris), this.markMat('fill', m.hot ? COLORS.hover : COLORS.selected, m.hot ? (painting ? 0.12 : 0.35) : 0.2));
      fill.renderOrder = 18;
      fill.frustumCulled = false;
      g.add(fill);
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([...ring, ring[0]]), this.markMat('line', m.hot ? COLORS.hover : COLORS.selected));
      line.renderOrder = 19;
      line.frustumCulled = false;
      g.add(line);
    }
  }

  // ------------------------------------------------------------------ drawing

  private frame() {
    this.updateGizmo();
    const mode = this.viewer.viewMode;
    const switched = mode !== this.lastMode;
    this.lastMode = mode;
    if (mode === 'play') {
      if (switched) {
        this.labels = [];
        this.clear3d();
      }
      if (this.labelLayer.childElementCount) this.labelLayer.replaceChildren();
      return;
    }
    if (mode !== 'wall' && this.wallView) this.leaveWall();
    if (mode === 'orbit' || mode === 'wall') {
      const wpp = mode === 'wall' ? this.viewer.worldPerPixel() : 0;
      if (this.dirty || switched || Math.abs(wpp - this.lastWpp) > 1e-9) {
        this.lastWpp = wpp;
        this.dirty = false;
        if (mode === 'wall') this.updateWallData();
        this.redraw3d();
      }
      this.scaleHandles();
      this.placeLabels();
      return;
    }
    const wpp = this.viewer.worldPerPixel();
    if (this.dirty || switched || Math.abs(wpp - this.lastWpp) > 1e-9) {
      this.lastWpp = wpp;
      this.dirty = false;
      this.redraw(wpp);
    }
    this.placeLabels();
  }

  /** Show the gizmo on the selected model (with the select tool, outside play). */
  private updateGizmo() {
    const o = store.selectedObject;
    const f = store.selectedFeature;
    const fr = f && !('roomId' in f.host) ? featureFrame(store.project, f) : null;
    const show = (!!o || !!fr) && this.tool === 'select' && this.viewer.viewMode !== 'play' && this.viewer.viewMode !== 'wall' && (!this.op || this.opSource === 'gizmo') && this.drag?.kind !== 'object';
    if (o && show) this.gizmo.attach(new THREE.Vector3(o.position.x, o.position.y, o.position.z), quatOf(o.rotation));
    else if (fr && show) this.gizmo.attach(fr.origin, fr.quat);
    else if (this.gizmo.isAttached) this.gizmo.detach();
    this.gizmo.update();
  }

  private handleMats = new Map<number, THREE.MeshBasicNodeMaterial>();
  private handleMat(color: number) {
    let m = this.handleMats.get(color);
    if (!m) {
      m = new THREE.MeshBasicNodeMaterial({ color, depthTest: false, depthWrite: false, transparent: true, toneMapped: false });
      this.handleMats.set(color, m);
    }
    return m;
  }

  private clear3d() {
    const g = this.viewer.overlay3d;
    for (const c of [...g.children]) {
      g.remove(c);
      if (c instanceof THREE.Line || (c instanceof THREE.Mesh && !this.h3Meshes.some((x) => x.mesh === c))) c.geometry.dispose();
    }
    this.h3 = [];
    this.h3Meshes = [];
  }

  /** 3D view: handles, frame lines and dimension labels for the selected room or opening. */
  private redraw3d() {
    this.clear3d();
    this.labels = [];
    const wall = this.viewer.viewMode === 'wall' ? this.wallView : null;
    if (wall) this.drawWallOverlay(wall);
    const g = this.viewer.overlay3d;
    const pd = this.drag;
    if (!wall && pd?.kind === 'photoRect' && pd.roomId && pd.wall !== undefined) {
      // The rectangle being drawn on a wall in 3D.
      const room = store.room(pd.roomId);
      if (room) {
        const P = (u: number, y: number) => wallPoint(room, pd.wall!, u, y, 0.01);
        const { start: a, cur: b } = pd;
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([P(a.u, a.y), P(b.u, a.y), P(b.u, b.y), P(a.u, b.y), P(a.u, a.y)]), this.lineMat(COLORS.guide));
        line.renderOrder = 20;
        line.frustumCulled = false;
        g.add(line);
        const lp = P((a.u + b.u) / 2, Math.max(a.y, b.y) + 0.1);
        this.labels.push({ x: lp.x, y: lp.y, z: lp.z, text: `${fmtLen(Math.abs(b.u - a.u))} × ${fmtLen(Math.abs(b.y - a.y))}`, strong: true });
      }
    }
    if (!wall) this.drawSurfaceMarks();
    if (this.tool !== 'select') return;
    let { handles, lines, labels } = buildHandles(store.project, store.selection, this.viewer.sectionCut, (r, i) => this.viewer.wallTop(r, i));
    if (wall) {
      // Only a door or window on this wall gets handles here (a room's corner and wall handles face the camera).
      const sel = store.selection;
      const o = sel?.openingId && sel.roomId === wall.roomId ? store.room(wall.roomId)?.openings.find((x) => x.id === sel.openingId) : undefined;
      const f = store.selectedFeature;
      const fOnWall = !!f && 'roomId' in f.host && f.host.roomId === wall.roomId && f.host.wall === wall.wall;
      if ((!o || o.wall !== wall.wall) && !fOnWall) ({ handles, lines, labels } = { handles: [], lines: [], labels: [] });
    }
    this.h3 = handles;
    if (!handles.some((h) => sameHandle(h, this.hoverHandle))) this.hoverHandle = null;
    for (const l of lines) {
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(l.pts), this.lineMat(l.color));
      line.renderOrder = 20;
      line.frustumCulled = false;
      g.add(line);
    }
    for (const h of handles) {
      const room = store.room(h.roomId);
      const geo = h.kind === 'height' ? this.handleGeos.cone : h.kind === 'corner' || ((h.kind === 'opening' || h.kind === 'feature') && h.side === 'body') ? this.handleGeos.sphere : this.handleGeos.box;
      const hot = sameHandle(h, this.hoverHandle);
      const mesh = new THREE.Mesh(geo, this.handleMat(hot ? HANDLE_COLORS.hover : handleColor(h, room)));
      mesh.position.copy(h.pos);
      mesh.renderOrder = 21;
      mesh.frustumCulled = false;
      g.add(mesh);
      this.h3Meshes.push({ mesh, handle: h });
    }
    for (const l of labels) this.labels.push({ x: l.pos.x, y: l.pos.y, z: l.pos.z, text: l.text, strong: l.strong });
  }

  private segMat(color: number, opacity: number) {
    const key = `${color}/${opacity}`;
    let m = this.segMats.get(key);
    if (!m) {
      m = new THREE.LineBasicNodeMaterial({ color, opacity, transparent: true, depthTest: false, depthWrite: false });
      this.segMats.set(key, m);
    }
    return m;
  }

  /**
   * Wall view overlay: a 10 cm grid with rulers, the wall's outline, its
   * doors and windows, the scan's suggestions, photo rectangles, and previews.
   */
  private drawWallOverlay(w: { roomId: string; wall: number }) {
    const room = store.room(w.roomId);
    if (!room || w.wall >= room.outline.length) return;
    const g = this.viewer.overlay3d;
    const e = edge(room.outline, w.wall);
    const len = e.length, h = room.height;
    const wpp = this.viewer.worldPerPixel();
    const P = (u: number, y: number) => wallPoint(room, w.wall, u, y, 0.004);
    const segs = (pairs: [number, number, number, number][], color: number, opacity: number, order = 15) => {
      if (!pairs.length) return;
      const pts: THREE.Vector3[] = [];
      for (const [u0, y0, u1, y1] of pairs) pts.push(P(u0, y0), P(u1, y1));
      const ls = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), this.segMat(color, opacity));
      ls.renderOrder = order;
      ls.frustumCulled = false;
      g.add(ls);
    };
    const box = (u0: number, y0: number, u1: number, y1: number): [number, number, number, number][] => [
      [u0, y0, u1, y0],
      [u1, y0, u1, y1],
      [u1, y1, u0, y1],
      [u0, y1, u0, y0],
    ];
    const fill = (u0: number, y0: number, u1: number, y1: number, color: number, opacity: number) => {
      const geo = new THREE.BufferGeometry().setFromPoints([P(u0, y0), P(u1, y0), P(u1, y1), P(u0, y0), P(u1, y1), P(u0, y1)]);
      const m = new THREE.Mesh(geo, this.fillMat(color, opacity));
      m.renderOrder = 14;
      m.frustumCulled = false;
      g.add(m);
    };

    // Grid: 10 cm (when it isn't too dense), metres stronger.
    const minor: [number, number, number, number][] = [];
    const major: [number, number, number, number][] = [];
    const fine = 0.1 / wpp >= 7;
    for (let k = 0; k * 0.1 <= len + 1e-6; k++) {
      const u = k * 0.1;
      if (k % 10 === 0) major.push([u, 0, u, h]);
      else if (fine) minor.push([u, 0, u, h]);
    }
    for (let k = 0; k * 0.1 <= h + 1e-6; k++) {
      const y = k * 0.1;
      if (k % 10 === 0) major.push([0, y, len, y]);
      else if (fine) minor.push([0, y, len, y]);
    }
    segs(minor, 0xffffff, 0.08);
    segs(major, 0xffffff, 0.22);
    segs(box(0, 0, len, h), COLORS.selected, 0.9, 16);

    // Rulers along the bottom and the left side, every 10 / 20 / 50 cm or 1 m to suit the zoom.
    const step = [0.1, 0.2, 0.5, 1].find((s) => s / wpp >= 46) ?? 1;
    const ticks: [number, number, number, number][] = [];
    const tick = 6 * wpp;
    const fmt = (m: number) => (step < 0.5 ? `${Math.round(m * 100)}` : `${+m.toFixed(1)} m`);
    for (let k = 0; k * 0.1 <= len + 1e-6; k++) ticks.push([k * 0.1, 0, k * 0.1, -(k % 10 === 0 ? 2 : k % 5 === 0 ? 1.5 : 1) * tick]);
    for (let k = 0; k * 0.1 <= h + 1e-6; k++) ticks.push([0, k * 0.1, -(k % 10 === 0 ? 2 : k % 5 === 0 ? 1.5 : 1) * tick, k * 0.1]);
    segs(ticks, 0xcfe1ff, 0.7, 16);
    for (let k = 0; k * step <= len + 1e-6; k++) {
      const p = P(k * step, -24 * wpp);
      this.labels.push({ x: p.x, y: p.y, z: p.z, text: k === 0 && step < 0.5 ? '0 cm' : fmt(k * step), ruler: true });
    }
    for (let k = 1; k * step <= h + 1e-6; k++) {
      const p = P(-30 * wpp, k * step);
      this.labels.push({ x: p.x, y: p.y, z: p.z, text: fmt(k * step), ruler: true });
    }

    // Doors and windows on this wall.
    const sel = store.selection;
    for (const raw of room.openings) {
      if (raw.wall !== w.wall) continue;
      const o = clampOpening(room, raw);
      const color = o.kind === 'door' ? COLORS.door : COLORS.window;
      if (raw.id !== sel?.openingId) segs(box(o.offset - o.width / 2, o.sill, o.offset + o.width / 2, o.sill + o.height), color, 0.95, 17);
      fill(o.offset - o.width / 2, o.sill, o.offset + o.width / 2, o.sill + o.height, color, raw.id === sel?.openingId ? 0.12 : 0.18);
    }
    // Suggestions from the scan: faint, click to add.
    if (this.showSuggestions && this.tool === 'select') {
      for (const s of this.suggestions) {
        const u0 = s.offset - s.width / 2, u1 = s.offset + s.width / 2;
        const dash: [number, number, number, number][] = [];
        const d = 8 * wpp;
        for (const [a0, b0, a1, b1] of box(u0, s.sill, u1, s.sill + s.height)) {
          const L = Math.hypot(a1 - a0, b1 - b0);
          for (let t = 0; t < L; t += 2 * d) {
            const t1 = Math.min(L, t + d);
            dash.push([a0 + ((a1 - a0) * t) / L, b0 + ((b1 - b0) * t) / L, a0 + ((a1 - a0) * t1) / L, b0 + ((b1 - b0) * t1) / L]);
          }
        }
        segs(dash, s.kind === 'door' ? COLORS.door : COLORS.window, 0.8, 17);
        fill(u0, s.sill, u1, s.sill + s.height, s.kind === 'door' ? COLORS.door : COLORS.window, 0.07);
        const p = P(s.offset, s.sill + s.height / 2);
        this.labels.push({ x: p.x, y: p.y, z: p.z, text: `+ ${s.kind} ${fmtLen(s.width)} × ${fmtLen(s.height)}` });
      }
    }
    // Photo rectangles on this wall (the selected one highlighted).
    for (const ph of store.project.wallImages) {
      if (ph.roomId !== room.id || ph.wall !== w.wall || !ph.rect) continue;
      const r = ph.rect;
      segs(box(r.u, r.v, r.u + r.w, r.v + r.h), COLORS.guide, ph.id === this.photoSel ? 1 : 0.45, 18);
    }
    // Previews: the photo rectangle being drawn, the door / window to add, the snapped scan edge.
    if (this.drag?.kind === 'photoRect') {
      const { start: a, cur: b } = this.drag;
      segs(box(a.u, a.y, b.u, b.y), COLORS.guide, 1, 19);
      const lp = P((a.u + b.u) / 2, Math.max(a.y, b.y) + 12 * wpp);
      this.labels.push({ x: lp.x, y: lp.y, z: lp.z, text: `${fmtLen(Math.abs(b.u - a.u))} × ${fmtLen(Math.abs(b.y - a.y))}`, strong: true });
    }
    if (this.wallCursor && (this.tool === 'door' || this.tool === 'window')) {
      const o = this.wallOpeningAt(room, w.wall, this.wallCursor.u, this.wallCursor.y, this.tool);
      if (o) segs(box(o.offset - o.width / 2, o.sill, o.offset + o.width / 2, o.sill + o.height), COLORS.draft, 1, 19);
    }
    if (this.snapLine) {
      const r = 4000 * wpp;
      if (this.snapLine.u !== undefined) segs([[this.snapLine.u, -r, this.snapLine.u, r]], COLORS.guide, 0.9, 19);
      if (this.snapLine.y !== undefined) segs([[-r, this.snapLine.y, r, this.snapLine.y]], COLORS.guide, 0.9, 19);
    }
  }

  /** Keep 3D handles the same size on screen. */
  private scaleHandles() {
    for (const { mesh, handle } of this.h3Meshes) mesh.scale.setScalar(handlePx(handle) * this.viewer.pixelSizeAt(handle.pos));
  }

  private lineMat(color: number) {
    let m = this.lineMats.get(color);
    if (!m) {
      m = new THREE.LineBasicNodeMaterial({ color, depthTest: false, depthWrite: false, transparent: true });
      this.lineMats.set(color, m);
    }
    return m;
  }

  private fillMat(color: number, opacity: number) {
    const key = `${color}/${opacity}`;
    let m = this.fillMats.get(key);
    if (!m) {
      m = new THREE.MeshBasicNodeMaterial({ color, opacity, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
      this.fillMats.set(key, m);
    }
    return m;
  }

  private redraw(wpp: number) {
    const g = this.viewer.overlay;
    for (const c of [...g.children]) {
      g.remove(c);
      (c as THREE.Mesh).geometry?.dispose();
    }
    this.labels = [];
    const Y = 3.5;
    const add3 = (o: THREE.Object3D) => {
      o.renderOrder = 10;
      g.add(o);
    };
    const line = (pts: Vec2[], color: number, loop = false) => {
      // WebGPU has no LineLoop: close the loop with a repeated first point.
      const all = loop && pts.length ? [...pts, pts[0]] : pts;
      const geo = new THREE.BufferGeometry().setFromPoints(all.map((p) => new THREE.Vector3(p.x, Y, p.z)));
      add3(new THREE.Line(geo, this.lineMat(color)));
    };
    const quad = (pts: Vec2[], color: number, opacity: number) => {
      const geo = new THREE.BufferGeometry();
      const [a, b, c, d] = pts;
      geo.setAttribute('position', new THREE.Float32BufferAttribute([a, b, c, a, c, d].flatMap((p) => [p.x, Y, p.z]), 3));
      add3(new THREE.Mesh(geo, this.fillMat(color, opacity)));
    };
    const square = (p: Vec2, px: number, color: number) => {
      const h = (px / 2) * wpp;
      quad([{ x: p.x - h, z: p.z - h }, { x: p.x + h, z: p.z - h }, { x: p.x + h, z: p.z + h }, { x: p.x - h, z: p.z + h }], color, 1);
    };

    const sel = store.selection;
    for (const room of store.project.rooms) {
      const isSel = room.id === sel?.roomId;
      line(room.outline, isSel ? COLORS.selected : COLORS.outline, true);
      for (const raw of room.openings) {
        if (raw.wall >= room.outline.length) continue;
        this.drawOpening(room, clampOpening(room, raw), raw.id === sel?.openingId, line, quad);
      }
      if (isSel) {
        for (let i = 0; i < room.outline.length; i++) {
          const e = edge(room.outline, i);
          const mid = add(e.a, scale(e.dir, e.length / 2));
          const lp = add(mid, scale(e.normal, -18 * wpp));
          this.labels.push({ x: lp.x, z: lp.z, text: fmtLen(e.length) });
        }
        if (!sel?.openingId) for (const v of room.outline) square(v, HANDLE_PX, COLORS.handle);
      }
    }

    // The selected wall and the surface under the pointer.
    for (const m of this.surfaceMarks()) {
      const { room } = m;
      if (typeof m.surface === 'number') {
        const e = edge(room.outline, m.surface);
        const w = (m.hot ? 7 : 5) * wpp;
        quad([e.a, e.b, add(e.b, scale(e.normal, -w)), add(e.a, scale(e.normal, -w))], m.hot ? COLORS.hover : COLORS.selected, m.hot ? 0.8 : 0.6);
      } else if (m.surface === 'floor') {
        const idx = THREE.ShapeUtils.triangulateShape(room.outline.map((v) => new THREE.Vector2(v.x, v.z)), []);
        for (const [a, b, c] of idx) quad([room.outline[a], room.outline[b], room.outline[c], room.outline[c]], COLORS.hover, 0.15);
      }
    }

    // Portals: a marker across each linked doorway, green once the doors meet.
    const p = store.project;
    for (const portal of p.portals) {
      const fa = doorFrame(p, portal.a), fb = doorFrame(p, portal.b);
      const m = portalMisfit(p, portal);
      if (!fa || !fb || !m) continue;
      const color = isAligned(m) ? COLORS.linked : COLORS.unlinked;
      line([fa.centre, fb.centre], color);
      square(fa.centre, 7, color);
      square(fb.centre, 7, color);
      const mid = scale(add(fa.centre, fb.centre), 0.5);
      this.labels.push({ x: mid.x, z: mid.z, text: isAligned(m) ? '⇄' : `⇄ ${fmtLen(m.metres)} off` });
    }

    // Drawing preview
    if (this.tool === 'room') {
      const pts = [...this.draft];
      if (this.cursor) pts.push(this.cursor);
      if (pts.length >= 2) line(pts, COLORS.draft);
      for (const p of this.draft) square(p, 7, COLORS.draft);
      if (this.draft.length >= 3) square(this.draft[0], 11, COLORS.draft);
      if (this.cursor) {
        square(this.cursor, 5, COLORS.draft);
        const last = this.draft[this.draft.length - 1];
        if (last) {
          const mid = scale(add(last, this.cursor), 0.5);
          this.labels.push({ x: mid.x, z: mid.z - 14 * wpp, text: fmtLen(dist(last, this.cursor)), strong: true });
        }
      }
    }

    // Snap guides: long lines through the snapped coordinate
    const reach = 2000 * wpp;
    const c = this.cursor ?? { x: 0, z: 0 };
    for (const gd of this.guides) {
      if (gd.axis === 'x') line([{ x: gd.value, z: c.z - reach }, { x: gd.value, z: c.z + reach }], COLORS.guide);
      else line([{ x: c.x - reach, z: gd.value }, { x: c.x + reach, z: gd.value }], COLORS.guide);
    }

    // Opening placement preview
    if ((this.tool === 'door' || this.tool === 'window') && this.hoverWall) {
      const room = store.room(this.hoverWall.roomId);
      if (room) {
        const d = DEFAULTS[this.tool];
        const o = clampOpening(room, { id: 'preview', kind: this.tool, wall: this.hoverWall.wall, offset: this.hoverWall.offset, width: d.width, height: d.height, sill: d.sill });
        this.drawOpening(room, o, true, line, quad);
      }
    }
  }

  private drawOpening(
    room: Room,
    o: Opening,
    selected: boolean,
    line: (pts: Vec2[], color: number, loop?: boolean) => void,
    quad: (pts: Vec2[], color: number, opacity: number) => void,
  ) {
    const e = edge(room.outline, o.wall);
    const at = (u: number, n: number): Vec2 => add(add(e.a, scale(e.dir, u)), scale(e.normal, n));
    const u0 = o.offset - o.width / 2;
    const u1 = o.offset + o.width / 2;
    const t = room.thickness;
    const color = o.kind === 'door' ? COLORS.door : COLORS.window;
    quad([at(u0, 0), at(u1, 0), at(u1, t), at(u0, t)], color, selected ? 0.95 : 0.6);
    if (selected) line([at(u0, -0.01), at(u1, -0.01), at(u1, t + 0.01), at(u0, t + 0.01)], 0xffffff, true);
    if (o.kind === 'door') {
      // Leaf and swing arc into the room (hinge at u0).
      const steps = 16;
      const arc: Vec2[] = [];
      for (let i = 0; i <= steps; i++) {
        const a = (i / steps) * (Math.PI / 2);
        arc.push(at(u0 + Math.cos(a) * o.width, -Math.sin(a) * o.width));
      }
      line(arc, color);
      line([at(u0, 0), at(u0, -o.width)], color);
    } else {
      line([at(u0, t / 2), at(u1, t / 2)], 0xffffff);
    }
  }

  private placeLabels() {
    const layer = this.labelLayer;
    while (layer.childElementCount < this.labels.length) layer.appendChild(document.createElement('span'));
    while (layer.childElementCount > this.labels.length) layer.lastElementChild!.remove();
    this.labels.forEach((l, i) => {
      const el = layer.children[i] as HTMLSpanElement;
      const s = this.viewer.toScreen(l.x, l.y ?? 0, l.z);
      if (el.textContent !== l.text) el.textContent = l.text;
      el.className = l.strong ? 'strong' : l.ruler ? 'ruler' : '';
      el.style.display = s.behind ? 'none' : '';
      el.style.transform = `translate(${s.x.toFixed(1)}px, ${s.y.toFixed(1)}px) translate(-50%, -50%)`;
    });
  }
}

/** Round to a step, without float noise such as 0.9500000000000001. */
const round = (v: number, step: number) => +(Math.round(v / step) * step).toFixed(6);

const UP = new THREE.Vector3(0, 1, 0);

/** Wall i's inner face, for the viewer's wall camera. */
function wallFrameOf(room: Room, i: number): WallFrame {
  const e = edge(room.outline, i);
  return { a: e.a, dir: e.dir, normal: e.normal, length: e.length, height: room.height };
}

function opKindOf(part: GizmoPart): OpKind {
  if (part.op === 'trackball') return 'trackball';
  if (part.op.startsWith('translate')) return 'translate';
  if (part.op.startsWith('rotate')) return 'rotate';
  return 'scale';
}

function sameHandle(a: Handle3 | null, b: Handle3 | null): boolean {
  if (!a || !b || a.kind !== b.kind || a.roomId !== b.roomId) return false;
  if (a.kind === 'opening' && b.kind === 'opening') return a.side === b.side && a.openingId === b.openingId;
  if (a.kind === 'feature' && b.kind === 'feature') return a.side === b.side && a.featureId === b.featureId;
  if ((a.kind === 'corner' || a.kind === 'wall') && (b.kind === 'corner' || b.kind === 'wall')) return a.index === b.index;
  return true;
}
