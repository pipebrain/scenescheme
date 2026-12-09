<script lang="ts">
  // Photos on the viewed wall, and the corner-pin editor: drag four pins onto
  // the matching corners in the photo and the wall shows it straightened.
  import { store } from '../model/store.svelte';
  import { wallName } from '../model/walls';
  import { importImage, imageBitmap } from '../model/images';
  import { FULL_PINS, isConvex } from '../model/homography';
  import { edge, fmtLen } from '../model/geometry';
  import { newId, SKY_MATERIAL, type WallImage, type WallRect } from '../model/types';
  import type { Editor } from '../editor/editor';
  import PinEditor from './PinEditor.svelte';
  import SurfaceMaterialRow from './SurfaceMaterialRow.svelte';

  interface Props {
    wall: { roomId: string; wall: number };
    editor: Editor;
    onClose: () => void;
    onError: (msg: string) => void;
  }
  let { wall, editor, onClose, onError }: Props = $props();

  const room = $derived(store.room(wall.roomId));
  const photos = $derived(store.project.wallImages.filter((w) => w.roomId === wall.roomId && w.wall === wall.wall));
  let selId = $state<string | null>(null);
  const sel = $derived(photos.find((p) => p.id === selId) ?? null);
  let target = $state<'wall' | 'rect'>('wall');
  let busy = $state(false);
  let drawing = $state(false);
  let bmp = $state.raw<ImageBitmap | null>(null);
  let missing = $state(false);

  // Keep a photo selected (the newest) and tell the editor which one to highlight.
  $effect(() => {
    if (!photos.some((p) => p.id === selId)) selId = photos.at(-1)?.id ?? null;
  });
  $effect(() => {
    editor.photoSel = selId;
    editor.refresh();
  });
  // Only the image id: the photo changes on every pin move, its image doesn't.
  const imageId = $derived(sel?.imageId);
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

  const wallLen = $derived(room && wall.wall < room.outline.length ? edge(room.outline, wall.wall).length : 0);

  async function addPhoto(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const f = input.files?.[0];
    input.value = '';
    if (!f || !room) return;
    busy = true;
    try {
      const info = await importImage(f);
      const make = (rect?: WallRect) => {
        const w: WallImage = { id: newId('photo'), roomId: room.id, wall: wall.wall, imageId: info.id, name: f.name, pins: FULL_PINS.map((p) => [...p] as [number, number]), levelling: 0, opacity: 0.85, ...(rect ? { rect } : {}) };
        store.addWallImage(w);
        selId = w.id;
      };
      if (target === 'rect') {
        drawing = true;
        editor.drawPhotoRect((rect) => {
          drawing = false;
          if (rect) make(rect);
        });
      } else make();
    } catch (err) {
      onError((err as Error).message);
    } finally {
      busy = false;
    }
  }

  function redrawRect() {
    if (!sel) return;
    const id = sel.id;
    drawing = true;
    editor.drawPhotoRect((rect) => {
      drawing = false;
      if (rect) store.updateWallImage(id, (w) => ({ ...w, rect }));
    });
  }

  function setRect(k: keyof WallRect, value: number) {
    if (!sel?.rect || !room || !Number.isFinite(value)) return;
    const r = { ...sel.rect, [k]: Math.max(k === 'w' || k === 'h' ? 0.05 : 0, +value.toFixed(3)) };
    r.w = Math.min(r.w, wallLen - r.u);
    r.h = Math.min(r.h, room.height - r.v);
    store.updateWallImage(sel.id, (w) => ({ ...w, rect: r }));
  }

  function setPins(pins: [number, number][]) {
    if (sel) store.updateWallImage(sel.id, (w) => ({ ...w, pins }));
  }

  // The wall's own tiling material (overriding the room's walls).
  const wallMat = $derived(room?.materials?.wall?.[wall.wall]);
  const roomWalls = $derived(room?.materials?.walls?.materialId === SKY_MATERIAL ? 'Sky' : (store.material(room?.materials?.walls?.materialId)?.name ?? ''));

  function slider(key: 'opacity' | 'levelling', value: number, done: boolean) {
    if (!sel) return;
    store.begin();
    store.updateWallImage(sel.id, (w) => ({ ...w, [key]: value }));
    if (done) store.end();
  }
</script>

<div class="drawer" role="dialog" aria-label="Photos on this wall">
  <header>
    <h2>Photos · {room?.name} · {room ? wallName(room, wall.wall) : `wall ${wall.wall + 1}`}</h2>
    <button class="close" onclick={onClose} title="Close">✕</button>
  </header>

  {#if room && (store.project.materials.length || store.project.sky || wallMat !== undefined)}
    <SurfaceMaterialRow label="Material" value={wallMat} inherit={roomWalls} onchange={(v) => store.setSurfaceMaterial(room!.id, wall.wall, v)} />
  {/if}

  {#if photos.length}
    <ul class="list">
      {#each photos as p (p.id)}
        <li class:active={p.id === selId}>
          <button class="pick" onclick={() => (selId = p.id)}>
            <span class="name">{p.name}</span>
            <small>{p.rect ? `${fmtLen(p.rect.w)} × ${fmtLen(p.rect.h)}` : 'whole wall'}</small>
          </button>
          <button class="x" onclick={() => store.removeWallImage(p.id)} title="Remove this photo from the wall">✕</button>
        </li>
      {/each}
    </ul>
  {/if}

  <div class="add">
    <select bind:value={target} title="What the photo covers" disabled={busy || drawing}>
      <option value="wall">Whole wall</option>
      <option value="rect">A rectangle (draw it)</option>
    </select>
    <label class="button primary" class:disabled={busy || drawing}>
      {busy ? 'Reading…' : 'Add photo…'}
      <input type="file" accept="image/jpeg,image/png,image/webp,image/heic" hidden disabled={busy || drawing} onchange={addPhoto} />
    </label>
  </div>
  {#if drawing}
    <p class="note">Drag a rectangle on the wall · <button class="link" onclick={() => editor.cancelPhotoRect()}>cancel</button></p>
  {/if}

  {#if sel}
    {#if missing}
      <p class="note warn">This photo isn't in this browser's storage. Open the .scan2scene file that has it, or remove it.</p>
    {:else}
      <p class="note">Drag each pin onto the matching corner of the {sel.rect ? 'rectangle' : 'wall'} in the photo. Shift: fine · arrow keys nudge a hovered pin.</p>
      {#if bmp}
        <PinEditor {bmp} pins={sel.pins} onchange={setPins} onbegin={() => store.begin()} onend={() => store.end()} label="Photo with four corner pins">
          {#if !isConvex(sel.pins)}
            <p class="note warn">The pins cross: put them on the corners in order (BL, BR, TR, TL).</p>
          {/if}
          <label class="row">
            <span>Opacity</span>
            <input type="range" min="0.2" max="1" step="0.05" value={sel.opacity ?? 1} oninput={(e) => slider('opacity', +e.currentTarget.value, false)} onchange={(e) => slider('opacity', +e.currentTarget.value, true)} />
          </label>
          <label class="row" title="Evens out light falloff (a bright window, a dark corner)">
            <span>Even light</span>
            <input type="range" min="0" max="1" step="0.05" value={sel.levelling} oninput={(e) => slider('levelling', +e.currentTarget.value, false)} onchange={(e) => slider('levelling', +e.currentTarget.value, true)} />
          </label>
          <button onclick={() => store.updateWallImage(sel.id, (w) => ({ ...w, pins: FULL_PINS.map((p) => [...p] as [number, number]) }))}>Reset pins</button>
        </PinEditor>
      {/if}
    {/if}
    {#if sel.rect}
      <div class="rect">
        {#each [['u', 'From start'], ['v', 'From floor'], ['w', 'Width'], ['h', 'Height']] as [k, label] (k)}
          <label>
            <span>{label}</span>
            <input type="number" step="0.01" value={sel.rect[k as keyof WallRect].toFixed(2)} onchange={(e) => setRect(k as keyof WallRect, parseFloat(e.currentTarget.value))} />
          </label>
        {/each}
      </div>
      <div class="buttons two">
        <button onclick={redrawRect} disabled={drawing}>Redraw rectangle</button>
        <button onclick={() => store.updateWallImage(sel.id, (w) => ({ ...w, rect: undefined }))}>Whole wall</button>
      </div>
    {/if}
  {:else if !photos.length}
    <p class="note">Add a photo of this wall, then pin its corners: it's straightened onto the wall (perspective corrected) and exported as a texture. Photos stay in this browser and in saved .scan2scene files.</p>
  {/if}
</div>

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
    z-index: 5;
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
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .list li {
    display: flex;
    gap: 4px;
  }
  .list li.active .pick {
    border-color: var(--accent);
    background: var(--selected-bg);
  }
  .pick {
    flex: 1;
    display: flex;
    justify-content: space-between;
    gap: 8px;
    text-align: left;
    min-width: 0;
  }
  .pick .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pick small {
    color: var(--muted);
    white-space: nowrap;
  }
  .add {
    display: flex;
    gap: 6px;
  }
  .add select {
    flex: 1;
  }
  .button.disabled {
    opacity: 0.5;
    pointer-events: none;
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
  .link {
    border: 0;
    background: none;
    padding: 0;
    color: var(--accent);
    text-decoration: underline;
    font-size: inherit;
  }
  .row {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: 11px;
    color: var(--muted);
  }
  .rect {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
  }
  .rect label {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: 11px;
    color: var(--muted);
  }
  .rect input {
    width: 100%;
    box-sizing: border-box;
  }
  .buttons.two {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
  }
</style>
