import { emptyProject, type Feature, type Opening, type PlacedObject, type Portal, type Project, type Room, type RoomMaterials, type ScanRef, type Sky, type SurfaceMaterial, type TileMaterial, type WallImage, type WallInfo } from './types';

/** What is selected: a room, one of its walls, an opening in a room, a placed object, or a feature. */
export type Selection =
  | { roomId: string; openingId?: string; wall?: number; objectId?: undefined; featureId?: undefined }
  | { objectId: string; roomId?: undefined; openingId?: undefined; wall?: undefined; featureId?: undefined }
  | { featureId: string; roomId?: undefined; openingId?: undefined; wall?: undefined; objectId?: undefined };

/** A surface of a room: a wall (its index), the floor or the ceiling. */
export interface SurfaceRef {
  roomId: string;
  surface: number | 'floor' | 'ceiling';
}

export const sameSurface = (a: SurfaceRef | null | undefined, b: SurfaceRef | null | undefined) =>
  a === b || (!!a && !!b && a.roomId === b.roomId && a.surface === b.surface);

const HISTORY_LIMIT = 200;

/**
 * Project state with undo/redo.
 *
 * The project is immutable: every change produces a new object, so history is
 * just a stack of previous projects (cheap, and structural sharing keeps it
 * small). Continuous edits such as dragging a vertex run inside a *gesture*:
 * `begin()` ... any number of `set()` calls ... `end()` records one undo step.
 */
class Store {
  project = $state.raw<Project>(emptyProject());
  selection = $state.raw<Selection | null>(null);
  /** The surface under the pointer (3D view, outliner), for highlighting; not part of the project. */
  hover = $state.raw<SurfaceRef | null>(null);
  canUndo = $state(false);
  canRedo = $state(false);

  private past: Project[] = [];
  private future: Project[] = [];
  private gestureBase: Project | null = null;
  private listeners = new Set<(p: Project) => void>();

  /** Called after every committed change (used for autosave). */
  onCommit(fn: (p: Project) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  set(next: Project) {
    if (next === this.project) return;
    if (this.gestureBase) {
      this.project = next;
      return;
    }
    this.push(this.project);
    this.project = next;
    this.committed();
  }

  begin() {
    this.gestureBase ??= this.project;
  }

  end() {
    const base = this.gestureBase;
    this.gestureBase = null;
    if (base && base !== this.project) {
      this.push(base);
      this.committed();
    }
  }

  cancel() {
    if (this.gestureBase) this.project = this.gestureBase;
    this.gestureBase = null;
  }

  get inGesture() {
    return this.gestureBase !== null;
  }

  undo() {
    if (this.gestureBase) this.cancel();
    const prev = this.past.pop();
    if (!prev) return;
    this.future.push(this.project);
    this.project = prev;
    this.afterHistoryMove();
  }

  redo() {
    const next = this.future.pop();
    if (!next) return;
    this.past.push(this.project);
    this.project = next;
    this.afterHistoryMove();
  }

  /** Replace everything (new / opened project). Clears history. */
  load(p: Project) {
    this.past = [];
    this.future = [];
    this.gestureBase = null;
    this.project = p;
    this.selection = null;
    this.flags();
    this.listeners.forEach((fn) => fn(p));
  }

  /**
   * Add a scan, or replace one's file/analysis. Not an undoable edit: it is
   * applied to every history entry, so undo never drops a loaded scan. Moving
   * a scan (with its rooms) is an ordinary undoable `set`.
   */
  putScan(scan: ScanRef, opts: { keepPlacement?: boolean } = {}) {
    this.patchAll((p) => {
      const old = p.scans.find((s) => s.id === scan.id);
      const next = old && opts.keepPlacement ? { ...scan, alignment: old.alignment } : scan;
      return { ...p, scans: old ? p.scans.map((s) => (s.id === scan.id ? next : s)) : [...p.scans, next] };
    });
  }

  /** Remove a scan from the project and its whole history. Rooms traced on it stay. */
  removeScan(id: string) {
    this.patchAll((p) => ({
      ...p,
      scans: p.scans.filter((s) => s.id !== id),
      rooms: p.rooms.map((r) => (r.scanId === id ? { ...r, scanId: undefined } : r)),
    }));
  }

  private patchAll(patch: (p: Project) => Project) {
    this.past = this.past.map(patch);
    this.future = this.future.map(patch);
    if (this.gestureBase) this.gestureBase = patch(this.gestureBase);
    this.project = patch(this.project);
    this.listeners.forEach((fn) => fn(this.project));
  }

  /** The project as it is, and every version undo and redo can go back to. */
  get allVersions(): Project[] {
    return [this.project, ...this.past, ...this.future, ...(this.gestureBase ? [this.gestureBase] : [])];
  }

  scan(id: string | undefined): ScanRef | undefined {
    return id ? this.project.scans.find((s) => s.id === id) : undefined;
  }

  addPortal(portal: Portal) {
    this.set({ ...this.project, portals: [...this.project.portals, portal] });
  }

  removePortal(id: string) {
    this.set({ ...this.project, portals: this.project.portals.filter((p) => p.id !== id) });
  }

  setName(name: string) {
    this.set({ ...this.project, name });
  }

  select(sel: Selection | null) {
    this.selection = sel;
  }

  // ---- convenience ------------------------------------------------------

  room(id: string | undefined): Room | undefined {
    return id ? this.project.rooms.find((r) => r.id === id) : undefined;
  }

  get selectedRoom(): Room | undefined {
    return this.room(this.selection?.roomId);
  }

  get selectedObject(): PlacedObject | undefined {
    const id = this.selection?.objectId;
    return id ? this.project.objects.find((o) => o.id === id) : undefined;
  }

  object(id: string | undefined): PlacedObject | undefined {
    return id ? this.project.objects.find((o) => o.id === id) : undefined;
  }

  addObject(o: PlacedObject) {
    this.set({ ...this.project, objects: [...this.project.objects, o] });
  }

  updateObject(id: string, fn: (o: PlacedObject) => PlacedObject) {
    this.set({ ...this.project, objects: this.project.objects.map((o) => (o.id === id ? fn(o) : o)) });
  }

  get selectedOpening(): Opening | undefined {
    const r = this.selectedRoom;
    const id = this.selection?.openingId;
    return r && id ? r.openings.find((o) => o.id === id) : undefined;
  }

  updateRoom(id: string, fn: (r: Room) => Room) {
    // A door turned into a window (or removed) can't stay part of a portal.
    this.set(withLivePortals({ ...this.project, rooms: this.project.rooms.map((r) => (r.id === id ? fn(r) : r)) }));
  }

  updateOpening(roomId: string, openingId: string, fn: (o: Opening) => Opening) {
    this.updateRoom(roomId, (r) => ({ ...r, openings: r.openings.map((o) => (o.id === openingId ? fn(o) : o)) }));
  }

  addRoom(room: Room) {
    this.set({ ...this.project, rooms: [...this.project.rooms, room] });
  }

  deleteSelection() {
    const sel = this.selection;
    if (!sel || sel.wall !== undefined) return; // a wall can't go on its own
    if (sel.objectId) {
      this.set({ ...this.project, objects: this.project.objects.filter((o) => o.id !== sel.objectId) });
      this.selection = null;
    } else if (sel.featureId) {
      this.removeFeature(sel.featureId);
    } else if (sel.openingId) {
      const rooms = this.project.rooms.map((r) =>
        r.id === sel.roomId ? { ...r, openings: r.openings.filter((o) => o.id !== sel.openingId) } : r,
      );
      this.set(withLivePortals({ ...this.project, rooms }));
      this.selection = { roomId: sel.roomId };
    } else {
      const p = this.project;
      const features = p.features.filter((f) => !('roomId' in f.host) || f.host.roomId !== sel.roomId);
      this.set(withLivePortals({ ...p, rooms: p.rooms.filter((r) => r.id !== sel.roomId), wallImages: p.wallImages.filter((w) => w.roomId !== sel.roomId), features }));
      this.selection = null;
    }
  }

  // ---- photos on walls ----------------------------------------------------

  wallImage(id: string | undefined): WallImage | undefined {
    return id ? this.project.wallImages.find((w) => w.id === id) : undefined;
  }

  addWallImage(w: WallImage) {
    this.set({ ...this.project, wallImages: [...this.project.wallImages, w] });
  }

  updateWallImage(id: string, fn: (w: WallImage) => WallImage) {
    this.set({ ...this.project, wallImages: this.project.wallImages.map((w) => (w.id === id ? fn(w) : w)) });
  }

  removeWallImage(id: string) {
    this.set({ ...this.project, wallImages: this.project.wallImages.filter((w) => w.id !== id) });
  }

  // ---- feature planes -----------------------------------------------------

  feature(id: string | undefined): Feature | undefined {
    return id ? this.project.features.find((f) => f.id === id) : undefined;
  }

  get selectedFeature(): Feature | undefined {
    return this.feature(this.selection?.featureId);
  }

  addFeature(f: Feature) {
    this.set({ ...this.project, features: [...this.project.features, f] });
  }

  updateFeature(id: string, fn: (f: Feature) => Feature) {
    this.set({ ...this.project, features: this.project.features.map((f) => (f.id === id ? fn(f) : f)) });
  }

  removeFeature(id: string) {
    this.set({ ...this.project, features: this.project.features.filter((f) => f.id !== id) });
    if (this.selection?.featureId === id) this.selection = null;
  }

  // ---- tiling materials ---------------------------------------------------

  material(id: string | undefined): TileMaterial | undefined {
    return id ? this.project.materials.find((m) => m.id === id) : undefined;
  }

  addMaterial(m: TileMaterial) {
    this.set({ ...this.project, materials: [...this.project.materials, m] });
  }

  updateMaterial(id: string, fn: (m: TileMaterial) => TileMaterial) {
    this.set({ ...this.project, materials: this.project.materials.map((m) => (m.id === id ? fn(m) : m)) });
  }

  /** Change the sky (undefined fields are left out); `null` removes it. Sky surfaces keep their mark. */
  setSky(patch: Partial<Sky> | null) {
    const { sky: _, ...rest } = this.project;
    if (patch === null) return this.set(rest);
    const next: Sky = { rotation: 0, exposure: 1, ...this.project.sky, ...patch };
    for (const k of Object.keys(next) as (keyof Sky)[]) if (next[k] === undefined) delete next[k];
    this.set({ ...rest, sky: next });
  }

  /** Remove a material and take it off every surface that has it. */
  removeMaterial(id: string) {
    const keep = (s: SurfaceMaterial | undefined) => (s?.materialId === id ? undefined : s);
    const rooms = this.project.rooms.map((r) => {
      if (!r.materials) return r;
      const m = r.materials;
      const wall = m.wall ? Object.fromEntries(Object.entries(m.wall).filter(([, s]) => s?.materialId !== id)) : undefined;
      return { ...r, materials: { floor: keep(m.floor), ceiling: keep(m.ceiling), walls: keep(m.walls), wall } };
    });
    this.set({ ...this.project, rooms, materials: this.project.materials.filter((m) => m.id !== id) });
  }

  /**
   * Put a material on a room surface (or take it off with undefined). For one
   * wall, null means "no material here" even when the room's walls have one.
   */
  setSurfaceMaterial(roomId: string, surface: 'floor' | 'ceiling' | 'walls' | number, s: SurfaceMaterial | null | undefined) {
    this.updateRoom(roomId, (r) => {
      const m: RoomMaterials = { ...r.materials };
      if (typeof surface === 'number') {
        const wall = { ...m.wall };
        if (s === undefined) delete wall[surface];
        else wall[surface] = s;
        m.wall = wall;
      } else {
        m[surface] = s ?? undefined;
      }
      return { ...r, materials: m };
    });
  }

  /** Change one wall's own name or colour (an undefined field goes back to the room's). */
  setWallInfo(roomId: string, wall: number, patch: Partial<WallInfo>) {
    this.updateRoom(roomId, (r) => {
      const info: WallInfo = { ...r.wallInfo?.[wall], ...patch };
      for (const k of Object.keys(info) as (keyof WallInfo)[]) if (info[k] === undefined || info[k] === '') delete info[k];
      const all = { ...r.wallInfo };
      if (Object.keys(info).length) all[wall] = info;
      else delete all[wall];
      const { wallInfo: _, ...rest } = r;
      return Object.keys(all).length ? { ...rest, wallInfo: all } : rest;
    });
  }

  // ---- internals --------------------------------------------------------

  private push(p: Project) {
    this.past.push(p);
    if (this.past.length > HISTORY_LIMIT) this.past.shift();
    this.future = [];
  }

  private committed() {
    this.flags();
    this.listeners.forEach((fn) => fn(this.project));
  }

  private afterHistoryMove() {
    // Drop a selection that no longer exists.
    const sel = this.selection;
    if (sel?.objectId) {
      if (!this.object(sel.objectId)) this.selection = null;
    } else if (sel?.featureId) {
      if (!this.feature(sel.featureId)) this.selection = null;
    } else if (sel) {
      const r = this.room(sel.roomId);
      if (!r) this.selection = null;
      else if (sel.openingId && !r.openings.some((o) => o.id === sel.openingId)) this.selection = { roomId: r.id };
    }
    this.committed();
  }

  private flags() {
    this.canUndo = this.past.length > 0;
    this.canRedo = this.future.length > 0;
  }
}

/** Drop portals whose doors no longer exist. */
function withLivePortals(p: Project): Project {
  const has = (e: { roomId: string; openingId: string }) =>
    p.rooms.some((r) => r.id === e.roomId && r.openings.some((o) => o.id === e.openingId && o.kind === 'door'));
  const portals = p.portals.filter((x) => has(x.a) && has(x.b));
  return portals.length === p.portals.length ? p : { ...p, portals };
}

export const store = new Store();
