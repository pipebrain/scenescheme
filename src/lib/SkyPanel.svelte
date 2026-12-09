<script lang="ts">
  // The project's sky: a panorama (or the plain painted sky), how it's turned
  // and how bright, and the sky room if there is one.
  import { store } from '../model/store.svelte';
  import { imageBlob, imageBitmap, importImage } from '../model/images';
  import { downloadFile } from '../model/persist';
  import { paintedSky, SKY_SCALE, skySurfaceCount } from '../engine/sky';
  import Advanced from './Advanced.svelte';

  interface Props {
    onError: (msg: string) => void;
  }
  let { onError }: Props = $props();

  const sky = $derived(store.project.sky);
  const skyRoom = $derived(sky?.roomId ? store.project.rooms.find((r) => r.id === sky.roomId) : undefined);
  const surfaces = $derived(skySurfaceCount(store.project));

  let busy = $state(false);
  let preview = $state<HTMLCanvasElement | null>(null);

  // A small preview of the panorama (or the painted sky).
  $effect(() => {
    const id = sky?.imageId;
    const c = preview;
    if (!c) return;
    let live = true;
    const draw = (src: CanvasImageSource) => {
      if (!live) return;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(src, 0, 0, c.width, c.height);
    };
    if (!id) draw(paintedSky(512));
    else imageBitmap(id).then((b) => draw(b ?? paintedSky(512)));
    return () => (live = false);
  });

  async function fromPhoto(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    busy = true;
    try {
      const info = await importImage(f);
      const ratio = info.width / info.height;
      store.setSky({ imageId: info.id, name: f.name.replace(/\.[^.]+$/, '') || 'Sky' });
      if (Math.abs(ratio - 2) > 0.1) onError(`${f.name} is ${info.width} × ${info.height}: a sky panorama is twice as wide as it is high (equirectangular), so this one will look stretched.`);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      busy = false;
    }
  }

  async function download() {
    if (!sky?.imageId) return;
    const b = await imageBlob(sky.imageId);
    if (b) downloadFile(`${sky.name || 'sky'}.jpg`, b, b.type || 'image/jpeg');
    else onError("The panorama isn't in this browser's storage: open the .scan2scene file that has it.");
  }

  const num = (e: Event) => parseFloat((e.currentTarget as HTMLInputElement).value);
  const turn = (deg: number) => ((Math.round(deg) % 360) + 360) % 360;
</script>

<section>
  <h2>Sky</h2>
  {#if !sky}
    <p class="note">A panorama around the scene: walls, floors or ceilings with the <em>Sky</em> material show it like a window onto the far distance, and play shows it outside the windows.</p>
    <div class="buttons">
      <label class="button" class:disabled={busy}>
        Panorama…
        <input type="file" accept="image/jpeg,image/png,image/webp" hidden disabled={busy} onchange={fromPhoto} />
      </label>
      <button onclick={() => store.setSky({})} title="A plain blue sky over a grey-green ground">Plain sky</button>
    </div>
  {:else}
    <canvas class="pano" width="512" height="256" bind:this={preview} aria-label="The sky's panorama"></canvas>
    <p class="note">{sky.imageId ? sky.name || 'Panorama' : 'Plain painted sky'} · on {surfaces} surface{surfaces === 1 ? '' : 's'}{skyRoom ? ` · sky room: ${skyRoom.name}` : ''}</p>
    <label class="row" title="Turn the panorama about the vertical (degrees, anticlockwise from above)">
      <span>Turn</span>
      <input type="range" min="0" max="359" step="1" value={sky.rotation} oninput={(e) => store.setSky({ rotation: turn(num(e)) })} />
      <output>{sky.rotation}°</output>
    </label>
    <label class="row" title="Brightness of the panorama">
      <span>Brightness</span>
      <input type="range" min="0.2" max="2" step="0.05" value={sky.exposure} oninput={(e) => store.setSky({ exposure: num(e) })} />
      <output>{Math.round(sky.exposure * 100)}%</output>
    </label>
    <div class="buttons">
      <label class="button" class:disabled={busy}>
        {sky.imageId ? 'Change…' : 'Panorama…'}
        <input type="file" accept="image/jpeg,image/png,image/webp" hidden disabled={busy} onchange={fromPhoto} />
      </label>
      {#if sky.imageId}
        <button onclick={() => store.setSky({ imageId: undefined, name: undefined })} title="Use the plain painted sky instead">Plain</button>
        <button onclick={download} title="Save the panorama, e.g. for Blender's World background">Save…</button>
      {/if}
      <button class="danger" onclick={() => store.setSky(null)} title="Remove the sky (sky surfaces keep their mark and show again with a new sky)">Remove</button>
    </div>
    <Advanced id="sky-room" title={skyRoom ? 'Sky room (on)' : 'Sky room'}>
      <p class="note">
        A 3D sky: build the view outside as a small room of its own (hills, a street, trees, or a scan of the garden), then pick it here.
        In play it's drawn behind everything, {sky.scale ?? SKY_SCALE}× bigger and moving a little as you walk; sky surfaces, windows and open doorways show it.
        Its own sky surfaces show the panorama.
      </p>
      <label class="row">
        <span>Room</span>
        <select class="wide" value={sky.roomId ?? ''} onchange={(e) => store.setSky({ roomId: e.currentTarget.value || undefined })}>
          <option value="">None</option>
          {#each store.project.rooms as r (r.id)}
            <option value={r.id}>{r.name}</option>
          {/each}
        </select>
      </label>
      {#if skyRoom}
        <label class="row" title="A metre in the sky room stands for this many outside">
          <span>Scale 1 :</span>
          <input type="number" min="1" max="256" step="1" value={sky.scale ?? SKY_SCALE} onchange={(e) => Number.isFinite(num(e)) && store.setSky({ scale: Math.min(256, Math.max(1, Math.round(num(e)))) })} />
        </label>
        <label class="row" title="How high above the sky room's floor the world's floor is (m in the sky room)">
          <span>Ground height m</span>
          <input type="number" min="-50" max="50" step="0.01" value={sky.height ?? 0} onchange={(e) => Number.isFinite(num(e)) && store.setSky({ height: num(e) })} />
        </label>
      {/if}
    </Advanced>
  {/if}
</section>

<style>
  .pano {
    width: 100%;
    aspect-ratio: 2;
    display: block;
    border-radius: var(--md-sys-shape-corner-small);
    background: var(--bg-inset);
  }
  .note {
    margin: 0;
    color: var(--muted);
    font: var(--md-sys-typescale-body-small);
  }
  .row input[type='range'] {
    flex: 1;
    min-width: 0;
  }
  .row output {
    min-width: 42px;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
</style>
