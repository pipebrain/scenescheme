import * as THREE from 'three/webgpu';
import { dot, instancedBufferAttribute, max, modelWorldMatrix, positionWorld, shapeCircle, step, uniform, vec4 } from 'three/tsl';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { buildRoom, createRoomMaterials, PART, roomColors, sharedWalls, type RoomMaterials } from './roomMesh';
import type { Alignment, Room, Vec2 } from '../model/types';
import type { WallMapResult } from './scan';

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
  /** World-space height above which points and walls are discarded (section cut). */
  private cutY = uniform(1e9);
  private grid: THREE.GridHelper;

  private modelRoot = new THREE.Group();
  private mats: RoomMaterials;
  /** Materials per set of room colours (rooms with the same colours share them). */
  private roomMats = new Map<string, RoomMaterials>();
  private sun: THREE.DirectionalLight;
  private hemi: THREE.HemisphereLight;
  private shadows = true;
  private modelStyle: ModelStyle = 'solid';
  private underlays: THREE.Mesh[] = [];
  private underlayMode: PlanUnderlay = 'density';
  private scanLook: ScanLook = 'points';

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
    this.scene.add(this.grid, this.cloudRoot, this.modelRoot, this.skins, this.decals, this.features, this.overlay, this.overlay3d);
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
    return this.view === 'plan' ? this.ortho : this.view === 'wall' ? this.wallCam : this.perspective;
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
    material.sizeNode = this.pointSize;
    const pos = instancedBufferAttribute(new THREE.InstancedBufferAttribute(positions, 3)) as unknown as THREE.Node<'vec3'>;
    material.positionNode = pos;
    // Round splats, plus the section cut: alpha drops to 0 above cutY and alphaTest discards.
    const worldY = modelWorldMatrix.mul(vec4(pos, 1)).y;
    material.opacityNode = (shapeCircle() as unknown as THREE.Node<'float'>).mul(step(worldY, this.cutY));
    material.alphaTest = 0.5;
    if (colors && colors.length === positions.length) {
      material.colorNode = instancedBufferAttribute(
        new THREE.InstancedBufferAttribute(colors, 3),
      ) as unknown as typeof material.colorNode;
    } else {
      material.color = new THREE.Color(0xc8ccd4);
    }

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
      (m.material as THREE.MeshBasicNodeMaterial).opacityNode = step(positionWorld.y, this.cutY);
      (m.material as THREE.MeshBasicNodeMaterial).alphaTest = 0.5;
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

  /** Point diameter in metres (rendered with perspective attenuation). */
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

  /** The section cut uniform (for other layers' materials, e.g. wall photos). */
  get cutUniform() {
    return this.cutY;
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
    const shares = sharedWalls(rooms);
    const used = new Set<string>();
    const byId = new Map(rooms.map((r) => [r.id, r]));
    const neighbourWall = (id: string) => {
      const n = byId.get(id);
      if (!n) return undefined;
      const { key, mats } = this.matsFor(n);
      used.add(key);
      return mats.wall;
    };
    for (const r of rooms) {
      const { key, mats } = this.matsFor(r);
      used.add(key);
      const g = buildRoom(r, mats, r.id === selectedId, { share: shares.get(r.id), neighbourWall });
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

  /** Apply the section cut and the model style (solid / ghost) to a set of room materials. */
  private styleRoomMaterials(m: RoomMaterials) {
    const ghost = this.modelStyle === 'ghost';
    const parts: [THREE.Material, boolean][] = [
      [m.wall, true],
      [m.wallSelected, true],
      [m.ceiling, true],
      [m.floor, false], // the floor is at y = 0: never cut
    ];
    for (const [mat, cut] of parts) {
      const nm = mat as THREE.MeshStandardNodeMaterial;
      nm.transparent = ghost;
      nm.opacity = ghost ? 0.35 : 1;
      nm.depthWrite = !ghost;
      nm.alphaTest = ghost ? 0.1 : 0.5;
      if (cut) {
        // Same section cut as the scan: discard fragments above cutY.
        nm.opacityNode = step(positionWorld.y, this.cutY).mul(nm.opacity);
        nm.side = THREE.DoubleSide; // cut walls show their inner faces
      }
      nm.needsUpdate = true;
    }
    const glass = m.glass as THREE.MeshStandardNodeMaterial;
    glass.opacityNode = step(positionWorld.y, this.cutY).mul(glass.opacity);
    glass.alphaTest = 0.5 * glass.opacity;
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
    const cam = this.perspective;
    const d = p.clone().sub(cam.position).dot(cam.getWorldDirection(new THREE.Vector3()));
    return (2 * Math.max(d, 0.05) * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2))) / h;
  }

  /** Size of one screen pixel in metres at the floor (plan view). */
  worldPerPixel(): number {
    const h = this.renderer.domElement.clientHeight || 1;
    if (this.view === 'plan') return (this.ortho.top - this.ortho.bottom) / this.ortho.zoom / h;
    if (this.view === 'wall') return (this.wallCam.top - this.wallCam.bottom) / this.wallCam.zoom / h;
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
  frameAll() {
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
    const diag = size.length();
    this.orbit.target.copy(center);
    this.perspective.position.copy(center).add(new THREE.Vector3(0.55, 1.1, 0.75).normalize().multiplyScalar(diag * 1.0));
    this.perspective.near = Math.max(0.01, diag / 2000);
    this.perspective.far = diag * 20;
    this.perspective.updateProjectionMatrix();
    this.orbit.update();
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
    const dir = this.perspective.getWorldDirection(new THREE.Vector3());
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
      this.orbit.update();
    }
    for (const fn of this.frameCallbacks) fn();
    this.renderer.render(this.scene, this.camera);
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
    this.wallCam.left = -w / h;
    this.wallCam.right = w / h;
    this.wallCam.top = 1;
    this.wallCam.bottom = -1;
    this.wallCam.updateProjectionMatrix();
  }
}
