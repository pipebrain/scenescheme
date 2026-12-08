import * as THREE from 'three/webgpu';
import { loadAsset } from '../assets/library';
import type { PlacedObject, Vec3 } from '../model/types';
import type { Viewer } from './viewer';

const DEG = Math.PI / 180;

interface Node {
  container: THREE.Group;
  assetId: string;
  loaded: boolean;
}

/**
 * Placed objects in the 3D scene: keeps three.js nodes in step with the
 * project, loads models on demand (with a placeholder box meanwhile), picks
 * objects under the pointer. (The move / rotate / scale gizmo is the
 * editor's: see engine/gizmo.ts.)
 */
export class ObjectLayer {
  readonly root = new THREE.Group();
  /** Called when a model fails to load. */
  onError: (message: string) => void = () => {};

  private nodes = new Map<string, Node>();
  private selection = new THREE.Box3Helper(new THREE.Box3(), 0x5b9dff);
  private selectedId: string | null = null;
  private frozen = false;
  private last: { objects: PlacedObject[]; selectedId: string | null } = { objects: [], selectedId: null };
  private ghost: { container: THREE.Group; assetId: string } | null = null;
  private ray = new THREE.Raycaster();
  private placeholderGeo = new THREE.BoxGeometry(0.4, 0.4, 0.4).translate(0, 0.2, 0);
  private placeholderMat = new THREE.MeshBasicNodeMaterial({ color: 0xff8a65, wireframe: true });

  constructor(private viewer: Viewer) {
    this.root.name = 'objects';
    viewer.scene.add(this.root);
    this.selection.visible = false;
    viewer.scene.add(this.selection);
    viewer.wallHidden.push(this.root);
  }

  /** Bring the scene in line with the project's objects. */
  sync(objects: PlacedObject[], selectedId: string | null) {
    this.last = { objects, selectedId };
    // Play mode moves the nodes itself: only add/remove, never reposition.
    if (this.frozen) selectedId = null;
    const keep = new Set(objects.map((o) => o.id));
    for (const [id, node] of this.nodes) {
      if (!keep.has(id)) {
        this.root.remove(node.container);
        this.nodes.delete(id);
      }
    }
    for (const o of objects) {
      let node = this.nodes.get(o.id);
      if (!node || node.assetId !== o.assetId) {
        if (node) this.root.remove(node.container);
        node = this.createNode(o.id, o.assetId);
        this.nodes.set(o.id, node);
      }
      if (!this.frozen) applyTransform(node.container, o);
      node.container.name = o.name;
    }

    this.selectedId = selectedId;
    this.updateSelectionBox();
  }

  /**
   * Hand the objects to play mode (true): no selection, and the
   * nodes stay wherever physics puts them. Unfreezing puts every object back
   * where the project says (call sync first if the project just changed).
   */
  freeze(on: boolean) {
    if (this.frozen === on) return;
    this.frozen = on;
    const { objects, selectedId } = this.last;
    this.sync(objects, selectedId);
  }

  /** The scene node of a placed object (its transform is the object's). */
  container(id: string): THREE.Group | undefined {
    return this.nodes.get(id)?.container;
  }

  private createNode(id: string, assetId: string): Node {
    const container = new THREE.Group();
    container.userData.objectId = id;
    const placeholder = new THREE.Mesh(this.placeholderGeo, this.placeholderMat);
    container.add(placeholder);
    this.root.add(container);
    const node: Node = { container, assetId, loaded: false };
    loadAsset(assetId)
      .then((a) => {
        if (this.nodes.get(id) !== node) return;
        container.remove(placeholder);
        const model = a.template.clone(true);
        model.traverse((o) => {
          o.castShadow = true;
          o.receiveShadow = true;
        });
        container.add(model);
        node.loaded = true;
        this.updateSelectionBox();
      })
      .catch((e) => this.onError(`Could not load a model: ${(e as Error).message}`));
    return node;
  }

  private updateSelectionBox() {
    const node = this.selectedId ? this.nodes.get(this.selectedId) : undefined;
    if (!node) {
      this.selection.visible = false;
      return;
    }
    node.container.updateMatrixWorld(true);
    this.selection.box.setFromObject(node.container);
    this.selection.visible = true;
  }

  /** Bounds of a placed object in world space. */
  bounds(id: string): THREE.Box3 | null {
    const node = this.nodes.get(id);
    if (!node) return null;
    node.container.updateMatrixWorld(true);
    return new THREE.Box3().setFromObject(node.container);
  }

  // ------------------------------------------------------------ picking

  private setRay(clientX: number, clientY: number) {
    const rect = this.viewer.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.ray.setFromCamera(ndc, this.viewer.camera);
  }

  /** The placed object under the pointer, if any. */
  pick(clientX: number, clientY: number): string | null {
    this.setRay(clientX, clientY);
    const hits = this.ray.intersectObjects([...this.nodes.values()].map((n) => n.container), true);
    for (const h of hits) {
      let o: THREE.Object3D | null = h.object;
      while (o && !o.userData.objectId) o = o.parent;
      if (o) return o.userData.objectId as string;
    }
    return null;
  }

  /**
   * Where something dropped at the pointer would stand: the top of another
   * object if the pointer is over an upward-facing surface, else the floor.
   */
  surfaceAt(clientX: number, clientY: number, excludeId?: string): Vec3 | null {
    this.setRay(clientX, clientY);
    const targets = [...this.nodes.entries()].filter(([id]) => id !== excludeId).map(([, n]) => n.container);
    for (const h of this.ray.intersectObjects(targets, true)) {
      if (!h.face) continue;
      const n = h.face.normal.clone().transformDirection(h.object.matrixWorld);
      if (n.y > 0.7) return { x: h.point.x, y: h.point.y, z: h.point.z };
    }
    const p = this.ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
    return p ? { x: p.x, y: 0, z: p.z } : null;
  }

  // -------------------------------------------------------- placement ghost

  showGhost(assetId: string | null) {
    if (this.ghost && this.ghost.assetId === assetId) return;
    if (this.ghost) {
      this.viewer.scene.remove(this.ghost.container);
      this.ghost = null;
    }
    if (!assetId) return;
    const container = new THREE.Group();
    container.visible = false;
    container.add(new THREE.Mesh(this.placeholderGeo, this.placeholderMat));
    this.viewer.scene.add(container);
    const ghost = { container, assetId };
    this.ghost = ghost;
    loadAsset(assetId)
      .then((a) => {
        if (this.ghost !== ghost) return;
        container.clear();
        container.add(a.template.clone(true));
      })
      .catch((e) => this.onError(`Could not load a model: ${(e as Error).message}`));
  }

  moveGhost(p: Vec3 | null, yawDeg: number) {
    if (!this.ghost) return;
    this.ghost.container.visible = !!p;
    if (p) {
      this.ghost.container.position.set(p.x, p.y, p.z);
      this.ghost.container.rotation.set(0, yawDeg * DEG, 0, 'YXZ');
    }
  }

  moveGhostYaw(yawDeg: number) {
    this.ghost?.container.rotation.set(0, yawDeg * DEG, 0, 'YXZ');
  }
}

export function applyTransform(obj: THREE.Object3D, o: { position: Vec3; rotation: Vec3; scale: Vec3 }) {
  obj.position.set(o.position.x, o.position.y, o.position.z);
  obj.rotation.set(o.rotation.x * DEG, o.rotation.y * DEG, o.rotation.z * DEG, 'YXZ');
  obj.scale.set(o.scale.x, o.scale.y, o.scale.z);
}
