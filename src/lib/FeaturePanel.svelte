<script lang="ts">
  // The selected feature: its name, shape, size, how far it stands out, and
  // its picture (a capture from the scan, or a photo pinned at its corners).
  import { store } from '../model/store.svelte';
  import { wallName } from '../model/walls';
  import { importImage, imageBitmap } from '../model/images';
  import { FULL_PINS, isConvex } from '../model/homography';
  import { edge } from '../model/geometry';
  import type { FeatureMask, WallRect } from '../model/types';
  import PinEditor from './PinEditor.svelte';

  interface Props {
    featureId: string;
    /** A mesh scan is loaded (the picture can come from it). */
    canCapture: boolean;
    /** Scan points are loaded (the depth can come from them). */
    canEstimate: boolean;
    onCapture: (id: string) => Promise<void>;
    onCaptureRelief: (id: string) => Promise<void>;
    onEstimate: (id: string) => number | null;
    onClose: () => void;
    onError: (msg: string) => void;
  }
  let { featureId, canCapture, canEstimate, onCapture, onCaptureRelief, onEstimate, onClose, onError }: Props = $props();

  const f = $derived(store.feature(featureId));
  const host = $derived(f?.host);
  const wallHost = $derived(host && 'roomId' in host ? host : null);
  const room = $derived(wallHost ? store.room(wallHost.roomId) : undefined);
  const wallLen = $derived(room && wallHost && wallHost.wall < room.outline.length ? edge(room.outline, wallHost.wall).length : 0);
  let busy = $state(false);
  let reliefBusy = $state(false);
  /** The front's size now, against the size the relief was captured at. */
  const frontSize = $derived(!host ? [0, 0] : 'roomId' in host ? [host.rect.w, host.rect.h] : host.size);
  const reliefStretched = $derived(!!f?.relief && (Math.abs(frontSize[0] - f.relief.size[0]) > 0.01 || Math.abs(frontSize[1] - f.relief.size[1]) > 0.01));
  let note = $state('');
  let bmp = $state.raw<ImageBitmap | null>(null);
  let missing = $state(false);

  // Only the image id: the feature changes on every pin move, its image doesn't.
  const imageId = $derived(f?.image?.imageId);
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

  const cm = (m: number) => Math.round(m * 1000) / 10;
  const num = (e: Event) => parseFloat((e.currentTarget as HTMLInputElement).value);

  function update(fn: Parameters<typeof store.updateFeature>[1]) {
    if (f) store.updateFeature(f.id, fn);
  }

  function setRect(k: keyof WallRect, valueCm: number) {
    if (!wallHost || !room || !Number.isFinite(valueCm)) return;
    const r = { ...wallHost.rect, [k]: Math.max(k === 'w' || k === 'h' ? 0.05 : 0, +(valueCm / 100).toFixed(3)) };
    r.w = Math.min(r.w, wallLen);
    r.h = Math.min(r.h, room.height);
    r.u = Math.min(r.u, wallLen - r.w);
    r.v = Math.min(r.v, room.height - r.h);
    update((x) => ('roomId' in x.host ? { ...x, host: { ...x.host, rect: r } } : x));
  }

  function setSize(i: 0 | 1, valueCm: number) {
    if (!Number.isFinite(valueCm)) return;
    update((x) => {
      if ('roomId' in x.host) return x;
      const size = [...x.host.size] as [number, number];
      size[i] = Math.max(0.02, +(valueCm / 100).toFixed(3));
      return { ...x, host: { ...x.host, size } };
    });
  }

  function setDepth(valueCm: number) {
    if (!Number.isFinite(valueCm)) return;
    update((x) => ({ ...x, depth: Math.max(0, Math.min(3, +(valueCm / 100).toFixed(3))) }));
  }

  /** Free features: lie flat (front up, like a tabletop) or stand up (front facing the way it's turned). */
  function lay(flat: boolean) {
    update((x) => ('roomId' in x.host ? x : { ...x, host: { ...x.host, rotation: { x: flat ? -90 : 0, y: x.host.rotation.y, z: 0 } } }));
  }

  function estimate() {
    if (!f) return;
    const d = onEstimate(f.id);
    if (d === null) note = 'Too little of the scan there to tell.';
    else {
      setDepth(d * 100);
      note = d > 0 ? `The scan stands out ${cm(d)} cm there.` : 'The scan is flat there (under 2.5 cm).';
    }
  }

  async function capture() {
    if (!f) return;
    busy = true;
    note = '';
    try {
      await onCapture(f.id);
    } finally {
      busy = false;
    }
  }

  async function fromPhoto(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file || !f) return;
    busy = true;
    try {
      const info = await importImage(file);
      update((x) => ({ ...x, image: { imageId: info.id, name: file.name, pins: FULL_PINS.map((p) => [...p] as [number, number]), levelling: 0 } }));
    } catch (err) {
      onError((err as Error).message);
    } finally {
      busy = false;
    }
  }

  async function captureRelief() {
    if (!f) return;
    reliefBusy = true;
    try {
      await onCaptureRelief(f.id);
    } finally {
      reliefBusy = false;
    }
  }

  function reliefStrength(value: number, done: boolean) {
    store.begin();
    update((x) => (x.relief ? { ...x, relief: { ...x.relief, strength: value } } : x));
    if (done) store.end();
  }

  function setPins(pins: [number, number][]) {
    update((x) => (x.image ? { ...x, image: { ...x.image, pins } } : x));
  }

  function slider(value: number, done: boolean) {
    store.begin();
    update((x) => (x.image ? { ...x, image: { ...x.image, levelling: value } } : x));
    if (done) store.end();
  }
</script>

{#if f && host}
  <div class="drawer" role="dialog" aria-label="Feature {f.name}">
    <header>
      <h2>Feature</h2>
      <button class="close" onclick={onClose} title="Close (deselect)">✕</button>
    </header>

    <label class="row">
      <span>Name</span>
      <input value={f.name} onchange={(e) => update((x) => ({ ...x, name: e.currentTarget.value.trim() || x.name }))} />
    </label>
    <p class="note">{wallHost ? `On ${room?.name ?? '?'}, ${room ? wallName(room, wallHost.wall) : `wall ${wallHost.wall + 1}`}` : 'Free-standing: move, turn and resize it with the gizmo (or G, R, S).'}</p>

    <label class="row">
      <span>Shape</span>
      <select value={f.mask ?? 'rect'} onchange={(e) => update((x) => ({ ...x, mask: e.currentTarget.value === 'rect' ? undefined : (e.currentTarget.value as FeatureMask) }))}>
        <option value="rect">Rectangle</option>
        <option value="arch">Arch (round top)</option>
        <option value="oval">Oval</option>
      </select>
    </label>

    <div class="grid">
      {#if wallHost}
        {#each [['u', 'From start'], ['v', 'From floor'], ['w', 'Width'], ['h', 'Height']] as [k, label] (k)}
          <label>
            <span>{label} (cm)</span>
            <input type="number" step="1" value={cm(wallHost.rect[k as keyof WallRect])} onchange={(e) => setRect(k as keyof WallRect, num(e))} />
          </label>
        {/each}
      {:else if 'size' in host}
        <label>
          <span>Width (cm)</span>
          <input type="number" step="1" value={cm(host.size[0])} onchange={(e) => setSize(0, num(e))} />
        </label>
        <label>
          <span>Height (cm)</span>
          <input type="number" step="1" value={cm(host.size[1])} onchange={(e) => setSize(1, num(e))} />
        </label>
      {/if}
      <label title={wallHost ? 'How far it stands out from the wall (0: flat, like a picture)' : 'How thick it is behind its front (0: a flat plane)'}>
        <span>{wallHost ? 'Stands out' : 'Thickness'} (cm)</span>
        <input type="number" step="1" min="0" value={cm(f.depth)} onchange={(e) => setDepth(num(e))} />
      </label>
      {#if wallHost}
        <button class="from" onclick={estimate} disabled={!canEstimate} title={canEstimate ? 'Measure how far the scan stands out over this rectangle' : 'Needs a scan loaded'}>From scan</button>
      {/if}
    </div>
    {#if !wallHost}
      <div class="buttons two">
        <button onclick={() => lay(true)} title="Front facing up, like a tabletop">Lay flat</button>
        <button onclick={() => lay(false)} title="Front facing sideways, like a TV">Stand up</button>
      </div>
    {/if}

    <h3>Picture</h3>
    <div class="buttons two">
      <button onclick={capture} disabled={busy || !canCapture} title={canCapture ? 'Take the picture face-on from the scan (it covers the front exactly)' : 'Needs a mesh scan (.glb) loaded'}>{busy ? 'Working…' : 'Capture from scan'}</button>
      <label class="button" class:disabled={busy}>
        Photo…
        <input type="file" accept="image/jpeg,image/png,image/webp,image/heic" hidden disabled={busy} onchange={fromPhoto} />
      </label>
    </div>
    {#if note}<p class="note">{note}</p>{/if}
    {#if f.image}
      {#if missing}
        <p class="note warn">This picture isn't in this browser's storage. Open the .scan2scene file that has it, or take a new one.</p>
      {:else if bmp}
        <p class="note">{f.image.fromScan ? 'From the scan. The pins sit on its corners; move them to trim it.' : 'Drag each pin onto the matching corner of the feature in the photo.'} Shift: fine · arrow keys nudge a hovered pin.</p>
        <PinEditor {bmp} pins={f.image.pins} onchange={setPins} onbegin={() => store.begin()} onend={() => store.end()} label="Picture with four corner pins">
          {#if !isConvex(f.image.pins)}
            <p class="note warn">The pins cross: put them on the corners in order (BL, BR, TR, TL).</p>
          {/if}
          <label class="col" title="Evens out light falloff (a bright window, a dark corner)">
            <span>Even light</span>
            <input type="range" min="0" max="1" step="0.05" value={f.image.levelling} oninput={(e) => slider(+e.currentTarget.value, false)} onchange={(e) => slider(+e.currentTarget.value, true)} />
          </label>
          <div class="buttons two">
            <button onclick={() => setPins(FULL_PINS.map((p) => [...p] as [number, number]))}>Reset pins</button>
            <button onclick={() => update((x) => ({ ...x, image: undefined }))} title="Plain, without a picture">No picture</button>
          </div>
        </PinEditor>
      {/if}
    {:else}
      <p class="note">No picture yet: it's plain. Capture it from the scan, or use a photo and pin its corners.</p>
    {/if}

    <h3>Relief</h3>
    {#if f.relief}
      <label class="col" title="How strongly the relief shows (1: as scanned)">
        <span>Strength {f.relief.strength.toFixed(2)}×</span>
        <input type="range" min="0" max="3" step="0.05" value={f.relief.strength} oninput={(e) => reliefStrength(+e.currentTarget.value, false)} onchange={(e) => reliefStrength(+e.currentTarget.value, true)} />
      </label>
      <label class="check" title={f.mask ? 'Rectangles only: an arch or oval keeps the normal map' : 'Make the front a real displaced surface (1 cm grid): in play and in the export, as well as in the light'}>
        <input type="checkbox" checked={f.relief.displace} disabled={!!f.mask} onchange={(e) => update((x) => (x.relief ? { ...x, relief: { ...x.relief, displace: e.currentTarget.checked } } : x))} />
        Real geometry {f.mask ? '(rectangles only)' : '(displaced front)'}
      </label>
      {#if reliefStretched}<p class="note warn">The front has been resized since the relief was taken: it's stretched. Capture it again.</p>{/if}
      <div class="buttons two">
        <button onclick={captureRelief} disabled={reliefBusy || !canCapture}>{reliefBusy ? 'Working…' : 'Capture again'}</button>
        <button onclick={() => update((x) => ({ ...x, relief: undefined }))}>Remove relief</button>
      </div>
    {:else}
      <p class="note">Bumps and recesses (bricks, panels, a frame's moulding) from the scan's shape, shown as a normal map, or as real geometry. Detail finer than about 1 cm isn't in the scan.</p>
      <button onclick={captureRelief} disabled={reliefBusy || !canCapture} title={canCapture ? 'Measure the scan mesh face-on over the front' : 'Needs a mesh scan (.glb) loaded'}>{reliefBusy ? 'Working…' : 'Capture relief from scan'}</button>
    {/if}

    <button class="danger" onclick={() => store.removeFeature(f.id)}>Remove feature</button>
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
    z-index: 5;
    overflow-y: auto;
  }
  header {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  h2,
  h3 {
    font: var(--md-sys-typescale-title-small);
    letter-spacing: var(--md-sys-typescale-title-small-tracking);
    color: var(--md-sys-color-primary);
    margin: 0;
  }
  h3 {
    margin-top: 4px;
  }
  .close {
    border: 0;
    background: transparent;
    padding: 2px 6px;
  }
  .row {
    display: grid;
    grid-template-columns: 56px 1fr;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--muted);
  }
  .row input,
  .row select {
    min-width: 0;
  }
  .col {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: 11px;
    color: var(--muted);
  }
  .grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
    align-items: end;
  }
  .grid label {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: 11px;
    color: var(--muted);
  }
  .grid input {
    width: 100%;
    box-sizing: border-box;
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
  .note {
    margin: 0;
    font-size: 11px;
    color: var(--muted);
    line-height: 1.4;
  }
  .note.warn {
    color: var(--warn);
  }
  .check {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--muted);
  }
  .danger {
    margin-top: 4px;
    color: var(--danger);
  }
</style>
