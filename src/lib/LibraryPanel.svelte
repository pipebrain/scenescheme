<script lang="ts">
  import type { AssetInfo } from '../assets/library';

  interface Props {
    catalog: AssetInfo[];
    /** Asset currently being placed, if any. */
    placing: string | null;
    onPick: (id: string) => void;
    onUpload: (file: File) => Promise<void>;
    onRemove: (id: string) => void;
    onClose: () => void;
  }
  let { catalog, placing, onPick, onUpload, onRemove, onClose }: Props = $props();

  let query = $state('');
  let category = $state('all');
  let uploading = $state(false);

  const base = import.meta.env.BASE_URL;
  const categories = $derived(['all', ...new Set(catalog.map((a) => a.category))]);
  const shown = $derived(
    catalog.filter(
      (a) => (category === 'all' || a.category === category) && (!query || a.name.toLowerCase().includes(query.toLowerCase())),
    ),
  );
  const dims = (a: AssetInfo) => (a.dimensions ? a.dimensions.map((d) => d.toFixed(2)).join(' × ') + ' m' : '');

  async function upload(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    uploading = true;
    try {
      await onUpload(f);
      category = 'my models';
    } finally {
      uploading = false;
    }
  }
</script>

<div class="drawer" role="dialog" aria-label="Model library">
  <header>
    <h2>Models</h2>
    <button class="close" onclick={onClose} title="Close (M)">✕</button>
  </header>
  <input class="search" placeholder="Search models" bind:value={query} />
  <div class="chips">
    {#each categories as c (c)}
      <button class:active={category === c} onclick={() => (category = c)}>{c}</button>
    {/each}
  </div>
  <div class="grid">
    {#each shown as a (a.id)}
      <div class="card" class:active={placing === a.id}>
        <button class="pick" onclick={() => onPick(a.id)} title="{a.name}{a.dimensions ? ` · ${dims(a)}` : ''} · click, then click in the scene to place">
          {#if a.thumb}
            <img src="{base}{a.thumb}" alt="" loading="lazy" />
          {:else}
            <span class="noimg">GLB</span>
          {/if}
          <span class="name">{a.name}</span>
        </button>
        {#if a.user}
          <button class="remove" onclick={() => onRemove(a.id)} title="Remove from this browser">✕</button>
        {/if}
      </div>
    {:else}
      <p class="none">No models match.</p>
    {/each}
  </div>
  <label class="button upload" class:busy={uploading}>
    {uploading ? 'Reading…' : 'Upload .glb…'}
    <input type="file" accept=".glb,.gltf" hidden onchange={upload} disabled={uploading} />
  </label>
  <p class="credit">
    Bundled models from <a href="https://polyhaven.com/models" target="_blank" rel="noreferrer">Poly Haven</a>, CC0 (public domain).
    Uploads stay in this browser. Self-contained .glb files work best.
  </p>
</div>

<style>
  .drawer {
    position: absolute;
    top: 56px;
    right: 12px;
    bottom: 40px;
    width: 300px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px 16px 16px;
    background: var(--sheet-bg);
    border-radius: var(--md-sys-shape-corner-large);
    box-shadow: var(--md-sys-elevation-level2);
    animation: sheet-in var(--md-sys-motion-duration-medium1) var(--md-sys-motion-easing-emphasized-decelerate);
    z-index: 5;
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
  .search {
    width: 100%;
    box-sizing: border-box;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .chips button {
    padding: 2px 10px;
    min-height: 28px;
    font: var(--md-sys-typescale-label-medium);
    color: var(--muted);
    border-color: var(--md-sys-color-outline-variant);
    border-radius: var(--md-sys-shape-corner-small);
    text-transform: capitalize;
  }
  .chips button.active {
    color: var(--selected-fg);
    border-color: var(--selected-bg);
  }
  .grid {
    flex: 1;
    overflow-y: auto;
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 6px;
    align-content: start;
  }
  .card {
    position: relative;
  }
  .pick {
    width: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    padding: 4px 4px 6px;
    color: var(--text);
    font: inherit;
    letter-spacing: inherit;
    background: var(--md-sys-color-surface-container-high);
    border-color: transparent;
    border-radius: var(--md-sys-shape-corner-medium);
  }
  .card.active .pick {
    border-color: var(--accent);
    color: var(--selected-fg);
    background: var(--selected-bg);
  }
  img,
  .noimg {
    width: 100%;
    aspect-ratio: 1;
    object-fit: cover;
    border-radius: var(--md-sys-shape-corner-small);
    background: color-mix(in srgb, var(--md-sys-color-on-surface) var(--md-sys-state-hover), transparent);
  }
  .noimg {
    display: grid;
    place-content: center;
    color: var(--muted);
    font-size: 11px;
  }
  .name {
    font-size: 11px;
    line-height: 1.2;
    text-align: center;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 100%;
  }
  .remove {
    position: absolute;
    top: 2px;
    right: 2px;
    padding: 0 6px;
    min-height: 20px;
    font-size: 10px;
    color: var(--text);
    background: var(--scrim);
    border: 0;
  }
  .none {
    grid-column: 1 / -1;
    color: var(--muted);
    margin: 0;
  }
  .upload {
    text-align: center;
  }
  .upload.busy {
    opacity: 0.6;
  }
  .credit {
    margin: 0;
    color: var(--muted);
    font-size: 11px;
  }
  .credit a {
    color: var(--accent);
  }
</style>
