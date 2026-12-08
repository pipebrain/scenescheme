// Photos for wall projections, kept in this browser's storage (IndexedDB).
//
// An imported photo is turned upright (EXIF orientation), shrunk to at most
// 4096 px and re-encoded as JPEG. That also drops its metadata (camera, GPS
// position, time). It is keyed by a hash of the result, so importing the
// same photo twice stores it once.
import { loadImageLocal, saveImageLocal } from './persist';
import { crc32 } from './zip';

export const MAX_IMAGE_PX = 4096;

export interface ImageInfo {
  id: string;
  width: number;
  height: number;
}

const blobs = new Map<string, Blob>();
const bitmaps = new Map<string, Promise<ImageBitmap | null>>();

/** A short hash of some bytes (images, scan files): 20 hex digits of SHA-256. */
export async function hashId(bytes: Uint8Array): Promise<string> {
  try {
    const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource));
    return [...d.slice(0, 10)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    // crypto.subtle needs a secure context; fall back to CRC and length.
    return `${crc32(bytes).toString(16).padStart(8, '0')}${bytes.length.toString(16)}`;
  }
}

/** Import a photo file: upright, ≤ 4096 px, JPEG, stored. */
export async function importImage(file: Blob): Promise<ImageInfo> {
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('This image could not be read. Use a JPEG, PNG or WebP (iPhone HEIC photos open in Safari only).');
  }
  const k = Math.min(1, MAX_IMAGE_PX / Math.max(bmp.width, bmp.height));
  const width = Math.max(1, Math.round(bmp.width * k)), height = Math.max(1, Math.round(bmp.height * k));
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bmp, 0, 0, width, height);
  bmp.close();
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const id = await hashId(bytes);
  await putImage(id, blob);
  return { id, width, height };
}

/** Store an image as it is (a PNG the app made, e.g. a height map), keyed by its hash. */
export async function storeImage(blob: Blob): Promise<string> {
  const id = await hashId(new Uint8Array(await blob.arrayBuffer()));
  await putImage(id, blob);
  return id;
}

/** Store image bytes under an id (from a project bundle). */
export async function putImage(id: string, blob: Blob) {
  blobs.set(id, blob);
  await saveImageLocal(id, blob);
}

/** The stored image (JPEG, or PNG for height maps), or undefined if this browser doesn't have it. */
export async function imageBlob(id: string): Promise<Blob | undefined> {
  const hit = blobs.get(id);
  if (hit) return hit;
  const b = await loadImageLocal(id).catch(() => undefined);
  if (b) blobs.set(id, b);
  return b;
}

/** Forget images deleted from storage (the in-memory copies). */
export function forgetImages(ids: string[]) {
  for (const id of ids) {
    blobs.delete(id);
    bitmaps.delete(id);
  }
}

/** The decoded image (shared; don't close it), or null if missing. */
export function imageBitmap(id: string): Promise<ImageBitmap | null> {
  let p = bitmaps.get(id);
  if (!p) {
    p = imageBlob(id).then((b) => (b ? createImageBitmap(b) : null)).catch(() => null);
    bitmaps.set(id, p);
  }
  return p;
}
