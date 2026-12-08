<script lang="ts">
  // Edit one tiling material: pin a tile in its photo, give its real size,
  // even the light, blend the edges, check the repeat, and put it on surfaces.
  import { store } from '../model/store.svelte';
  import { imageBitmap } from '../model/images';
  import { isConvex } from '../model/homography';
  import type { TileMaterial } from '../model/types';
  import { captureSize, tileFor, tileKey } from '../engine/tiles';
  import PinEditor from './PinEditor.svelte';

  interface Props {
    materialId: string;
    onClose: () => void;
  }
  let { materialId, onClose }: Props = $props();

  const mat = $derived(store.material(materialId));
  let bmp = $state.raw<ImageBitmap | null>(null);
  let missing = $state(false);

  // Only the image id: the material changes on every pin move, the image doesn't.
  const imageId = $derived(mat?.imageId);
  $effect(() => {
    const id = imageId;
    bmp = null;
    missing = false;
    if (!id) return;
    let live = true;
    imageBitmap(id).then((b) => {
      if (!live) return;
      bmp = b;
      missing = !b;
    });
    return () => {
      live = false;
    };
  });

  /** The surfaces the selected room (or the only room) offers. */
  const room = $derived(store.selectedRoom ?? (store.project.rooms.length === 1 ? store.project.rooms[0] : undefined));

  function update(fn: (m: TileMaterial) => TileMaterial) {
    store.updateMaterial(materialId, fn);
  }

  function setPins(pins: [number, number][]) {
    update((m) => (m.pxPerM && bmp ? { ...m, pins, size: captureSize(pins, bmp.width, bmp.height, m.pxPerM) } : { ...m, pins }));
  }

  function setSize(i: 0 | 1, cm: number) {
    if (!Number.isFinite(cm) || cm <= 0) return;
    update((m) => {
      const size = [...m.size] as [number, number];
      size[i] = Math.max(0.01, +(cm / 100).toFixed(4));
      return { ...m, size };
    });
  }

  function slider(key: 'levelling' | 'blend', value: number, done: boolean) {
    store.begin();
    update((m) => ({ ...m, [key]: value }));
    if (done) store.end();
  }

  function remove() {
    const used = store.project.rooms.filter((r) => {
      const m = r.materials;
      return m && [m.floor, m.ceiling, m.walls, ...Object.values(m.wall ?? {})].some((s) => s?.materialId === materialId);
    }).length;
    if (used && !confirm(`This material is on ${used === 1 ? 'a room' : `${used} rooms`}. Remove it from the project anyway?`)) return;
    store.removeMaterial(materialId);
    onClose();
  }

  function putOn(surface: 'floor' | 'ceiling' | 'walls') {
    if (!room) return;
    const cur = room.materials?.[surface];
    store.setSurfaceMaterial(room.id, surface, { materialId, rotation: cur?.rotation ?? 0, offset: cur?.offset ?? [0, 0] });
  }

  // ------------------------------------------------------------- the tile

  let tile = $state.raw<HTMLCanvasElement | null>(null);
  let baking = $state(false);
  $effect(() => {
    const m = mat;
    if (!m) return;
    void tileKey(m);
    baking = true;
    let live = true;
    // Bake once dragging pauses.
    const t = setTimeout(() => {
      tileFor(m).then((c) => {
        if (!live) return;
        tile = c;
        baking = false;
      });
    }, 120);
    return () => {
      live = false;
      clearTimeout(t);
    };
  });

  let preview = $state<HTMLCanvasElement | null>(null);
  let prevW = $state(336);
  let seams = $state(false);
  let measuring = $state(false);
  /** Measure points in tile coordinates (0..1, y down). */
  let mpts = $state<[number, number][]>([]);
  let mdist = $state<number | null>(null);

  /** Layout: 3 × 3 tiles, or one big tile while measuring. */
  const lay = $derived.by(() => {
    if (!mat) return null;
    const n = measuring ? 1 : 3;
    const aspect = mat.size[1] / mat.size[0];
    let tw = prevW / n, th = tw * aspect;
    const maxH = measuring ? 300 : 336;
    if (th * n > maxH) {
      th = maxH / n;
      tw = th / aspect;
    }
    return { n, tw, th, w: tw * n, h: th * n, x0: (prevW - tw * n) / 2 };
  });

  $effect(() => {
    const c = preview, t = tile, l = lay;
    void seams;
    void mpts;
    if (!c || !l) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(prevW * dpr);
    c.height = Math.round(l.h * dpr);
    c.style.height = `${l.h}px`;
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, prevW, l.h);
    if (!t) return;
    for (let j = 0; j < l.n; j++) for (let i = 0; i < l.n; i++) ctx.drawImage(t, l.x0 + i * l.tw, j * l.th, l.tw, l.th);
    if (seams && !measuring) {
      ctx.strokeStyle = '#ff5ca8cc';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      for (let k = 1; k < l.n; k++) {
        ctx.moveTo(l.x0 + k * l.tw, 0);
        ctx.lineTo(l.x0 + k * l.tw, l.h);
        ctx.moveTo(l.x0, k * l.th);
        ctx.lineTo(l.x0 + l.w, k * l.th);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (measuring && mpts.length) {
      const pts = mpts.map(([a, b]) => [l.x0 + a * l.tw, b * l.th]);
      ctx.strokeStyle = '#ffd43b';
      ctx.fillStyle = '#ffd43b';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      if (pts[1]) ctx.lineTo(pts[1][0], pts[1][1]);
      ctx.stroke();
      for (const [x, y] of pts) {
        ctx.beginPath();
        ctx.arc(x, y, 4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  });

  function onPreviewClick(e: MouseEvent) {
    if (!measuring || !lay) return;
    const r = preview!.getBoundingClientRect();
    const a = (e.clientX - r.left - lay.x0) / lay.tw, b = (e.clientY - r.top) / lay.th;
    if (a < 0 || a > 1 || b < 0 || b > 1) return;
    mpts = mpts.length >= 2 ? [[a, b]] : [...mpts, [a, b]];
  }

  /** The measured line's length at the tile's current size (m). */
  const measured = $derived(mat && mpts.length === 2 ? Math.hypot((mpts[1][0] - mpts[0][0]) * mat.size[0], (mpts[1][1] - mpts[0][1]) * mat.size[1]) : 0);

  function applyMeasure() {
    if (!mat || !mdist || mdist <= 0 || measured <= 0) return;
    const k = mdist / 100 / measured;
    update((m) => ({ ...m, size: [+(m.size[0] * k).toFixed(4), +(m.size[1] * k).toFixed(4)] }));
    measuring = false;
    mpts = [];
    mdist = null;
  }

  const cm = (m: number) => Math.round(m * 1000) / 10;
</script>

{#if mat}
  <div class="drawer" role="dialog" aria-label="Material {mat.name}">
    <header>
      <h2>Material</h2>
      <button class="close" onclick={onClose} title="Close">✕</button>
    </header>
    <input class="name" value={mat.name} aria-label="Name" onchange={(e) => update((m) => ({ ...m, name: e.currentTarget.value.trim() || m.name }))} />

    {#if missing}
      <p class="note warn">This material's image isn't in this browser's storage. Open the .scan2scene file that has it, or remove the material.</p>
    {:else if bmp}
      <p class="note">Drag the pins onto the corners of one tile ({mat.pxPerM ? 'a patch of the capture' : 'a clean patch: a few planks or tiles, corner to corner'}). Shift: fine · arrow keys nudge a hovered pin.</p>
      <PinEditor {bmp} pins={mat.pins} onchange={setPins} onbegin={() => store.begin()} onend={() => store.end()} label="Image with the tile's four corner pins">
        {#if !isConvex(mat.pins)}
          <p class="note warn">The pins cross: put them on the corners in order (BL, BR, TR, TL).</p>
        {/if}
        <div class="size">
          <span>Tile size</span>
          <label><input type="number" min="1" step="1" value={cm(mat.size[0])} disabled={!!mat.pxPerM} onchange={(e) => setSize(0, parseFloat(e.currentTarget.value))} /> ×</label>
          <label><input type="number" min="1" step="1" value={cm(mat.size[1])} disabled={!!mat.pxPerM} onchange={(e) => setSize(1, parseFloat(e.currentTarget.value))} /> cm</label>
        </div>
        {#if mat.pxPerM}
          <p class="note">Size from the scan, which knows its scale.</p>
        {:else}
          <button onclick={() => ((measuring = !measuring), (mpts = []))} class:active={measuring} title="Click two points on the tile a known distance apart">{measuring ? 'Cancel measuring' : 'Measure…'}</button>
        {/if}
      </PinEditor>

      <label class="row" title="Evens out light falloff across the photo">
        <span>Even light</span>
        <input type="range" min="0" max="1" step="0.05" value={mat.levelling} oninput={(e) => slider('levelling', +e.currentTarget.value, false)} onchange={(e) => slider('levelling', +e.currentTarget.value, true)} />
      </label>
      <label class="row" title="How much of each edge is blended into the opposite one so the tile repeats without seams">
        <span>Edge blend · {Math.round(mat.blend * 100)}%</span>
        <input type="range" min="0" max="0.5" step="0.01" value={mat.blend} oninput={(e) => slider('blend', +e.currentTarget.value, false)} onchange={(e) => slider('blend', +e.currentTarget.value, true)} />
      </label>

      <div class="prev-head">
        <span>{measuring ? 'Click two points a known distance apart' : `Repeat 3 × 3${baking ? ' · baking…' : ''}`}</span>
        {#if !measuring}<label class="check"><input type="checkbox" bind:checked={seams} /> Seams</label>{/if}
      </div>
      <div class="prev" bind:clientWidth={prevW}>
        <canvas bind:this={preview} onclick={onPreviewClick} class:measure={measuring} aria-label={measuring ? 'The tile: click two points to measure' : 'The tile repeated 3 × 3'}></canvas>
      </div>
      {#if measuring && mpts.length === 2}
        <div class="measure">
          <span>Now {cm(measured)} cm; really</span>
          <input type="number" min="0.1" step="0.1" bind:value={mdist} placeholder="cm" aria-label="Real distance in cm" />
          <span>cm</span>
          <button class="primary" onclick={applyMeasure} disabled={!mdist}>Set</button>
        </div>
      {/if}

      {#if room}
        <div class="put">
          <span>Put on {room.name}:</span>
          {#each [['floor', 'Floor'], ['walls', 'Walls'], ['ceiling', 'Ceiling']] as [k, label] (k)}
            {@const on = room.materials?.[k as 'floor']?.materialId === materialId}
            <button class:active={on} onclick={() => (on ? store.setSurfaceMaterial(room.id, k as 'floor', undefined) : putOn(k as 'floor'))} title={on ? `Take it off the ${label.toLowerCase()}` : `Lay it on the ${label.toLowerCase()}`}>{label}</button>
          {/each}
        </div>
        <p class="note">Turn and shift it per surface in the Room panel; one wall can have its own in the wall view.</p>
      {:else}
        <p class="note">Select a room to put it on its floor, walls or ceiling.</p>
      {/if}
    {/if}
    <button class="danger" onclick={remove}>Remove material</button>
  </div>
{/if}

<style>
  .drawer {
    position: absolute;
    top: 56px;
    right: 12px;
    bottom: 40px;
    width: 360px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px 16px 16px;
    background: var(--sheet-bg);
    border-radius: var(--md-sys-shape-corner-large);
    box-shadow: var(--md-sys-elevation-level2);
    animation: sheet-in var(--md-sys-motion-duration-medium1) var(--md-sys-motion-easing-emphasized-decelerate);
    z-index: 6;
    overflow-y: auto;
  }
  header {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  h2 {
    font: var(--md-sys-typescale-title-small);
    letter-spacing: var(--md-sys-typescale-title-small-tracking);
    color: var(--md-sys-color-primary);
    margin: 0;
  }
  .close {
    border: 0;
    background: transparent;
    padding: 2px 6px;
  }
  .name {
    font-weight: 600;
  }
  .note {
    margin: 0;
    font-size: 11px;
    color: var(--muted);
    line-height: 1.4;
  }
  .note.warn {
    color: var(--warn);
  }
  .size {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    align-items: center;
    font-size: 11px;
    color: var(--muted);
  }
  .size > span {
    width: 100%;
  }
  .size input {
    width: 54px;
  }
  .row {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: 11px;
    color: var(--muted);
  }
  .prev-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 11px;
    color: var(--muted);
  }
  .prev canvas {
    display: block;
    width: 100%;
    border-radius: 6px;
    background: var(--bg-inset);
  }
  .prev canvas.measure {
    cursor: crosshair;
  }
  .measure {
    display: flex;
    gap: 6px;
    align-items: center;
    font-size: 11px;
    color: var(--muted);
  }
  .measure input {
    width: 64px;
  }
  .put {
    display: flex;
    gap: 4px;
    align-items: center;
    flex-wrap: wrap;
    font-size: 11px;
    color: var(--muted);
  }
  .put span {
    width: 100%;
  }
  .put button {
    flex: 1;
  }
  button.active {
    border-color: var(--accent);
    background: var(--selected-bg);
  }
</style>
