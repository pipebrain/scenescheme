// Local persistence: the project (small JSON) in localStorage, the scan file
// (possibly 100+ MB) in IndexedDB. Nothing leaves the browser.
import type { Project } from './types';

const PROJECT_KEY = 'scan2scene.project.v1';
const DB_NAME = 'scan2scene';
const STORE = 'files';

export function saveProjectLocal(p: Project) {
  try {
    localStorage.setItem(PROJECT_KEY, JSON.stringify(p));
  } catch (e) {
    console.warn('Autosave failed', e);
  }
}

export function loadProjectLocal(): Project | null {
  try {
    const s = localStorage.getItem(PROJECT_KEY);
    return s ? parseProject(s) : null;
  } catch {
    return null;
  }
}

export async function clearLocal() {
  localStorage.removeItem(PROJECT_KEY);
  const keys = (await idb('readonly', (s) => s.getAllKeys())) as IDBValidKey[];
  for (const k of keys) if (typeof k === 'string' && (k === 'scan' || k.startsWith('scan:') || k.startsWith('image:'))) await idb('readwrite', (s) => s.delete(k));
}

/** The id given to the scan of a version 1 project (which had one scan). */
export const LEGACY_SCAN_ID = 'scan_1';

export function parseProject(json: string): Project {
  const p = JSON.parse(json);
  if (p?.format !== 'scan2scene' || !Array.isArray(p.rooms) || (p.version !== 1 && p.version !== 2)) {
    throw new Error('Not a SceneScheme project file.');
  }
  if (p.version === 1) {
    // Version 1: one scan, stored as `scan` + `alignment`.
    p.scans = p.scan && p.alignment ? [{ id: LEGACY_SCAN_ID, fileName: p.scan.fileName, upAxis: p.scan.upAxis, alignment: p.alignment }] : [];
    for (const r of p.rooms) if (p.scans.length) r.scanId = LEGACY_SCAN_ID;
    delete p.scan;
    delete p.alignment;
    p.version = 2;
  }
  p.objects ??= []; // projects saved before objects existed
  p.portals ??= [];
  p.wallImages ??= [];
  p.materials ??= [];
  p.features ??= [];
  return p as Project;
}

export interface StoredScan {
  name: string;
  data: ArrayBuffer;
}

export function saveScanLocal(id: string, scan: StoredScan) {
  return idb('readwrite', (s) => s.put(scan, `scan:${id}`));
}

/** A stored scan file; falls back to where version 1 kept its only scan. */
export async function loadScanLocal(id: string): Promise<StoredScan | undefined> {
  const s = (await idb('readonly', (st) => st.get(`scan:${id}`))) as StoredScan | undefined;
  if (s || id !== LEGACY_SCAN_ID) return s;
  return (await idb('readonly', (st) => st.get('scan'))) as StoredScan | undefined;
}

export function deleteScanLocal(id: string) {
  return idb('readwrite', (s) => s.delete(`scan:${id}`));
}

function idb<T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(STORE, mode);
      const req = op(tx.objectStore(STORE));
      tx.oncomplete = () => {
        db.close();
        resolve(req.result);
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
}

/** Every stored item's key and size in bytes (IndexedDB), and the project's (localStorage). */
export async function storedSizes(): Promise<{ key: string; bytes: number }[]> {
  const out: { key: string; bytes: number }[] = [];
  const project = localStorage.getItem(PROJECT_KEY);
  if (project) out.push({ key: 'project', bytes: project.length * 2 }); // UTF-16
  await new Promise<void>((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).openCursor();
      req.onsuccess = () => {
        const c = req.result;
        if (!c) return;
        const v = c.value as Blob | { data?: ArrayBuffer } | undefined;
        const bytes = v instanceof Blob ? v.size : v?.data instanceof ArrayBuffer ? v.data.byteLength : 0;
        out.push({ key: String(c.key), bytes });
        c.continue();
      };
      tx.oncomplete = () => (db.close(), resolve());
      tx.onerror = () => (db.close(), reject(tx.error));
    };
  });
  return out;
}

/** Delete stored items by key (IndexedDB). */
export async function deleteStored(keys: string[]) {
  for (const k of keys) await idb('readwrite', (s) => s.delete(k));
}

// ---- photos (see images.ts) ---------------------------------------------

export function saveImageLocal(id: string, blob: Blob) {
  return idb('readwrite', (s) => s.put(blob, `image:${id}`));
}

export function loadImageLocal(id: string): Promise<Blob | undefined> {
  return idb('readonly', (s) => s.get(`image:${id}`)) as Promise<Blob | undefined>;
}

// ---- user-uploaded models -------------------------------------------------

export interface StoredAsset {
  id: string;
  name: string;
  fileName: string;
  data: ArrayBuffer;
}

const USER_ASSETS_KEY = 'scan2scene.userAssets.v1';

export function listUserAssets(): { id: string; name: string; fileName: string }[] {
  try {
    return JSON.parse(localStorage.getItem(USER_ASSETS_KEY) || '[]');
  } catch {
    return [];
  }
}

export async function saveUserAsset(a: StoredAsset) {
  await idb('readwrite', (s) => s.put(a, `asset:${a.id}`));
  const list = listUserAssets().filter((x) => x.id !== a.id);
  list.push({ id: a.id, name: a.name, fileName: a.fileName });
  localStorage.setItem(USER_ASSETS_KEY, JSON.stringify(list));
}

export function loadUserAsset(id: string): Promise<StoredAsset | undefined> {
  return idb('readonly', (s) => s.get(`asset:${id}`)) as Promise<StoredAsset | undefined>;
}

export async function deleteUserAsset(id: string) {
  await idb('readwrite', (s) => s.delete(`asset:${id}`));
  localStorage.setItem(USER_ASSETS_KEY, JSON.stringify(listUserAssets().filter((x) => x.id !== id)));
}

/** Offer a file download (used for "Save project"). */
export function downloadFile(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
