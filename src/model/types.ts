/** A point on the floor plane (world frame: X right, Z toward the viewer in top view, metres). */
export interface Vec2 {
  x: number;
  z: number;
}

export type OpeningKind = 'door' | 'window';

/** A rectangular hole in one wall of a room. */
export interface Opening {
  id: string;
  kind: OpeningKind;
  /** Index of the wall: the edge from outline[wall] to outline[wall + 1]. */
  wall: number;
  /** Distance from the wall's start to the opening's centre, along the inner face (m). */
  offset: number;
  width: number;
  height: number;
  /** Height of the bottom edge above the floor (0 for doors). */
  sill: number;
}

/**
 * A room shell: a closed floor outline extruded to the ceiling. The outline is
 * the *inner* face of the walls (what the scanner sees); walls grow outward by
 * `thickness`. Outlines are kept counter-clockwise (positive signed area).
 */
export interface Room {
  id: string;
  name: string;
  outline: Vec2[];
  /** Floor to ceiling (m). */
  height: number;
  thickness: number;
  openings: Opening[];
  /** The scan this room was traced on; the room moves with it. */
  scanId?: string;
  /** Surface colours (sRGB hex, e.g. '#e9e5dc'); unset parts use the defaults. */
  colors?: RoomColors;
  /**
   * Show the scan's own colours on the walls, floor and ceiling (copied from
   * a mesh scan in this browser; see engine/scanSkin.ts). Photos go over them.
   */
  scanTexture?: boolean;
  /** Tiling materials on the room's surfaces; they go over the colours and the scan texture. */
  materials?: RoomMaterials;
  /** Per wall index: the wall's own name and colour. */
  wallInfo?: Record<number, WallInfo>;
}

/** One wall's own settings (unset: the room's). */
export interface WallInfo {
  /** A name to know it by ("Fireplace wall"); unset: "Wall 3". */
  name?: string;
  /** Its own colour (sRGB hex), over the room's wall colour. */
  color?: string;
}

/** Which tiling material each surface of a room has (unset: none). */
export interface RoomMaterials {
  floor?: SurfaceMaterial;
  ceiling?: SurfaceMaterial;
  /** Every wall, unless `wall` has one of its own. */
  walls?: SurfaceMaterial;
  /** Per wall index: overrides `walls` (null: no material on that wall). */
  wall?: Record<number, SurfaceMaterial | null>;
}

/** `SurfaceMaterial.materialId` for a sky surface: it shows the project's sky instead of a tile. */
export const SKY_MATERIAL = 'sky';

/**
 * The project's sky. Surfaces with the Sky material show it, like a window onto
 * something very far away, and play mode shows it outside the windows.
 *
 * 2D: an equirectangular panorama (2:1), looked up by the direction you look in.
 * 3D: a sky room, a room of the project built at 1/`scale` (a miniature of the
 * view outside). In play it's drawn from a camera at your position ÷ `scale`,
 * behind everything; sky surfaces and windows show it. Its own sky surfaces
 * show the panorama: a sky room never shows another sky room.
 */
export interface Sky {
  /** The panorama's key in browser storage (2:1 JPEG); unset: a plain painted sky. */
  imageId?: string;
  /** Its name, for lists and the bundle. */
  name?: string;
  /** Turn of the panorama about the vertical (degrees, anticlockwise from above). */
  rotation: number;
  /** Brightness (1: as the photo). */
  exposure: number;
  /** The sky room (3D sky). */
  roomId?: string;
  /** A metre in the sky room stands for `scale` metres outside (e.g. 16). */
  scale?: number;
  /** Where the world's floor is in the sky room, above its floor (m, sky-room units). */
  height?: number;
}

/** A tiling material on one surface, and how it's laid. */
export interface SurfaceMaterial {
  materialId: string;
  /** Turn of the pattern (degrees, anticlockwise seen face-on / from above). */
  rotation: number;
  /** Shift of the pattern (m): along the surface's first and second axes. */
  offset: [number, number];
}

/**
 * A tiling material cut from a photo (or a capture from the scan): the four
 * pins mark one tile in the image, like a wall photo's pins; it's
 * straightened, evened out and blended at its edges so it repeats without seams.
 */
export interface TileMaterial {
  id: string;
  name: string;
  /** The source image's key in browser storage. */
  imageId: string;
  /** The tile's corners in the image (0..1, y down): bottom-left, bottom-right, top-right, top-left. */
  pins: [number, number][];
  /** One tile's real size (m): across, up. */
  size: [number, number];
  /** Brightness evening 0..1, as for wall photos. */
  levelling: number;
  /** Width of the blended band at the tile's edges, as a share of the tile (0..0.5). */
  blend: number;
  /** A capture from the scan: its pixels per metre (then the size follows the pins). */
  pxPerM?: number;
}

export interface RoomColors {
  walls?: string;
  floor?: string;
  ceiling?: string;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/**
 * A piece of furniture or any other model placed in the scene. The asset's
 * pivot is normalised to the bottom centre of its bounds, so `position` is the
 * point on the floor (or surface) it stands on.
 */
export interface PlacedObject {
  id: string;
  assetId: string;
  name: string;
  position: Vec3;
  /** Euler angles in degrees, applied Y, then X, then Z (yaw first). */
  rotation: Vec3;
  scale: Vec3;
  /** Play-mode settings; anything left out is estimated. */
  physics?: ObjectPhysics;
}

export interface ObjectPhysics {
  /** Mass in kg (otherwise estimated from size and kind, see play/mass.ts). */
  mass?: number;
  /** Doesn't move in play mode (built-ins, very heavy furniture). */
  fixed?: boolean;
  /** Restitution 0..1 (otherwise a little: 0.1). */
  bounce?: number;
}

/** How the raw scan maps into the world frame (see engine/scan.ts toWorld). */
export interface Alignment {
  yawDeg: number;
  offsetX: number;
  offsetZ: number;
  /** Raw-frame floor height; world y = raw y - floor. */
  floor: number;
  /** Detected floor-to-ceiling height. */
  ceilingHeight: number;
}

/**
 * One scan in the project. Several scans (one per room, typically) are each
 * placed in the shared world frame by their own alignment.
 */
export interface ScanRef {
  id: string;
  fileName: string;
  upAxis: 'y' | 'z';
  alignment: Alignment;
  /** The scan file's size and a hash of it, to tell when another file is picked to re-attach it. */
  fingerprint?: ScanFingerprint;
}

export interface ScanFingerprint {
  bytes: number;
  hash: string;
}

/** One side of a portal: a door in a room. */
export interface PortalEnd {
  roomId: string;
  openingId: string;
}

/**
 * A connection between two rooms through a pair of doors (the edges of the
 * room graph). Linking aligns the rooms so the two doors meet.
 */
export interface Portal {
  id: string;
  a: PortalEnd;
  b: PortalEnd;
}

/** A rectangle on a wall's inner face: `u` metres along it from its start, `v` up from the floor. */
export interface WallRect {
  u: number;
  v: number;
  w: number;
  h: number;
}

/**
 * A photo pinned onto a wall (or a rectangle of one). The four pins are where
 * the target's corners are in the photo, in image coordinates (0..1, x right,
 * y down), in the order bottom-left, bottom-right, top-right, top-left. They
 * define a perspective correction (homography) that straightens the photo.
 */
export interface WallImage {
  id: string;
  roomId: string;
  wall: number;
  /** The covered part of the wall; the whole wall when unset. */
  rect?: WallRect;
  /** The image's key in browser storage (see model/images.ts). */
  imageId: string;
  /** The original file's name, for lists. */
  name: string;
  pins: [number, number][];
  /** Brightness evening, 0 (off) .. 1 (fully divides out large-scale light falloff). */
  levelling: number;
  /** Display opacity 0..1 (1 when unset); export is always opaque. */
  opacity?: number;
}

/** The outline of a feature's front: a rectangle, a round-topped arch, or an oval. */
export type FeatureMask = 'rect' | 'arch' | 'oval';

/** A feature on a wall: a rectangle of the wall's inner face. */
export interface FeatureOnWall {
  roomId: string;
  wall: number;
  rect: WallRect;
}

/** A free-standing feature (a tabletop, a TV): the centre of its front face, turned like a model. */
export interface FeatureFree {
  position: Vec3;
  /** Euler angles in degrees, as for models; unturned, the front faces +Z. */
  rotation: Vec3;
  /** Width and height of the front (m). */
  size: [number, number];
}

/** A feature's front image: a photo pinned at its corners, or a capture from the scan. */
export interface FeatureImage {
  imageId: string;
  /** The photo's file name, or "Scan capture". */
  name: string;
  /** The front's corners in the image (0..1, y down): bottom-left, bottom-right, top-right, top-left. */
  pins: [number, number][];
  levelling: number;
  /** Taken from the scan (a capture covers the front exactly). */
  fromScan?: boolean;
}

/**
 * A feature plane: a fireplace, a framed picture, a mirror, a tabletop. Its
 * own object with its own image, on a wall or free-standing, and optionally
 * standing out as a box (the image on its front, its edges stretched along
 * the sides).
 */
export interface Feature {
  id: string;
  name: string;
  host: FeatureOnWall | FeatureFree;
  /** How far it stands out from its wall, or a free feature's thickness behind its front (m); 0: flat. */
  depth: number;
  /** Shape of the front (a rectangle when unset). */
  mask?: FeatureMask;
  image?: FeatureImage;
  /** Relief captured from the scan mesh: a normal map, or a displaced front. */
  relief?: FeatureRelief;
}

/**
 * A height map over the feature's front (0..1 over its bounding rectangle,
 * like the picture before its pins), stored as a 16-bit PNG: red the high
 * byte, green the low; 0 is −range, 65535 is +range (m), out of the front.
 */
export interface FeatureRelief {
  heightId: string;
  range: number;
  /** Multiplies the relief (normal map and displacement); 1 is as scanned. */
  strength: number;
  /** Real geometry: the front is a displaced grid (rectangles only), in the app, play and the export. */
  displace: boolean;
  /** The front's size when it was captured (m): a resize stretches it. */
  size: [number, number];
}

export interface Project {
  format: 'scan2scene';
  version: 2;
  name: string;
  scans: ScanRef[];
  rooms: Room[];
  portals: Portal[];
  objects: PlacedObject[];
  /** Photos projected onto walls (left out by older versions). */
  wallImages: WallImage[];
  /** Tiling materials (left out by older versions). */
  materials: TileMaterial[];
  /** Feature planes (left out by older versions). */
  features: Feature[];
  /** The sky (panorama and / or sky room), if the project has one. */
  sky?: Sky;
}

export const emptyProject = (): Project => ({
  format: 'scan2scene',
  version: 2,
  name: 'Untitled',
  scans: [],
  rooms: [],
  portals: [],
  objects: [],
  wallImages: [],
  materials: [],
  features: [],
});

export const DEFAULTS = {
  wallThickness: 0.12,
  roomHeight: 2.5,
  door: { width: 0.9, height: 2.05, sill: 0 },
  window: { width: 1.2, height: 1.1, sill: 0.9 },
} as const;

let counter = 0;
export const newId = (prefix: string) =>
  `${prefix}_${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
