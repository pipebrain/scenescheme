<script lang="ts">
  // The axis gizmo (like Blender's): shows which way the view faces, and
  // clicking an axis looks straight along it. Y is up in SceneScheme.
  import * as THREE from 'three/webgpu';
  import type { AxisView, Viewer } from '../engine/viewer';

  interface Props {
    viewer: Viewer;
    onAxis: (axis: AxisView) => void;
    onReset: () => void;
  }
  let { viewer, onAxis, onReset }: Props = $props();

  const R = 34; // axis length (px) from the centre
  const SIZE = 96;
  type Ax = { id: string; label: string; color: string; pos: AxisView; neg: AxisView; v: THREE.Vector3 };
  const AXES: Ax[] = [
    { id: 'x', label: 'X', color: 'var(--axis-x)', pos: 'right', neg: 'left', v: new THREE.Vector3(1, 0, 0) },
    { id: 'y', label: 'Y', color: 'var(--axis-y)', pos: 'top', neg: 'bottom', v: new THREE.Vector3(0, 1, 0) },
    { id: 'z', label: 'Z', color: 'var(--axis-z)', pos: 'front', neg: 'back', v: new THREE.Vector3(0, 0, 1) },
  ];
  const NAMES: Record<AxisView, string> = { right: 'Right', left: 'Left', top: 'Top', bottom: 'Bottom', front: 'Front', back: 'Back' };
  const KEYS: Record<AxisView, string> = { right: '3', left: 'Ctrl 3', top: '7', bottom: 'Ctrl 7', front: '1', back: 'Ctrl 1' };

  type Dot = { key: string; view: AxisView; label: string; color: string; x: number; y: number; z: number; positive: boolean };
  let dots = $state<Dot[]>([]);

  const inv = new THREE.Quaternion();
  const tmp = new THREE.Vector3();
  let last = '';

  function update() {
    inv.copy(viewer.camera.quaternion).invert();
    const key = inv.toArray().map((n) => n.toFixed(3)).join();
    if (key === last) return;
    last = key;
    const out: Dot[] = [];
    for (const a of AXES)
      for (const s of [1, -1]) {
        tmp.copy(a.v).multiplyScalar(s).applyQuaternion(inv);
        out.push({ key: a.id + s, view: s > 0 ? a.pos : a.neg, label: a.label, color: a.color, x: SIZE / 2 + tmp.x * R, y: SIZE / 2 - tmp.y * R, z: tmp.z, positive: s > 0 });
      }
    // Far side first, so the near axes draw (and take clicks) on top.
    dots = out.sort((p, q) => p.z - q.z);
  }

  $effect(() => {
    last = '';
    update();
    return viewer.onFrame(update);
  });
</script>

<div class="gizmo" role="group" aria-label="View axes">
  <svg width={SIZE} height={SIZE} aria-hidden="true">
    {#each dots as d (d.key)}
      {#if d.positive}
        <line x1={SIZE / 2} y1={SIZE / 2} x2={d.x} y2={d.y} stroke={d.color} stroke-width="2" opacity={d.z < -0.2 ? 0.5 : 1} />
      {/if}
    {/each}
  </svg>
  {#each dots as d (d.key)}
    <button
      class:pos={d.positive}
      style="left: {d.x}px; top: {d.y}px; --c: {d.color}; opacity: {d.positive ? (d.z < -0.2 ? 0.75 : 1) : 0.85}"
      onclick={() => onAxis(d.view)}
      title="{NAMES[d.view]} ({KEYS[d.view]})"
      aria-label="{NAMES[d.view]} view">{d.positive ? d.label : ''}</button
    >
  {/each}
  <button class="centre" onclick={onReset} title="Back to the raised 3D view" aria-label="Raised 3D view"></button>
</div>

<style>
  .gizmo {
    --axis-x: #ff8a80;
    --axis-y: #8fdc8f;
    --axis-z: #82b1ff;
    position: relative;
    width: 96px;
    height: 96px;
    border-radius: 50%;
    transition: background-color var(--fast) var(--ease);
  }
  .gizmo:hover {
    background: color-mix(in srgb, var(--md-sys-color-surface-container) 70%, transparent);
  }
  svg {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }
  button {
    position: absolute;
    width: 14px;
    height: 14px;
    min-height: 0;
    padding: 0;
    transform: translate(-50%, -50%);
    border-radius: 50%;
    border: 2px solid var(--c);
    background: color-mix(in srgb, var(--c) 25%, var(--md-sys-color-surface-container-lowest));
    color: #0c0e13;
    font: 700 11px/1 var(--md-ref-typeface-plain);
  }
  button.pos {
    width: 22px;
    height: 22px;
    border: 0;
    background: var(--c);
  }
  button:hover {
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--c) 45%, transparent);
  }
  .centre {
    left: 50%;
    top: 50%;
    width: 10px;
    height: 10px;
    border: 2px solid var(--muted);
    background: transparent;
    opacity: 0;
  }
  .gizmo:hover .centre {
    opacity: 1;
  }
</style>
