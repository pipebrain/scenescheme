<script lang="ts">
  // A scan's settings: how it shows, then the analysis and alignment behind "Advanced".
  import type { UpAxis } from '../engine/ply';
  import type { ScanLook } from '../engine/viewer';
  import { store } from '../model/store.svelte';
  import { scans } from '../scans.svelte';
  import Advanced from './Advanced.svelte';
  import Histogram from './Histogram.svelte';

  interface Props {
    scanId: string | null;
    busy: boolean;
    ready: boolean;
    voxelCm: number;
    pointScale: number;
    scanLook: ScanLook;
    cutOn: boolean;
    cutHeight: number;
    samples: { file: string; label: string; short: string }[];
    onSample: (file: string) => void;
    onFiles: (files: FileList | null) => void;
    onVoxelInput: () => void;
    onUpAxis: (axis: UpAxis) => void;
    onAutoRoom: () => void;
    onTurn: (deg: number) => void;
  }
  let {
    scanId,
    busy,
    ready,
    voxelCm = $bindable(),
    pointScale = $bindable(),
    scanLook = $bindable(),
    cutOn = $bindable(),
    cutHeight = $bindable(),
    samples,
    onSample,
    onFiles,
    onVoxelInput,
    onUpAxis,
    onAutoRoom,
    onTurn,
  }: Props = $props();

  const rt = $derived(scans.list.find((s) => s.id === scanId));
  const ref = $derived(store.project.scans.find((s) => s.id === scanId));
  const fmt = (n: number) => n.toLocaleString();
</script>

{#if rt && ref}
  {@const a = ref.alignment}
  <section>
    <p class="kind">Scan</p>
    <h2 class="title">{ref.fileName}</h2>
    <label class="row" title="How the scan shows in the 3D and play views. A textured mesh needs a mesh scan (.glb).">
      <span>Show as</span>
      <select bind:value={scanLook}>
        <option value="points">Points</option>
        <option value="mesh" disabled={!scans.list.some((s) => s.textured)}>Textured mesh</option>
        <option value="hidden">Hidden</option>
      </select>
    </label>
    <label class="row">
      <span>Point size</span>
      <input type="range" min="0.5" max="4" step="0.1" bind:value={pointScale} />
      <output>{pointScale.toFixed(1)}×</output>
    </label>
    <label class="check"><input type="checkbox" bind:checked={cutOn} /> Cut away the ceiling</label>
    <div class="actions">
      <button class="tonal" onclick={onAutoRoom} disabled={!rt.walls} title="Find the room's walls in the scan and make a room of them">Auto room from scan</button>
    </div>

    <Advanced id="scan">
      <label class="row">
        <span>Up axis</span>
        <select value={rt.upAxis} onchange={(e) => onUpAxis(e.currentTarget.value as UpAxis)} disabled={busy}>
          <option value="y">Y up (ARKit, most apps)</option>
          <option value="z">Z up (LAS / CAD exports)</option>
        </select>
      </label>
      <label class="row">
        <span>Voxel</span>
        <input type="range" min="0.5" max="10" step="0.5" bind:value={voxelCm} oninput={onVoxelInput} />
        <output>{voxelCm} cm</output>
      </label>
      {#if cutOn}
        <label class="row">
          <span>Cut at</span>
          <input type="range" min="0.3" max={+(a.ceilingHeight + 0.2).toFixed(2)} step="0.05" bind:value={cutHeight} />
          <output>{cutHeight.toFixed(2)} m</output>
        </label>
      {/if}
      <label class="row">
        <span>Wall angle</span>
        <input type="number" step="0.1" value={a.yawDeg.toFixed(1)} onchange={(e) => scans.setYaw(rt.id, parseFloat(e.currentTarget.value))} />
        <output>°</output>
      </label>
      <div class="buttons two">
        <button onclick={() => onTurn(90)} title="Turn this scan, its rooms and everything linked to them 90° anticlockwise">Turn ⟲ 90°</button>
        <button onclick={() => onTurn(-90)} title="Turn this scan, its rooms and everything linked to them 90° clockwise">Turn ⟳ 90°</button>
      </div>
      <h3>Room analysis <small>Rust → WASM, {rt.result.ms.toFixed(0)} ms</small></h3>
      <Histogram histogram={rt.result.histogram} histMin={rt.result.histMin} histBin={rt.result.histBin} floor={rt.result.floor} ceiling={rt.result.ceiling} />
      <dl>
        <dt>Ceiling height</dt><dd>{a.ceilingHeight.toFixed(2)} m</dd>
        <dt>Walls found</dt><dd>{rt.walls ? rt.walls.linesX.length + rt.walls.linesZ.length : 0}</dd>
        <dt>Points</dt><dd>{fmt(rt.shown)} of {fmt(rt.raw.positions.length / 3)}</dd>
        <dt>Thinning</dt><dd>{rt.downsampleMs.toFixed(0)} ms</dd>
      </dl>
    </Advanced>
  </section>
{:else}
  <section>
    <p class="kind">Step 1</p>
    <h2 class="title">Open a room scan</h2>
    <p class="note">A <code>.ply</code> or <code>.glb</code> from a LiDAR app on an iPhone or iPad (3D Scanner App, Scaniverse and others). Drop it on the view, or:</p>
    <label class="button primary" class:disabled={busy || !ready}>
      Open a scan…
      <input type="file" accept=".ply,.glb,.gltf" multiple hidden disabled={busy || !ready} onchange={(e) => {
        onFiles(e.currentTarget.files);
        e.currentTarget.value = '';
      }} />
    </label>
    <p class="note">Or try a synthetic one:</p>
    <div class="buttons two">
      {#each samples as sm (sm.file)}
        <button onclick={() => onSample(sm.file)} disabled={busy || !ready} title="Load the synthetic {sm.label.toLowerCase()} scan">{sm.short}</button>
      {/each}
    </div>
    {#if store.project.scans.length}
      <p class="note">Pick a scan in the list on the left to see its settings.</p>
    {/if}
  </section>
{/if}

<style>
  h3 {
    margin: 6px 0 0;
    font: var(--md-sys-typescale-title-small);
    color: var(--text);
  }
  h3 small {
    font: var(--md-sys-typescale-body-small);
    color: var(--muted);
    margin-left: 4px;
  }
  .disabled {
    opacity: 0.5;
    pointer-events: none;
  }
</style>
