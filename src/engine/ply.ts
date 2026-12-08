import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';

export type UpAxis = 'y' | 'z';

export interface RawCloud {
  name: string;
  /** Packed XYZ in metres, Y up. */
  positions: Float32Array;
  /** Packed RGB in 0..1, or null if the file has no colors. */
  colors: Float32Array | null;
  /** True if the file also contained faces (a mesh export); only vertices are used. */
  hadFaces: boolean;
  /** A glTF scan's own meshes (Y up, raw frame), kept for display in the wall view. */
  mesh?: import('three/webgpu').Object3D;
}

/**
 * Parse an ASCII or binary PLY. Only vertices (and their colors) are kept, so
 * both point cloud and mesh exports work. Z-up files are converted to Y-up.
 */
export function parsePly(name: string, data: ArrayBuffer, up: UpAxis): RawCloud {
  const geometry = new PLYLoader().parse(data);
  const pos = geometry.getAttribute('position');
  if (!pos || pos.count === 0) throw new Error('No vertices found in this PLY file.');

  const positions = new Float32Array(pos.array as ArrayLike<number>);
  if (up === 'z') {
    // (x, y, z) Z-up  ->  (x, z, -y) Y-up
    for (let i = 0; i < positions.length; i += 3) {
      const y = positions[i + 1];
      positions[i + 1] = positions[i + 2];
      positions[i + 2] = -y;
    }
  }

  const col = geometry.getAttribute('color');
  let colors: Float32Array | null = null;
  if (col && col.count === pos.count) {
    colors = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      colors[i * 3] = col.getX(i);
      colors[i * 3 + 1] = col.getY(i);
      colors[i * 3 + 2] = col.getZ(i);
    }
  }

  const hadFaces = geometry.index !== null && geometry.index.count > 0;
  geometry.dispose();
  return { name, positions, colors, hadFaces };
}
