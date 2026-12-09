// Scene export: glTF 2.0 (binary .glb or JSON .gltf) and Wavefront OBJ.
//
// Everything is in metres, Y up, the same frame the editor uses, which is also
// glTF's convention, so Blender, Godot, Unity and three.js import it as is.
// Room and opening parameters travel in glTF `extras` (Blender shows them as
// custom properties) so a later tool can rebuild or extend the scene.
import * as THREE from 'three/webgpu';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { OBJExporter } from 'three/addons/exporters/OBJExporter.js';
import { buildRoom, DEFAULT_ROOM_COLORS, roomColors, sharedWalls, wallColor, type RoomMaterials, type WallShare } from '../engine/roomMesh';
import { wallFacing, wallName } from '../model/walls';
import { clampOpening, edge, signedArea } from '../model/geometry';
import type { Feature, Project, Room } from '../model/types';
import { displaced, featureFrame, featureGeometry, MIN_BOX, onWall, PLAIN_COLOR, reliefNormalTexture } from '../engine/features';
import { loadHeight, type HeightMap } from '../model/relief';
import { loadAsset, type LoadedAsset } from '../assets/library';
import { applyTransform } from '../engine/objectLayer';
import { doorFrame, isAligned, portalMisfit } from '../model/cluster';
import { estimateMass } from '../play/mass';
import { bakeWallImage, decalGeometry, photoOpenings, photoValid, wallRect } from '../engine/wallPhotos';
import { imageBitmap } from '../model/images';
import { SKIN_PX_PER_M, type SkinPart } from '../engine/scanSkin';
import { bakeTile, roomTileParts, TILE_EXPORT_MAX_PX, type TilePart } from '../engine/tiles';
import { bakeSkyParts, roomSkyParts, SKY_SCALE, skyRoom, type SkyPart } from '../engine/sky';

export type ExportFormat = 'glb' | 'gltf' | 'obj';

export interface ExportOptions {
  format: ExportFormat;
  ceilings: boolean;
  glass: boolean;
  /** Empty nodes at each door/window, for placing models later. */
  openingMarkers: boolean;
  /** Include the scan as a point cloud (world frame). */
  scan: boolean;
  /** Photos on walls (glTF only), except the ids in `skipPhotos`. */
  photos: boolean;
  skipPhotos: string[];
  /** The scan's colours on room surfaces, for rooms that show them (glTF only). */
  scanTextures: boolean;
  /** Tiling materials on room surfaces (glTF only). */
  materials: boolean;
  /** Feature planes, each its own object (their pictures glTF only). */
  features: boolean;
  /** Sky surfaces, baked as seen from the middle of their room (glTF only). */
  sky: boolean;
}

export const DEFAULT_EXPORT: ExportOptions = {
  format: 'glb',
  ceilings: true,
  glass: true,
  openingMarkers: true,
  scan: false,
  photos: true,
  skipPhotos: [],
  scanTextures: true,
  materials: true,
  features: true,
  sky: true,
};

/** Resolution of baked wall photos (px per metre), and their largest side. */
const PHOTO_PX_PER_M = 500;
const PHOTO_MAX_PX = 4096;
/** Largest side of a feature's baked picture. */
const FEATURE_MAX_PX = 2048;

export interface ExportResult {
  data: ArrayBuffer | string;
  fileName: string;
  mime: string;
  stats: { rooms: number; openings: number; objects: number; portals: number; photos: number; scanTextures: number; materials: number; features: number; sky: number; triangles: number; points: number; bytes: number };
  /** Problems that did not stop the export (e.g. a model that failed to load). */
  warnings: string[];
}

/** Plain (non-node) PBR materials: exporters understand MeshStandardMaterial. */
function exportMaterials(): RoomMaterials {
  const std = (name: string, color: number, extra: Partial<THREE.MeshStandardMaterialParameters> = {}) => {
    const m = new THREE.MeshStandardMaterial({ color, roughness: 0.9, metalness: 0, ...extra });
    m.name = name;
    return m;
  };
  const wall = std('Wall', 0);
  wall.color.set(DEFAULT_ROOM_COLORS.walls);
  const floor = std('Floor', 0, { roughness: 0.8 });
  floor.color.set(DEFAULT_ROOM_COLORS.floor);
  const ceiling = std('Ceiling', 0);
  ceiling.color.set(DEFAULT_ROOM_COLORS.ceiling);
  return {
    wall,
    wallSelected: wall,
    floor,
    ceiling,
    glass: std('Glass', 0x9fc7e8, { roughness: 0.1, transparent: true, opacity: 0.25, side: THREE.DoubleSide }),
  };
}

const PART_NAMES: Record<string, string> = { walls: 'Walls', floor: 'Floor', ceiling: 'Ceiling', glass: 'Glass' };

/** Build a standalone three.js scene for export (not the one on screen). */
export function buildExportScene(
  project: Project,
  opts: ExportOptions,
  scanWorld?: { positions: Float32Array; colors: Float32Array | null },
  assets: Map<string, LoadedAsset> = new Map(),
  /** Baked (straightened) textures of the wall photos to include, by photo id. */
  photos: Map<string, THREE.Texture> = new Map(),
  /** Scan-textured surfaces to include, by room id. */
  skins: Map<string, SkinPart[]> = new Map(),
  /** Baked tiles of the materials to include, by material id. */
  tiles: Map<string, THREE.Texture> = new Map(),
  /** Baked (straightened) pictures of the features, by feature id. */
  featureImages: Map<string, FeatureBake> = new Map(),
  /** Sky surfaces with what they show, by room id. */
  skyBakes: Map<string, Map<SkyPart, HTMLCanvasElement>> = new Map(),
): THREE.Scene {
  const scene = new THREE.Scene();
  scene.name = 'Scene';
  const root = new THREE.Group();
  root.name = project.name || 'SceneScheme';
  root.userData = {
    generator: 'SceneScheme',
    formatVersion: 1,
    units: 'metres',
    upAxis: 'Y',
    project: project.name,
    // The room graph: rooms are nodes (type 'room'), portals are edges (type 'portal').
    graph: {
      rooms: project.rooms.map((r) => r.id),
      portals: project.portals.map((x) => ({ id: x.id, a: x.a.roomId, b: x.b.roomId })),
    },
    ...(project.sky
      ? {
          sky: {
            panorama: project.sky.imageId ? project.sky.name || 'Sky' : null,
            rotation: project.sky.rotation,
            exposure: project.sky.exposure,
            room: skyRoom(project)?.id ?? null,
          },
        }
      : {}),
  };
  scene.add(root);

  const mats = exportMaterials();
  // Rooms with their own colours get their own materials (shared by colour).
  const tinted = new Map<string, THREE.MeshStandardMaterial>();
  const tint = (base: THREE.Material, hex: string, fallback: string) => {
    if (hex === fallback) return base;
    const key = `${base.name} ${hex}`;
    let m = tinted.get(key);
    if (!m) {
      m = (base as THREE.MeshStandardMaterial).clone();
      m.color.set(hex);
      m.name = key;
      tinted.set(key, m);
    }
    return m;
  };
  const shares = sharedWalls(project.rooms);
  const wallOf = (r: Room, i: number) => tint(mats.wall, wallColor(r, i), DEFAULT_ROOM_COLORS.walls);
  const neighbourWall = (id: string, wall: number) => {
    const n = project.rooms.find((r) => r.id === id);
    return n ? wallOf(n, wall) : undefined;
  };
  for (const room of project.rooms) {
    if (room.outline.length < 3) continue;
    const c = roomColors(room);
    const roomMats: RoomMaterials = {
      ...mats,
      wall: tint(mats.wall, c.walls, DEFAULT_ROOM_COLORS.walls),
      floor: tint(mats.floor, c.floor, DEFAULT_ROOM_COLORS.floor),
      ceiling: tint(mats.ceiling, c.ceiling, DEFAULT_ROOM_COLORS.ceiling),
    };
    const g = buildRoom(room, roomMats, false, { ceiling: opts.ceilings, glass: opts.glass, share: shares.get(room.id), neighbourWall, wallMaterial: (i) => wallOf(room, i) });
    g.name = room.name;
    g.userData = {
      type: 'room',
      id: room.id,
      height: round(room.height),
      wallThickness: round(room.thickness),
      floorArea: round(Math.abs(signedArea(room.outline))),
      outline: room.outline.map((p) => [round(p.x), round(p.z)]),
      scan: project.scans.find((s) => s.id === room.scanId)?.fileName ?? null,
      connectedTo: project.portals.flatMap((x) => (x.a.roomId === room.id ? [x.b.roomId] : x.b.roomId === room.id ? [x.a.roomId] : [])),
      colors: c, // sRGB hex
      // Each wall (outline[i] to outline[i + 1]): its name, the side of the room it's on (north: −Z), its colour.
      walls: room.outline.map((_, i) => ({ index: i, name: wallName(room, i), facing: wallFacing(room, i), color: wallColor(room, i) })),
      // The sky room: scenery built at 1 / scale, drawn around the world in play.
      ...(skyRoom(project)?.id === room.id ? { skyRoom: { scale: project.sky?.scale ?? SKY_SCALE, groundHeight: round(project.sky?.height ?? 0) } } : {}),
    };
    for (const part of g.children) part.name = `${room.name} ${PART_NAMES[part.name] ?? part.name}`;
    if (opts.openingMarkers) addOpeningMarkers(g, room);
    addScanTextures(g, room, skins.get(room.id) ?? [], opts);
    if (tiles.size) addMaterials(g, project, room, shares.get(room.id), tiles, opts);
    addSkySurfaces(g, room, skyBakes.get(room.id), opts);
    addWallPhotos(g, project, room, photos, shares.get(room.id));
    if (opts.features) for (const f of project.features ?? []) if (onWall(f) && f.host.roomId === room.id) addFeature(g, project, f, featureImages.get(f.id));
    root.add(g);
  }
  // Free-standing features, at the top level.
  if (opts.features) for (const f of project.features ?? []) if (!onWall(f)) addFeature(root, project, f, featureImages.get(f.id));

  // Portals: an empty in the middle of each linked doorway (local +X along the
  // wall, +Z from room a into room b), carrying both ends.
  for (const x of project.portals) {
    const fa = doorFrame(project, x.a), fb = doorFrame(project, x.b);
    const m = portalMisfit(project, x);
    if (!fa || !fb || !m) continue;
    const node = new THREE.Object3D();
    node.name = `Portal ${fa.room.name} - ${fb.room.name}`;
    node.position.set((fa.centre.x + fb.centre.x) / 2, 0, (fa.centre.z + fb.centre.z) / 2);
    node.rotation.y = Math.atan2(fa.normal.x, fa.normal.z); // +Z along a's outward normal
    const oa = fa.room.openings.find((o) => o.id === x.a.openingId)!;
    node.userData = {
      type: 'portal',
      id: x.id,
      roomA: x.a.roomId,
      openingA: x.a.openingId,
      roomB: x.b.roomId,
      openingB: x.b.openingId,
      width: round(Math.min(fa.width, fb.width)),
      height: round(oa.height),
      aligned: isAligned(m),
    };
    root.add(node);
  }

  // Placed models: a node per object carrying its transform, with the shared
  // model template inside (meshes and materials are deduplicated on export).
  for (const o of project.objects) {
    const a = assets.get(o.assetId);
    if (!a) continue;
    const node = new THREE.Group();
    node.name = o.name;
    applyTransform(node, o);
    // Flatten the template (normalising wrapper groups) into the object node:
    // each mesh gets its transform relative to the template.
    a.template.updateMatrixWorld(true);
    a.template.traverse((n) => {
      if (!(n as THREE.Mesh).isMesh) return;
      const m = (n as THREE.Mesh).clone(false);
      n.matrixWorld.decompose(m.position, m.quaternion, m.scale);
      node.add(m);
    });
    node.userData = {
      type: 'object',
      id: o.id,
      assetId: o.assetId,
      asset: a.info.name,
      license: a.info.license,
      authors: a.info.authors.join(', '),
      ...(a.info.source ? { source: a.info.source } : {}),
      // Physics, as play mode uses it (Blender: rigid body mass, passive if fixed).
      mass: o.physics?.mass ?? estimateMass(a.info.category, { x: a.size.x * o.scale.x, y: a.size.y * o.scale.y, z: a.size.z * o.scale.z }),
      massEstimated: o.physics?.mass === undefined,
      fixed: !!o.physics?.fixed,
    };
    root.add(node);
  }

  if (opts.scan && scanWorld && scanWorld.positions.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(scanWorld.positions, 3));
    if (scanWorld.colors) geo.setAttribute('color', new THREE.BufferAttribute(scanWorld.colors, 3));
    const mat = new THREE.PointsMaterial({ size: 0.01, vertexColors: !!scanWorld.colors });
    mat.name = 'Scan';
    const pts = new THREE.Points(geo, mat);
    pts.name = 'Scan';
    pts.userData = { type: 'scan', sources: project.scans.map((s) => s.fileName) };
    root.add(pts);
  }
  return scene;
}

/**
 * Each photo on a room's walls as its own mesh 1 mm in front of the wall,
 * with holes at the openings and the straightened photo as its texture.
 */
function addWallPhotos(group: THREE.Group, project: Project, room: Room, photos: Map<string, THREE.Texture>, share: WallShare | undefined) {
  const counts = new Map<number, number>();
  for (const w of project.wallImages) {
    const tex = photos.get(w.id);
    if (w.roomId !== room.id || !tex || !photoValid(project, w)) continue;
    const rect = wallRect(room, w);
    const n = (counts.get(w.wall) ?? 0) + 1;
    counts.set(w.wall, n);
    const name = `${room.name} ${wallName(room, w.wall)} Photo${n > 1 ? ` ${n}` : ''}`;
    const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9, metalness: 0 });
    mat.name = name;
    const mesh = new THREE.Mesh(decalGeometry(room, w.wall, rect, photoOpenings(room, w.wall, share)), mat);
    mesh.name = name;
    mesh.userData = {
      type: 'wallImage',
      id: w.id,
      wall: w.wall,
      rect: { u: round(rect.u), v: round(rect.v), w: round(rect.w), h: round(rect.h) },
      wholeWall: !w.rect,
      source: w.name,
      pins: w.pins.map(([x, y]) => [round(x), round(y)]),
      levelling: w.levelling,
    };
    group.add(mesh);
  }
}

/**
 * A room's scan-textured surfaces, each its own mesh just in front of the
 * surface (behind any photos) with the scan's colours as its texture.
 */
function addScanTextures(group: THREE.Group, room: Room, parts: SkinPart[], opts: ExportOptions) {
  for (const p of parts) {
    if (p.kind === 'ceiling' && !opts.ceilings) continue;
    const label = p.kind === 'wall' ? wallName(room, p.wall!) : p.kind === 'floor' ? 'Floor' : 'Ceiling';
    const name = `${room.name} ${label} Scan Texture`;
    const tex = new THREE.CanvasTexture(p.canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.userData.mimeType = 'image/jpeg';
    tex.name = name;
    const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9, metalness: 0 });
    mat.name = name;
    const mesh = new THREE.Mesh(p.geometry.clone(), mat);
    mesh.name = name;
    mesh.userData = {
      type: 'scanTexture',
      surface: p.kind,
      ...(p.wall !== undefined ? { wall: p.wall } : {}),
      pxPerMetre: SKIN_PX_PER_M,
      scanned: round(p.coverage),
    };
    group.add(mesh);
  }
}

/**
 * A room's surfaces with tiling materials, each its own mesh just in front of
 * the surface with UVs in tiles (the pattern's size, turn and shift are in
 * them) and the material's repeating tile. Meshes with the same material share it.
 */
const tileMats = new WeakMap<THREE.Texture, THREE.MeshStandardMaterial>();
function addMaterials(group: THREE.Group, project: Project, room: Room, share: WallShare | undefined, tiles: Map<string, THREE.Texture>, opts: ExportOptions) {
  for (const p of roomTileParts(project, room, share) as TilePart[]) {
    const tex = tiles.get(p.material.id);
    if (!tex || (p.kind === 'ceiling' && !opts.ceilings)) {
      p.geometry.dispose();
      continue;
    }
    let mat = tileMats.get(tex);
    if (!mat) {
      mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85, metalness: 0 });
      mat.name = p.material.name;
      tileMats.set(tex, mat);
    }
    const label = p.kind === 'wall' ? wallName(room, p.wall!) : p.kind === 'floor' ? 'Floor' : 'Ceiling';
    const mesh = new THREE.Mesh(p.geometry, mat);
    mesh.name = `${room.name} ${label} ${p.material.name}`;
    mesh.userData = {
      type: 'surfaceMaterial',
      surface: p.kind,
      ...(p.wall !== undefined ? { wall: p.wall } : {}),
      material: p.material.name,
      materialId: p.material.id,
      // One tile's size (m); the UVs count tiles, so Blender repeats it at this size.
      tileSize: p.material.size.map(round),
      rotation: p.surface.rotation,
      offset: p.surface.offset.map(round),
    };
    group.add(mesh);
  }
}

/**
 * A feature as its own mesh: the origin at the middle of its front, local +Z
 * out of the front, +Y up; its picture on the front, the picture's edge
 * running along the sides.
 */
function addFeature(parent: THREE.Object3D, project: Project, f: Feature, bake: FeatureBake | undefined) {
  const fr = featureFrame(project, f);
  if (!fr || fr.w < 0.01 || fr.h < 0.01) return;
  const tex = bake?.front && bake.sides ? { front: bake.front, sides: bake.sides } : undefined;
  const mat = new THREE.MeshStandardMaterial({ map: tex?.front ?? null, roughness: 0.85, metalness: 0, side: fr.free && f.depth < MIN_BOX ? THREE.DoubleSide : THREE.FrontSide });
  if (!tex) mat.color.set(PLAIN_COLOR);
  // Relief: a displaced front has it in its shape; otherwise a normal map (glTF normalTexture).
  const disp = !!bake?.heights && displaced(f);
  if (bake?.normal && f.relief && !disp && f.relief.strength > 0) {
    mat.normalMap = bake.normal;
    mat.normalScale.set(f.relief.strength, f.relief.strength);
  }
  mat.name = f.name;
  // The sides: the picture blurred (its edge runs along them), like the editor.
  const sides = new THREE.MeshStandardMaterial({ map: tex?.sides ?? null, roughness: 0.85, metalness: 0 });
  if (!tex) sides.color.set(PLAIN_COLOR);
  sides.name = `${f.name} sides`;
  const geo = featureGeometry(f, fr, disp ? bake!.heights : null);
  const mesh = new THREE.Mesh(geo, geo.groups.length > 1 ? [mat, sides] : mat);
  mesh.name = f.name;
  mesh.position.copy(fr.origin);
  mesh.quaternion.copy(fr.quat);
  const host = f.host;
  mesh.userData = {
    type: 'feature',
    id: f.id,
    host: 'roomId' in host ? 'wall' : 'free',
    ...('roomId' in host ? { room: host.roomId, wall: host.wall, rect: { u: round(host.rect.u), v: round(host.rect.v), w: round(host.rect.w), h: round(host.rect.h) } } : {}),
    size: [round(fr.w), round(fr.h)],
    depth: round(f.depth),
    shape: f.mask ?? 'rect',
    picture: f.image ? (f.image.fromScan ? 'scan' : f.image.name) : null,
    relief: !f.relief || !bake?.heights ? null : disp ? 'geometry' : 'normalMap',
    ...(f.relief && bake?.heights ? { reliefStrength: round(f.relief.strength) } : {}),
  };
  parent.add(mesh);
}

/** A feature's baked picture (front, and a blurred copy for the sides) and relief. */
interface FeatureBake {
  front?: THREE.Texture;
  sides?: THREE.Texture;
  heights?: HeightMap;
  normal?: THREE.Texture;
}

/** Straighten the features' pictures (JPEG in the file) and load their relief (normal maps PNG). */
async function bakeFeatureImages(project: Project, opts: ExportOptions, warnings: string[]): Promise<Map<string, FeatureBake>> {
  const out = new Map<string, FeatureBake>();
  if (!opts.features) return out;
  const entry = (id: string) => out.get(id) ?? (out.set(id, {}), out.get(id)!);
  for (const f of project.features ?? []) {
    if (!f.relief) continue;
    const heights = await loadHeight(f.relief.heightId, f.relief.range);
    if (!heights) {
      warnings.push(`${f.name} has no relief: its height map isn't in this browser's storage.`);
      continue;
    }
    const e = entry(f.id);
    e.heights = heights;
    if (opts.format !== 'obj') {
      e.normal = reliefNormalTexture(heights, f.relief.size);
      e.normal.name = `${f.name} relief`;
    }
  }
  if (opts.format === 'obj') return out;
  for (const f of project.features ?? []) {
    const fr = f.image ? featureFrame(project, f) : null;
    if (!f.image || !fr) continue;
    const bmp = await imageBitmap(f.image.imageId);
    if (!bmp) {
      warnings.push(`${f.name} is plain: its picture isn't in this browser's storage.`);
      continue;
    }
    const k = Math.min(PHOTO_PX_PER_M, FEATURE_MAX_PX / Math.max(fr.w, fr.h));
    const canvas = bakeWallImage(bmp, f.image.pins, f.image.levelling, Math.max(16, Math.round(fr.w * k)), Math.max(16, Math.round(fr.h * k)));
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.userData.mimeType = 'image/jpeg';
    tex.name = f.name;
    // A small blurred copy for the sides.
    const small = document.createElement('canvas');
    const k2 = 64 / Math.max(canvas.width, canvas.height);
    small.width = Math.max(4, Math.round(canvas.width * k2));
    small.height = Math.max(4, Math.round(canvas.height * k2));
    const ctx = small.getContext('2d')!;
    ctx.filter = 'blur(2px)';
    ctx.drawImage(canvas, 0, 0, small.width, small.height);
    const sides = new THREE.CanvasTexture(small);
    sides.colorSpace = THREE.SRGBColorSpace;
    sides.userData.mimeType = 'image/jpeg';
    sides.name = `${f.name} sides`;
    Object.assign(entry(f.id), { front: tex, sides });
  }
  return out;
}

/** Bake the tiles of the materials the export uses (JPEG, repeating). */
/**
 * A room's sky surfaces: each its own unlit mesh (KHR_materials_unlit) with
 * the sky as seen from the middle of the room, since nothing outside the app
 * looks the sky up by viewing direction.
 */
function addSkySurfaces(group: THREE.Group, room: Room, bakes: Map<SkyPart, HTMLCanvasElement> | undefined, opts: ExportOptions) {
  if (!bakes) return;
  for (const [p, canvas] of bakes) {
    if (p.kind === 'ceiling' && !opts.ceilings) continue;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.userData.mimeType = 'image/jpeg';
    const label = p.kind === 'wall' ? wallName(room, p.wall!) : p.kind === 'floor' ? 'Floor' : 'Ceiling';
    tex.name = `${room.name} ${label} Sky`;
    const mat = new THREE.MeshBasicMaterial({ map: tex });
    mat.name = tex.name;
    const mesh = new THREE.Mesh(p.geometry, mat);
    mesh.name = tex.name;
    mesh.userData = { type: 'sky', surface: p.kind, ...(p.wall !== undefined ? { wall: p.wall } : {}) };
    group.add(mesh);
  }
}

/** What every sky surface shows, baked from the middle of its room. */
async function bakeSky(project: Project, opts: ExportOptions): Promise<Map<string, Map<SkyPart, HTMLCanvasElement>>> {
  const out = new Map<string, Map<SkyPart, HTMLCanvasElement>>();
  if (!opts.sky || opts.format === 'obj') return out;
  const shares = sharedWalls(project.rooms);
  for (const room of project.rooms) {
    const parts = roomSkyParts(room, shares.get(room.id));
    if (parts.length) out.set(room.id, await bakeSkyParts(project, room, parts));
  }
  return out;
}

async function bakeTiles(project: Project, opts: ExportOptions, warnings: string[]): Promise<Map<string, THREE.Texture>> {
  const out = new Map<string, THREE.Texture>();
  if (!opts.materials || opts.format === 'obj') return out;
  const used = new Set<string>();
  for (const r of project.rooms) {
    const m = r.materials;
    if (!m) continue;
    for (const s of [m.floor, m.ceiling, m.walls, ...Object.values(m.wall ?? {})]) if (s) used.add(s.materialId);
  }
  for (const mat of project.materials) {
    if (!used.has(mat.id)) continue;
    const bmp = await imageBitmap(mat.imageId);
    if (!bmp) {
      warnings.push(`Left out the material ${mat.name}: its image isn't in this browser's storage.`);
      continue;
    }
    const tex = new THREE.CanvasTexture(bakeTile(bmp, mat, TILE_EXPORT_MAX_PX));
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.userData.mimeType = 'image/jpeg';
    tex.name = mat.name;
    out.set(mat.id, tex);
  }
  return out;
}

/** Straighten the photos the export includes into flat textures (JPEG in the file). */
async function bakePhotos(project: Project, opts: ExportOptions, warnings: string[]): Promise<Map<string, THREE.Texture>> {
  const out = new Map<string, THREE.Texture>();
  if (!opts.photos || opts.format === 'obj') return out;
  for (const w of project.wallImages) {
    if (opts.skipPhotos.includes(w.id)) continue;
    const room = photoValid(project, w);
    if (!room) continue;
    const bmp = await imageBitmap(w.imageId);
    if (!bmp) {
      warnings.push(`Left out ${w.name}: it isn't in this browser's storage.`);
      continue;
    }
    const r = wallRect(room, w);
    const k = Math.min(PHOTO_PX_PER_M, PHOTO_MAX_PX / Math.max(r.w, r.h));
    const canvas = bakeWallImage(bmp, w.pins, w.levelling, Math.max(16, Math.round(r.w * k)), Math.max(16, Math.round(r.h * k)));
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.userData.mimeType = 'image/jpeg';
    tex.name = w.name;
    out.set(w.id, tex);
  }
  return out;
}

/**
 * One empty per opening, at the middle of the wall thickness, bottom centre of
 * the opening (the sill). Local +X runs along the wall, +Z points into the room.
 */
function addOpeningMarkers(group: THREE.Group, room: Room) {
  const counts = { door: 0, window: 0 };
  for (const raw of room.openings) {
    if (raw.wall >= room.outline.length) continue;
    const o = clampOpening(room, raw);
    const e = edge(room.outline, o.wall);
    const half = room.thickness / 2;
    const marker = new THREE.Object3D();
    counts[o.kind]++;
    marker.name = `${room.name} ${o.kind === 'door' ? 'Door' : 'Window'} ${counts[o.kind]}`;
    marker.position.set(e.a.x + e.dir.x * o.offset + e.normal.x * half, o.sill, e.a.z + e.dir.z * o.offset + e.normal.z * half);
    // Ry(θ) maps +X to (cos θ, 0, -sin θ): align it with the wall direction.
    marker.rotation.y = Math.atan2(-e.dir.z, e.dir.x);
    marker.userData = {
      type: 'opening',
      kind: o.kind,
      width: round(o.width),
      height: round(o.height),
      sill: round(o.sill),
      wall: o.wall,
      wallThickness: round(room.thickness),
    };
    group.add(marker);
  }
}

export async function exportProject(
  project: Project,
  opts: ExportOptions,
  scanWorld?: { positions: Float32Array; colors: Float32Array | null },
  /** A room's scan-textured surfaces (see scanSkin.ts). */
  getSkins?: (roomId: string) => Promise<SkinPart[]>,
): Promise<ExportResult> {
  const warnings: string[] = [];
  const assets = new Map<string, LoadedAsset>();
  await Promise.all(
    [...new Set(project.objects.map((o) => o.assetId))].map(async (id) => {
      try {
        const a = await loadAsset(id);
        assets.set(id, a);
        // Keep bundled JPEG textures as JPEG (GLTFExporter defaults to PNG, ~5× larger).
        a.template.traverse((n) => {
          const m = (n as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
          if (!m || Array.isArray(m)) return;
          for (const t of [m.map, m.normalMap, m.roughnessMap, m.metalnessMap, m.aoMap, m.emissiveMap, m.alphaMap]) {
            if (t && !t.userData.mimeType && !a.info.user) t.userData.mimeType = 'image/jpeg';
          }
        });
      } catch (e) {
        warnings.push(`Skipped a model (${id}): ${(e as Error).message}`);
      }
    }),
  );
  const photos = await bakePhotos(project, opts, warnings);
  const skins = new Map<string, SkinPart[]>();
  if (opts.scanTextures && opts.format !== 'obj' && getSkins) {
    for (const r of project.rooms) {
      if (!r.scanTexture) continue;
      const parts = await getSkins(r.id);
      if (parts.length) skins.set(r.id, parts);
      else warnings.push(`${r.name} has no scan texture: it needs its mesh scan (.glb) loaded in this browser.`);
    }
  }
  const tiles = await bakeTiles(project, opts, warnings);
  const featureImages = await bakeFeatureImages(project, opts, warnings);
  const skyBakes = await bakeSky(project, opts);
  if (skyBakes.size && project.sky?.imageId === undefined && project.sky) warnings.push('The sky surfaces show the plain painted sky: add a panorama for a real one.');
  const scene = buildExportScene(project, opts, scanWorld, assets, photos, skins, tiles, featureImages, skyBakes);
  scene.updateMatrixWorld(true);

  let triangles = 0;
  let points = 0;
  scene.traverse((o) => {
    const geo = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    if (!geo) return;
    const n = geo.index ? geo.index.count : geo.getAttribute('position').count;
    if ((o as THREE.Points).isPoints) points += n;
    else triangles += n / 3;
  });
  const openings = project.rooms.reduce((s, r) => s + r.openings.length, 0);
  const base = safeName(project.name);

  let data: ArrayBuffer | string;
  let fileName: string;
  let mime: string;
  try {
    if (opts.format === 'obj') {
      data = `# SceneScheme export: ${project.name}\n# units: metres, Y up\n` + new OBJExporter().parse(scene);
      fileName = `${base}.obj`;
      mime = 'text/plain';
    } else {
      const binary = opts.format === 'glb';
      const out = await new GLTFExporter().parseAsync(scene, { binary, onlyVisible: false });
      data = binary ? (out as ArrayBuffer) : JSON.stringify(out, null, 2);
      fileName = `${base}.${binary ? 'glb' : 'gltf'}`;
      mime = binary ? 'model/gltf-binary' : 'model/gltf+json';
    }
  } finally {
    for (const t of photos.values()) t.dispose();
    for (const t of tiles.values()) t.dispose();
    for (const t of featureImages.values()) (t.front?.dispose(), t.sides?.dispose(), t.normal?.dispose());
    scene.traverse((o) => {
      if (o.userData.type === 'scanTexture' || o.userData.type === 'sky') ((o as THREE.Mesh).material as THREE.MeshStandardMaterial).map?.dispose();
    });
    // Free generated geometry; model geometry is shared with the editor's scene.
    scene.traverse((o) => {
      if (o.userData.type === 'object') return;
      let p: THREE.Object3D | null = o;
      while (p && p.userData.type !== 'object') p = p.parent;
      if (!p) (o as THREE.Mesh).geometry?.dispose();
    });
  }

  const bytes = typeof data === 'string' ? new Blob([data]).size : data.byteLength;
  const objects = project.objects.filter((o) => assets.has(o.assetId)).length;
  let scanTextures = 0, materials = 0, features = 0, sky = 0;
  scene.traverse((o) => {
    if (o.userData.type === 'sky') sky++;
    if (o.userData.type === 'feature') features++;
    if (o.userData.type === 'scanTexture') scanTextures++;
    if (o.userData.type === 'surfaceMaterial') materials++;
  });
  return { data, fileName, mime, stats: { rooms: project.rooms.length, openings, objects, portals: project.portals.length, photos: photos.size, scanTextures, materials, features, sky, triangles, points, bytes }, warnings };
}

const round = (v: number) => Math.round(v * 1000) / 1000;
const safeName = (s: string) => (s || 'scene').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'scene';
