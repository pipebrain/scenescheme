<script lang="ts">
  import { onMount } from 'svelte';
  import { Viewer, type ModelStyle, type PlanUnderlay, type ScanLook, type ViewMode, type WallBackground } from './engine/viewer';
  import { WallPhotoLayer } from './engine/wallPhotos';
  import { captureSurface, ScanSkinLayer } from './engine/scanSkin';
  import { centredPins, TileLayer } from './engine/tiles';
  import MaterialPanel from './lib/MaterialPanel.svelte';
  import MaterialsList from './lib/MaterialsList.svelte';
  import FeaturesList from './lib/FeaturesList.svelte';
  import FeaturePanel from './lib/FeaturePanel.svelte';
  import StorageLine from './lib/StorageLine.svelte';
  import { captureFeature, captureRelief, estimateDepth, featureFrame, FeatureLayer } from './engine/features';
  import { encodeHeight, RELIEF_RANGE } from './model/relief';
  import { FULL_PINS } from './model/homography';
  import { importImage, storeImage } from './model/images';
  import { newId as makeId } from './model/types';
  import PhotoPanel from './lib/PhotoPanel.svelte';
  import type { UpAxis } from './engine/ply';
  import { initScanCore } from './engine/scan';
  import { Editor, type Tool } from './editor/editor';
  import { autoRoomFromScan, detectRoomOpenings } from './editor/actions';
  import { store } from './model/store.svelte';
  import { emptyProject, type Feature, type Room, type WallRect } from './model/types';
  import { groupOf, moveGroup, turnAbout } from './model/cluster';
  import { clearLocal, downloadFile, loadProjectLocal, loadScanLocal, saveProjectLocal } from './model/persist';
  import { openBundle, saveBundle } from './model/bundle';
  import { sameScanFile, scanFingerprint, scans } from './scans.svelte';
  import Histogram from './lib/Histogram.svelte';
  import RoomPanel from './lib/RoomPanel.svelte';
  import SceneGraph from './lib/SceneGraph.svelte';
  import ExportPanel from './lib/ExportPanel.svelte';
  import LibraryPanel from './lib/LibraryPanel.svelte';
  import ObjectPanel from './lib/ObjectPanel.svelte';
  import { ObjectLayer } from './engine/objectLayer';
  import type { GizmoMode, Orientation } from './engine/gizmo';
  import { addUserAsset, initLoaders, loadAsset, loadCatalog, removeUserAsset, type AssetInfo, type LoadedAsset } from './assets/library';
  import PlayHud from './lib/PlayHud.svelte';
  import { Recorder } from './engine/recorder';
  import { isGltf, looksLikeRoomScan } from './engine/meshScan';
  import type { PlayResult, PlaySession, PlayState } from './play/session';

  let stage: HTMLElement;
  let canvasHost: HTMLDivElement;
  let viewer = $state.raw<Viewer | null>(null);
  let editor = $state.raw<Editor | null>(null);
  let objects = $state.raw<ObjectLayer | null>(null);
  let photos = $state.raw<WallPhotoLayer | null>(null);
  let skins = $state.raw<ScanSkinLayer | null>(null);
  let tiles = $state.raw<TileLayer | null>(null);
  let featureLayer = $state.raw<FeatureLayer | null>(null);
  /** A rectangle is being drawn on a wall for a new feature. */
  let drawingFeature = $state(false);
  /** The tiling material being edited (its drawer is open). */
  let materialOpen = $state<string | null>(null);
  /** The wall the wall view faces (null outside it). */
  let wallView = $state.raw<{ roomId: string; wall: number } | null>(null);
  let photosOpen = $state(true);
  let wallSlice = $state(30);
  let wallBg = $state<WallBackground>('scan');
  let suggestOn = $state(true);
  let catalog = $state.raw<AssetInfo[]>([]);
  let libraryOpen = $state(false);
  let placing = $state<string | null>(null);
  let gizmoMode = $state<GizmoMode>('translate');
  let orientation = $state<Orientation>('global');
  /** Snapping steps for moves, turns and scaling. */
  const SNAP_STEPS = [
    { move: 0.01, angle: 5, scale: 0.01, label: '1 cm · 5° · 1%' },
    { move: 0.05, angle: 15, scale: 0.05, label: '5 cm · 15° · 5%' },
    { move: 0.1, angle: 45, scale: 0.1, label: '10 cm · 45° · 10%' },
  ];
  let snapOn = $state(localStorage.getItem('scan2scene.snap') !== 'off');
  let snapStep = $state(Math.min(2, Math.max(0, Number(localStorage.getItem('scan2scene.snapStep') ?? 1) || 0)));
  /** The running move / rotate / scale's numbers (Blender's header readout). */
  let readout = $state<string | null>(null);
  /** Shift+A menu, at a point in the view (px). */
  let addMenu = $state<{ x: number; y: number } | null>(null);
  let stagePointer = { x: 120, y: 120 };
  let play = $state.raw<PlaySession | null>(null);
  let playState = $state.raw<PlayState | null>(null);
  let playLoading = $state(false);
  let beforePlay: { cutOn: boolean; libraryOpen: boolean } | null = null;

  let backend = $state('…');
  let status = $state('Starting renderer…');
  let hint = $state('');
  let error = $state('');
  /** The "scans not in this browser" notice was closed (until another project opens). */
  let missingNoticeClosed = $state(false);
  /** The last session has been restored (until then the project in the store isn't the stored one). */
  let sessionReady = $state(false);
  let busy = $state(false);
  let dragging = $state(false);

  let voxelCm = $state(2);
  let pointScale = $state(1.4);
  /** How scans show in 3D and play: points, the textured mesh (mesh scans), or hidden. */
  let scanLook = $state<ScanLook>('points');
  let shadowsOn = $state(localStorage.getItem('scan2scene.shadows') !== 'off');
  const recorder = new Recorder();
  const canRecord = Recorder.supported();
  let recording = $state(false);
  let recSeconds = $state(0);
  let cutOn = $state(true);
  let cutHeight = $state(2.3);
  let view = $state<ViewMode>('orbit');
  let tool = $state<Tool>('select');
  let modelStyle = $state<ModelStyle>('solid');
  let underlay = $state<PlanUnderlay>('density');

  const active = $derived(scans.list.find((s) => s.id === scans.activeId));
  const activeRef = $derived(store.project.scans.find((s) => s.id === scans.activeId));
  /** Scans in the project whose file isn't loaded in this browser. */
  const missing = $derived(store.project.scans.filter((s) => !scans.list.some((r) => r.id === s.id)));

  const fmt = (n: number) => n.toLocaleString();
  const m = (v: number) => `${v.toFixed(2)} m`;
  const tick = () => new Promise((r) => requestAnimationFrame(() => r(null)));

  onMount(() => {
    let saveTimer: ReturnType<typeof setTimeout> | undefined;
    const offCommit = store.onCommit((p) => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => saveProjectLocal(p), 300);
    });

    (async () => {
      try {
        const [v] = await Promise.all([Viewer.create(canvasHost), initScanCore()]);
        viewer = v;
        v.onViewChange = (next) => {
          view = next;
          photos?.setOnTop(next === 'wall');
          featureLayer?.setWallView(next === 'wall');
          if (next !== 'play') play?.stop(false);
        };
        initLoaders(v.renderer);
        catalog = await loadCatalog().catch((e) => {
          console.warn('Model library unavailable', e);
          return [];
        });
        const ol = new ObjectLayer(v);
        ol.onError = (msg) => (error = msg);
        objects = ol;
        const ed = new Editor(v, stage, ol);
        ed.onToolChange = (t) => {
          tool = t;
          placing = t === 'place' ? ed.placeAsset : null;
        };
        ed.onHint = (h) => (hint = h);
        ed.onGizmoModeChange = (m) => (gizmoMode = m);
        ed.onReadout = (t) => (readout = t);
        gizmoMode = ed.gizmoMode;
        ed.scanFor = (outline) => scans.scanAt(outline);
        ed.wallPoints = (room, wall) => scans.wallPoints(room, wall);
        ed.worldPoints = (room) => scans.worldFor(room);
        ed.onWallChange = (w) => (wallView = w);
        const ph = new WallPhotoLayer(v);
        ph.onMissing = (w) => (status = `${w.name} isn't in this browser's storage: open the .scan2scene file that has it.`);
        photos = ph;
        const sk = new ScanSkinLayer(v);
        sk.onResult = (bare) => {
          if (bare.length) status = `No scan texture for ${bare.map((r) => r.name).join(', ')}: it needs a mesh scan (.glb) covering the room, loaded in this browser.`;
        };
        skins = sk;
        tiles = new TileLayer(v);
        const fl = new FeatureLayer(v, ph);
        fl.onMissing = (f) => (status = `The picture of ${f.name} isn't in this browser's storage: open the .scan2scene file that has it.`);
        ed.features = fl;
        featureLayer = fl;
        if (import.meta.env.DEV) Object.assign(window, { __skins: sk, __viewer: v, __features: fl }); // for poking at them from the console
        editor = ed;
        scans.attach(v, ed);
        ed.setTool('select');
        backend = v.backend;
        status = '';
        await restoreSession();
        sessionReady = true;
      } catch (e) {
        error = `Could not start: ${(e as Error).message}`;
      }
    })();

    return () => {
      offCommit();
      editor?.dispose();
    };
  });

  /** Reopen the last project and its scans from this browser's storage. */
  async function restoreSession() {
    const p = loadProjectLocal();
    if (p) store.load(p);
    const loaded = await loadStoredScans();
    if (loaded) {
      viewer?.frameAll();
      status = missing.length ? `Restored your last session. Open ${missing.map((s) => s.fileName).join(', ')} to see the rest.` : 'Restored your last session.';
    } else if (p?.rooms.length) {
      viewer?.setView('plan');
      status = missing.length ? `Restored the model. Open ${missing.map((s) => s.fileName).join(', ')} to see the scans.` : 'Restored the model.';
    } else {
      status = 'Drop a .ply or .glb scan here, or load a sample room.';
    }
  }

  /** Load every project scan whose file this browser has kept. Returns how many. */
  async function loadStoredScans(): Promise<number> {
    let n = 0;
    busy = true;
    try {
      for (const ref of store.project.scans) {
        const file = await loadScanLocal(ref.id).catch(() => undefined);
        if (!file || file.name !== ref.fileName) continue;
        status = `Loading ${ref.fileName}…`;
        await scans.add(file.name, file.data, { id: ref.id, persist: false });
        n++;
      }
      if (store.project.scans.length) scans.activeId = store.project.scans.find((s) => scans.get(s.id))?.id ?? null;
      const a = store.project.scans[0]?.alignment;
      if (a) cutHeight = Math.max(0.3, +(a.ceilingHeight - 0.15).toFixed(2));
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = false;
    }
    return n;
  }

  // ------------------------------------------------------------------ import

  /**
   * Add a scan, or re-attach the file of a project scan that isn't loaded
   * yet: `reattachId` names it (any file name), otherwise a missing scan with
   * the same contents (fingerprint) or file name. A file that doesn't match
   * the scan's fingerprint is attached only if the user says so.
   */
  async function addScanFile(name: string, buf: ArrayBuffer, reattachId?: string) {
    if (!viewer) return;
    busy = true;
    error = '';
    status = `Parsing ${name}…`;
    await tick();
    try {
      const first = scans.list.length === 0 && store.project.rooms.length === 0;
      const fingerprint = await scanFingerprint(buf);
      // A missing scan this file is for: the one asked for, else one of the same contents or name.
      const reattach = reattachId
        ? store.scan(reattachId)
        : (missing.find((s) => s.fingerprint && sameScanFile(s, fingerprint)) ?? missing.find((s) => s.fileName === name));
      if (reattach && !sameScanFile(reattach, fingerprint)) {
        const mb = (n: number) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);
        const ok = confirm(
          `${name} (${mb(fingerprint.bytes)}) isn't the file this project's ${reattach.fileName} was made from (${mb(reattach.fingerprint!.bytes)}).\n\n` +
            'Attach it anyway? If it\'s a different scan, the rooms won\'t line up with it.',
        );
        if (!ok) {
          status = `Kept ${reattach.fileName} unattached.`;
          return;
        }
      }
      const was = reattach?.fileName;
      const rt = await scans.add(name, buf, { id: reattach?.id, reattach: !!reattach, fingerprint });
      const a = store.scan(rt.id)!.alignment;
      if (first) cutHeight = Math.max(0.3, +(a.ceilingHeight - 0.15).toFixed(2));
      viewer.frameAll();
      status = reattach
        ? was && was !== name
          ? `Re-attached ${name} (was ${was}).`
          : `Re-attached ${name}.`
        : isGltf(name, buf)
          ? `Loaded the mesh scan as ${fmt(rt.raw.positions.length / 3)} points${rt.raw.colors ? ', coloured from its textures' : ''}. Try Auto room.`
          : rt.raw.hadFaces
            ? 'Loaded a mesh export: using its vertices as points.'
            : scans.list.length > 1
            ? `Added ${name} beside the model. Use Auto room, then connect its door to a door in another room.`
            : 'Loaded. Press R to trace a room, or try Auto room.';
    } catch (e) {
      error = (e as Error).message;
      status = '';
    } finally {
      busy = false;
    }
  }

  /** Open dropped or picked files. `asScan`: a .glb/.gltf is a mesh scan, not a model. */
  async function onFiles(files: FileList | null | undefined, asScan = false) {
    for (const f of files ?? []) {
      const lower = f.name.toLowerCase();
      if (lower.endsWith('.json') || lower.endsWith('.scan2scene')) await openProject(f);
      else if (lower.endsWith('.glb') || lower.endsWith('.gltf')) {
        const buf = await f.arrayBuffer();
        // Dropped: a room-sized GLB is a scan (LiDAR apps export meshes), anything smaller a model.
        if (asScan || looksLikeRoomScan(buf)) await addScanFile(f.name, buf);
        else await uploadModel(f);
      } else if (lower.endsWith('.ply')) await addScanFile(f.name, await f.arrayBuffer());
      else error = 'Open a scan (.ply or .glb), a SceneScheme project (.scan2scene or .json), or a .glb model.';
    }
  }

  const samples = [
    { file: 'sample-room.ply', label: 'Living room', short: 'Sample room' },
    { file: 'sample-kitchen.ply', label: 'Kitchen', short: 'Sample kitchen' },
  ];

  async function loadSample(file: string) {
    const loaded = scans.list.find((s) => s.name === file);
    if (loaded) {
      scans.activeId = loaded.id;
      return;
    }
    busy = true;
    status = 'Downloading sample…';
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}samples/${file}`);
      if (!res.ok) throw new Error(`Sample not found (HTTP ${res.status}).`);
      await addScanFile(file, await res.arrayBuffer());
    } catch (e) {
      error = (e as Error).message;
      busy = false;
    }
  }

  async function setUpAxis(axis: UpAxis) {
    if (!active) return;
    busy = true;
    try {
      await scans.setUpAxis(active.id, axis);
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = false;
    }
  }

  function removeScan(id: string) {
    const ref = store.scan(id);
    const rooms = store.project.rooms.filter((r) => r.scanId === id).length;
    const msg = `Remove ${ref?.fileName ?? 'this scan'} from the project?${rooms ? ` Its ${rooms} room${rooms === 1 ? '' : 's'} will stay.` : ''}`;
    if (!confirm(msg)) return;
    scans.remove(id);
  }

  /** Turn a scan with everything that moves with it (its rooms, linked rooms, models). */
  function turnScan(id: string, deg: number) {
    const p = store.project;
    const g = groupOf(p, { scanId: id });
    const rt = scans.get(id);
    const room = p.rooms.find((r) => g.rooms.has(r.id));
    let pivot = room ? turnAbout(room, deg) : null;
    if (!pivot && rt?.walls) {
      const w = rt.walls;
      const c = { x: w.originX + (w.width * w.cell) / 2, z: w.originZ + (w.height * w.cell) / 2 };
      pivot = { thetaDeg: deg, pivot: c, target: c };
    }
    if (pivot) store.set(moveGroup(p, g, pivot));
  }

  // ------------------------------------------------------------------ models

  async function uploadModel(f: File) {
    error = '';
    try {
      const info = await addUserAsset(f);
      catalog = await loadCatalog();
      libraryOpen = true;
      editor?.startPlacing(info.id);
      status = `Added ${info.name} to your models. Click in the scene to place it.`;
    } catch (e) {
      error = `Could not read ${f.name}: ${(e as Error).message}`;
    }
  }

  async function removeModel(id: string) {
    const used = store.project.objects.filter((o) => o.assetId === id).length;
    if (used && !confirm(`This model is placed ${used} time${used === 1 ? '' : 's'} in the project. Remove it from this browser anyway?`)) return;
    if (placing === id) editor?.setTool('select');
    catalog = [...(await removeUserAsset(id))];
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    dragging = false;
    onFiles(e.dataTransfer?.files);
  }

  let voxelTimer: ReturnType<typeof setTimeout> | undefined;
  function onVoxelInput() {
    clearTimeout(voxelTimer);
    voxelTimer = setTimeout(() => scans.setVoxel(voxelCm), 150);
  }

  // ----------------------------------------------------------------- project

  async function saveProject() {
    try {
      const r = await saveBundle(store.project);
      downloadFile(r.fileName, r.blob, r.blob.type);
      if (r.missing.length) error = `Saved without ${r.missing.join(', ')}: this browser no longer has ${r.missing.length > 1 ? 'those photos' : 'that photo'}.`;
    } catch (e) {
      error = `Could not save: ${(e as Error).message}`;
    }
  }

  /** A file picked for a scan that isn't in this browser. */
  async function locateScan(id: string, input: HTMLInputElement) {
    const f = input.files?.[0];
    input.value = '';
    if (f) await addScanFile(f.name, await f.arrayBuffer(), id);
  }

  async function openProject(f: File) {
    try {
      const p = await openBundle(f);
      missingNoticeClosed = false;
      scans.clear();
      store.load(p);
      saveProjectLocal(p);
      const n = await loadStoredScans();
      if (!n) viewer?.setView('plan');
      viewer?.frameAll();
      status = missing.length ? `Opened ${p.name}. Open ${missing.map((s) => s.fileName).join(', ')} to see the scans.` : `Opened ${p.name}.`;
    } catch (e) {
      error = (e as Error).message;
    }
  }

  /** Capture a room surface from the mesh scan and make a tiling material of a patch of it. */
  // -------------------------------------------------------------- features

  /** Draw a rectangle on a wall for a new feature; it gets its depth and picture from the scan. */
  function addWallFeature() {
    if (!editor) return;
    drawingFeature = true;
    editor.drawPhotoRect((rect, at) => {
      drawingFeature = false;
      if (rect && at) createWallFeature(at.roomId, at.wall, rect);
    }, 'feature');
  }

  async function createWallFeature(roomId: string, wall: number, rect: WallRect) {
    const room = store.room(roomId);
    if (!room) return;
    const depth = estimateWallDepth(roomId, wall, rect);
    const f: Feature = { id: makeId('feat'), name: `Feature ${store.project.features.length + 1}`, host: { roomId, wall, rect }, depth: depth ?? 0 };
    store.addFeature(f);
    store.select({ featureId: f.id });
    error = '';
    status = depth === null ? 'Added a feature. Set how far it stands out.' : depth > 0 ? `Added a feature standing out ${Math.round(depth * 100)} cm (measured in the scan).` : 'Added a flat feature (the scan is flat there).';
    if (viewer?.hasScanMesh) await captureFeatureImage(f.id);
  }

  function estimateWallDepth(roomId: string, wall: number, rect: WallRect): number | null {
    const room = store.room(roomId);
    return room ? estimateDepth(scans.wallPoints(room, wall, 0.9, 0.03), room, wall, rect) : null;
  }

  /** A free-standing plane where the 3D view looks, facing the camera. */
  function addFreeFeature() {
    if (!viewer) return;
    if (view === 'plan' || view === 'play' || view === 'wall') viewer.setView('orbit');
    const t = viewer.orbitTarget;
    const d = viewer.camera.getWorldDirection(viewer.camera.position.clone());
    const yaw = (Math.atan2(-d.x, -d.z) * 180) / Math.PI;
    const size: [number, number] = [1, 0.6];
    const f: Feature = {
      id: makeId('feat'),
      name: `Plane ${store.project.features.length + 1}`,
      host: { position: { x: +t.x.toFixed(3), y: +Math.max(t.y, size[1] / 2 + 0.05).toFixed(3), z: +t.z.toFixed(3) }, rotation: { x: 0, y: +yaw.toFixed(1), z: 0 }, size },
      depth: 0.03,
    };
    store.addFeature(f);
    store.select({ featureId: f.id });
  }

  /** Take a feature's picture from the scan, face-on over its front. */
  async function captureFeatureImage(id: string) {
    const f = store.feature(id);
    const fr = f && featureFrame(store.project, f);
    if (!viewer || !f || !fr) return;
    try {
      const canvas = await captureFeature(viewer, fr);
      if (!canvas) {
        error = 'Nothing to capture there: it needs a mesh scan (.glb) covering it, loaded in this browser.';
        return;
      }
      const blob = await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Could not encode the capture'))), 'image/jpeg', 0.92));
      const info = await importImage(blob);
      store.updateFeature(id, (x) => ({ ...x, image: { imageId: info.id, name: 'Scan capture', pins: FULL_PINS.map((p) => [...p] as [number, number]), levelling: 0, fromScan: true } }));
    } catch (e) {
      error = `Could not capture: ${(e as Error).message}`;
    }
  }

  /** Take the feature's relief from the scan mesh (a height map over its front). */
  async function captureFeatureRelief(id: string) {
    const f = store.feature(id);
    const fr = f && featureFrame(store.project, f);
    if (!viewer || !f || !fr) return;
    try {
      const map = await captureRelief(viewer, fr);
      if (!map) {
        error = 'No relief there: it needs a mesh scan (.glb) covering it, loaded in this browser.';
        return;
      }
      const heightId = await storeImage(await encodeHeight(map, RELIEF_RANGE));
      store.updateFeature(id, (x) => ({
        ...x,
        relief: { heightId, range: RELIEF_RANGE, strength: x.relief?.strength ?? 1, displace: x.relief?.displace ?? false, size: [+fr.w.toFixed(3), +fr.h.toFixed(3)] },
      }));
    } catch (e) {
      error = `Could not capture the relief: ${(e as Error).message}`;
    }
  }

  async function captureMaterial(roomId: string, kind: 'floor' | 'ceiling' | 'wall', wall?: number): Promise<string | null> {
    const room = store.room(roomId);
    if (!viewer || !room) return null;
    error = '';
    try {
      const cap = await captureSurface(viewer, room, kind, wall);
      if (!cap) {
        error = 'Nothing to capture there: it needs a mesh scan (.glb) covering that surface, loaded in this browser.';
        return null;
      }
      const blob = await new Promise<Blob>((res, rej) => cap.canvas.toBlob((b) => (b ? res(b) : rej(new Error('Could not encode the capture'))), 'image/jpeg', 0.92));
      const info = await importImage(blob);
      // importImage may shrink a very large capture: keep the scale in step.
      const pxPerM = cap.pxPerM * (info.width / cap.canvas.width);
      const side = Math.min(pxPerM, Math.min(info.width, info.height) * 0.8);
      const what = kind === 'wall' ? `wall ${wall! + 1}` : kind;
      const m = {
        id: makeId('mat'),
        name: `${room.name} ${what} (scan)`,
        imageId: info.id,
        pins: centredPins(info.width, info.height, side),
        size: [+(side / pxPerM).toFixed(3), +(side / pxPerM).toFixed(3)] as [number, number],
        levelling: 0.5,
        blend: 0.15,
        pxPerM,
      };
      store.addMaterial(m);
      return m.id;
    } catch (e) {
      error = `Could not capture: ${(e as Error).message}`;
      return null;
    }
  }

  /** Look straight at a wall: the selected opening's, or the selected room's first. */
  function openWallView() {
    const sel = store.selection;
    const room = store.room(sel?.roomId) ?? store.project.rooms[0];
    if (!room || !editor) return;
    const o = sel?.openingId ? room.openings.find((x) => x.id === sel.openingId) : undefined;
    editor.viewWall(room.id, o?.wall ?? 0);
  }

  async function newProject() {
    if (store.project.rooms.length && !confirm('Start a new project? The current model will be removed from this browser.')) return;
    await clearLocal().catch(() => {});
    scans.clear();
    store.load(emptyProject());
    viewer?.setView('orbit');
    status = 'Drop a .ply or .glb scan here, or load a sample room.';
  }

  // ---------------------------------------------------------------- actions

  function autoRoom() {
    const rt = active;
    if (!rt?.walls) return;
    const r = autoRoomFromScan(rt.walls, activeRef?.alignment.ceilingHeight ?? 2.5, rt.id);
    if (!r) {
      error = 'Could not find four clear walls. Trace the room with R instead.';
      return;
    }
    error = '';
    viewer?.setView('plan');
    const room = store.room(r.id)!;
    const world = scans.worldFor(room);
    const n = world ? detectRoomOpenings(room, world) : 0;
    // Colour the surfaces like the scan (after the openings, so they're left out).
    const latest = store.room(r.id)!;
    const colors = scans.roomColors(latest);
    if (colors) store.updateRoom(latest.id, (x) => ({ ...x, colors }));
    status = `Added ${r.name}${n ? ` with ${n} detected opening${n === 1 ? '' : 's'}` : ''}${colors ? ', coloured from the scan' : ''}. Drag walls or corners to refine.`;
  }

  function detect(r: Room) {
    const world = scans.worldFor(r);
    if (!world) return;
    const n = detectRoomOpenings(r, world);
    status = n ? `Found ${n} opening${n === 1 ? '' : 's'}. Delete any that are wrong.` : 'No new openings found along these walls.';
  }

  // ------------------------------------------------------------------ play

  /** Walk around the model with physics: rooms are solid, models can be pushed. */
  async function startPlay() {
    if (!viewer || !objects || play || playLoading) return;
    if (!store.project.rooms.length) {
      error = 'Add a room first: play mode needs walls and a floor to walk on.';
      return;
    }
    error = '';
    if (tool !== 'select') editor?.setTool('select');
    store.select(null);
    beforePlay = { cutOn, libraryOpen };
    cutOn = false;
    // The scan shows as it does in 3D (points, textured mesh or hidden); the play bar can switch it.
    libraryOpen = false;
    playLoading = true;
    viewer.setView('play');
    try {
      const assets = new Map<string, LoadedAsset>();
      const ids = [...new Set(store.project.objects.map((o) => o.assetId))];
      await Promise.all(ids.map((id) => loadAsset(id).then((a) => assets.set(id, a)).catch(() => {})));
      // Rapier (~2 MB of WASM) only loads the first time play starts.
      const { PlaySession } = await import('./play/session');
      if (view !== 'play') throw new Error('cancelled');
      const s = await PlaySession.start(viewer, objects, store.project, assets);
      s.onState = (st) => (playState = st);
      s.onKey = (code) => {
        if (code === 'KeyV') toggleRecording();
      };
      s.onEnd = endPlay;
      play = s;
      if (import.meta.env.DEV) (window as unknown as { __play?: PlaySession }).__play = s; // for poking at it from the console
      const skipped = store.project.objects.length - store.project.objects.filter((o) => assets.has(o.assetId)).length;
      status = skipped ? `${skipped} model${skipped === 1 ? '' : 's'} could not be loaded and won't take part.` : '';
    } catch (e) {
      if ((e as Error).message !== 'cancelled') error = `Could not start play mode: ${(e as Error).message}`;
      endPlay(null, true);
    } finally {
      playLoading = false;
    }
  }

  function endPlay(result: PlayResult | null, quiet = false) {
    play = null;
    playState = null;
    if (result?.size) {
      store.set({
        ...store.project,
        objects: store.project.objects.map((o) => {
          const r = result.get(o.id);
          return r ? { ...o, ...r } : o;
        }),
      });
    }
    if (beforePlay) ({ cutOn, libraryOpen } = beforePlay);
    beforePlay = null;
    viewer?.setView('orbit');
    if (quiet) return;
    if (!result) status = 'Stopped. Every model is back where it was.';
    else if (result.size) status = `Kept where ${result.size === 1 ? 'the model' : `the ${result.size} models`} ended up. Undo puts ${result.size === 1 ? 'it' : 'them'} back.`;
    else status = 'Stopped.';
  }

  // -------------------------------------------------------------- recording

  /** Start or stop recording the 3D view; stopping saves the video. */
  async function toggleRecording() {
    if (!viewer || !canRecord) return;
    if (!recording) {
      try {
        recorder.start(viewer.renderer.domElement);
      } catch (e) {
        error = `Could not record: ${(e as Error).message}`;
        return;
      }
      recording = true;
      recSeconds = 0;
      const timer = setInterval(() => {
        if (!recorder.recording) clearInterval(timer);
        recSeconds = recorder.elapsed;
      }, 250);
      return;
    }
    recording = false;
    const r = await recorder.stop();
    if (!r) {
      error = 'Nothing was recorded (the view did not change, or the browser stopped the recording).';
      return;
    }
    const stamp = new Date().toISOString().slice(0, 19).replace('T', ' ').replace(/:/g, '-');
    downloadFile(`${store.project.name || 'SceneScheme'} ${stamp}.${r.ext}`, r.blob, r.blob.type);
    status = `Saved a ${fmtTime(r.seconds)} video (${(r.blob.size / 1e6).toFixed(1)} MB, ${r.ext.toUpperCase()}).`;
  }

  const fmtTime = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

  // ------------------------------------------------------------------ sync

  $effect(() => {
    viewer?.setRooms(store.project.rooms, store.selection?.roomId);
    editor?.refresh();
  });
  $effect(() => {
    // Moves, undo and redo change scan placements; keep the points in step.
    const refs = store.project.scans;
    if (viewer) scans.sync(refs);
  });
  $effect(() => {
    objects?.sync(store.project.objects, store.selection?.objectId ?? null);
  });
  $effect(() => {
    // Photos on walls follow their walls and openings, and their own pins.
    const p = store.project;
    void p.rooms;
    void p.wallImages;
    photos?.sync(p);
    editor?.refresh();
  });
  $effect(() => {
    // Features follow their walls and their own settings.
    const p = store.project;
    void p.rooms;
    void p.features;
    featureLayer?.sync(p, store.selection?.featureId ?? null);
    editor?.refresh();
  });
  $effect(() => {
    // Materials follow their rooms and their own settings.
    const p = store.project;
    void p.rooms;
    void p.materials;
    tiles?.sync(p);
    if (materialOpen && !p.materials.some((m) => m.id === materialOpen)) materialOpen = null;
  });
  $effect(() => {
    // Scan textures follow their rooms and the scans (loading one, moving it).
    const p = store.project;
    void p.rooms;
    void p.scans;
    void scans.list;
    skins?.sync(p);
  });
  $effect(() => {
    viewer?.setWallSlice(wallSlice / 100, 0.15);
  });
  $effect(() => {
    viewer?.setWallBackground(wallBg);
  });
  $effect(() => {
    if (editor) {
      editor.showSuggestions = suggestOn;
      editor.refresh();
    }
  });
  $effect(() => {
    editor?.setSnap({ on: snapOn, ...SNAP_STEPS[snapStep] });
    localStorage.setItem('scan2scene.snap', snapOn ? 'on' : 'off');
    localStorage.setItem('scan2scene.snapStep', String(snapStep));
  });
  $effect(() => {
    editor?.setOrientation(orientation);
  });
  $effect(() => {
    viewer?.setPointSize((voxelCm / 100) * pointScale);
  });
  $effect(() => {
    viewer?.setSectionCut(cutOn ? cutHeight : null);
  });
  $effect(() => {
    viewer?.setScanLook(scanLook);
  });
  $effect(() => {
    viewer?.setShadows(shadowsOn);
    localStorage.setItem('scan2scene.shadows', shadowsOn ? 'on' : 'off');
  });
  $effect(() => {
    viewer?.setModelStyle(modelStyle);
  });
  $effect(() => {
    viewer?.setPlanUnderlay(underlay);
  });

  function onKey(e: KeyboardEvent) {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
    if (e.metaKey || e.ctrlKey || e.altKey || !viewer || view === 'play' || editor?.busy) return;
    const k = e.key.toLowerCase();
    if (addMenu) {
      // The menu has the keys while it's open (they'd otherwise also reach the editor).
      e.stopImmediatePropagation();
      e.preventDefault();
      const item = addItems.find((i) => i.key.toLowerCase() === k);
      if (item) pickAdd(item.id);
      else if (k === 'escape') addMenu = null;
      return;
    }
    if (e.shiftKey && k === 'a') {
      e.preventDefault();
      e.stopImmediatePropagation();
      addMenu = { ...stagePointer };
      return;
    }
    if (k === 'p') viewer.setView(view === 'plan' ? 'orbit' : 'plan');
    else if (view === 'wall' && (k === '[' || k === ']')) editor?.stepWall(k === ']' ? 1 : -1);
    else if (k === 'm') libraryOpen = !libraryOpen;
    else if (k === 'f') viewer.frameAll();
    else if (k === 'enter' && tool === 'select' && document.activeElement === document.body) startPlay();
  }

  const tools: { id: Tool; label: string; key: string; title: string }[] = [
    { id: 'select', label: 'Select', key: 'V', title: 'Select (V)' },
    { id: 'room', label: 'Room', key: '', title: 'Draw a room (Shift+A, then R)' },
    { id: 'door', label: 'Door', key: 'D', title: 'Add doors (D)' },
    { id: 'window', label: 'Window', key: 'W', title: 'Add windows (W)' },
  ];

  /** The tool strip: which gizmo a selected model shows (Blender's Select / Move / Rotate / Scale / Transform). */
  const gizmoTools: { id: GizmoMode; title: string; icon: string }[] = [
    { id: 'select', title: 'Select: no gizmo (G, R and S still work)', icon: 'M5 3l12 8-5 1 3 6-2 1-3-6-4 4z' },
    { id: 'translate', title: 'Move: arrows and planes (G moves straight away)', icon: 'M12 2l3 3h-2v6h6V9l3 3-3 3v-2h-6v6h2l-3 3-3-3h2v-6H5v2l-3-3 3-3v2h6V5H9z' },
    { id: 'rotate', title: 'Rotate: rings and trackball (R rotates straight away)', icon: 'M12 4a8 8 0 1 0 8 8h-2a6 6 0 1 1-6-6v3l4-4-4-4z' },
    { id: 'scale', title: 'Scale: box handles (S scales straight away)', icon: 'M3 3h7v2H6.4l5 5-1.4 1.4-5-5V10H3zm18 18h-7v-2h3.6l-5-5 1.4-1.4 5 5V14h2z' },
    { id: 'all', title: 'Transform: move, rotate and scale handles together', icon: 'M12 2l3 3h-2v4.1A3 3 0 0 1 14.9 11H19V9l3 3-3 3v-2h-4.1A3 3 0 0 1 13 14.9V19h2l-3 3-3-3h2v-4.1A3 3 0 0 1 9.1 13H5v2l-3-3 3-3v2h4.1A3 3 0 0 1 11 9.1V5H9z' },
  ];

  const addItems = [
    { id: 'room', label: 'Room', key: 'R' },
    { id: 'door', label: 'Door', key: 'D' },
    { id: 'window', label: 'Window', key: 'W' },
    { id: 'model', label: 'Model…', key: 'M' },
    { id: 'feature', label: 'Feature on a wall', key: 'F' },
    { id: 'plane', label: 'Free plane', key: 'P' },
  ] as const;

  function pickAdd(id: (typeof addItems)[number]['id']) {
    addMenu = null;
    if (id === 'model') libraryOpen = true;
    else if (id === 'feature') addWallFeature();
    else if (id === 'plane') addFreeFeature();
    else editor?.setTool(id);
  }
</script>

<svelte:window onkeydown={onKey} />

<div class="app">
  <aside class="panel" inert={view === 'play'} class:dim={view === 'play'}>
    <header>
      <h1><img src="{import.meta.env.BASE_URL}logo.svg" alt="" />SceneScheme</h1>
      <span class="badge" class:warn={backend === 'WebGL2'} title="Rendering backend">{backend}</span>
    </header>

    <section>
      <h2>Project</h2>
      <label class="row">
        <span>Name</span>
        <input class="wide" value={store.project.name} onchange={(e) => store.setName(e.currentTarget.value || 'Untitled')} />
      </label>
      <div class="buttons">
        <button onclick={newProject}>New</button>
        <label class="button">
          Open…
          <input type="file" accept=".json,.scan2scene,.ply" hidden onchange={(e) => onFiles(e.currentTarget.files)} />
        </label>
        <button onclick={saveProject} disabled={!store.project.rooms.length}>Save</button>
      </div>
      <StorageLine ready={sessionReady} holdFree={!!materialOpen || busy} />
    </section>

    <section>
      <h2>Scans <small>({store.project.scans.length})</small></h2>
      {#if store.project.scans.length}
        <ul class="scanlist">
          {#each store.project.scans as ref (ref.id)}
            {@const rt = scans.list.find((s) => s.id === ref.id)}
            <li class:active={ref.id === scans.activeId}>
              {#if rt}
                <button class="pick" onclick={() => (scans.activeId = ref.id)} title={ref.fileName}>
                  <span class="name">{ref.fileName}</span>
                  <small>{fmt(rt.raw.positions.length / 3)} pts</small>
                </button>
              {:else}
                <label class="button pick missing" class:disabled={busy} title="{ref.fileName} isn't in this browser: pick the scan file to re-attach it (it can have another name)">
                  <span class="name">{ref.fileName}</span>
                  <small>not loaded · Locate file…</small>
                  <input type="file" accept=".ply,.glb,.gltf" hidden disabled={busy} onchange={(e) => locateScan(ref.id, e.currentTarget)} />
                </label>
              {/if}
              <button class="x" onclick={() => removeScan(ref.id)} title="Remove this scan">✕</button>
            </li>
          {/each}
        </ul>
      {/if}
      <label class="button primary">
        {store.project.scans.length ? 'Add a scan (.ply, .glb)…' : 'Open a scan (.ply, .glb)…'}
        <input type="file" accept=".ply,.glb,.gltf" multiple hidden onchange={(e) => onFiles(e.currentTarget.files, true)} />
      </label>
      <div class="buttons two">
        {#each samples as sm (sm.file)}
          <button onclick={() => loadSample(sm.file)} disabled={busy || !viewer} title="Load the synthetic {sm.label.toLowerCase()} scan">{sm.short}</button>
        {/each}
      </div>
      {#if active}
        <label class="row">
          <span>Up axis</span>
          <select value={active.upAxis} onchange={(e) => setUpAxis(e.currentTarget.value as UpAxis)} disabled={busy}>
            <option value="y">Y up (ARKit, most apps)</option>
            <option value="z">Z up (LAS / CAD exports)</option>
          </select>
        </label>
        <dl>
          <dt>Shown</dt><dd>{fmt(scans.list.reduce((n, s) => n + s.shown, 0))} pts · {active.downsampleMs.toFixed(0)} ms (WASM)</dd>
        </dl>
      {/if}
      {#if scans.list.length}
        <label class="row">
          <span>Voxel</span>
          <input type="range" min="0.5" max="10" step="0.5" bind:value={voxelCm} oninput={onVoxelInput} />
          <output>{voxelCm} cm</output>
        </label>
        <label class="row">
          <span>Point size</span>
          <input type="range" min="0.5" max="4" step="0.1" bind:value={pointScale} />
          <output>{pointScale.toFixed(1)}×</output>
        </label>
        <label class="row" title="How the scan shows in the 3D and play views. A textured mesh needs a mesh scan (.glb).">
          <span>Show scan</span>
          <select bind:value={scanLook}>
            <option value="points">Points</option>
            <option value="mesh" disabled={!scans.list.some((s) => s.textured)}>Textured mesh</option>
            <option value="hidden">Hidden</option>
          </select>
        </label>
      {/if}
    </section>

    {#if active && activeRef}
      {@const a = activeRef.alignment}
      <section>
        <h2>Room analysis <small>{active.name} · Rust → WASM, {active.result.ms.toFixed(0)} ms</small></h2>
        <Histogram histogram={active.result.histogram} histMin={active.result.histMin} histBin={active.result.histBin} floor={active.result.floor} ceiling={active.result.ceiling} />
        <dl>
          <dt>Ceiling height</dt><dd>{m(a.ceilingHeight)}</dd>
          <dt>Walls found</dt><dd>{active.walls ? active.walls.linesX.length + active.walls.linesZ.length : 0}</dd>
        </dl>
        <label class="row">
          <span>Wall angle</span>
          <input type="number" step="0.1" value={a.yawDeg.toFixed(1)} onchange={(e) => scans.setYaw(active.id, parseFloat(e.currentTarget.value))} />
          <output>°</output>
        </label>
        <div class="buttons two">
          <button onclick={() => turnScan(active.id, 90)} title="Turn this scan, its rooms and everything linked to them 90° anticlockwise">Turn ⟲ 90°</button>
          <button onclick={() => turnScan(active.id, -90)} title="Turn this scan, its rooms and everything linked to them 90° clockwise">Turn ⟳ 90°</button>
        </div>
        <label class="check"><input type="checkbox" bind:checked={cutOn} /> Cut away ceiling</label>
        {#if cutOn}
          <label class="row">
            <span>Cut at</span>
            <input type="range" min="0.3" max={+(a.ceilingHeight + 0.2).toFixed(2)} step="0.05" bind:value={cutHeight} />
            <output>{cutHeight.toFixed(2)} m</output>
          </label>
        {/if}
        <button onclick={autoRoom} disabled={!active.walls}>Auto room from scan</button>
      </section>
    {/if}

    <RoomPanel
      canDetect={scans.list.length > 0}
      canTexture={scans.list.some((s) => s.textured)}
      onDetect={detect}
      sampleColors={(r) => scans.roomColors(r)}
      onError={(msg) => (error = msg)}
      onConnected={(msg) => {
        error = '';
        status = msg;
        // After the moved scan's points have followed (effects run first).
        requestAnimationFrame(() => viewer?.frameAll());
      }}
    />
    <MaterialsList
      canCapture={scans.list.some((s) => s.textured)}
      openId={materialOpen}
      onOpen={(id) => (materialOpen = id)}
      onCapture={captureMaterial}
      onError={(msg) => (error = msg)}
    />
    <FeaturesList
      drawing={drawingFeature}
      onAddWall={addWallFeature}
      onAddFree={addFreeFeature}
      onCancel={() => editor?.cancelPhotoRect()}
    />
    <SceneGraph onError={(msg) => (error = msg)} />

    <ObjectPanel onDuplicate={() => editor?.duplicateSelection()} onOpenLibrary={() => (libraryOpen = true)} />

    <ExportPanel getScan={() => scans.exportPoints()} hasScan={scans.list.length > 0} getSkins={(id) => skins?.partsFor(id) ?? Promise.resolve([])} />

    <footer>MIT licensed · photos, scan textures, materials &amp; features</footer>
  </aside>

  <main
    class="stage"
    class:dragging
    bind:this={stage}
    ondragover={(e) => {
      e.preventDefault();
      dragging = true;
    }}
    ondragleave={() => (dragging = false)}
    ondrop={onDrop}
    onpointermove={(e) => {
      const r = stage.getBoundingClientRect();
      stagePointer = { x: e.clientX - r.left, y: e.clientY - r.top };
    }}
    onpointerdown={(e) => {
      if (addMenu && !(e.target as HTMLElement).closest('.addmenu')) addMenu = null;
    }}
  >
    <div class="canvas" bind:this={canvasHost}></div>

    <div class="toolstrip" hidden={view === 'play'} role="toolbar" aria-label="Transform tools">
      {#each gizmoTools as g (g.id)}
        <button class:active={gizmoMode === g.id} onclick={() => editor?.setGizmoMode(g.id)} title={g.title} aria-label={g.title}>
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d={g.icon} fill="currentColor" /></svg>
        </button>
      {/each}
    </div>

    {#if addMenu}
      <div class="addmenu" style="left: {addMenu.x}px; top: {addMenu.y}px" role="menu">
        <div class="title">Add</div>
        {#each addItems as item (item.id)}
          <button role="menuitem" onclick={() => pickAdd(item.id)}>{item.label} <kbd>{item.key}</kbd></button>
        {/each}
      </div>
    {/if}

    <div class="toolbar" hidden={view === 'play'}>
      <div class="group" role="toolbar" aria-label="Tools">
        {#each tools as t (t.id)}
          <button class:active={tool === t.id} onclick={() => editor?.setTool(t.id)} title={t.title}>
            {t.label}{#if t.key}&nbsp;<kbd>{t.key}</kbd>{/if}
          </button>
        {/each}
      </div>
      <div class="group" role="toolbar" aria-label="Models">
        <button class:active={libraryOpen} onclick={() => (libraryOpen = !libraryOpen)} title="Model library (M)">Models <kbd>M</kbd></button>
      </div>
      <div class="group" role="toolbar" aria-label="Transform settings">
        <select bind:value={orientation} title="Which axes X / Y / Z and the gizmo use: the world's, or the model's own (Local)">
          <option value="global">Global</option>
          <option value="local">Local</option>
        </select>
        <button class:active={snapOn} onclick={() => (snapOn = !snapOn)} title="Snap moves, turns and scaling to steps (hold Ctrl while dragging to do the opposite)">
          <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" style="vertical-align: -2px"><path fill="currentColor" d="M5 3h4v8a3 3 0 0 0 6 0V3h4v8a7 7 0 0 1-14 0zm0 2v2h4V5zm10 0v2h4V5z" /></svg>
          Snap
        </button>
        <select bind:value={snapStep} title="Snapping steps">
          {#each SNAP_STEPS as st, i (i)}
            <option value={i}>{st.label}</option>
          {/each}
        </select>
      </div>
      <div class="group" role="toolbar" aria-label="View">
        <button class:active={view === 'orbit'} onclick={() => viewer?.setView('orbit')} title="3D view">3D</button>
        <button class:active={view === 'plan'} onclick={() => viewer?.setView('plan')} title="Plan view (P)">Plan <kbd>P</kbd></button>
        <button class:active={view === 'wall'} onclick={openWallView} disabled={!store.project.rooms.length} title="Look straight at a wall to place doors and windows and pin photos (or double-click a wall in 3D)">Wall</button>
        <button onclick={startPlay} disabled={!store.project.rooms.length} title="Walk around with physics: push the models (Enter)">Play ▶</button>
        <button onclick={() => viewer?.frameAll()} title="Frame all (F)">Frame <kbd>F</kbd></button>
        {#if canRecord}
          <button class:rec={recording} onclick={toggleRecording} title="Record a video of the 3D view; click again to stop and save it">{recording ? '■ Stop' : '● Rec'}</button>
        {/if}
      </div>
      <div class="group" role="toolbar" aria-label="History">
        <button onclick={() => store.undo()} disabled={!store.canUndo} title="Undo (⌘Z)">Undo</button>
        <button onclick={() => store.redo()} disabled={!store.canRedo} title="Redo (⇧⌘Z)">Redo</button>
      </div>
      <div class="group">
        <select bind:value={modelStyle} title="How the model is drawn">
          <option value="solid">Model: solid</option>
          <option value="ghost">Model: ghost</option>
          <option value="hidden">Model: hidden</option>
        </select>
        <button class:active={shadowsOn} onclick={() => (shadowsOn = !shadowsOn)} title="Shadows (turn off if the view is slow)">Shadows</button>
        {#if view === 'orbit' && scans.list.length}
          <select bind:value={scanLook} title="How the scan shows in the 3D view and in play (the same setting)">
            <option value="points">Scan: points</option>
            <option value="mesh" disabled={!scans.list.some((s) => s.textured)}>Scan: textured mesh</option>
            <option value="hidden">Scan: hidden</option>
          </select>
        {/if}
        {#if view === 'wall'}
          <select bind:value={wallBg} title="What the wall view shows behind the model">
            <option value="scan">Behind: scan</option>
            <option value="density">Behind: density</option>
            <option value="both">Behind: both</option>
          </select>
        {/if}
        {#if view === 'plan'}
          <select bind:value={underlay} title="What to trace over in plan view">
            <option value="density">Under: wall map</option>
            <option value="points">Under: points</option>
            <option value="both">Under: both</option>
          </select>
        {/if}
      </div>
    </div>

    {#if !scans.list.length && !busy && !store.project.rooms.length}
      <div class="empty">
        <p>Drop a <code>.ply</code> or <code>.glb</code> room scan anywhere here</p>
        <p class="hint">From <em>3D Scanner App</em> or <em>Scaniverse</em> on an iPhone with LiDAR</p>
      </div>
    {/if}
    {#if view === 'wall' && wallView}
      {@const wr = store.room(wallView.roomId)}
      <div class="wallbar" role="toolbar" aria-label="Wall view">
        <button onclick={() => editor?.exitWall()} title="Back to the 3D view (Esc)">← 3D</button>
        <button onclick={() => editor?.stepWall(-1)} title="Previous wall ([)">‹</button>
        <span class="title">{wr?.name} · wall {wallView.wall + 1} of {wr?.outline.length}</span>
        <button onclick={() => editor?.stepWall(1)} title="Next wall (])">›</button>
        <label title="How much of the scan in front of the wall shows (furniture further out is hidden)">
          Depth <input type="range" min="5" max="150" step="5" bind:value={wallSlice} /> <output>{wallSlice} cm</output>
        </label>
        <button class:active={suggestOn} onclick={() => (suggestOn = !suggestOn)} title="Show the doors and windows the scan suggests (click one to add it)">Suggestions</button>
        <button class:active={photosOpen} onclick={() => (photosOpen = !photosOpen)} title="Photos on this wall">Photos</button>
      </div>
      {#if photosOpen && editor && !store.selection?.featureId}
        {#key wallView.roomId + ':' + wallView.wall}
          <PhotoPanel wall={wallView} {editor} onClose={() => (photosOpen = false)} onError={(msg) => (error = msg)} />
        {/key}
      {/if}
    {/if}
    {#if store.selection?.featureId && view !== 'play' && !materialOpen}
      {#key store.selection.featureId}
        <FeaturePanel
          featureId={store.selection.featureId}
          canCapture={scans.list.some((s) => s.textured)}
          canEstimate={scans.list.length > 0}
          onCapture={captureFeatureImage}
          onCaptureRelief={captureFeatureRelief}
          onEstimate={(id) => {
            const f = store.feature(id);
            return f && 'roomId' in f.host ? estimateWallDepth(f.host.roomId, f.host.wall, f.host.rect) : null;
          }}
          onClose={() => store.select(null)}
          onError={(msg) => (error = msg)}
        />
      {/key}
    {/if}
    {#if materialOpen && view !== 'play'}
      {#key materialOpen}
        <MaterialPanel materialId={materialOpen} onClose={() => (materialOpen = null)} />
      {/key}
    {/if}
    {#if libraryOpen && view !== 'play' && view !== 'wall'}
      <LibraryPanel
        {catalog}
        {placing}
        onPick={(id) => editor?.startPlacing(id)}
        onUpload={uploadModel}
        onRemove={removeModel}
        onClose={() => (libraryOpen = false)}
      />
    {/if}
    {#if view === 'play'}
      <PlayHud
        state={playState}
        loading={playLoading}
        onStop={(keep) => play?.stop(keep)}
        onCamera={() => play && playState && play.setCamera(playState.camera === 'first' ? 'third' : 'first')}
        onCapture={() => play?.capture()}
        recording={canRecord ? recording : null}
        onRecord={toggleRecording}
        {scanLook}
        hasScan={scans.list.length > 0}
        canMesh={scans.list.some((s) => s.textured)}
        onScanLook={(l) => (scanLook = l)}
      />
    {/if}
    {#if recording}
      <div class="recbadge" aria-live="polite">● REC {fmtTime(recSeconds)}</div>
    {/if}
    <div class="status" class:error={!!error}>
      {#if missing.length && !missingNoticeClosed && view !== 'play' && !busy}
        <div class="missingnotice" role="status">
          <div class="lines">
          {#each missing as ref (ref.id)}
            <div class="line">
              <span><b>{ref.fileName}</b> isn't in this browser, so its scan doesn't show.</span>
              <label class="button" title="Pick the scan file (it can have another name)">
                Locate…
                <input type="file" accept=".ply,.glb,.gltf" hidden onchange={(e) => locateScan(ref.id, e.currentTarget)} />
              </label>
            </div>
          {/each}
          </div>
          <button class="x" onclick={() => (missingNoticeClosed = true)} title="Close (the Scans panel still lists it)">✕</button>
        </div>
      {/if}
      {#if readout}
        <div class="readout" aria-live="polite">{readout}</div>
      {/if}
      {#if error}{error}{:else}
        {#if status && !readout}<div>{status}</div>{/if}
        {#if hint && view !== 'play'}<div class="hintline">{hint}</div>{/if}
      {/if}
    </div>
  </main>
</div>
