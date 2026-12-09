<script lang="ts">
  // The project's feature planes: add one on a wall (drawn) or free-standing,
  // and pick one to edit.
  import { store } from '../model/store.svelte';
  import { wallName } from '../model/walls';
  import { fmtLen } from '../model/geometry';
  import type { Feature } from '../model/types';

  interface Props {
    /** A rectangle is being drawn for a new feature. */
    drawing: boolean;
    onAddWall: () => void;
    onAddFree: () => void;
    onCancel: () => void;
  }
  let { drawing, onAddWall, onAddFree, onCancel }: Props = $props();

  function where(f: Feature) {
    if (!('roomId' in f.host)) return 'free';
    const h = f.host;
    const r = store.room(h.roomId);
    return r ? `${r.name} · ${wallName(r, h.wall)}` : `? · wall ${h.wall + 1}`;
  }
  function size(f: Feature) {
    const [w, h] = 'roomId' in f.host ? [f.host.rect.w, f.host.rect.h] : f.host.size;
    return `${fmtLen(w)} × ${fmtLen(h)}${f.depth > 0 ? ` × ${fmtLen(f.depth)}` : ''}`;
  }
</script>

<section>
  <h2>Features <small>({store.project.features.length})</small></h2>
  {#if store.project.features.length}
    <ul>
      {#each store.project.features as f (f.id)}
        <li>
          <button class:active={store.selection?.featureId === f.id} onclick={() => store.select({ featureId: f.id })} title="Edit {f.name}">
            <span class="name">{f.name}</span>
            <small>{where(f)} · {size(f)}</small>
          </button>
        </li>
      {/each}
    </ul>
  {:else}
    <p class="note">A fireplace, a framed picture, a mirror, a tabletop: a rectangle (or arch, or oval) with its own picture from the scan or a photo, flat or standing out as a box. Each exports as its own object.</p>
  {/if}
  {#if drawing}
    <p class="note">Drag a rectangle on a wall in the view · <button class="link" onclick={onCancel}>cancel</button></p>
  {:else}
    <div class="buttons two">
      <button onclick={onAddWall} disabled={!store.project.rooms.length} title="Drag a rectangle on a wall (3D or wall view): how far it stands out and its picture come from the scan">On a wall…</button>
      <button onclick={onAddFree} title="A free-standing plane (a tabletop, a TV) where the 3D view is looking, moved with the gizmo">Free plane</button>
    </div>
  {/if}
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
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 1px;
    text-align: left;
    padding: 4px 8px;
  }
  li button.active {
    border-color: var(--app-color-model);
    background: color-mix(in srgb, var(--app-color-model) 16%, transparent);
  }
  .name {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  small {
    color: var(--muted);
    font-size: 11px;
  }
  .note {
    margin: 0 0 8px;
    font-size: 11px;
    color: var(--muted);
    line-height: 1.4;
  }
  .link {
    border: 0;
    background: none;
    padding: 0;
    color: var(--accent);
    text-decoration: underline;
    font-size: inherit;
  }
  .buttons.two {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
  }
</style>
