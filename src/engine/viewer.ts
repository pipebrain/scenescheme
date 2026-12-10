import * as THREE from 'three/webgpu';
import { dot, float, instancedBufferAttribute, materialColor, max, mix, modelWorldMatrix, positionWorld, shapeCircle, step, uniform, vec3, vec4 } from 'three/tsl';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { buildRoom, createRoomMaterials, PART, roomColors, sharedWalls, type RoomMaterials } from './roomMesh';
import type { Alignment, Room, Vec2 } from '../model/types';
import type { WallMapResult } from './scan';
import type { SkyHooks } from './sky';
import { Cutaway } from './cutaway';

/** 'play': the camera belongs to the play session (see play/session.ts). 'wall': face-on to one wall. */
export type ViewMode = 'orbit' | 'plan' | 'wall' | 'play';
/** What the wall view shows behind the model: the scan (textured mesh or points), its density on the wall, or both. */
export type WallBackground = 'scan' | 'density' | 'both';

/** A wall's inner face, for the wall view: from `a` along `dir` for `length` metres; `normal` points out of the room. */
export interface WallFrame {
  a: Vec2;
  dir: Vec2;
  normal: Vec2;
  length: number;
  height: number;
}

/** How far the wall camera sits from the wall (only the slice near the wall is drawn). */
const WALL_CAM_DIST = 20;
export type ModelStyle = 'solid' | 'ghost' | 'hidden';
export type PlanUnderlay = 'density' | 'points' | 'both';
/** How scans show in the 3D and play views: points, a mesh scan's own textured triangles (points for scans without), or not at all. */
export type ScanLook = 'points' | 'mesh' | 'hidden';
/** The 3D view's projection. */
export type Projection = 'perspective' | 'orthographic';
/** Views straight along an axis (Blender's numpad views): `front` looks from +Z towards −Z, `right` from +X, `top` from above. */
export type AxisView = 'top' | 'bottom' | 'front' | 'back' | 'right' | 'left';
const AXIS_DIRS: Record<AxisView, [number, number, number]> = {
  // Straight up or down has no heading: a hair towards +Z keeps north (−Z) at the top, as in plan view.
  top: [0, 1, 1e-4],
  bottom: [0, -1, 1e-4],
  front: [0, 0, 1],
  back: [0, 0, -1],
  right: [1, 0, 0],
  left: [-1, 0, 0],
};
const OPPOSITE: Record<AxisView, AxisView> = { top: 'bottom', bottom: 'top', front: 'back', back: 'front', right: 'left', left: 'right' };
/** What focus mode keeps: everything tagged with this id (see the userData tags in roomMesh, objectLayer, features). */
export interface Focus {
  key: 'roomId' | 'objectId' | 'featureId';
  id: string;
  /** Scan points inside this box (world) stay at full strength. */
  box: THREE.Box3 | null;
}
/** Half the height of the orthographic 3D camera's frustum at zoom 1 (m). */
const ORTHO_HALF = 5;
/** Layer the scan meshes are also on, so bakeScan can draw them alone. */
const SCAN_LAYER = 7;


/** Render order: model < underlay < overlay (overlay draws on top in plan view). */
const ORDER = { underlay: 5, overlay: 10 } as const;

/**
 * Scene, cameras and rendering on three.js' WebGPU renderer (falls back to
 * WebGL2 automatically where WebGPU is unavailable).
 *
 * Frames: each scan arrives in its own *raw* frame. Its Alignment maps it into
 * the shared *world* frame (walls along X/Z, floor at y = 0) through the
 * transform of the scan's group. Everything the user models lives in world
 * coordinates.
 */
export class Viewer {
  readonly renderer: THREE.WebGPURenderer;
  readonly scene = new THREE.Scene();
  readonly perspective = new THREE.PerspectiveCamera(55, 1, 0.02, 500);
  readonly ortho = new THREE.OrthographicCamera(-5, 5, 5, -5, 0.1, 200);
  /** The wall view's camera: orthographic, looking straight at a wall's inner face. */
  readonly wallCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 30);
  /** The 3D view's camera when it's orthographic (it shares the orbit controls with `perspective`). */
  readonly orthoUser = new THREE.OrthographicCamera(-ORTHO_HALF, ORTHO_HALF, ORTHO_HALF, -ORTHO_HALF, -500, 500);
  backend: 'WebGPU' | 'WebGL2' = 'WebGPU';

  /** Editor overlays (handles, guides); drawn on top in plan view. */
  readonly overlay = new THREE.Group();
  /** Editor handles for the 3D view (corners, walls, openings); drawn on top there. */
  readonly overlay3d = new THREE.Group();
  /** Photos projected onto walls (see wallPhotos.ts): shown in the 3D, wall and play views. */
  readonly decals = new THREE.Group();
  /** The scan's colours on room surfaces (see scanSkin.ts): the 3D and play views only. */
  readonly skins = new THREE.Group();
  /** Feature planes (see features.ts). */
  readonly features = new THREE.Group();
  /** Bumped whenever a scan mesh is added, removed or moved (scan skins rebake). */
  scanMeshVersion = 0;
  /** Things hidden in the wall view so they don't cover the wall (placed models). */
  readonly wallHidden: THREE.Object3D[] = [];

  private orbit: OrbitControls;
  private planControls: OrbitControls;
  private wallControls: OrbitControls;
  private wallFrame: WallFrame | null = null;
  private slice = { front: 0.3, back: 0.15 };
  private wallBackground: WallBackground = 'scan';
  private wallUnder: THREE.Mesh | null = null;
  /** The section cut the user set (the wall view turns it off while it shows). */
  private userCut = 1e9;
  private view: ViewMode = 'orbit';
  private timer = new THREE.Timer();
  private frameCallbacks = new Set<() => void>();
  /** Seconds since the previous frame (capped at 0.1). */
  dt = 0;

  private cloudRoot = new THREE.Group();
  /** One group per scan (transform = alignment) holding its point sprite. */
  private clouds = new Map<string, { group: THREE.Group; points: THREE.Sprite | null; positions: Float32Array | null; mesh: THREE.Object3D | null }>();
  private pointSize = uniform(0.02);
  /**
   * three.js sizes points by distance only for perspective cameras; for orthographic ones it reads
   * the size as pixels. This turns metres into pixels there (1 for perspective), set every frame.
   */
  private orthoPointScale = uniform(1);
  /** World-space height above which points and walls are discarded (section cut). */
  private cutY = uniform(1e9);
  /** Dollhouse walls: walls facing the camera drop to a stub (see cutaway.ts). */
  readonly cutaway = new Cutaway();
  /** Play's dollhouse camera is on: walls are cut away in play too (down if the 3D view has them down, else cutaway). */
  dollhouse = false;
  private grid: THREE.GridHelper;

  private modelRoot = new THREE.Group();
  private mats: RoomMaterials;
  /** Materials per set of room colours (rooms with the same colours share them). */
  private roomMats = new Map<string, RoomMaterials>();
  /** Wall materials in the colours of walls with their own, by colour. */
  private wallTints = new Map<string, THREE.Material>();
  private sun: THREE.DirectionalLight;
  private hemi: THREE.HemisphereLight;
  private shadows = true;
  private modelStyle: ModelStyle = 'solid';
  private underlays: THREE.Mesh[] = [];
  private underlayMode: PlanUnderlay = 'density';
  private scanLook: ScanLook = 'points';
  private projection: Projection = 'perspective';
  /** The axis the 3D view is looking along, if it was snapped to one (orbiting away clears it). */
  private snapped: { axis: AxisView; dir: THREE.Vector3 } | null = null;
  /** Orthographic only because of an axis view: orbiting away goes back to perspective (Blender's auto perspective). */
  private autoOrtho = false;
  /** The sky in play (see sky.ts). */
  private sky: SkyHooks | null = null;
  private skyCam = new THREE.PerspectiveCamera();
  /** The 3D view as it was when play started, to go back to when play is stopped with Esc. */
  private prePlay: { projection: Projection; snapped: { axis: AxisView; dir: THREE.Vector3 } | null; autoOrtho: boolean; target: THREE.Vector3; dir: THREE.Vector3; d: number } | null = null;
  /** A camera move under way (axis views, framing): eased over `dur` seconds. */
  private flight: { t: number; dur: number; t0: THREE.Vector3; t1: THREE.Vector3; d0: THREE.Vector3; turn: THREE.Quaternion; r0: number; r1: number } | null = null;
  private focus: Focus | null = null;
  private focusOn = uniform(0);
  private focusMin = uniform(new THREE.Vector3());
  private focusMax = uniform(new THREE.Vector3());
  private focusBg = uniform(new THREE.Color(0x15171c));
  /** What everything outside the focus is drawn with (swapped in for the render only). */
  private ghostMat: THREE.MeshBasicNodeMaterial;

  onViewChange: (mode: ViewMode) => void = () => {};

  private constructor(readonly container: HTMLElement) {
    this.renderer = new THREE.WebGPURenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    // Keeps bright walls under the key light from clipping to flat white, and
    // leaves colours (scan-sampled walls, model textures) close to their own.
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    container.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(0x15171c);
    this.perspective.position.set(4, 3, 5);

    this.grid = new THREE.GridHelper(40, 80, 0x3b4252, 0x262a33);
    this.grid.position.y = -0.002;
    this.scene.add(this.grid, this.cloudRoot, this.modelRoot, this.cutaway.cap, this.skins, this.decals, this.features, this.overlay, this.overlay3d);
    this.overlay.renderOrder = ORDER.overlay;

    // Sky/ground fill, plus a key light from high up (like daylight through a
    // skylight, or a ceiling light) that casts shadows; the environment map
    // (set up in create) adds soft reflections so metal and gloss read right.
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x5a5048, 1.0);
    this.sun = new THREE.DirectionalLight(0xfff6ea, 2.2);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.02;
    this.scene.add(this.hemi, this.sun, this.sun.target);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.mats = createRoomMaterials();
    this.styleRoomMaterials(this.mats);

    // 3D orbit
    this.orbit = new OrbitControls(this.perspective, this.renderer.domElement);
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.12;
    this.orbit.screenSpacePanning = true;
    // Grabbing the view ends a camera move under way.
    this.orbit.addEventListener('start', () => (this.flight = null));
    this.orthoUser.position.set(4, 3, 5);

    this.ghostMat = new THREE.MeshBasicNodeMaterial({ color: 0xb4bfd6, transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
    this.ghostMat.opacityNode = this.keep().mul(0.07);

    // Plan: top-down orthographic, north (-Z) up. The left button belongs to the editor.
    this.ortho.up.set(0, 0, -1);
    this.ortho.position.set(0, 50, 0);
    this.ortho.lookAt(0, 0, 0);
    this.planControls = new OrbitControls(this.ortho, this.renderer.domElement);
    this.planControls.enableRotate = false;
    this.planControls.screenSpacePanning = true;
    this.planControls.zoomToCursor = true;
    this.planControls.mouseButtons = { LEFT: -1 as THREE.MOUSE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
    this.planControls.enabled = false;

    // Wall: like plan, but facing a wall. Panning and zooming only.
    this.wallControls = new OrbitControls(this.wallCam, this.renderer.domElement);
    this.wallControls.enableRotate = false;
    this.wallControls.screenSpacePanning = true;
    this.wallControls.zoomToCursor = true;
    this.wallControls.mouseButtons = { LEFT: -1 as THREE.MOUSE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
    this.wallControls.enabled = false;

    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
  }

  static async create(container: HTMLElement): Promise<Viewer> {
    const v = new Viewer(container);
    await v.renderer.init();
    try {
      const pmrem = new THREE.PMREMGenerator(v.renderer);
      v.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      v.scene.environmentIntensity = 0.45;
    } catch (e) {
      console.warn('No environment lighting', e);
    }
    // `isWebGPUBackend` is set on the WebGPU backend only.
    v.backend = (v.renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'WebGPU' : 'WebGL2';
    v.renderer.setAnimationLoop(() => v.frame());
    return v;
  }

  get camera(): THREE.Camera {
    return this.view === 'plan' ? this.ortho : this.view === 'wall' ? this.wallCam : this.view === 'orbit' ? this.orbitCam : this.perspective;
  }

  /** The 3D view's camera: perspective or orthographic. */
  private get orbitCam(): THREE.PerspectiveCamera | THREE.OrthographicCamera {
    return this.projection === 'orthographic' ? this.orthoUser : this.perspective;
  }

  get viewMode(): ViewMode {
    return this.view;
  }

  /** Run `fn` every frame before rendering. Returns an unsubscribe function. */
  onFrame(fn: () => void) {
    this.frameCallbacks.add(fn);
    return () => this.frameCallbacks.delete(fn);
  }

  // ---------------------------------------------------------------- points

  private cloud(id: string) {
    let c = this.clouds.get(id);
    if (!c) {
      c = { group: new THREE.Group(), points: null, positions: null, mesh: null };
      c.group.name = `scan ${id}`;
      c.group.userData.scanId = id; // the sky room's scan is drawn with it
      this.cloudRoot.add(c.group);
      this.clouds.set(id, c);
    }
    return c;
  }

  /** Replace a scan's displayed points (raw frame). Positions/colors are packed XYZ / RGB (0..1). */
  setCloud(id: string, positions: Float32Array | null, colors: Float32Array | null) {
    const c = this.cloud(id);
    if (c.points) {
      c.group.remove(c.points);
      c.points.geometry.dispose();
      (c.points.material as THREE.Material).dispose();
      c.points = null;
    }
    c.positions = positions;
    if (!positions || positions.length === 0) return;

    const material = new THREE.PointsNodeMaterial({ sizeAttenuation: true, transparent: false, depthWrite: true });
    const pos = instancedBufferAttribute(new THREE.InstancedBufferAttribute(positions, 3)) as unknown as THREE.Node<'vec3'>;
    material.positionNode = pos;
    // In focus mode the points outside the focus shrink, so they no longer hide it.
    material.sizeNode = this.pointSize.mul(this.orthoPointScale).mul(mix(float(0.3), float(1), this.focusKeep(modelWorldMatrix.mul(vec4(pos, 1)).xyz as unknown as THREE.Node<'vec3'>)));
    // Round splats, plus the section cut: alpha drops to 0 above cutY and alphaTest discards.
    material.opacityNode = (shapeCircle() as unknown as THREE.Node<'float'>).mul(this.keep(modelWorldMatrix.mul(vec4(pos, 1)).xyz as unknown as THREE.Node<'vec3'>));
    material.alphaTest = 0.5;
    let base: THREE.Node<'vec3'>;
    if (colors && colors.length === positions.length) {
      base = instancedBufferAttribute(new THREE.InstancedBufferAttribute(colors, 3)) as unknown as THREE.Node<'vec3'>;
    } else {
      material.color = new THREE.Color(0xc8ccd4);
      base = materialColor.rgb as unknown as THREE.Node<'vec3'>;
    }
    material.colorNode = this.focusTint(base, modelWorldMatrix.mul(vec4(pos, 1)).xyz as unknown as THREE.Node<'vec3'>) as unknown as typeof material.colorNode;

    const sprite = new THREE.Sprite(material);
    sprite.count = positions.length / 3;
    sprite.frustumCulled = false; // the sprite's own bounds know nothing about the instances
    c.points = sprite;
    c.group.add(sprite);
    this.updateVisibility();
  }

  /**
   * A mesh scan's own triangles (raw frame), shown unlit: in the wall view,
   * where they're much sharper than points, and in 3D and play when the scan
   * look is 'mesh'. Replaces (and frees) any earlier one.
   */
  setScanMesh(id: string, mesh: THREE.Object3D | null) {
    const c = this.cloud(id);
    if (c.mesh) {
      c.group.remove(c.mesh);
      c.mesh.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        m.geometry.dispose();
        const mat = m.material as THREE.MeshBasicNodeMaterial;
        mat.map?.dispose();
        mat.dispose();
      });
      c.mesh = null;
      this.scanMeshVersion++;
    }
    if (!mesh) return;
    mesh.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const old = (Array.isArray(m.material) ? m.material[0] : m.material) as THREE.MeshStandardMaterial;
      m.material = new THREE.MeshBasicNodeMaterial({
        map: old?.map ?? null,
        color: old?.color ?? new THREE.Color(1, 1, 1),
        vertexColors: !!m.geometry.getAttribute('color'),
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      // The section cut, as for the points (the wall view turns the cut off).
      (m.material as THREE.MeshBasicNodeMaterial).opacityNode = this.keep();
      (m.material as THREE.MeshBasicNodeMaterial).alphaTest = 0.5;
      (m.material as THREE.MeshBasicNodeMaterial).colorNode = this.focusTint(materialColor.rgb as unknown as THREE.Node<'vec3'>, positionWorld as unknown as THREE.Node<'vec3'>) as unknown as THREE.Node<'vec3'>;
      old?.dispose?.();
      m.castShadow = m.receiveShadow = false;
      m.frustumCulled = false;
      m.layers.enable(SCAN_LAYER);
    });
    mesh.name = 'scan mesh';
    c.mesh = mesh;
    c.group.add(mesh);
    this.scanMeshVersion++;
    this.updateVisibility();
  }

  /** Remove a scan's points. */
  removeCloud(id: string) {
    this.setScanMesh(id, null);
    this.setCloud(id, null, null);
    const c = this.clouds.get(id);
    if (c) this.cloudRoot.remove(c.group);
    this.clouds.delete(id);
  }

  /** Remove every scan. */
  clearClouds() {
    for (const id of [...this.clouds.keys()]) this.removeCloud(id);
  }

  /** Point diameter in metres (perspective views shrink it with distance, orthographic ones by zoom). */
  setPointSize(metres: number) {
    this.pointSize.value = metres;
  }

  /** How scans show in the 3D and play views (plan and wall views have their own). */
  setScanLook(look: ScanLook) {
    this.scanLook = look;
    this.updateVisibility();
  }

  /** Some loaded scan has its own triangles (a mesh scan). */
  get hasScanMesh(): boolean {
    for (const c of this.clouds.values()) if (c.mesh) return true;
    return false;
  }

  private bakeTarget: THREE.RenderTarget | null = null;

  /**
   * Draw only the scan meshes through `cam` into a `w` × `h` half-float
   * target (with `material` in place of theirs, if given) and read it back.
   */
  private async renderScan(cam: THREE.Camera, w: number, h: number, material?: THREE.Material): Promise<{ px: Uint16Array; stride: number; flip: boolean } | null> {
    const meshes = [...this.clouds.values()].filter((c) => c.mesh);
    if (!meshes.length) return null;
    if (!this.bakeTarget) this.bakeTarget = new THREE.RenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: true });
    const rt = this.bakeTarget;
    if (rt.width !== w || rt.height !== h) rt.setSize(w, h);
    cam.layers.set(SCAN_LAYER);
    const vis = meshes.map((c) => c.mesh!.visible);
    const swapped: [THREE.Mesh, THREE.Material | THREE.Material[]][] = [];
    if (material)
      for (const c of meshes)
        c.mesh!.traverse((o) => {
          const m = o as THREE.Mesh;
          if (m.isMesh) (swapped.push([m, m.material]), (m.material = material));
        });
    const rootVis = this.cloudRoot.visible;
    const bg = this.scene.background;
    const cut = this.cutY.value;
    const clear = this.renderer.getClearColor(new THREE.Color());
    const clearAlpha = this.renderer.getClearAlpha();
    const prevTarget = this.renderer.getRenderTarget();
    try {
      for (const c of meshes) c.mesh!.visible = true;
      this.cloudRoot.visible = true;
      this.scene.background = null;
      this.cutY.value = 1e9;
      this.cutaway.on.value = 0;
      this.renderer.setClearColor(0x000000, 0);
      this.renderer.setRenderTarget(rt);
      this.renderer.clear();
      this.renderer.render(this.scene, cam);
    } finally {
      this.renderer.setRenderTarget(prevTarget);
      this.renderer.setClearColor(clear, clearAlpha);
      this.cutY.value = cut;
      this.scene.background = bg;
      this.cloudRoot.visible = rootVis;
      meshes.forEach((c, i) => (c.mesh!.visible = vis[i]));
      for (const [m, mat] of swapped) m.material = mat;
    }
    const px = (await this.renderer.readRenderTargetPixelsAsync(rt, 0, 0, w, h)) as Uint16Array;
    // WebGPU reads rows top first, WebGL bottom first.
    return { px, stride: px.length / h, flip: this.backend !== 'WebGPU' };
  }

  /**
   * Draw only the scan meshes through `cam` into a `w` × `h` image and read it
   * back: sRGB RGBA bytes, row 0 at the top, alpha 0 where no scan was drawn.
   * Null without a mesh scan. Used to copy the scan's colours onto surfaces.
   */
  async bakeScan(cam: THREE.Camera, w: number, h: number): Promise<Uint8ClampedArray | null> {
    const r = await this.renderScan(cam, w, h);
    if (!r) return null;
    const { px, stride, flip } = r;
    const out = new Uint8ClampedArray(w * h * 4);
    const enc = (lin: number) => 255 * (lin <= 0.0031308 ? lin * 12.92 : 1.055 * Math.pow(lin, 1 / 2.4) - 0.055);
    const half = THREE.DataUtils.fromHalfFloat;
    // Linear half floats to sRGB bytes.
    for (let j = 0; j < h; j++) {
      const src = (flip ? h - 1 - j : j) * stride;
      for (let i = 0; i < w; i++) {
        const s = src + i * 4, o = (j * w + i) * 4;
        const a = half(px[s + 3]);
        if (a < 0.5) continue;
        out[o] = enc(Math.min(1, Math.max(0, half(px[s]))));
        out[o + 1] = enc(Math.min(1, Math.max(0, half(px[s + 1]))));
        out[o + 2] = enc(Math.min(1, Math.max(0, half(px[s + 2]))));
        out[o + 3] = 255;
      }
    }
    return out;
  }

  private heightMat: { mat: THREE.MeshBasicNodeMaterial; origin: { value: THREE.Vector3 }; axis: { value: THREE.Vector3 } } | null = null;

  /**
   * How far the nearest scan surface is out of the plane through `origin`
   * with normal `axis`, seen through `cam` (an orthographic camera looking
   * down −axis): metres, row 0 at the top, NaN where no scan was drawn.
   * Null without a mesh scan. Used for features' relief.
   */
  async bakeScanHeight(cam: THREE.Camera, w: number, h: number, origin: THREE.Vector3, axis: THREE.Vector3): Promise<Float32Array | null> {
    if (!this.heightMat) {
      const o = uniform(new THREE.Vector3()), ax = uniform(new THREE.Vector3(0, 0, 1));
      const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, toneMapped: false, fog: false });
      // The output is clamped at 0: out of the plane in red, into it in green.
      const d = dot(positionWorld.sub(o), ax);
      mat.colorNode = vec4(max(d, 0), max(d.negate(), 0), 0, 1);
      this.heightMat = { mat, origin: o as unknown as { value: THREE.Vector3 }, axis: ax as unknown as { value: THREE.Vector3 } };
    }
    this.heightMat.origin.value.copy(origin);
    this.heightMat.axis.value.copy(axis).normalize();
    const r = await this.renderScan(cam, w, h, this.heightMat.mat);
    if (!r) return null;
    const { px, stride, flip } = r;
    const half = THREE.DataUtils.fromHalfFloat;
    const out = new Float32Array(w * h).fill(NaN);
    for (let j = 0; j < h; j++) {
      const src = (flip ? h - 1 - j : j) * stride;
      for (let i = 0; i < w; i++) {
        const s = src + i * 4;
        if (half(px[s + 3]) >= 0.5) out[j * w + i] = half(px[s]) - half(px[s + 1]);
      }
    }
    return out;
  }

  /** Map a scan from its raw frame into the world frame. */
  setCloudAlignment(id: string, a: Alignment) {
    const g = this.cloud(id).group;
    g.rotation.set(0, THREE.MathUtils.degToRad(a.yawDeg), 0);
    g.position.set(a.offsetX, -a.floor, a.offsetZ);
  }

  /** Hide everything higher than `metres` above the floor, or pass null to show all. */
  setSectionCut(metres: number | null) {
    this.userCut = metres === null ? 1e9 : metres;
    if (this.view !== 'wall') this.cutY.value = this.userCut;
  }

  /** Where the 3D view's camera orbits about (world). */
  get orbitTarget(): THREE.Vector3 {
    return this.orbit.target.clone();
  }

  /**
   * 1 where a fragment at `world` (default: the fragment's own position)
   * shows, 0 where the section cut or the cutaway takes it away: every layer
   * on the model (wall photos, scan textures, materials, features) multiplies
   * its opacity by this, so they all cut as the walls do.
   */
  keep(world: THREE.Node<'vec3'> = positionWorld as unknown as THREE.Node<'vec3'>): THREE.Node<'float'> {
    return this.cutaway.keep(world, this.cutY as unknown as THREE.Node<'float'>);
  }

  /** Is the point not drawn (above the section cut, or cut away)? What isn't drawn can't be clicked. */
  readonly hidden = (p: THREE.Vector3): boolean => p.y > (this.cutY.value as number) || this.cutaway.hides(p.x, p.y, p.z);

  /** How high a room's wall stands in this view (the cutaway stub, the section cut, or its height). */
  wallTop(room: Room, wall: number): number {
    const top = Math.min(room.height, this.cutY.value as number);
    return this.cutaway.isCut(room.id, wall) ? Math.min(top, this.cutaway.stub.value as number) : top;
  }

  /** Height of the section cut (a huge number when it is off). */
  get sectionCut(): number {
    return this.cutY.value as number;
  }

  // ----------------------------------------------------------------- model

  setRooms(rooms: Room[], selectedId: string | undefined) {
    for (const child of [...this.modelRoot.children]) {
      this.modelRoot.remove(child);
      child.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    }
    this.cutaway.setRooms(rooms);
    const shares = sharedWalls(rooms);
    const used = new Set<string>();
    const byId = new Map(rooms.map((r) => [r.id, r]));
    const usedTints = new Set<string>();
    /** A wall with its own colour gets a material in it (shared by colour). */
    const ownWall = (r: Room, i: number) => {
      const hex = r.wallInfo?.[i]?.color;
      if (!hex || hex === roomColors(r).walls) return undefined;
      usedTints.add(hex);
      return this.wallTint(hex);
    };
    const neighbourWall = (id: string, wall: number) => {
      const n = byId.get(id);
      if (!n) return undefined;
      const { key, mats } = this.matsFor(n);
      used.add(key);
      return ownWall(n, wall) ?? mats.wall;
    };
    for (const r of rooms) {
      const { key, mats } = this.matsFor(r);
      used.add(key);
      const g = buildRoom(r, mats, r.id === selectedId, { share: shares.get(r.id), neighbourWall, wallMaterial: (i) => ownWall(r, i) });
      g.traverse((o) => {
        const part = o.name;
        o.castShadow = part === PART.walls; // not ceilings: light comes in from above
        o.receiveShadow = part !== PART.glass;
      });
      this.modelRoot.add(g);
    }
    for (const [key, m] of this.roomMats) {
      if (used.has(key)) continue;
      for (const x of [m.wall, m.floor, m.ceiling]) x.dispose();
      this.roomMats.delete(key);
    }
    for (const [hex, m] of this.wallTints) {
      if (usedTints.has(hex)) continue;
      m.dispose();
      this.wallTints.delete(hex);
    }
    this.fitShadow();
    this.updateVisibility();
  }

  /** Materials in a room's colours (cloned from the defaults, styled like them). */
  private matsFor(room: Room): { key: string; mats: RoomMaterials } {
    const c = roomColors(room);
    const key = `${c.walls}/${c.floor}/${c.ceiling}`;
    let mats = this.roomMats.get(key);
    if (!mats) {
      const tint = (m: THREE.Material, hex: string) => {
        const k = m.clone() as THREE.MeshStandardNodeMaterial;
        k.color.set(hex);
        return k;
      };
      mats = { ...this.mats, wall: tint(this.mats.wall, c.walls), floor: tint(this.mats.floor, c.floor), ceiling: tint(this.mats.ceiling, c.ceiling) };
      this.styleRoomMaterials(mats);
      this.roomMats.set(key, mats);
    }
    return { key, mats };
  }

  /** A wall material in a wall's own colour. */
  private wallTint(hex: string): THREE.Material {
    let m = this.wallTints.get(hex);
    if (!m) {
      const k = this.mats.wall.clone() as THREE.MeshStandardNodeMaterial;
      k.color.set(hex);
      this.styleSurfaces([[k, true]]);
      this.wallTints.set(hex, k);
      m = k;
    }
    return m;
  }

  /** Apply the section cut and the model style (solid / ghost) to a set of room materials. */
  private styleRoomMaterials(m: RoomMaterials) {
    this.styleSurfaces([
      [m.wall, true],
      [m.wallSelected, true],
      [m.ceiling, true],
      [m.floor, false], // the floor is at y = 0: never cut
    ]);
    // Ceilings go altogether in the cutaway, as in a dollhouse.
    const ceiling = m.ceiling as THREE.MeshStandardNodeMaterial;
    ceiling.opacityNode = this.keep().mul(float(1).sub(this.cutaway.on)).mul(ceiling.opacity);
    const glass = m.glass as THREE.MeshStandardNodeMaterial;
    glass.opacityNode = this.keep().mul(glass.opacity);
    glass.alphaTest = 0.5 * glass.opacity;
  }

  /** Section cut (when `cut`) and model style on surface materials. */
  private styleSurfaces(parts: [THREE.Material, boolean][]) {
    const ghost = this.modelStyle === 'ghost';
    for (const [mat, cut] of parts) {
      const nm = mat as THREE.MeshStandardNodeMaterial;
      nm.transparent = ghost;
      nm.opacity = ghost ? 0.35 : 1;
      nm.depthWrite = !ghost;
      nm.alphaTest = ghost ? 0.1 : 0.5;
      if (cut) {
        // Same section cut as the scan: discard fragments above cutY.
        nm.opacityNode = this.keep().mul(nm.opacity);
        // What's cut doesn't cast a shadow either (the shadow pass ignores opacity).
        nm.maskShadowNode = this.keep().greaterThan(0.5);
        nm.side = THREE.DoubleSide; // cut walls show their inner faces
      }
      nm.needsUpdate = true;
    }
  }

  /** Shadows on or off (they cost a second render of the scene from the light). */
  setShadows(on: boolean) {
    this.shadows = on;
    this.sun.castShadow = on && this.modelStyle === 'solid';
  }

  /** Point the key light at the model and size its shadow camera to cover it. */
  private fitShadow() {
    const box = this.modelRoot.children.length ? new THREE.Box3().setFromObject(this.modelRoot) : new THREE.Box3(new THREE.Vector3(-3, 0, -3), new THREE.Vector3(3, 2.5, 3));
    const c = box.getCenter(new THREE.Vector3());
    const r = Math.max(2, box.getSize(new THREE.Vector3()).length() / 2 + 0.5);
    const dir = new THREE.Vector3(0.35, 1, 0.5).normalize();
    this.sun.target.position.copy(c);
    this.sun.position.copy(c).addScaledVector(dir, r * 2);
    const cam = this.sun.shadow.camera;
    cam.left = cam.bottom = -r;
    cam.right = cam.top = r;
    cam.near = 0.1;
    cam.far = r * 4;
    cam.updateProjectionMatrix();
  }

  setModelStyle(style: ModelStyle) {
    this.modelStyle = style;
    this.styleRoomMaterials(this.mats);
    for (const m of this.roomMats.values()) this.styleRoomMaterials(m);
    this.styleSurfaces([...this.wallTints.values()].map((m) => [m, true]));
    this.sun.castShadow = this.shadows && style === 'solid';
    this.updateVisibility();
  }

  // -------------------------------------------------------------- underlay

  /** Top-down wall density images (one per scan), shown under the plan editor. */
  setWallMaps(maps: WallMapResult[]) {
    for (const u of this.underlays) {
      this.scene.remove(u);
      u.geometry.dispose();
      const mat = u.material as THREE.MeshBasicNodeMaterial;
      mat.map?.dispose();
      mat.dispose();
    }
    this.underlays = [];
    for (const m of maps) if (m.width > 0) this.addWallMap(m);
    this.updateVisibility();
  }

  private addWallMap(map: WallMapResult) {
    const { width: w, height: h } = map;
    const rgba = new Uint8Array(w * h * 4);
    // Plane v = 0 is at max z after the -90 degree tilt, so flip rows.
    for (let j = 0; j < h; j++) {
      const src = (h - 1 - j) * w;
      for (let i = 0; i < w; i++) {
        const d = map.density[src + i];
        const o = (j * w + i) * 4;
        rgba[o] = 120 + (d >> 1);
        rgba[o + 1] = 190 + (d >> 2);
        rgba[o + 2] = 255;
        rgba[o + 3] = d === 0 ? 0 : 40 + Math.round(d * 0.84);
      }
    }
    const tex = new THREE.DataTexture(rgba, w, h, THREE.RGBAFormat);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.needsUpdate = true;

    const sizeX = w * map.cell;
    const sizeZ = h * map.cell;
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(sizeX, sizeZ),
      new THREE.MeshBasicNodeMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }),
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(map.originX + sizeX / 2, 0.003, map.originZ + sizeZ / 2);
    mesh.renderOrder = ORDER.underlay;
    this.underlays.push(mesh);
    this.scene.add(mesh);
  }

  setPlanUnderlay(mode: PlanUnderlay) {
    this.underlayMode = mode;
    this.updateVisibility();
  }

  private updateVisibility() {
    const plan = this.view === 'plan';
    const wall = this.view === 'wall';
    const wallScan = wall && this.wallBackground !== 'density';
    const look = this.scanLook;
    for (const c of this.clouds.values()) {
      // The wall view shows a mesh scan's triangles instead of its points; so
      // do 3D and play with the 'mesh' look. Plan view keeps the points.
      const meshHere = !!c.mesh && (wall ? wallScan : !plan && look === 'mesh');
      if (c.points) c.points.visible = wall ? wallScan && !c.mesh : plan ? look !== 'hidden' && this.underlayMode !== 'density' : look !== 'hidden' && !meshHere;
      if (c.mesh) c.mesh.visible = meshHere;
    }
    for (const u of this.underlays) u.visible = plan && this.underlayMode !== 'points';
    if (this.wallUnder) this.wallUnder.visible = wall && this.wallBackground !== 'scan';
    this.overlay.visible = plan;
    this.overlay3d.visible = this.view === 'orbit' || wall;
    this.grid.visible = !wall;
    for (const o of this.wallHidden) o.visible = !wall;
    this.decals.visible = wall || (!plan && this.modelStyle !== 'hidden');
    this.skins.visible = !wall && !plan && this.modelStyle !== 'hidden';
    this.features.visible = wall || (!plan && this.modelStyle !== 'hidden');
    this.modelRoot.visible = this.modelStyle !== 'hidden' && !wall;
    // In plan view show walls only, so the underlay stays readable inside rooms.
    for (const room of this.modelRoot.children) {
      for (const part of room.children) {
        part.visible = !plan || part.name === PART.walls;
      }
    }
  }

  // ---------------------------------------------------------------- picking

  private ray = new THREE.Raycaster();

  /** Where a pointer position (client px) hits the horizontal plane y = `height`. */
  pickFloor(clientX: number, clientY: number, height = 0): { x: number; z: number } | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.ray.setFromCamera(ndc, this.camera);
    const hit = this.ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -height), new THREE.Vector3());
    return hit ? { x: hit.x, z: hit.z } : null;
  }

  /** The camera ray through a pointer position (client px). */
  rayAt(clientX: number, clientY: number): THREE.Ray {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.ray.setFromCamera(ndc, this.camera);
    return this.ray.ray.clone();
  }

  /** Size of one screen pixel in metres at a world point (for things drawn at a fixed size on screen). */
  pixelSizeAt(p: THREE.Vector3): number {
    const h = this.renderer.domElement.clientHeight || 1;
    if (this.view === 'plan') return (this.ortho.top - this.ortho.bottom) / this.ortho.zoom / h;
    if (this.view === 'wall') return (this.wallCam.top - this.wallCam.bottom) / this.wallCam.zoom / h;
    if (this.camera === this.orthoUser) return (this.orthoUser.top - this.orthoUser.bottom) / this.orthoUser.zoom / h;
    const cam = this.perspective;
    const d = p.clone().sub(cam.position).dot(cam.getWorldDirection(new THREE.Vector3()));
    return (2 * Math.max(d, 0.05) * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2))) / h;
  }

  /** Size of one screen pixel in metres at the floor (plan view). */
  worldPerPixel(): number {
    const h = this.renderer.domElement.clientHeight || 1;
    if (this.view === 'plan') return (this.ortho.top - this.ortho.bottom) / this.ortho.zoom / h;
    if (this.view === 'wall') return (this.wallCam.top - this.wallCam.bottom) / this.wallCam.zoom / h;
    if (this.camera === this.orthoUser) return (this.orthoUser.top - this.orthoUser.bottom) / this.orthoUser.zoom / h;
    const d = this.perspective.position.distanceTo(this.orbit.target);
    return (2 * d * Math.tan(THREE.MathUtils.degToRad(this.perspective.fov / 2))) / h;
  }

  /** World point -> pixel position inside the canvas (`behind`: the point is behind the camera). */
  toScreen(x: number, y: number, z: number): { x: number; y: number; behind: boolean } {
    const v = new THREE.Vector3(x, y, z).project(this.camera);
    const el = this.renderer.domElement;
    return { x: ((v.x + 1) / 2) * el.clientWidth, y: ((1 - v.y) / 2) * el.clientHeight, behind: v.z > 1 };
  }

  // ---------------------------------------------------------------- camera

  /** World-space bounds of what's in the scene (scan and/or rooms). */
  private contentBounds(): THREE.Box3 {
    const box = new THREE.Box3();
    this.cloudRoot.updateMatrixWorld(true);
    const v = new THREE.Vector3();
    for (const c of this.clouds.values()) {
      const p = c.positions;
      if (!p) continue;
      const m = c.group.matrixWorld;
      // Every 7th point is plenty for a framing box.
      for (let i = 0; i < p.length; i += 21) box.expandByPoint(v.set(p[i], p[i + 1], p[i + 2]).applyMatrix4(m));
    }
    if (this.modelRoot.children.length) box.union(new THREE.Box3().setFromObject(this.modelRoot));
    if (box.isEmpty()) box.set(new THREE.Vector3(-3, 0, -3), new THREE.Vector3(3, 2.5, 3));
    return box;
  }

  /** Frame everything: from an elevated three-quarter view, or from straight above in plan. */
  frameAll(animate = true) {
    if (this.view === 'wall') {
      if (this.wallFrame) this.setWallFrame(this.wallFrame);
      return;
    }
    const box = this.contentBounds();
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    if (this.view === 'plan') {
      this.planControls.target.set(center.x, 0, center.z);
      this.ortho.position.set(center.x, 50, center.z);
      const aspect = (this.ortho.right - this.ortho.left) / (this.ortho.top - this.ortho.bottom);
      const half = this.ortho.top;
      this.ortho.zoom = Math.min((2 * half) / (size.z * 1.15 + 0.5), (2 * half * aspect) / (size.x * 1.15 + 0.5));
      this.ortho.updateProjectionMatrix();
      this.planControls.update();
      return;
    }
    // From a raised three-quarter view, or along the axis the view is snapped to.
    const dir = this.snapped ? this.snapped.dir.clone() : new THREE.Vector3(0.55, 1.1, 0.75).normalize();
    this.flyTo(center, dir, size.length(), animate);
  }

  /** Bounds of everything in the scene tagged `key` = `id` (a room, a placed object, a feature). */
  boundsOf(key: Focus['key'], id: string): THREE.Box3 | null {
    const box = new THREE.Box3();
    const roots = [this.modelRoot, this.skins, this.decals, this.features, ...this.scene.children.filter((c) => c.name === 'objects')];
    for (const root of roots)
      root.traverse((o) => {
        if (o.userData[key] === id) box.union(new THREE.Box3().setFromObject(o));
      });
    return box.isEmpty() ? null : box;
  }

  /** Bounds of one scan's points (world). */
  scanBounds(id: string): THREE.Box3 | null {
    const c = this.clouds.get(id);
    const p = c?.positions;
    if (!c || !p) return null;
    c.group.updateMatrixWorld(true);
    const box = new THREE.Box3();
    const v = new THREE.Vector3();
    for (let i = 0; i < p.length; i += 21) box.expandByPoint(v.set(p[i], p[i + 1], p[i + 2]).applyMatrix4(c.group.matrixWorld));
    return box.isEmpty() ? null : box;
  }

  /** Fill the view with `box`, looking from where the view looks now (Blender's View Selected). */
  frameBox(box: THREE.Box3) {
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    if (this.view === 'plan') {
      this.planControls.target.set(center.x, 0, center.z);
      this.ortho.position.set(center.x, 50, center.z);
      const aspect = (this.ortho.right - this.ortho.left) / (this.ortho.top - this.ortho.bottom);
      const half = this.ortho.top;
      this.ortho.zoom = Math.min((2 * half) / (size.z * 1.4 + 0.6), (2 * half * aspect) / (size.x * 1.4 + 0.6));
      this.ortho.updateProjectionMatrix();
      this.planControls.update();
      return;
    }
    if (this.view !== 'orbit') return;
    const r = Math.max(0.2, size.length() / 2);
    const tanV = Math.tan(THREE.MathUtils.degToRad(this.perspective.fov / 2));
    const tanFit = Math.min(tanV, tanV * this.perspective.aspect);
    const d = (r / Math.sin(Math.atan(tanFit))) * 1.08;
    const dir = this.orbitCam.position.clone().sub(this.orbit.target).normalize();
    this.flyTo(center, dir, d);
  }

  // ------------------------------------------------------------ projection

  get viewProjection(): Projection {
    return this.projection;
  }

  /** The 3D view's name, as Blender puts it: "User perspective", "Top orthographic"… */
  get viewName(): string {
    const axis = this.snapped?.axis;
    const name = axis ? axis[0].toUpperCase() + axis.slice(1) : 'User';
    return `${name} ${this.projection}`;
  }

  /** How far the 3D view is from what it orbits (for orthographic, the distance that would show as much). */
  private viewDistance(): number {
    if (this.projection === 'perspective') return this.perspective.position.distanceTo(this.orbit.target);
    return ORTHO_HALF / (this.orthoUser.zoom * Math.tan(THREE.MathUtils.degToRad(this.perspective.fov / 2)));
  }

  /** Put the 3D view's camera `d` metres from `target` along `dir` (unit, target → camera). */
  private placeOrbitCam(target: THREE.Vector3, dir: THREE.Vector3, d: number) {
    const p = this.perspective;
    p.position.copy(target).addScaledVector(dir, d);
    p.near = Math.max(0.01, d / 2000);
    p.far = Math.max(100, d * 20);
    p.updateProjectionMatrix();
    const o = this.orthoUser;
    o.position.copy(target).addScaledVector(dir, d);
    o.zoom = ORTHO_HALF / (d * Math.tan(THREE.MathUtils.degToRad(p.fov / 2)));
    o.updateProjectionMatrix();
    this.orbit.target.copy(target);
  }

  /** Switch the 3D view between perspective and orthographic, keeping what it shows. */
  setProjection(p: Projection) {
    this.autoOrtho = false;
    if (p === this.projection) return;
    const t = this.orbit.target.clone();
    const dir = this.orbitCam.position.clone().sub(t).normalize();
    const d = this.viewDistance();
    this.projection = p;
    this.placeOrbitCam(t, dir, d);
    this.orbit.object = this.orbitCam;
    this.orbit.update();
  }

  /** After play: put the 3D view back as it was before play started (projection, axis view, framing). */
  restorePrePlay() {
    const s = this.prePlay;
    this.prePlay = null;
    if (!s || this.view !== 'orbit') return;
    this.projection = s.projection;
    this.placeOrbitCam(s.target, s.dir, s.d);
    this.orbit.object = this.orbitCam;
    this.orbit.update();
    this.snapped = s.snapped;
    this.autoOrtho = s.autoOrtho;
  }

  /** Back to the raised three-quarter perspective view of everything. */
  resetView() {
    if (this.view === 'play') return;
    if (this.view !== 'orbit') this.setView('orbit');
    this.snapped = null;
    this.setProjection('perspective');
    this.frameAll();
  }

  /** Look straight along an axis, orthographic (asking for the view it's already in turns it round, as in Blender). */
  viewAxis(axis: AxisView) {
    if (this.view === 'play') return;
    if (this.view !== 'orbit') this.setView('orbit');
    else if (this.snapped?.axis === axis && !this.flight) axis = OPPOSITE[axis];
    const dir = new THREE.Vector3(...AXIS_DIRS[axis]).normalize();
    if (this.projection === 'perspective') {
      this.setProjection('orthographic');
      this.autoOrtho = true;
    }
    this.snapped = { axis, dir };
    this.flyTo(this.orbit.target.clone(), dir, this.viewDistance());
  }

  /** Move the 3D view's camera to look at `target` from `dir` (unit), `d` metres away: eased unless `animate` is false. */
  private flyTo(target: THREE.Vector3, dir: THREE.Vector3, d: number, animate = true) {
    if (this.view !== 'orbit' || !animate) {
      this.flight = null;
      this.placeOrbitCam(target, dir, d);
      this.orbitCam.lookAt(target);
      this.orbit.update();
      return;
    }
    const from = this.orbitCam.position.clone().sub(this.orbit.target);
    const d0 = from.clone().normalize();
    this.flight = {
      t: 0,
      dur: 0.28,
      t0: this.orbit.target.clone(),
      t1: target.clone(),
      d0,
      turn: new THREE.Quaternion().setFromUnitVectors(d0, dir.clone().normalize()),
      r0: Math.max(1e-3, this.viewDistance()),
      r1: Math.max(1e-3, d),
    };
  }

  private stepFlight() {
    const f = this.flight;
    if (!f) return;
    f.t += this.dt;
    const s = Math.min(1, f.t / f.dur);
    const e = s < 0.5 ? 4 * s * s * s : 1 - Math.pow(-2 * s + 2, 3) / 2;
    const target = f.t0.clone().lerp(f.t1, e);
    const dir = f.d0.clone().applyQuaternion(new THREE.Quaternion().slerp(f.turn, e));
    const d = Math.exp(Math.log(f.r0) + (Math.log(f.r1) - Math.log(f.r0)) * e);
    this.placeOrbitCam(target, dir, d);
    if (s >= 1) this.flight = null;
  }

  /** Orbiting away from an axis view leaves it (and its automatic orthographic). */
  private checkSnap() {
    if (!this.snapped || this.flight) return;
    const dir = this.orbitCam.position.clone().sub(this.orbit.target).normalize();
    if (dir.angleTo(this.snapped.dir) < THREE.MathUtils.degToRad(0.5)) return;
    this.snapped = null;
    if (this.autoOrtho) this.setProjection('perspective');
  }

  // ----------------------------------------------------------------- focus

  /** Keep only what `f` names at full strength and x-ray the rest; null shows everything. */
  setFocus(f: Focus | null) {
    this.focus = f;
    this.focusOn.value = f ? 1 : 0;
    if (f?.box) {
      const b = f.box.clone().expandByScalar(0.12);
      this.focusMin.value.copy(b.min);
      this.focusMax.value.copy(b.max);
    } else {
      // No box: nothing of the scan is inside.
      this.focusMin.value.set(1, 1, 1);
      this.focusMax.value.set(-1, -1, -1);
    }
  }

  /** 1 for scan inside the focus box (or with focus off), 0 outside it. */
  private focusKeep(world: THREE.Node<'vec3'>) {
    const lo = step(this.focusMin as unknown as THREE.Node<'vec3'>, world);
    const hi = step(world, this.focusMax as unknown as THREE.Node<'vec3'>);
    const inside = lo.x.mul(lo.y).mul(lo.z).mul(hi.x).mul(hi.y).mul(hi.z);
    return float(1).sub(this.focusOn.mul(float(1).sub(inside)));
  }

  /** A scan colour, faded towards the background outside the focus box while focus is on. */
  private focusTint(base: THREE.Node<'vec3'>, world: THREE.Node<'vec3'>) {
    return mix(vec3(this.focusBg as unknown as THREE.Node<'vec3'>), base, mix(float(0.18), float(1), this.focusKeep(world)));
  }

  /** The meshes focus mode x-rays this frame. */
  private fadedMeshes(): THREE.Mesh[] {
    const f = this.focus;
    if (!f || this.view === 'play' || this.view === 'plan') return [];
    const out: THREE.Mesh[] = [];
    const roots = [this.modelRoot, this.skins, this.decals, this.features, ...this.scene.children.filter((c) => c.name === 'objects')];
    const keep = (o: THREE.Object3D | null): boolean => {
      for (; o; o = o.parent) {
        if (o.userData[f.key] === f.id) return true;
        if (o.userData.roomId || o.userData.objectId || o.userData.featureId) return false;
      }
      return false;
    };
    for (const root of roots)
      root.traverseVisible((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh && !keep(m)) out.push(m);
      });
    return out;
  }

  /** The sky to draw in play: its background, the sky surfaces, and the sky room if there is one. */
  setSky(s: SkyHooks | null) {
    this.sky = s;
  }

  /**
   * Draw play's frame with the sky. Without a sky room: the dome behind
   * everything. With one: the sky room alone from the sky camera (its own sky
   * surfaces and the dome showing the panorama), then the world over it with
   * the sky room hidden and sky surfaces writing depth only.
   */
  private renderPlay(cam: THREE.Camera) {
    const sky = this.sky!;
    const r = this.renderer;
    sky.dome.visible = true;
    // The editor's floor grid would cut across the sky's horizon.
    const grid = this.grid.visible;
    this.grid.visible = false;
    if (!sky.room) {
      sky.dome.position.copy(cam.position);
      try {
        r.render(this.scene, cam);
      } finally {
        sky.dome.visible = false;
        this.grid.visible = grid;
      }
      return;
    }
    const roots = new Set<THREE.Object3D>([this.cloudRoot, this.modelRoot, this.skins, this.decals, this.features, ...this.scene.children.filter((c) => c.name === 'objects')]);
    const hidden: THREE.Object3D[] = [];
    const hide = (o: THREE.Object3D) => {
      if (o.visible) {
        o.visible = false;
        hidden.push(o);
      }
    };
    const restore = () => {
      for (const o of hidden) o.visible = true;
      hidden.length = 0;
    };
    // Rooms are drawn as one group per room under modelRoot; anything else is grouped under a root.
    const tops = () => [...roots].flatMap((root) => root.children);
    const p = this.perspective, sc = this.skyCam, k = sky.room.scale;
    sc.fov = p.fov;
    sc.aspect = p.aspect;
    sc.near = 0.01;
    sc.far = 500;
    sc.updateProjectionMatrix();
    sc.position.copy(cam.position).divideScalar(k).add(sky.room.origin);
    sc.quaternion.copy(cam.quaternion);
    sc.updateMatrixWorld();
    const background = this.scene.background;
    const autoClear = r.autoClear;
    const saved = sky.surfaces.map((m) => [m.material, m.renderOrder] as const);
    try {
      // The sky room, alone.
      for (const c of this.scene.children) if (!roots.has(c) && c !== sky.dome && !(c as THREE.Light).isLight && c !== this.sun.target) hide(c);
      for (const c of tops()) if (!sky.room.has(c)) hide(c);
      sky.dome.position.copy(sc.position);
      r.render(this.scene, sc);
      restore();
      // The world over it.
      sky.dome.visible = false;
      for (const c of tops()) if (sky.room.has(c)) hide(c);
      const inSkyRoom = (m: THREE.Object3D) => sky.room!.has(m);
      // Depth only, and first: a hole has to be in the depth buffer before the wall behind it is drawn.
      sky.surfaces.forEach((m) => {
        if (inSkyRoom(m)) return;
        m.material = sky.hole;
        m.renderOrder = -900;
      });
      this.scene.background = null;
      r.autoClear = false;
      r.clearDepth();
      r.render(this.scene, cam);
    } finally {
      restore();
      sky.dome.visible = false;
      sky.surfaces.forEach((m, i) => ([m.material, m.renderOrder] = saved[i]));
      this.scene.background = background;
      r.autoClear = autoClear;
      this.grid.visible = grid;
    }
  }

  /** Pause camera controls (e.g. while a gizmo is being dragged). */
  suspendControls(on: boolean) {
    this.orbit.enabled = !on && this.view === 'orbit';
    this.planControls.enabled = !on && this.view === 'plan';
    this.wallControls.enabled = !on && this.view === 'wall';
  }

  // ------------------------------------------------------------- wall view

  /**
   * Point the wall camera at a wall. `keepView` keeps the current pan and zoom
   * (the wall was edited), otherwise the whole wall is framed.
   */
  setWallFrame(f: WallFrame, keepView = false) {
    const prev = this.wallFrame;
    this.wallFrame = f;
    const cam = this.wallCam;
    const n = new THREE.Vector3(f.normal.x, 0, f.normal.z);
    let target: THREE.Vector3;
    if (keepView && prev) {
      // Keep the same spot of the wall in view: move along with the wall plane.
      const t = this.wallControls.target;
      const u = (t.x - f.a.x) * f.dir.x + (t.z - f.a.z) * f.dir.z;
      target = new THREE.Vector3(f.a.x + f.dir.x * u, t.y, f.a.z + f.dir.z * u);
    } else {
      target = new THREE.Vector3(f.a.x + f.dir.x * f.length / 2, f.height / 2, f.a.z + f.dir.z * f.length / 2);
      const aspect = (cam.right - cam.left) / (cam.top - cam.bottom);
      cam.zoom = Math.min((cam.top - cam.bottom) / (f.height * 1.2 + 0.3), ((cam.top - cam.bottom) * aspect) / (f.length * 1.12 + 0.3));
    }
    this.wallControls.target.copy(target);
    cam.position.copy(target).addScaledVector(n, -WALL_CAM_DIST);
    cam.up.set(0, 1, 0);
    cam.lookAt(target);
    this.applySlice();
    if (this.wallUnder) this.placeWallUnder();
  }

  get currentWallFrame(): WallFrame | null {
    return this.wallFrame;
  }

  /** The depth slice the wall view draws: `front` metres into the room from the wall face, `back` behind it. */
  setWallSlice(front: number, back: number) {
    this.slice = { front, back };
    this.applySlice();
  }

  private applySlice() {
    const cam = this.wallCam;
    cam.near = Math.max(0.01, WALL_CAM_DIST - this.slice.front);
    cam.far = WALL_CAM_DIST + this.slice.back;
    cam.updateProjectionMatrix();
  }

  setWallBackground(b: WallBackground) {
    this.wallBackground = b;
    this.updateVisibility();
  }

  /**
   * The scan's density on the viewed wall as an image (`nu` × `nv` cells of
   * `cell` metres, row 0 at the floor), or null to remove it.
   */
  setWallDensity(img: { rgba: Uint8Array; nu: number; nv: number; cell: number } | null) {
    if (this.wallUnder) {
      this.scene.remove(this.wallUnder);
      this.wallUnder.geometry.dispose();
      const m = this.wallUnder.material as THREE.MeshBasicNodeMaterial;
      m.map?.dispose();
      m.dispose();
      this.wallUnder = null;
    }
    if (!img || !img.nu || !img.nv) return;
    const tex = new THREE.DataTexture(img.rgba, img.nu, img.nv, THREE.RGBAFormat);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(img.nu * img.cell, img.nv * img.cell),
      new THREE.MeshBasicNodeMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false, toneMapped: false }),
    );
    mesh.userData.size = { w: img.nu * img.cell, h: img.nv * img.cell };
    mesh.renderOrder = ORDER.underlay;
    mesh.frustumCulled = false;
    this.wallUnder = mesh;
    this.scene.add(mesh);
    this.placeWallUnder();
    this.updateVisibility();
  }

  private placeWallUnder() {
    const f = this.wallFrame, m = this.wallUnder;
    if (!f || !m) return;
    const { w, h } = m.userData.size as { w: number; h: number };
    // Plane's +X along the wall, facing into the room (−normal), just inside the face.
    m.position.set(f.a.x + f.dir.x * w / 2 - f.normal.x * 0.003, h / 2, f.a.z + f.dir.z * w / 2 - f.normal.z * 0.003);
    m.rotation.set(0, Math.atan2(-f.normal.x, -f.normal.z), 0);
  }

  setView(mode: ViewMode) {
    if (mode === this.view) return;
    const prev = this.view;
    this.flight = null;
    if (mode === 'play' && prev === 'orbit') {
      const target = this.orbit.target.clone();
      this.prePlay = {
        projection: this.projection,
        snapped: this.snapped && { axis: this.snapped.axis, dir: this.snapped.dir.clone() },
        autoOrtho: this.autoOrtho,
        target,
        dir: this.orbitCam.position.clone().sub(target).normalize(),
        d: this.viewDistance(),
      };
    } else if (mode === 'play') this.prePlay = null;
    // Play looks through the perspective camera: walking needs depth.
    if (mode === 'play' && this.projection === 'orthographic') this.setProjection('perspective');
    if (prev === 'play') {
      // Orbit around a point a little ahead of where we were looking.
      const ahead = new THREE.Vector3(0, 0, -2).applyQuaternion(this.perspective.quaternion).add(this.perspective.position);
      this.orbit.target.copy(ahead);
    }
    this.view = mode;
    this.orbit.enabled = mode === 'orbit';
    this.planControls.enabled = mode === 'plan';
    this.wallControls.enabled = mode === 'wall';
    // The wall view shows the whole height: no section cut there.
    this.cutY.value = mode === 'wall' ? 1e9 : this.userCut;

    if (mode === 'play') {
      this.perspective.near = 0.05;
      this.perspective.far = 300;
      this.perspective.updateProjectionMatrix();
    } else if (mode === 'plan') {
      this.frameAll();
    } else if (mode === 'wall') {
      if (this.wallFrame) this.setWallFrame(this.wallFrame);
    } else {
      this.orbit.update();
    }
    this.updateVisibility();
    this.onViewChange(mode);
  }

  /** Where the 3D view is looking, and the heading it looks along (radians, three.js yaw). */
  lookTarget(): { x: number; z: number; yaw: number } {
    const dir = this.orbitCam.getWorldDirection(new THREE.Vector3());
    return { x: this.orbit.target.x, z: this.orbit.target.z, yaw: Math.atan2(-dir.x, -dir.z) };
  }

  private frame() {
    this.timer.update();
    this.dt = Math.min(this.timer.getDelta(), 0.1);
    if (this.view === 'plan') {
      this.planControls.update();
    } else if (this.view === 'wall') {
      this.wallControls.update();
    } else if (this.view === 'orbit') {
      this.stepFlight();
      this.orbit.update();
      this.checkSnap();
    }
    for (const fn of this.frameCallbacks) fn();
    const cam = this.camera;
    const doll = this.view === 'play' && this.dollhouse;
    this.cutaway.update(
      cam,
      this.view === 'orbit' || doll,
      this.modelRoot.visible && (this.cutY.value as number) > (this.cutaway.stub.value as number),
      doll && this.cutaway.mode !== 'down' ? 'cutaway' : this.cutaway.mode,
    );
    this.orthoPointScale.value = !(cam as THREE.OrthographicCamera).isOrthographicCamera
      ? 1
      : cam === this.orthoUser
        ? // Match the perspective view's size at the distance this zoom stands for, so 5 doesn't change it.
          (0.5 * (this.renderer.domElement.clientHeight || 1)) / this.viewDistance()
        : // Plan and wall views: points at their real size.
          1 / this.worldPerPixel();
    // Focus mode: everything but the focus is drawn with the x-ray material, for this render only.
    const faded = this.fadedMeshes();
    const saved = faded.map((m) => [m.material, m.castShadow] as const);
    for (const m of faded) {
      m.material = this.ghostMat;
      m.castShadow = false;
    }
    try {
      if (this.view === 'play' && this.sky) this.renderPlay(this.camera);
      else this.renderer.render(this.scene, this.camera);
    } finally {
      faded.forEach((m, i) => ([m.material, m.castShadow] = saved[i]));
    }
  }

  private resize() {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (w === 0 || h === 0) return;
    this.renderer.setSize(w, h, false);
    this.perspective.aspect = w / h;
    this.perspective.updateProjectionMatrix();
    const half = 5;
    this.ortho.left = (-half * w) / h;
    this.ortho.right = (half * w) / h;
    this.ortho.top = half;
    this.ortho.bottom = -half;
    this.ortho.updateProjectionMatrix();
    this.orthoUser.left = (-ORTHO_HALF * w) / h;
    this.orthoUser.right = (ORTHO_HALF * w) / h;
    this.orthoUser.updateProjectionMatrix();
    this.wallCam.left = -w / h;
    this.wallCam.right = w / h;
    this.wallCam.top = 1;
    this.wallCam.bottom = -1;
    this.wallCam.updateProjectionMatrix();
  }
}
