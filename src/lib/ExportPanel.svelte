<script lang="ts">
  import { store } from '../model/store.svelte';
  import { skySurfaceCount } from '../engine/sky';
  import { downloadFile } from '../model/persist';
  import { DEFAULT_EXPORT, exportProject, type ExportFormat, type ExportOptions, type ExportResult } from '../export/exporter';
  import type { SkinPart } from '../engine/scanSkin';

  interface Props {
    /** Scan points in the world frame at the current display density, or null without a scan. */
    getScan: () => { positions: Float32Array; colors: Float32Array | null } | null;
    hasScan: boolean;
    /** A room's scan-textured surfaces (waits for any pending bake). */
    getSkins: (roomId: string) => Promise<SkinPart[]>;
  }
  let { getScan, hasScan, getSkins }: Props = $props();
  const textured = $derived(store.project.rooms.filter((r) => r.scanTexture).length);
  const skySurfaces = $derived(skySurfaceCount(store.project));
  const withMaterials = $derived(store.project.rooms.filter((r) => r.materials && [r.materials.floor, r.materials.ceiling, r.materials.walls, ...Object.values(r.materials.wall ?? {})].some(Boolean)).length);

  let opts = $state<ExportOptions>({ ...DEFAULT_EXPORT });
  let busy = $state(false);
  let last = $state<ExportResult['stats'] | null>(null);
  let lastName = $state('');
  let error = $state('');
  let warnings = $state<string[]>([]);

  const formats: { id: ExportFormat; label: string; note: string }[] = [
    { id: 'glb', label: 'GLB', note: 'glTF binary: Blender, Godot, Unity, web' },
    { id: 'gltf', label: 'glTF', note: 'glTF JSON, readable text' },
    { id: 'obj', label: 'OBJ', note: 'geometry only, no materials or extras' },
  ];

  const size = (b: number) => (b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);

  async function run() {
    busy = true;
    error = '';
    try {
      const scan = opts.scan ? getScan() : null;
      const r = await exportProject(store.project, $state.snapshot(opts), scan ?? undefined, getSkins);
      downloadFile(r.fileName, r.data, r.mime);
      last = r.stats;
      lastName = r.fileName;
      warnings = r.warnings;
    } catch (e) {
      error = `Export failed: ${(e as Error).message}`;
    } finally {
      busy = false;
    }
  }
</script>

<section>
  <h2>Export</h2>
  <div class="seg" role="radiogroup" aria-label="Format">
    {#each formats as f (f.id)}
      <button role="radio" aria-checked={opts.format === f.id} class:active={opts.format === f.id} title={f.note} onclick={() => (opts.format = f.id)}>
        {f.label}
      </button>
    {/each}
  </div>
  <p class="note">{formats.find((f) => f.id === opts.format)?.note}</p>
  <label class="check"><input type="checkbox" bind:checked={opts.ceilings} /> Ceilings</label>
  <label class="check"><input type="checkbox" bind:checked={opts.glass} /> Window glass</label>
  <label class="check"><input type="checkbox" bind:checked={opts.openingMarkers} /> Door &amp; window markers</label>
  <label class="check" title={hasScan ? 'At the current voxel size' : 'No scan loaded'}>
    <input type="checkbox" bind:checked={opts.scan} disabled={!hasScan} /> Scan as point cloud
  </label>
  {#if skySurfaces}
    <label class="check" title={opts.format === 'obj' ? 'OBJ has no materials: sky surfaces need glTF' : 'Sky surfaces as unlit pictures of the sky, as seen from the middle of their room'}>
      <input type="checkbox" bind:checked={opts.sky} disabled={opts.format === 'obj'} /> Sky surfaces ({skySurfaces})
    </label>
  {/if}
  {#if store.project.features.length}
    <label class="check" title="Fireplaces, pictures, tabletops: each its own object (their pictures need glTF)">
      <input type="checkbox" bind:checked={opts.features} /> Features ({store.project.features.length})
    </label>
  {/if}
  {#if withMaterials}
    <label class="check" title={opts.format === 'obj' ? 'OBJ has no materials: tiling materials need glTF' : 'Tiling materials on floors, walls and ceilings (repeating textures)'}>
      <input type="checkbox" bind:checked={opts.materials} disabled={opts.format === 'obj'} /> Materials ({store.project.materials.length})
    </label>
  {/if}
  {#if textured}
    <label class="check" title={opts.format === 'obj' ? 'OBJ has no materials: scan textures need glTF' : "The scan's colours on the walls, floor and ceiling of rooms that show them"}>
      <input type="checkbox" bind:checked={opts.scanTextures} disabled={opts.format === 'obj'} /> Scan textures ({textured} room{textured === 1 ? '' : 's'})
    </label>
  {/if}
  {#if store.project.wallImages.length}
    <label class="check" title={opts.format === 'obj' ? 'OBJ has no materials: photos need glTF' : 'Straightened photos as textures on the walls'}>
      <input type="checkbox" bind:checked={opts.photos} disabled={opts.format === 'obj'} /> Photos on walls
    </label>
    {#if opts.photos && opts.format !== 'obj'}
      <ul class="photos" aria-label="Photos to include">
        {#each store.project.wallImages as w (w.id)}
          {@const r = store.room(w.roomId)}
          <li>
            <label class="check">
              <input type="checkbox" checked={!opts.skipPhotos.includes(w.id)} onchange={(e) => (opts.skipPhotos = e.currentTarget.checked ? opts.skipPhotos.filter((x) => x !== w.id) : [...opts.skipPhotos, w.id])} />
              <span class="pname">{w.name}</span> <small>{r?.name ?? '?'} · wall {w.wall + 1}</small>
            </label>
          </li>
        {/each}
      </ul>
      <p class="note">Photos go into the file: untick any you don't want to share.</p>
    {/if}
  {/if}
  <button class="primary" onclick={run} disabled={busy || (store.project.rooms.length === 0 && store.project.objects.length === 0)}>
    {busy ? 'Exporting…' : `Export ${formats.find((f) => f.id === opts.format)?.label}`}
  </button>
  {#if error}
    <p class="err">{error}</p>
  {:else if last}
    <dl>
      <dt>File</dt><dd title={lastName}>{lastName}</dd>
      <dt>Contents</dt><dd>{last.rooms} room{last.rooms === 1 ? '' : 's'} · {last.openings} opening{last.openings === 1 ? '' : 's'} · {last.objects} model{last.objects === 1 ? '' : 's'}{last.portals ? ` · ${last.portals} connection${last.portals === 1 ? '' : 's'}` : ''}{last.photos ? ` · ${last.photos} photo${last.photos === 1 ? '' : 's'}` : ''}{last.scanTextures ? ` · ${last.scanTextures} scan-textured surface${last.scanTextures === 1 ? '' : 's'}` : ''}{last.materials ? ` · ${last.materials} surface${last.materials === 1 ? '' : 's'} with materials` : ''}{last.features ? ` · ${last.features} feature${last.features === 1 ? '' : 's'}` : ''}{last.sky ? ` · ${last.sky} sky surface${last.sky === 1 ? '' : 's'}` : ''}</dd>
      <dt>Geometry</dt><dd>{last.triangles.toLocaleString()} triangles{last.points ? ` · ${last.points.toLocaleString()} points` : ''}</dd>
      <dt>Size</dt><dd>{size(last.bytes)}</dd>
    </dl>
    {#each warnings as w (w)}<p class="err">{w}</p>{/each}
  {/if}
</section>

<style>
  /* MD3 segmented button: one outlined pill, segments split by the outline */
  .seg {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    border: 1px solid var(--md-sys-color-outline);
    border-radius: var(--md-sys-shape-corner-full);
    overflow: hidden;
  }
  .seg button {
    border: 0;
    border-radius: 0;
    color: var(--text);
    padding: 4px;
  }
  .seg button + button {
    border-left: 1px solid var(--md-sys-color-outline);
  }
  .seg button.active {
    background: var(--selected-bg);
    color: var(--selected-fg);
  }
  .note {
    margin: 0;
    color: var(--muted);
    font-size: 11px;
  }
  .err {
    margin: 0;
    color: var(--danger);
  }
  .photos {
    list-style: none;
    margin: 0 0 0 18px;
    padding: 0;
  }
  .photos .pname {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 120px;
    display: inline-block;
    vertical-align: bottom;
  }
  .photos small {
    color: var(--muted);
  }
</style>
