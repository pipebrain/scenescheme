// What this browser keeps for the project, by kind, and what nothing uses
// any more (images and scans left behind by removed photos, features or
// materials, or by a project that was replaced by another).
import { LEGACY_SCAN_ID, storedSizes } from './persist';
import type { Project } from './types';

export type StorageKind = 'scans' | 'photos' | 'materials' | 'pictures' | 'relief' | 'sky' | 'models' | 'project' | 'history' | 'unused';

export interface StorageReport {
  total: number;
  /** Bytes and item count per kind (kinds with nothing are left out). */
  kinds: { kind: StorageKind; bytes: number; count: number }[];
  /** Keys nothing in the project or its undo history uses: safe to delete. */
  unusedKeys: string[];
  /** Image ids among them. */
  unusedImages: string[];
}

export const KIND_LABELS: Record<StorageKind, string> = {
  scans: 'Scans',
  photos: 'Wall photos',
  materials: 'Material photos',
  pictures: 'Feature pictures',
  relief: 'Relief maps',
  sky: 'Sky panorama',
  models: 'Your models',
  project: 'Project',
  history: 'Only in undo history',
  unused: 'Unused',
};

/**
 * Measure storage against the project (`versions[0]`) and its undo history
 * (the rest). An image counts under the first kind that uses it.
 */
export async function measureStorage(versions: Project[]): Promise<StorageReport> {
  const [project] = versions;
  const kindOf = new Map<string, StorageKind>();
  const mark = (id: string, k: StorageKind) => kindOf.has(id) || kindOf.set(id, k);
  for (const w of project.wallImages) mark(w.imageId, 'photos');
  for (const m of project.materials) mark(m.imageId, 'materials');
  for (const f of project.features) {
    if (f.image) mark(f.image.imageId, 'pictures');
    if (f.relief) mark(f.relief.heightId, 'relief');
  }
  if (project.sky?.imageId) mark(project.sky.imageId, 'sky');
  for (const p of versions.slice(1)) {
    if (p.sky?.imageId) mark(p.sky.imageId, 'history');
    for (const w of p.wallImages) mark(w.imageId, 'history');
    for (const m of p.materials) mark(m.imageId, 'history');
    for (const f of p.features) {
      if (f.image) mark(f.image.imageId, 'history');
      if (f.relief) mark(f.relief.heightId, 'history');
    }
  }
  const scanIds = new Set(versions.flatMap((p) => p.scans.map((s) => s.id)));

  const sums = new Map<StorageKind, { bytes: number; count: number }>();
  const unusedKeys: string[] = [];
  const unusedImages: string[] = [];
  let total = 0;
  for (const { key, bytes } of await storedSizes()) {
    let kind: StorageKind;
    if (key === 'project') kind = 'project';
    else if (key.startsWith('asset:')) kind = 'models';
    else if (key.startsWith('scan:') || key === 'scan') {
      const id = key === 'scan' ? LEGACY_SCAN_ID : key.slice(5);
      kind = scanIds.has(id) ? 'scans' : 'unused';
    } else if (key.startsWith('image:')) {
      kind = kindOf.get(key.slice(6)) ?? 'unused';
      if (kind === 'unused') unusedImages.push(key.slice(6));
    } else continue; // something this app doesn't know: leave it alone
    if (kind === 'unused') unusedKeys.push(key);
    const s = sums.get(kind) ?? { bytes: 0, count: 0 };
    s.bytes += bytes;
    s.count++;
    sums.set(kind, s);
    total += bytes;
  }
  const order: StorageKind[] = ['scans', 'photos', 'materials', 'pictures', 'relief', 'sky', 'models', 'project', 'history', 'unused'];
  return { total, kinds: order.filter((k) => sums.has(k)).map((k) => ({ kind: k, ...sums.get(k)! })), unusedKeys, unusedImages };
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}
