// Model library: the bundled CC0 catalog plus models the user uploads.
// Loading is cached per asset; each loaded model is normalised so its pivot is
// the bottom centre of its bounds and it is in metres.
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { deleteUserAsset, listUserAssets, loadUserAsset, saveUserAsset } from '../model/persist';

export interface AssetInfo {
  id: string;
  name: string;
  category: string;
  /** URL relative to the site root (bundled assets). */
  url?: string;
  thumb?: string;
  /** Real-world size in metres as published by the source (x, depth, height), if known. */
  dimensions?: [number, number, number] | null;
  license: string;
  authors: string[];
  source?: string;
  user?: boolean;
}

export interface LoadedAsset {
  info: AssetInfo;
  /** Template to clone: pivot at bottom centre, metres. */
  template: THREE.Group;
  /** Size of the template's bounds (m). */
  size: THREE.Vector3;
}

const base = import.meta.env.BASE_URL;
let catalog: AssetInfo[] = [];
const cache = new Map<string, Promise<LoadedAsset>>();
let loader: GLTFLoader | null = null;

/** Call once the renderer exists (KTX2 needs to know which GPU formats it supports). */
export function initLoaders(renderer: THREE.WebGPURenderer) {
  const draco = new DRACOLoader().setDecoderPath(`${base}libs/draco/`);
  const ktx2 = new KTX2Loader().setTranscoderPath(`${base}libs/basis/`).detectSupport(renderer);
  loader = new GLTFLoader().setDRACOLoader(draco).setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder);
}

/** The configured glTF loader (Draco, KTX2, meshopt), for other glTF files such as mesh scans. */
export function gltfLoader(): GLTFLoader {
  if (!loader) throw new Error('Loaders not initialised');
  return loader;
}

export async function loadCatalog(): Promise<AssetInfo[]> {
  const res = await fetch(`${base}assets/polyhaven/catalog.json`);
  const bundled: AssetInfo[] = res.ok ? (await res.json()).assets : [];
  const user: AssetInfo[] = listUserAssets().map((u) => ({
    id: u.id,
    name: u.name,
    category: 'my models',
    license: 'your own',
    authors: [],
    user: true,
  }));
  catalog = [...bundled, ...user];
  return catalog;
}

export function assetInfo(id: string): AssetInfo | undefined {
  return catalog.find((a) => a.id === id);
}

export function loadAsset(id: string): Promise<LoadedAsset> {
  let p = cache.get(id);
  if (!p) {
    p = load(id);
    cache.set(id, p);
    p.catch(() => cache.delete(id));
  }
  return p;
}

async function load(id: string): Promise<LoadedAsset> {
  if (!loader) throw new Error('Loaders not initialised');
  const info = assetInfo(id);
  if (!info) throw new Error(`Unknown model ${id}`);
  let gltf;
  if (info.user) {
    const stored = await loadUserAsset(id);
    if (!stored) throw new Error(`${info.name} is not stored in this browser`);
    gltf = await loader.parseAsync(stored.data, '');
  } else {
    gltf = await loader.loadAsync(`${base}${info.url}`);
  }
  return normalise(info, gltf.scene);
}

/** Pivot at bottom centre; fix obviously wrong units (cm/mm exports) for uploads. */
function normalise(info: AssetInfo, scene: THREE.Object3D): LoadedAsset {
  scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(scene);
  const size = box.getSize(new THREE.Vector3());
  let k = 1;
  const max = Math.max(size.x, size.y, size.z);
  if (info.user) {
    if (max > 50) k = 0.001; // millimetres
    else if (max > 8) k = 0.01; // centimetres
  }
  const center = box.getCenter(new THREE.Vector3());
  scene.position.set(-center.x, -box.min.y, -center.z);
  const inner = new THREE.Group();
  inner.add(scene);
  inner.scale.setScalar(k);
  const template = new THREE.Group();
  template.name = info.name;
  template.add(inner);
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    m.castShadow = m.receiveShadow = false;
    // Poly Haven ships authoring masks in COLOR_0/COLOR_1. glTF says COLOR_0
    // tints the base colour, which turns e.g. the coffee table black; Blender
    // ignores them for shading too, so drop them from bundled models.
    if (!info.user) {
      for (const name of Object.keys(m.geometry.attributes)) if (name.startsWith('color')) m.geometry.deleteAttribute(name);
      for (const mat of Array.isArray(m.material) ? m.material : [m.material]) mat.vertexColors = false;
    }
  });
  return { info, template, size: size.multiplyScalar(k) };
}

/** Store an uploaded .glb/.gltf in this browser and add it to the library. */
export async function addUserAsset(file: File): Promise<AssetInfo> {
  const data = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-1', data);
  const hash = [...new Uint8Array(digest)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
  const id = `user:${hash}`;
  const name = file.name.replace(/\.(glb|gltf)$/i, '').replace(/[_-]+/g, ' ').trim() || 'Model';
  // Parse first so a broken file never lands in the library.
  if (!loader) throw new Error('Loaders not initialised');
  await loader.parseAsync(data.slice(0), '');
  await saveUserAsset({ id, name, fileName: file.name, data });
  const info: AssetInfo = { id, name, category: 'my models', license: 'your own', authors: [], user: true };
  catalog = [...catalog.filter((a) => a.id !== id), info];
  cache.delete(id);
  return info;
}

/** Remove an uploaded model from this browser. Placed copies show a placeholder. */
export async function removeUserAsset(id: string): Promise<AssetInfo[]> {
  await deleteUserAsset(id);
  catalog = catalog.filter((a) => a.id !== id);
  cache.delete(id);
  return catalog;
}

export function currentCatalog(): AssetInfo[] {
  return catalog;
}
