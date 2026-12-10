<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import * as THREE from 'three/webgpu';
  import { Viewer, type AxisView, type ModelStyle, type PlanUnderlay, type Projection, type ScanLook, type ViewMode, type WallBackground } from './engine/viewer';
  import type { WallsMode } from './engine/cutaway';
  import MenuBar, { type Menu } from './lib/MenuBar.svelte';
  import Outliner from './lib/Outliner.svelte';
  import ViewGizmo from './lib/ViewGizmo.svelte';
  import ScanPanel from './lib/ScanPanel.svelte';
  import Icon, { type IconName } from './lib/Icon.svelte';
  import { edge } from './model/geometry';
  import { WallPhotoLayer } from './engine/wallPhotos';
  import { captureSurface, ScanSkinLayer } from './engine/scanSkin';
  import { centredPins, TileLayer } from './engine/tiles';
  import { SkyLayer, withoutSkyRoom } from './engine/sky';
  import SkyPanel from './lib/SkyPanel.svelte';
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
  import { emptyProject, type Feature, type Opening, type Room, type WallRect } from './model/types';
  import { groupOf, moveGroup, turnAbout } from './model/cluster';
  import { clearLocal, downloadFile, loadProjectLocal, loadScanLocal, saveProjectLocal } from './model/persist';
  import { openBundle, saveBundle } from './model/bundle';
  import { sameScanFile, scanFingerprint, scans } from './scans.svelte';
  import RoomPanel from './lib/RoomPanel.svelte';
  import PaintBar from './lib/PaintBar.svelte';
  import { wallFacing, wallName, type Paint } from './model/walls';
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
  let sky = $state.raw<SkyLayer | null>(null);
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
  /** The recording was started in play: stopping play stops it too (and saves it). */
  let recordingInPlay = false;
  /** The page is full screen (play's F, or the browser's own). */
  let fullscreen = $state(false);
  const canFullscreen = typeof document !== 'undefined' && !!document.fullscreenEnabled;
  /** Play put the page full screen: stopping play leaves it. */
  let fullscreenInPlay = false;
  let cutOn = $state(true);
  let cutHeight = $state(2.3);
  /** Dollhouse walls in the 3D view: all up, the ones facing you cut away, or all down to a stub. */
  let wallsMode = $state<WallsMode>((['up', 'cutaway', 'down'] as const).find((m) => m === localStorage.getItem('scan2scene.walls')) ?? 'up');
  let stubHeight = $state(Math.min(1.5, Math.max(0.05, Number(localStorage.getItem('scan2scene.stub')) || 0.3)));
  const WALLS: Record<WallsMode, { label: string; icon: IconName; next: WallsMode }> = {
    up: { label: 'Walls up', icon: 'wallsUp', next: 'cutaway' },
    cutaway: { label: 'Cutaway walls', icon: 'wallsCutaway', next: 'down' },
    down: { label: 'Walls down', icon: 'wallsDown', next: 'up' },
  };
  let view = $state<ViewMode>('orbit');
  let tool = $state<Tool>('select');
  /** The paint tool's paint, and whether its next click picks one up instead. */
  let paint = $state<Paint>({ kind: 'color', color: '#e9e5dc' });
  let picking = $state(false);
  /** The scan look to go back to after painting (the scan is hidden meanwhile). */
  let lookBeforePaint: ScanLook | null = null;
  /** The surface under the pointer, labelled (stage px). */
  let surfaceHover = $state<{ title: string; action: string; x: number; y: number; flipX: boolean; flipY: boolean } | null>(null);
  let modelStyle = $state<ModelStyle>('solid');
  let underlay = $state<PlanUnderlay>('density');

  /** The workflow steps along the top; the properties panel shows the current one when nothing is selected. */
  type Step = 'scan' | 'room' | 'details' | 'furnish' | 'export';
  const STEPS: { id: Step; label: string; title: string }[] = [
    { id: 'scan', label: 'Scan', title: 'Open a scan and set it up' },
    { id: 'room', label: 'Room', title: 'Find or trace the rooms' },
    { id: 'details', label: 'Details', title: 'Doors, windows, materials, features and photos' },
    { id: 'furnish', label: 'Furnish', title: 'Place models from the library' },
    { id: 'export', label: 'Export', title: 'Export the scene for Blender' },
  ];
  let step = $state<Step>('scan');
  /** The scan whose settings the properties panel shows (step Scan). */
  let scanShown = $state<string | null>(null);
  /** Focus mode: the selection stays, everything else is x-rayed. */
  let focusOn = $state(false);
  let statsOn = $state(localStorage.getItem('scan2scene.stats') === 'on');
  let projection = $state<Projection>('perspective');
  let viewName = $state('User perspective');
  let fps = $state(0);
  /** The scan look to go back to when the scan is shown again. */
  let shownLook: ScanLook = 'points';
  let helpDialog = $state<HTMLDialogElement | null>(null);
  let helpPage = $state<'keys' | 'about'>('keys');

  const active = $derived(scans.list.find((s) => s.id === scans.activeId));
  const activeRef = $derived(store.project.scans.find((s) => s.id === scans.activeId));
  /** Scans in the project whose file isn't loaded in this browser. */
  const missing = $derived(store.project.scans.filter((s) => !scans.list.some((r) => r.id === s.id)));

  const fmt = (n: number) => n.toLocaleString();
  const m = (v: number) => `${v.toFixed(2)} m`;
  const tick = () => new Promise((r) => requestAnimationFrame(() => r(null)));

  const onFullscreen = () => {
    fullscreen = !!document.fullscreenElement;
    if (!fullscreen) fullscreenInPlay = false;
  };

  onMount(() => {
    document.addEventListener('fullscreenchange', onFullscreen);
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
        v.cutaway.onChange = () => ed.refresh();
        ed.onToolChange = (t) => {
          // The scan's points lie on the walls and hide their paint: off while painting, back after.
          if (t === 'paint' && tool !== 'paint' && scanLook !== 'hidden') {
            lookBeforePaint = scanLook;
            scanLook = 'hidden';
          } else if (t !== 'paint' && tool === 'paint' && lookBeforePaint) {
            if (scanLook === 'hidden') scanLook = lookBeforePaint;
            lookBeforePaint = null;
          }
          tool = t;
          placing = t === 'place' ? ed.placeAsset : null;
        };
        ed.onHint = (h) => (hint = h);
        ed.onGizmoModeChange = (m) => (gizmoMode = m);
        ed.onReadout = (t) => (readout = t);
        ed.onPaintPick = (p) => (paint = p);
        ed.onPickOnceChange = (on) => (picking = on);
        ed.onSurfaceHover = (h) => {
          if (!h) return void (surfaceHover = null);
          const r = stage.getBoundingClientRect();
          surfaceHover = { ...h, x: h.x - r.left, y: h.y - r.top, flipX: h.x - r.left > r.width - 300, flipY: h.y - r.top > r.height - 90 };
        };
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
        sky = new SkyLayer(v);
        const fl = new FeatureLayer(v, ph);
        fl.onMissing = (f) => (status = `The picture of ${f.name} isn't in this browser's storage: open the .scan2scene file that has it.`);
        ed.features = fl;
        featureLayer = fl;
        if (import.meta.env.DEV) Object.assign(window, { __skins: sk, __viewer: v, __features: fl }); // for poking at them from the console
        editor = ed;
        let frames = 0, since = performance.now();
        v.onFrame(() => {
          const name = v.viewMode === 'orbit' ? v.viewName : v.viewMode === 'plan' ? 'Plan · top orthographic' : v.viewMode === 'wall' ? 'Wall · front orthographic' : '';
          if (name !== viewName) viewName = name;
          if (v.viewProjection !== projection) projection = v.viewProjection;
          frames++;
          const now = performance.now();
          if (now - since > 500) {
            fps = Math.round((frames * 1000) / (now - since));
            frames = 0;
            since = now;
          }
        });
        scans.attach(v, ed);
        ed.setTool('select');
        backend = v.backend;
        status = '';
        await restoreSession();
        step = store.project.rooms.length ? 'details' : store.project.scans.length ? 'room' : 'scan';
        sessionReady = true;
      } catch (e) {
        error = `Could not start: ${(e as Error).message}`;
      }
    })();

    return () => {
      document.removeEventListener('fullscreenchange', onFullscreen);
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
      showScan(rt.id);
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
    pickStep('scan');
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
    store.select({ roomId: latest.id });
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
      // The sky room is scenery, not somewhere to walk: play builds the world without it.
      const s = await PlaySession.start(viewer, objects, withoutSkyRoom(store.project), assets);
      s.onState = (st) => (playState = st);
      s.onKey = (code) => {
        if (code === 'KeyV') toggleRecording();
        else if (code === 'KeyF') toggleFullscreen();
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
    if (recording && recordingInPlay) void toggleRecording(); // saves it; its message replaces the one below
    if (fullscreenInPlay && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    fullscreenInPlay = false;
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
    // Esc (or play not starting) goes back to the view you had; Enter carries on from where you stopped.
    if (!result) viewer?.restorePrePlay();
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
      recordingInPlay = view === 'play';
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

  /** Full screen on or off (F in play). Only from a click or key press: browsers refuse it otherwise. */
  function toggleFullscreen() {
    if (!canFullscreen) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
      return;
    }
    document.documentElement.requestFullscreen({ navigationUI: 'hide' }).then(
      () => (fullscreenInPlay = view === 'play'),
      (e: Error) => (error = `Could not go full screen: ${e.message}`),
    );
  }

  const fmtTime = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

  // ------------------------------------------------------------------ sync

  $effect(() => {
    // A selected room is tinted, but not while one of its walls is selected or painting (the colours must show).
    const sel = store.selection;
    viewer?.setRooms(store.project.rooms, tool === 'paint' || sel?.wall !== undefined ? undefined : sel?.roomId);
    editor?.refresh();
  });
  $effect(() => {
    // The surface under the pointer is lit up (from the view or the outliner).
    void store.hover;
    editor?.refresh();
  });
  $effect(() => {
    if (!editor) return;
    editor.paint = paint;
    editor.pickOnce = picking;
    editor.refresh();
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
    void p.sky;
    void p.objects;
    sky?.sync(p);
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
    if (!viewer) return;
    viewer.cutaway.mode = wallsMode;
    viewer.cutaway.stub.value = stubHeight;
    localStorage.setItem('scan2scene.walls', wallsMode);
    localStorage.setItem('scan2scene.stub', String(stubHeight));
  });
  $effect(() => {
    // Features standing out from a wall go with it when it's cut away.
    const list = store.project.features.flatMap((f) => ('roomId' in f.host ? [{ roomId: f.host.roomId, wall: f.host.wall, u0: f.host.rect.u, u1: f.host.rect.u + f.host.rect.w, depth: f.depth }] : []));
    viewer?.cutaway.setFeatures(list);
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

  $effect(() => {
    localStorage.setItem('scan2scene.stats', statsOn ? 'on' : 'off');
  });
  $effect(() => {
    if (scanLook !== 'hidden') shownLook = scanLook;
  });
  $effect(() => {
    // Selecting something shows its step (and its properties).
    const s = store.selection;
    if (!s) return;
    untrack(() => {
      scanShown = null;
      step = s.objectId ? 'furnish' : s.featureId || s.openingId ? 'details' : 'room';
    });
  });
  $effect(() => {
    // Focus follows the selection; with nothing selected it ends.
    const s = store.selection;
    void store.project;
    const on = focusOn;
    if (!viewer) return;
    if (!on || !s) {
      viewer.setFocus(null);
      if (on && !s) focusOn = false;
      return;
    }
    const key = s.objectId ? 'objectId' : s.featureId ? 'featureId' : 'roomId';
    const id = (s.objectId ?? s.featureId ?? s.roomId)!;
    // After the layers have caught up with the project (their effects run first, the scene next frame).
    requestAnimationFrame(() => viewer?.setFocus({ key, id, box: selectionBounds() }));
  });

  /** Show a workflow step in the properties panel (and drop the selection, which would cover it). */
  function pickStep(id: Step) {
    store.select(null);
    materialOpen = null;
    step = id;
    scanShown = id === 'scan' ? (scans.activeId ?? store.project.scans[0]?.id ?? null) : null;
  }

  /** Show a scan's settings. */
  function showScan(id: string) {
    store.select(null);
    materialOpen = null;
    scans.activeId = id;
    scanShown = id;
    step = 'scan';
  }

  function openMaterial(id: string | null) {
    if (id) store.select(null);
    materialOpen = id;
    if (id) step = 'details';
  }

  /** A door or window's box (world), a little thicker than the wall. */
  function openingBox(r: Room, o: Opening): THREE.Box3 {
    const e = edge(r.outline, o.wall);
    const c = { x: e.a.x + e.dir.x * o.offset, z: e.a.z + e.dir.z * o.offset };
    const box = new THREE.Box3();
    for (const s of [-1, 1])
      for (const t of [-1, 1]) {
        const x = c.x + e.dir.x * s * (o.width / 2) + e.normal.x * t * 0.15;
        const z = c.z + e.dir.z * s * (o.width / 2) + e.normal.z * t * 0.15;
        box.expandByPoint(new THREE.Vector3(x, o.sill, z)).expandByPoint(new THREE.Vector3(x, o.sill + o.height, z));
      }
    return box;
  }

  /** World bounds of the selection (or the scan being shown). */
  function selectionBounds(): THREE.Box3 | null {
    const s = store.selection;
    if (!viewer) return null;
    if (s?.objectId) return viewer.boundsOf('objectId', s.objectId);
    if (s?.featureId) return viewer.boundsOf('featureId', s.featureId);
    if (s?.roomId) {
      const r = store.room(s.roomId);
      const o = s.openingId ? r?.openings.find((x) => x.id === s.openingId) : undefined;
      if (r && o) return openingBox(r, o);
      return viewer.boundsOf('roomId', s.roomId);
    }
    if (scanShown) return viewer.scanBounds(scanShown);
    return null;
  }

  /** Fill the view with the selection (Blender's View Selected), or with everything. */
  function frameSelected() {
    if (!viewer) return;
    const b = selectionBounds();
    if (b) viewer.frameBox(b);
    else viewer.frameAll();
  }

  function toggleFocus() {
    if (!focusOn && !store.selection) {
      status = 'Select something first: focus keeps it and x-rays everything else.';
      return;
    }
    focusOn = !focusOn;
    status = focusOn ? 'Focus: the selection stays, the rest is x-rayed. Press / again to leave.' : '';
  }

  function toggleProjection() {
    if (!viewer || view === 'play') return;
    if (view !== 'orbit') viewer.setView('orbit');
    viewer.setProjection(projection === 'perspective' ? 'orthographic' : 'perspective');
  }

  function viewAxis(axis: AxisView) {
    viewer?.viewAxis(axis);
  }

  function toggleScanShown() {
    scanLook = scanLook === 'hidden' ? shownLook : 'hidden';
  }

  function openHelp(page: 'keys' | 'about') {
    helpPage = page;
    helpDialog?.showModal();
  }

  const OPPOSITE_AXIS: Record<AxisView, AxisView> = { top: 'bottom', bottom: 'top', front: 'back', back: 'front', right: 'left', left: 'right' };
  const AXIS_KEYS: Record<string, AxisView> = { Digit1: 'front', Numpad1: 'front', Digit3: 'right', Numpad3: 'right', Digit7: 'top', Numpad7: 'top' };

  /** Is a step's work started? (A tick on the step.) */
  function stepDone(id: Step): boolean {
    const p = store.project;
    if (id === 'scan') return p.scans.length > 0;
    if (id === 'room') return p.rooms.length > 0;
    if (id === 'details') return p.materials.length > 0 || p.features.length > 0 || p.wallImages.length > 0 || p.rooms.some((r) => r.openings.length > 0);
    if (id === 'furnish') return p.objects.length > 0;
    return false;
  }

  function onKey(e: KeyboardEvent) {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
    if (helpDialog?.open) return;
    // Blender's numpad views: 1 front, 3 right, 7 top; Ctrl for the opposite side.
    const axis = AXIS_KEYS[e.code];
    if (axis && !e.metaKey && !e.altKey && viewer && view !== 'play' && !editor?.busy && !addMenu) {
      e.preventDefault();
      viewer.viewAxis(e.ctrlKey ? OPPOSITE_AXIS[axis] : axis);
      return;
    }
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
    else if (k === 'c' && !e.shiftKey) setWalls(WALLS[wallsMode].next);
    else if (k === 'f' || k === 'home') viewer.frameAll();
    else if (k === '.' || e.code === 'NumpadDecimal') frameSelected();
    else if (k === '/' || e.code === 'NumpadDivide') toggleFocus();
    else if (e.code === 'Digit5' || e.code === 'Numpad5') toggleProjection();
    else if (k === '?') openHelp('keys');
    else if (k === 'enter' && tool === 'select' && document.activeElement === document.body) startPlay();
  }

  /** Walls up / cutaway / down; asking for it outside the 3D view goes there, since that's where it shows. */
  function setWalls(mode: WallsMode) {
    wallsMode = mode;
    if (mode !== 'up' && viewer && view !== 'orbit' && view !== 'play') viewer.setView('orbit');
  }

  /** The tool palette: which gizmo a selection shows (Blender's Select / Move / Rotate / Scale / Transform)… */
  const gizmoTools: { id: GizmoMode; title: string; icon: IconName }[] = [
    { id: 'select', title: 'Select: no gizmo (G, R and S still work) · V', icon: 'select' },
    { id: 'translate', title: 'Move: arrows and planes (G moves straight away)', icon: 'move' },
    { id: 'rotate', title: 'Rotate: rings and trackball (R rotates straight away)', icon: 'rotate' },
    { id: 'scale', title: 'Scale: box handles (S scales straight away)', icon: 'scale' },
    { id: 'all', title: 'Transform: move, rotate and scale handles together', icon: 'transform' },
  ];
  /** …and what to add. */
  const addTools: { id: 'room' | 'door' | 'window' | 'paint' | 'model'; title: string; icon: IconName }[] = [
    { id: 'room', title: 'Trace a room: click its corners (Shift+A, R)', icon: 'room' },
    { id: 'door', title: 'Add doors: click a wall (D)', icon: 'door' },
    { id: 'window', title: 'Add windows: click a wall (W)', icon: 'window' },
    { id: 'paint', title: 'Paint walls, floors and ceilings: point to see it, click to paint (B)', icon: 'paint' },
    { id: 'model', title: 'Model library (M)', icon: 'model' },
  ];

  function pickGizmo(id: GizmoMode) {
    if (tool !== 'select') editor?.setTool('select');
    editor?.setGizmoMode(id);
  }

  function pickAddTool(id: (typeof addTools)[number]['id']) {
    if (id === 'model') libraryOpen = !libraryOpen;
    else editor?.setTool(tool === id ? 'select' : id);
  }

  const hasSel = $derived(!!store.selection);
  const focusChip = $derived(focusOn && view !== 'play');
  const wallsChip = $derived(wallsMode !== 'up' && view === 'orbit' && store.project.rooms.length > 0);
  const menus = $derived.by((): Menu[] => {
    const rooms = store.project.rooms.length > 0;
    const sc = scans.list.length > 0;
    const act = active;
    return [
      {
        label: 'File',
        items: [
          { label: 'New project', run: newProject },
          { label: 'Open…', file: { accept: '.json,.scan2scene,.ply', onfiles: (f) => onFiles(f) } },
          { label: 'Save', key: '', run: saveProject, disabled: !rooms },
          { divider: true },
          { label: 'Add a scan…', file: { accept: '.ply,.glb,.gltf', multiple: true, onfiles: (f) => onFiles(f, true) }, disabled: busy || !viewer },
          ...samples.map((sm) => ({ label: sm.short, run: () => loadSample(sm.file), disabled: busy || !viewer })),
          { divider: true },
          { label: 'Export for Blender…', run: () => pickStep('export') },
        ],
      },
      {
        label: 'Edit',
        items: [
          { label: 'Undo', key: '⌘Z', run: () => store.undo(), disabled: !store.canUndo },
          { label: 'Redo', key: '⇧⌘Z', run: () => store.redo(), disabled: !store.canRedo },
          { divider: true },
          { label: 'Duplicate', key: '⌘D', run: () => editor?.duplicateSelection(), disabled: !hasSel },
          { label: 'Delete', key: '⌫', run: () => store.deleteSelection(), disabled: !hasSel },
          { label: 'Deselect', key: 'Esc', run: () => store.select(null), disabled: !hasSel },
          { divider: true },
          { label: 'Snap while moving', checked: snapOn, run: () => (snapOn = !snapOn) },
          ...SNAP_STEPS.map((st, i) => ({ label: `Steps: ${st.label}`, checked: snapStep === i, run: () => (snapStep = i) })),
          { divider: true },
          { label: 'Axes: global', checked: orientation === 'global', run: () => (orientation = 'global') },
          { label: 'Axes: the model’s own', checked: orientation === 'local', run: () => (orientation = 'local') },
        ],
      },
      {
        label: 'View',
        items: [
          { label: '3D view', checked: view === 'orbit', run: () => viewer?.setView('orbit') },
          { label: 'Plan view', key: 'P', checked: view === 'plan', run: () => viewer?.setView('plan') },
          { label: 'Wall view', checked: view === 'wall', run: openWallView, disabled: !rooms },
          { divider: true },
          { label: 'Orthographic', key: '5', checked: projection === 'orthographic' && view === 'orbit', run: toggleProjection },
          { label: 'Front', key: '1', run: () => viewAxis('front') },
          { label: 'Right', key: '3', run: () => viewAxis('right') },
          { label: 'Top', key: '7', run: () => viewAxis('top') },
          { label: 'Frame all', key: 'F', run: () => viewer?.frameAll() },
          { label: 'Frame selected', key: '.', run: frameSelected },
          { label: 'Focus on selection', key: '/', checked: focusOn, run: toggleFocus, disabled: !hasSel && !focusOn },
          { divider: true },
          { label: 'Scan as points', checked: scanLook === 'points', run: () => (scanLook = 'points'), disabled: !sc },
          { label: 'Scan as textured mesh', checked: scanLook === 'mesh', run: () => (scanLook = 'mesh'), disabled: !scans.list.some((x) => x.textured) },
          { label: 'Hide the scan', checked: scanLook === 'hidden', run: () => (scanLook = 'hidden'), disabled: !sc },
          { divider: true },
          { label: 'Model solid', checked: modelStyle === 'solid', run: () => (modelStyle = 'solid') },
          { label: 'Model ghosted', checked: modelStyle === 'ghost', run: () => (modelStyle = 'ghost') },
          { label: 'Hide the model', checked: modelStyle === 'hidden', run: () => (modelStyle = 'hidden') },
          { label: 'Shadows', checked: shadowsOn, run: () => (shadowsOn = !shadowsOn) },
          { label: 'Cut away the ceiling', checked: cutOn, run: () => (cutOn = !cutOn) },
          { divider: true },
          { label: 'Walls up', key: wallsMode === 'down' ? 'C' : undefined, checked: wallsMode === 'up', run: () => setWalls('up') },
          { label: 'Cutaway walls', key: wallsMode === 'up' ? 'C' : undefined, checked: wallsMode === 'cutaway', run: () => setWalls('cutaway') },
          { label: 'Walls down', key: wallsMode === 'cutaway' ? 'C' : undefined, checked: wallsMode === 'down', run: () => setWalls('down') },
          { divider: true },
          { label: 'Statistics', checked: statsOn, run: () => (statsOn = !statsOn) },
          ...(canRecord ? [{ label: recording ? 'Stop recording and save' : 'Record a video…', run: toggleRecording }] : []),
        ],
      },
      {
        label: 'Add',
        items: [
          { label: 'Room', key: 'R', run: () => pickAdd('room') },
          { label: 'Door', key: 'D', run: () => pickAdd('door'), disabled: !rooms },
          { label: 'Window', key: 'W', run: () => pickAdd('window'), disabled: !rooms },
          { label: 'Model…', key: 'M', run: () => pickAdd('model') },
          { divider: true },
          { label: 'Feature on a wall', run: () => pickAdd('feature'), disabled: !rooms },
          { label: 'Free plane', run: () => pickAdd('plane') },
          { label: 'Tiling material…', run: () => pickStep('details') },
        ],
      },
      {
        label: 'Scan',
        items: [
          { label: 'Scan settings', run: () => pickStep('scan'), disabled: !sc },
          { label: 'Auto room from scan', run: autoRoom, disabled: !act?.walls },
          { divider: true },
          { label: 'Y up (ARKit, most apps)', checked: act?.upAxis === 'y', run: () => setUpAxis('y'), disabled: !act || busy },
          { label: 'Z up (LAS / CAD exports)', checked: act?.upAxis === 'z', run: () => setUpAxis('z'), disabled: !act || busy },
          { divider: true },
          { label: 'Turn ⟲ 90°', run: () => act && turnScan(act.id, 90), disabled: !act },
          { label: 'Turn ⟳ 90°', run: () => act && turnScan(act.id, -90), disabled: !act },
        ],
      },
      {
        label: 'Help',
        items: [
          { label: 'Keyboard shortcuts', key: '?', run: () => openHelp('keys') },
          { label: 'About SceneScheme', run: () => openHelp('about') },
          { label: 'Source on GitHub', href: 'https://github.com/pipebrain/scenescheme' },
        ],
      },
    ];
  });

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

<div class="app" class:playing={view === 'play'}>
  <header class="topbar" inert={view === 'play'}>
    <div class="brand">
      <img src="{import.meta.env.BASE_URL}logo.svg" alt="" />
      <div class="names">
        <span class="appname">SceneScheme</span>
        <input class="projname" value={store.project.name} aria-label="Project name" title="Project name" onchange={(e) => store.setName(e.currentTarget.value.trim() || 'Untitled')} />
      </div>
    </div>
    <MenuBar {menus} />

    <ol class="steps" aria-label="Workflow">
      {#each STEPS as st, i (st.id)}
        {@const current = step === st.id && !store.selection && !materialOpen}
        {@const done = stepDone(st.id)}
        <li>
          <button class="step" class:current class:here={step === st.id} aria-current={current ? 'step' : undefined} title={st.title} onclick={() => pickStep(st.id)}>
            <span class="num" class:done={done && step !== st.id}>{#if done && step !== st.id}<Icon name="check" size={12} />{:else}{i + 1}{/if}</span>
            {st.label}
          </button>
          {#if i < STEPS.length - 1}<span class="sep" aria-hidden="true"><Icon name="chevronRight" size={12} /></span>{/if}
        </li>
      {/each}
    </ol>

    <div class="actions">
      <button class="icon" onclick={() => store.undo()} disabled={!store.canUndo} title="Undo (⌘Z)" aria-label="Undo"><Icon name="undo" /></button>
      <button class="icon" onclick={() => store.redo()} disabled={!store.canRedo} title="Redo (⇧⌘Z)" aria-label="Redo"><Icon name="redo" /></button>
      <div class="segmented" role="group" aria-label="View">
        <button aria-pressed={view === 'orbit'} class:on={view === 'orbit'} onclick={() => viewer?.setView('orbit')} title="3D view">3D</button>
        <button aria-pressed={view === 'plan'} class:on={view === 'plan'} onclick={() => viewer?.setView('plan')} title="Plan view (P)">Plan</button>
        <button aria-pressed={view === 'wall'} class:on={view === 'wall'} onclick={openWallView} disabled={!store.project.rooms.length} title="Look straight at a wall to place doors and windows and pin photos (or double-click a wall in 3D)">Wall</button>
      </div>
      <button class="tonal play" onclick={startPlay} disabled={!store.project.rooms.length} title="Walk around with physics: push the models (Enter)"><Icon name="play" size={14} />Play</button>
      <button class="primary" onclick={() => pickStep('export')} title="Export the scene for Blender">Export</button>
    </div>
  </header>

  <aside class="outliner" aria-label="Scene" inert={view === 'play'}>
    <div class="scroll">
      <Outliner
        {scanShown}
        {materialOpen}
        {busy}
        onPickScan={showScan}
        onLocateScan={locateScan}
        onRemoveScan={removeScan}
        onAddScans={(f) => onFiles(f, true)}
        onAddRoom={() => pickAdd('room')}
        onAddModel={() => (libraryOpen = true)}
        onAddFeature={() => pickStep('details')}
        onAddMaterial={() => pickStep('details')}
        onPickMaterial={(id) => openMaterial(id)}
      />
    </div>
    <div class="storebox"><StorageLine ready={sessionReady} holdFree={!!materialOpen || busy} /></div>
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

    {#if view !== 'play' && viewer}
      <div class="viewname">
        <span>{viewName}</span>
        {#if view === 'plan'}
          <select bind:value={underlay} title="What to trace over in plan view" aria-label="Trace over">
            <option value="density">Trace over: wall map</option>
            <option value="points">Trace over: points</option>
            <option value="both">Trace over: both</option>
          </select>
        {:else if view === 'wall'}
          <select bind:value={wallBg} title="What the wall view shows behind the model" aria-label="Behind the model">
            <option value="scan">Behind: scan</option>
            <option value="density">Behind: density</option>
            <option value="both">Behind: both</option>
          </select>
        {/if}
      </div>

      <div class="palette" role="toolbar" aria-label="Tools">
        {#each gizmoTools as g (g.id)}
          <button class:active={tool === 'select' && gizmoMode === g.id} aria-pressed={tool === 'select' && gizmoMode === g.id} onclick={() => pickGizmo(g.id)} title={g.title} aria-label={g.title}>
            <Icon name={g.icon} />
          </button>
        {/each}
        <span class="rule" aria-hidden="true"></span>
        {#each addTools as t (t.id)}
          {@const on = t.id === 'model' ? libraryOpen || tool === 'place' : tool === t.id}
          <button class:active={on} aria-pressed={on} onclick={() => pickAddTool(t.id)} disabled={(t.id === 'door' || t.id === 'window' || t.id === 'paint') && !store.project.rooms.length} title={t.title} aria-label={t.title}>
            <Icon name={t.icon} />
          </button>
        {/each}
      </div>

      {#if tool === 'paint'}
        <PaintBar {paint} {picking} onPaint={(p) => ((paint = p), (picking = false))} onPicking={(on) => (picking = on)} />
      {/if}

      {#if surfaceHover && !readout}
        <div
          class="surfacechip"
          style:left="{surfaceHover.x + (surfaceHover.flipX ? -14 : 16)}px"
          style:top="{surfaceHover.y + (surfaceHover.flipY ? -12 : 18)}px"
          style:transform="translate({surfaceHover.flipX ? '-100%' : '0'}, {surfaceHover.flipY ? '-100%' : '0'})"
          aria-hidden="true"
        >
          <b>{surfaceHover.title}</b>
          <span>{surfaceHover.action}</span>
        </div>
      {/if}

      <div class="nav">
        {#if view === 'orbit'}<ViewGizmo {viewer} onAxis={viewAxis} onReset={() => viewer?.resetView()} />{/if}
        <div class="navbtns" role="toolbar" aria-label="View controls">
          <button class:active={projection === 'orthographic' && view === 'orbit'} aria-pressed={projection === 'orthographic' && view === 'orbit'} onclick={toggleProjection} title="Perspective / orthographic (5)" aria-label="Orthographic">
            <Icon name={projection === 'orthographic' && view === 'orbit' ? 'cubeFlat' : 'cube'} />
          </button>
          <button class:active={wallsMode !== 'up'} aria-pressed={wallsMode !== 'up'} onclick={() => setWalls(WALLS[wallsMode].next)} title="{WALLS[wallsMode].label} · click for {WALLS[WALLS[wallsMode].next].label.toLowerCase()} (C)" aria-label="Walls: {WALLS[wallsMode].label}"><Icon name={WALLS[wallsMode].icon} /></button>
          <button onclick={() => viewer?.frameAll()} title="Frame all (F / Home)" aria-label="Frame all"><Icon name="frameAll" /></button>
          <button onclick={frameSelected} title="Frame selected (.)" aria-label="Frame selected"><Icon name="frameSel" /></button>
          <button class:active={focusOn} aria-pressed={focusOn} onclick={toggleFocus} disabled={!hasSel && !focusOn} title="Focus: keep the selection, x-ray the rest (/)" aria-label="Focus on the selection"><Icon name="focus" /></button>
          <button class:active={scanLook !== 'hidden'} aria-pressed={scanLook !== 'hidden'} onclick={toggleScanShown} disabled={!scans.list.length} title={scanLook === 'hidden' ? 'Show the scan' : 'Hide the scan'} aria-label="Show the scan"><Icon name={scanLook === 'hidden' ? 'eyeOff' : 'eye'} /></button>
        </div>
      </div>
    {/if}

    {#if focusChip}
      <div class="focuschip" role="status">
        <span>Focus · the rest is x-rayed</span>
        <button onclick={toggleFocus} title="Leave focus (/)">Leave</button>
      </div>
    {/if}

    {#if wallsChip}
      <div class="wallschip" role="group" aria-label="Walls">
        {#each ['up', 'cutaway', 'down'] as const as m (m)}
          <button class:on={wallsMode === m} aria-pressed={wallsMode === m} onclick={() => setWalls(m)} title={WALLS[m].label}><Icon name={WALLS[m].icon} size={16} />{m === 'up' ? 'Up' : m === 'cutaway' ? 'Cutaway' : 'Down'}</button>
        {/each}
        <label title="How much of a cut wall is left standing">
          <span>Stub</span>
          <input type="range" min="0.05" max="1.5" step="0.05" bind:value={stubHeight} aria-label="Stub height" />
          <output>{Math.round(stubHeight * 100)} cm</output>
        </label>
      </div>
    {/if}

    {#if addMenu}
      <div class="addmenu" style="left: {addMenu.x}px; top: {addMenu.y}px" role="menu">
        <div class="title">Add</div>
        {#each addItems as item (item.id)}
          <button role="menuitem" onclick={() => pickAdd(item.id)}>{item.label} <kbd>{item.key}</kbd></button>
        {/each}
      </div>
    {/if}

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
        <span class="title">{wr ? `${wr.name} · ${wallName(wr, wallView.wall)} · ${wallFacing(wr, wallView.wall)}` : ''} <small>({wallView.wall + 1} of {wr?.outline.length})</small></span>
        <button onclick={() => editor?.stepWall(1)} title="Next wall (])">›</button>
        <label title="How much of the scan in front of the wall shows (furniture further out is hidden)">
          Depth <input type="range" min="5" max="150" step="5" bind:value={wallSlice} /> <output>{wallSlice} cm</output>
        </label>
        <button class:active={suggestOn} onclick={() => (suggestOn = !suggestOn)} title="Show the doors and windows the scan suggests (click one to add it)">Suggestions</button>
        <button class:active={photosOpen} onclick={() => (photosOpen = !photosOpen)} title="Photos on this wall">Photos</button>
      </div>
      {#if photosOpen && editor}
        {#key wallView.roomId + ':' + wallView.wall}
          <PhotoPanel wall={wallView} {editor} onClose={() => (photosOpen = false)} onError={(msg) => (error = msg)} />
        {/key}
      {/if}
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
        onCamera={() => play?.nextCamera()}
        onCapture={() => play?.capture()}
        recording={canRecord ? recording : null}
        onRecord={toggleRecording}
        fullscreen={canFullscreen ? fullscreen : null}
        onFullscreen={toggleFullscreen}
        message={error}
        {scanLook}
        hasScan={scans.list.length > 0}
        canMesh={scans.list.some((s) => s.textured)}
        onScanLook={(l) => (scanLook = l)}
      />
    {/if}
    {#if recording}
      <button class="recbadge" onclick={toggleRecording} title="Stop recording and save the video{view === 'play' ? ' (V)' : ''}">
        <span aria-live="polite">● REC {fmtTime(recSeconds)}</span> <span class="stop">■ Stop</span>
      </button>
    {/if}

    <div class="corner">
      {#if statsOn && view !== 'play'}
        <div class="stats" aria-label="Statistics">
          <div class="head">Statistics</div>
          <dl>
            <dt>Points shown</dt><dd>{fmt(scans.list.reduce((n, s) => n + s.shown, 0))}</dd>
            <dt>In the scans</dt><dd>{fmt(scans.list.reduce((n, s) => n + s.raw.positions.length / 3, 0))}</dd>
            {#if active}
              <dt>Analysis</dt><dd>{active.result.ms.toFixed(0)} ms (Rust → WASM)</dd>
              <dt>Thinning</dt><dd>{active.downsampleMs.toFixed(0)} ms · {voxelCm} cm voxels</dd>
            {/if}
            <dt>Rendering</dt><dd>{backend} · {fps} fps</dd>
            <dt>Model</dt><dd>{store.project.rooms.length} rooms · {store.project.objects.length} models</dd>
          </dl>
        </div>
      {/if}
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
          <button class="x" onclick={() => (missingNoticeClosed = true)} title="Close (the scan list still has it)">✕</button>
        </div>
      {/if}
    </div>
    {#if readout}
      <div class="readout" aria-live="polite">{readout}</div>
    {:else if hint && view !== 'play'}
      <div class="hintchip">{hint}</div>
    {/if}
  </main>

  <aside class="inspector panel" aria-label="Properties" inert={view === 'play'}>
    {#if materialOpen}
      {#key materialOpen}
        <MaterialPanel materialId={materialOpen} onClose={() => (materialOpen = null)} />
      {/key}
    {:else if store.selection?.featureId}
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
    {:else if store.selection?.objectId}
      <ObjectPanel showList={false} onDuplicate={() => editor?.duplicateSelection()} onOpenLibrary={() => (libraryOpen = true)} />
    {:else if store.selection?.roomId}
      <RoomPanel
        showList={false}
        onFaceWall={(id, w) => editor?.viewWall(id, w)}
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
      <SceneGraph onError={(msg) => (error = msg)} />
    {:else if step === 'scan'}
      <ScanPanel
        scanId={scanShown ?? scans.activeId}
        {busy}
        ready={!!viewer}
        bind:voxelCm
        bind:pointScale
        bind:scanLook
        bind:cutOn
        bind:cutHeight
        {samples}
        onSample={loadSample}
        onFiles={(f) => onFiles(f, true)}
        {onVoxelInput}
        onUpAxis={setUpAxis}
        onAutoRoom={autoRoom}
        onTurn={(deg) => active && turnScan(active.id, deg)}
      />
    {:else if step === 'room'}
      <section>
        <p class="kind">Step 2</p>
        <h2 class="title">Rooms</h2>
        <p class="note">Let SceneScheme find the walls in the scan, or trace the room by clicking its corners. Pick a room on the left to change it.</p>
        <button class="tonal" onclick={autoRoom} disabled={!active?.walls} title={active?.walls ? 'Find the walls in the scan' : 'Needs a scan'}>Auto room from scan</button>
        <button onclick={() => pickAdd('room')}>Trace a room <kbd>R</kbd></button>
      </section>
      <SceneGraph onError={(msg) => (error = msg)} />
    {:else if step === 'details'}
      <section>
        <p class="kind">Step 3</p>
        <h2 class="title">Details</h2>
        <p class="note">Add doors and windows (<kbd>D</kbd>, <kbd>W</kbd>), tiling materials, features such as a fireplace or a picture, and photos on walls in the wall view.</p>
        <button onclick={openWallView} disabled={!store.project.rooms.length}>Open the wall view</button>
      </section>
      <MaterialsList
        canCapture={scans.list.some((s) => s.textured)}
        openId={materialOpen}
        onOpen={(id) => openMaterial(id)}
        onCapture={captureMaterial}
        onError={(msg) => (error = msg)}
      />
      <SkyPanel onError={(msg) => (error = msg)} />
      <FeaturesList
        drawing={drawingFeature}
        onAddWall={addWallFeature}
        onAddFree={addFreeFeature}
        onCancel={() => editor?.cancelPhotoRect()}
      />
    {:else if step === 'furnish'}
      <ObjectPanel onDuplicate={() => editor?.duplicateSelection()} onOpenLibrary={() => (libraryOpen = true)} />
    {:else}
      <ExportPanel getScan={() => scans.exportPoints()} hasScan={scans.list.length > 0} getSkins={(id) => skins?.partsFor(id) ?? Promise.resolve([])} />
    {/if}
  </aside>

  <footer class="statusbar">
    <span class="msg" class:error={!!error} aria-live="polite">{error || status}</span>
    <span class="badge" class:warn={backend === 'WebGL2'} title="Rendering backend">{backend}</span>
    <button class="text" class:on={statsOn} aria-pressed={statsOn} onclick={() => (statsOn = !statsOn)} title="Points, timings and the scan's height histogram"><Icon name="stats" size={14} />Statistics</button>
  </footer>
</div>

<dialog class="help" bind:this={helpDialog} aria-label={helpPage === 'keys' ? 'Keyboard shortcuts' : 'About SceneScheme'}>
  <header>
    <h2>{helpPage === 'keys' ? 'Keyboard shortcuts' : 'About SceneScheme'}</h2>
    <button class="icon" onclick={() => helpDialog?.close()} aria-label="Close"><Icon name="close" /></button>
  </header>
  {#if helpPage === 'keys'}
    <div class="keys">
      <section>
        <h3>View</h3>
        <dl>
          <dt><kbd>1</kbd> <kbd>3</kbd> <kbd>7</kbd></dt><dd>Front, right, top (Ctrl: the other side)</dd>
          <dt><kbd>5</kbd></dt><dd>Perspective / orthographic</dd>
          <dt><kbd>F</kbd> <kbd>Home</kbd></dt><dd>Frame all</dd>
          <dt><kbd>.</kbd></dt><dd>Frame selected</dd>
          <dt><kbd>/</kbd></dt><dd>Focus: x-ray all but the selection</dd>
          <dt><kbd>C</kbd></dt><dd>Walls up, cutaway, down</dd>
          <dt><kbd>P</kbd></dt><dd>Plan view</dd>
          <dt><kbd>[</kbd> <kbd>]</kbd></dt><dd>Previous / next wall (wall view)</dd>
        </dl>
      </section>
      <section>
        <h3>Edit</h3>
        <dl>
          <dt><kbd>G</kbd> <kbd>R</kbd> <kbd>S</kbd></dt><dd>Move, rotate, scale</dd>
          <dt><kbd>⇧A</kbd></dt><dd>Add menu</dd>
          <dt><kbd>V</kbd> <kbd>D</kbd> <kbd>W</kbd></dt><dd>Select, door, window</dd>
          <dt><kbd>B</kbd></dt><dd>Paint (⇧-click: all walls, ⌥-click: pick up)</dd>
          <dt><kbd>M</kbd></dt><dd>Model library</dd>
          <dt><kbd>⌘D</kbd></dt><dd>Duplicate</dd>
          <dt><kbd>⌫</kbd></dt><dd>Delete</dd>
          <dt><kbd>⌘Z</kbd> <kbd>⇧⌘Z</kbd></dt><dd>Undo, redo</dd>
          <dt><kbd>Esc</kbd></dt><dd>Cancel, deselect (a wall: back to its room)</dd>
          <dt><kbd>Enter</kbd></dt><dd>Play (in play: <kbd>C</kbd> camera, <kbd>F</kbd> full screen, <kbd>V</kbd> record)</dd>
        </dl>
      </section>
    </div>
  {:else}
    <p>SceneScheme {__APP_VERSION__} turns iPhone LiDAR room scans into a simple, editable model for Blender. Everything runs in this browser: scans are never uploaded.</p>
    <p>MIT licensed. <a href="https://github.com/pipebrain/scenescheme" target="_blank" rel="noopener">Source on GitHub</a>.</p>
  {/if}
</dialog>
