// Mesh scans (.glb / .gltf, as LiDAR apps export them: a triangle mesh with
// photo textures) turned into a coloured point cloud, so the rest of the app
// treats them exactly like a PLY point cloud.
//
// Points are scattered over the triangles in proportion to their area (so
// density is even however the mesh was simplified) and take their colour
// from the texture at that spot. The scatter is seeded, so the same file
// always gives the same points: a restored session analyses and places the
// scan exactly as before.
import * as THREE from 'three/webgpu';
import { gltfLoader } from '../assets/library';
import type { RawCloud, UpAxis } from './ply';

/** Points per m² of surface. */
const DENSITY = 4000;
/** Never more than this many points (very large scans get thinner). */
const MAX_POINTS = 1_500_000;
/** Textures are read at most this size (they're only sampled for colour). */
const MAX_TEXTURE = 2048;

/** True if the bytes are a glTF file (binary GLB, or JSON glTF). */
export function isGltf(name: string, data: ArrayBuffer): boolean {
  const lower = name.toLowerCase();
  if (lower.endsWith('.glb') || lower.endsWith('.gltf')) return true;
  const head = new Uint8Array(data, 0, Math.min(4, data.byteLength));
  return String.fromCharCode(...head) === 'glTF';
}

interface Pixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** sRGB byte to linear 0..1 (the PLY loader stores colours linear too). */
const LINEAR = Float32Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
});

function readPixels(tex: THREE.Texture | null | undefined): Pixels | null {
  const img = tex?.image as (CanvasImageSource & { width: number; height: number }) | undefined;
  if (!img || !img.width || !img.height) return null;
  const k = Math.min(1, MAX_TEXTURE / Math.max(img.width, img.height));
  const width = Math.max(1, Math.round(img.width * k)), height = Math.max(1, Math.round(img.height * k));
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, width, height);
  return { data: ctx.getImageData(0, 0, width, height).data, width, height };
}

/** Small seeded generator (mulberry32). */
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Part {
  pos: THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
  uv: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined;
  col: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined;
  index: ArrayLike<number> | null;
  matrix: THREE.Matrix4;
  pixels: Pixels | null;
  /** The material's flat colour (linear), used without a texture. */
  base: THREE.Color;
  area: number;
}

/** Parse a mesh scan into a point cloud (Y up; Z-up files are turned upright). */
export async function parseMeshScan(name: string, data: ArrayBuffer, up: UpAxis): Promise<RawCloud> {
  const gltf = await gltfLoader().parseAsync(data, '');
  gltf.scene.updateMatrixWorld(true);

  const parts: Part[] = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  gltf.scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const g = mesh.geometry;
    const pos = g.getAttribute('position');
    if (!pos) return;
    const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
    const index = g.index ? g.index.array : null;
    const tris = (index ? index.length : pos.count) / 3;
    const vi = (k: number) => (index ? index[k] : k);
    let area = 0;
    for (let t = 0; t < tris; t++) {
      a.fromBufferAttribute(pos, vi(3 * t)).applyMatrix4(mesh.matrixWorld);
      b.fromBufferAttribute(pos, vi(3 * t + 1)).applyMatrix4(mesh.matrixWorld);
      c.fromBufferAttribute(pos, vi(3 * t + 2)).applyMatrix4(mesh.matrixWorld);
      area += b.sub(a).cross(c.sub(a)).length() / 2;
    }
    parts.push({
      pos,
      uv: g.getAttribute('uv'),
      col: g.getAttribute('color'),
      index,
      matrix: mesh.matrixWorld,
      pixels: mat?.map ? readPixels(mat.map) : null,
      base: mat?.color?.clone() ?? new THREE.Color(1, 1, 1),
      area,
    });
  });
  const total = parts.reduce((s, p) => s + p.area, 0);
  if (!parts.length || total <= 0) throw new Error('No surfaces found in this glTF file.');

  const density = Math.min(DENSITY, MAX_POINTS / total);
  const positions: number[] = [];
  const colors: number[] = [];
  const rand = rng(0x5ca2);
  const p = new THREE.Vector3();
  const uvA = new THREE.Vector2(), uvB = new THREE.Vector2(), uvC = new THREE.Vector2();
  let anyColour = false;

  for (const part of parts) {
    const { pos, uv, col, index, matrix, pixels, base } = part;
    const tris = (index ? index.length : pos.count) / 3;
    const vi = (k: number) => (index ? index[k] : k);
    if (pixels || col) anyColour = true;
    for (let t = 0; t < tris; t++) {
      const i0 = vi(3 * t), i1 = vi(3 * t + 1), i2 = vi(3 * t + 2);
      a.fromBufferAttribute(pos, i0).applyMatrix4(matrix);
      b.fromBufferAttribute(pos, i1).applyMatrix4(matrix);
      c.fromBufferAttribute(pos, i2).applyMatrix4(matrix);
      const area = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).length() / 2;
      const want = area * density;
      let n = Math.floor(want);
      if (rand() < want - n) n++;
      if (!n) continue;
      if (uv) {
        uvA.set(uv.getX(i0), uv.getY(i0));
        uvB.set(uv.getX(i1), uv.getY(i1));
        uvC.set(uv.getX(i2), uv.getY(i2));
      }
      for (let k = 0; k < n; k++) {
        // Uniform point in the triangle.
        let r1 = rand(), r2 = rand();
        if (r1 + r2 > 1) {
          r1 = 1 - r1;
          r2 = 1 - r2;
        }
        const w0 = 1 - r1 - r2;
        p.set(a.x * w0 + b.x * r1 + c.x * r2, a.y * w0 + b.y * r1 + c.y * r2, a.z * w0 + b.z * r1 + c.z * r2);
        if (up === 'z') positions.push(p.x, p.z, -p.y);
        else positions.push(p.x, p.y, p.z);

        if (pixels && uv) {
          // glTF UVs: (0, 0) is the image's top-left; repeat outside 0..1.
          const u = uvA.x * w0 + uvB.x * r1 + uvC.x * r2;
          const v = uvA.y * w0 + uvB.y * r1 + uvC.y * r2;
          const px = Math.min(pixels.width - 1, Math.floor((u - Math.floor(u)) * pixels.width));
          const py = Math.min(pixels.height - 1, Math.floor((v - Math.floor(v)) * pixels.height));
          const o = (py * pixels.width + px) * 4;
          colors.push(LINEAR[pixels.data[o]] * base.r, LINEAR[pixels.data[o + 1]] * base.g, LINEAR[pixels.data[o + 2]] * base.b);
        } else if (col) {
          const at = (ch: 'getX' | 'getY' | 'getZ') => col[ch](i0) * w0 + col[ch](i1) * r1 + col[ch](i2) * r2;
          colors.push(at('getX'), at('getY'), at('getZ'));
        } else {
          colors.push(base.r, base.g, base.b);
        }
      }
    }
  }

  // Keep the meshes themselves for the wall view, upright like the points.
  const mesh = new THREE.Group();
  mesh.add(gltf.scene);
  if (up === 'z') mesh.rotation.x = -Math.PI / 2; // (x, y, z) -> (x, z, -y)

  return {
    name,
    positions: new Float32Array(positions),
    colors: anyColour ? new Float32Array(colors) : null,
    hadFaces: true,
    mesh,
  };
}

/**
 * Size (m) of what a GLB holds, from its positions' min/max (no decoding),
 * or null if it can't be told cheaply (JSON glTF, compressed geometry).
 */
export function glbSize(data: ArrayBuffer): THREE.Vector3 | null {
  try {
    const view = new DataView(data);
    if (view.getUint32(0, true) !== 0x46546c67) return null; // 'glTF'
    const len = view.getUint32(12, true);
    const json = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 20, len)));
    const box = new THREE.Box3();
    for (const mesh of json.meshes ?? []) {
      for (const prim of mesh.primitives ?? []) {
        const acc = json.accessors?.[prim.attributes?.POSITION];
        if (acc?.min && acc?.max) box.union(new THREE.Box3(new THREE.Vector3(...acc.min), new THREE.Vector3(...acc.max)));
      }
    }
    return box.isEmpty() ? null : box.getSize(new THREE.Vector3());
  } catch {
    return null;
  }
}

/** A GLB big enough to be a room (rather than a piece of furniture). */
export function looksLikeRoomScan(data: ArrayBuffer): boolean {
  const s = glbSize(data);
  if (!s) return false;
  const [w, d] = [s.x, s.z].sort((p, q) => p - q);
  return w >= 2.2 && d >= 2.4 && s.y >= 1.8 && s.y <= 6;
}
