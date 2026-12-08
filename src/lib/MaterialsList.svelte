<script lang="ts">
  // The project's tiling materials: make one from a photo or from the scan,
  // and open one to edit it.
  import { store } from '../model/store.svelte';
  import { importImage } from '../model/images';
  import { newId, type TileMaterial } from '../model/types';
  import { fmtLen } from '../model/geometry';
  import { centredPins, tileFor } from '../engine/tiles';

  interface Props {
    /** A mesh scan is loaded (surfaces can be captured from it). */
    canCapture: boolean;
    /** The material being edited, if any. */
    openId: string | null;
    onOpen: (id: string) => void;
    /** Capture a surface from the scan and make a material of it; returns its id. */
    onCapture: (roomId: string, kind: 'floor' | 'ceiling' | 'wall', wall?: number) => Promise<string | null>;
    onError: (msg: string) => void;
  }
  let { canCapture, openId, onOpen, onCapture, onError }: Props = $props();

  let busy = $state(false);

  async function fromPhoto(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    busy = true;
    try {
      const info = await importImage(f);
      const m: TileMaterial = {
        id: newId('mat'),
        name: f.name.replace(/\.[^.]+$/, '') || 'Material',
        imageId: info.id,
        pins: centredPins(info.width, info.height, Math.min(info.width, info.height) / 2),
        size: [0.5, 0.5],
        levelling: 0.5,
        blend: 0.15,
      };
      store.addMaterial(m);
      onOpen(m.id);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      busy = false;
    }
  }

  async function fromScan(e: Event) {
    const sel = e.currentTarget as HTMLSelectElement;
    const v = sel.value;
    sel.value = '';
    if (!v) return;
    const [roomId, kind, wall] = v.split('/');
    busy = true;
    try {
      const id = await onCapture(roomId, kind as 'floor', wall !== undefined ? +wall : undefined);
      if (id) onOpen(id);
    } finally {
      busy = false;
    }
  }

  /** Draw a material's tile into a swatch. */
  function swatch(node: HTMLCanvasElement, m: TileMaterial) {
    const draw = (mat: TileMaterial) =>
      tileFor(mat).then((t) => {
        const ctx = node.getContext('2d')!;
        ctx.clearRect(0, 0, node.width, node.height);
        if (t) ctx.drawImage(t, 0, 0, node.width, node.height);
      });
    draw(m);
    return { update: draw };
  }
</script>

<section>
  <h2>Materials</h2>
  {#if store.project.materials.length}
    <ul>
      {#each store.project.materials as m (m.id)}
        <li>
          <button class:active={m.id === openId} onclick={() => onOpen(m.id)} title="Edit {m.name}">
            <canvas width="56" height="56" use:swatch={m} aria-hidden="true"></canvas>
            <span class="name">{m.name}</span>
            <small>{fmtLen(m.size[0])} × {fmtLen(m.size[1])}</small>
          </button>
        </li>
      {/each}
    </ul>
  {:else}
    <p class="note">Tiling materials for floors, walls and ceilings, cut from a photo of a clean patch (or from the scan) and repeated without seams. They export with the model.</p>
  {/if}
  <div class="buttons two">
    <label class="button" class:disabled={busy}>
      From photo…
      <input type="file" accept="image/jpeg,image/png,image/webp,image/heic" hidden disabled={busy} onchange={fromPhoto} />
    </label>
    <select onchange={fromScan} disabled={busy || !canCapture || !store.project.rooms.length} title={canCapture ? 'Capture a surface from the scan, then pick a patch of it' : 'Needs a mesh scan (.glb) loaded'} aria-label="From scan">
      <option value="">From scan…</option>
      {#each store.project.rooms as r (r.id)}
        <optgroup label={r.name}>
          <option value="{r.id}/floor">Floor</option>
          {#each r.outline as _, i (i)}
            <option value="{r.id}/wall/{i}">Wall {i + 1}</option>
          {/each}
          <option value="{r.id}/ceiling">Ceiling</option>
        </optgroup>
      {/each}
    </select>
  </div>
</section>

<style>
  ul {
    list-style: none;
    margin: 0 0 8px;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  li button {
    width: 100%;
    display: grid;
    grid-template-columns: 28px 1fr auto;
    gap: 8px;
    align-items: center;
    text-align: left;
    padding: 3px 6px;
  }
  li button.active {
    border-color: var(--accent);
    background: var(--selected-bg);
  }
  canvas {
    width: 28px;
    height: 28px;
    border-radius: 4px;
    background: var(--bg-inset);
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  small {
    color: var(--muted);
    white-space: nowrap;
  }
  .note {
    margin: 0 0 8px;
    font-size: 11px;
    color: var(--muted);
    line-height: 1.4;
  }
  .buttons.two {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
  }
  .button.disabled {
    opacity: 0.5;
    pointer-events: none;
  }
  select {
    min-width: 0;
  }
</style>
