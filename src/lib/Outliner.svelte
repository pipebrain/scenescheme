<script lang="ts">
  // Everything in the project, as a tree (Blender's outliner): scans, rooms
  // with their doors and windows, models, features and materials. Clicking a
  // row selects it; the properties panel on the right shows it.
  import { store } from '../model/store.svelte';
  import { signedArea } from '../model/geometry';
  import { scans } from '../scans.svelte';
  import { wallDetail, wallName } from '../model/walls';
  import { wallColor } from '../engine/roomMesh';
  import type { Room } from '../model/types';
  import Icon, { type IconName } from './Icon.svelte';

  interface Props {
    /** The scan whose settings are showing, if any. */
    scanShown: string | null;
    materialOpen: string | null;
    busy: boolean;
    onPickScan: (id: string) => void;
    onLocateScan: (id: string, input: HTMLInputElement) => void;
    onRemoveScan: (id: string) => void;
    onAddScans: (files: FileList | null) => void;
    onAddRoom: () => void;
    onAddModel: () => void;
    onAddFeature: () => void;
    onAddMaterial: () => void;
    onPickMaterial: (id: string) => void;
  }
  let { scanShown, materialOpen, busy, onPickScan, onLocateScan, onRemoveScan, onAddScans, onAddRoom, onAddModel, onAddFeature, onAddMaterial, onPickMaterial }: Props = $props();

  const fmtPts = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
  const sel = $derived(store.selection);
  const label = (kind: string) => kind[0].toUpperCase() + kind.slice(1);

  /** The wall being renamed in place (double-click a wall's row). */
  let renaming = $state<{ roomId: string; wall: number } | null>(null);

  function rename(r: Room, wall: number, value: string) {
    renaming = null;
    const name = value.trim();
    if (name === wallName(r, wall)) return;
    store.setWallInfo(r.id, wall, { name: name === `Wall ${wall + 1}` ? undefined : name || undefined });
  }

  function focusSelect(el: HTMLInputElement) {
    el.focus();
    el.select();
  }
</script>

{#snippet head(title: string, count: number, addTitle: string, onAdd: (() => void) | null, file?: { accept: string })}
  <li class="head">
    <span>{title}{#if count}<small>{count}</small>{/if}</span>
    {#if file}
      <label class="button add" title={addTitle} aria-label={addTitle} class:disabled={busy}>
        <Icon name="plus" size={16} />
        <input type="file" accept={file.accept} multiple hidden disabled={busy} onchange={(e) => {
          onAddScans(e.currentTarget.files);
          e.currentTarget.value = '';
        }} />
      </label>
    {:else if onAdd}
      <button class="add" onclick={onAdd} title={addTitle} aria-label={addTitle}><Icon name="plus" size={16} /></button>
    {/if}
  </li>
{/snippet}

{#snippet row(icon: IconName, name: string, meta: string, active: boolean, depth: number, onclick: () => void, title?: string)}
  <li>
    <button class="row d{depth}" class:active {onclick} {title} aria-pressed={active}>
      <Icon name={icon} size={15} />
      <span class="name">{name}</span>
      {#if meta}<small>{meta}</small>{/if}
    </button>
  </li>
{/snippet}

<ul class="tree">
  {@render head('Scans', store.project.scans.length, 'Add a scan (.ply, .glb)', null, { accept: '.ply,.glb,.gltf' })}
  {#each store.project.scans as ref (ref.id)}
    {@const rt = scans.list.find((s) => s.id === ref.id)}
    <li class="scan">
      {#if rt}
        <button class="row d0" class:active={scanShown === ref.id} aria-pressed={scanShown === ref.id} onclick={() => onPickScan(ref.id)} title={ref.fileName}>
          <Icon name="scan" size={15} />
          <span class="name">{ref.fileName}</span>
          <small>{fmtPts(rt.raw.positions.length / 3)}</small>
        </button>
      {:else}
        <label class="button row d0 missing" class:disabled={busy} title="{ref.fileName} isn't in this browser: pick the scan file to re-attach it (it can have another name)">
          <Icon name="scan" size={15} />
          <span class="name">{ref.fileName}</span>
          <small>Locate…</small>
          <input type="file" accept=".ply,.glb,.gltf" hidden disabled={busy} onchange={(e) => onLocateScan(ref.id, e.currentTarget)} />
        </label>
      {/if}
      <button class="x" onclick={() => onRemoveScan(ref.id)} title="Remove {ref.fileName} from the project" aria-label="Remove {ref.fileName}"><Icon name="close" size={14} /></button>
    </li>
  {/each}

  {@render head('Rooms', store.project.rooms.length, 'Trace a room (Shift+A, R)', onAddRoom)}
  {#each store.project.rooms as r (r.id)}
    {@render row('room', r.name, `${Math.abs(signedArea(r.outline)).toFixed(1)} m²`, sel?.roomId === r.id && !sel.openingId && sel.wall === undefined, 0, () => store.select({ roomId: r.id }))}
    {#if sel?.roomId === r.id}
      <!-- The selected room's walls: hover one to find it in the view, click to select it, double-click to rename it. -->
      {#each r.outline as _, i (i)}
        {@const active = sel.wall === i}
        {@const hot = store.hover?.roomId === r.id && store.hover.surface === i}
        <li>
          {#if renaming?.roomId === r.id && renaming.wall === i}
            <input
              class="rename"
              value={wallName(r, i)}
              aria-label="Name of wall {i + 1}"
              use:focusSelect
              onkeydown={(e) => {
                if (e.key === 'Enter') rename(r, i, e.currentTarget.value);
                else if (e.key === 'Escape') renaming = null;
                e.stopPropagation();
              }}
              onblur={(e) => renaming && rename(r, i, e.currentTarget.value)}
            />
          {:else}
            <button
              class="row d1 wallrow"
              class:active
              class:hot
              aria-pressed={active}
              title="{wallName(r, i)} · {wallDetail(r, i)} · double-click to rename"
              onclick={() => store.select({ roomId: r.id, wall: i })}
              ondblclick={() => (renaming = { roomId: r.id, wall: i })}
              onpointerenter={() => (store.hover = { roomId: r.id, surface: i })}
              onpointerleave={() => store.hover?.roomId === r.id && store.hover.surface === i && (store.hover = null)}
            >
              <span class="chip" style:background={wallColor(r, i)} aria-hidden="true"></span>
              <span class="name">{wallName(r, i)}</span>
              <small>{wallDetail(r, i)}</small>
            </button>
          {/if}
        </li>
      {/each}
    {/if}
    {#each r.openings as o (o.id)}
      {@const n = r.openings.filter((x) => x.kind === o.kind).findIndex((x) => x.id === o.id) + 1}
      {@render row(o.kind === 'door' ? 'door' : 'window', `${label(o.kind)} ${n}`, wallName(r, o.wall), sel?.openingId === o.id, 1, () => store.select({ roomId: r.id, openingId: o.id }))}
    {/each}
  {/each}

  {@render head('Models', store.project.objects.length, 'Add a model (M)', onAddModel)}
  {#each store.project.objects as o (o.id)}
    {@render row('model', o.name, '', sel?.objectId === o.id, 0, () => store.select({ objectId: o.id }))}
  {/each}

  {@render head('Features', store.project.features.length, 'Add a feature on a wall', onAddFeature)}
  {#each store.project.features as f (f.id)}
    {@render row('feature', f.name, '', sel?.featureId === f.id, 0, () => store.select({ featureId: f.id }))}
  {/each}

  {@render head('Materials', store.project.materials.length, 'Add a tiling material', onAddMaterial)}
  {#each store.project.materials as m (m.id)}
    {@render row('material', m.name, '', materialOpen === m.id, 0, () => onPickMaterial(m.id))}
  {/each}
</ul>

<style>
  .tree {
    list-style: none;
    margin: 0;
    padding: 4px 8px 12px;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 4px 2px 8px;
    font: var(--md-sys-typescale-label-medium);
    letter-spacing: 0.5px;
    color: var(--muted);
  }
  .head small {
    margin-left: 6px;
    font: inherit;
    opacity: 0.8;
  }
  .add {
    border: 0;
    min-height: 0;
    width: 26px;
    height: 26px;
    padding: 0;
    display: grid;
    place-items: center;
    color: var(--muted);
  }
  .add.disabled {
    opacity: 0.4;
    pointer-events: none;
  }
  li {
    display: flex;
    align-items: center;
  }
  .row {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 30px;
    padding: 0 8px;
    border: 0;
    border-radius: var(--md-sys-shape-corner-small);
    color: var(--text);
    text-align: left;
    font: var(--md-sys-typescale-body-medium);
    font-size: 13px;
  }
  .row :global(svg) {
    color: var(--muted);
  }
  .row.d1 {
    padding-left: 30px;
  }
  .wallrow.hot:not(.active) {
    background-color: color-mix(in srgb, var(--selected-bg) 45%, transparent);
  }
  .chip {
    width: 12px;
    height: 12px;
    flex: none;
    border-radius: 3px;
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--text) 25%, transparent);
  }
  .rename {
    flex: 1;
    min-width: 0;
    margin: 1px 0 1px 26px;
    min-height: 28px;
    font-size: 13px;
  }
  .row.active {
    background-color: var(--selected-bg);
    color: var(--selected-fg);
  }
  .row.active :global(svg) {
    color: inherit;
  }
  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  small {
    color: var(--muted);
    font-size: 12px;
    white-space: nowrap;
  }
  .row.active small {
    color: inherit;
    opacity: 0.8;
  }
  .missing {
    cursor: pointer;
    outline: 1px dashed var(--line);
    outline-offset: -1px;
  }
  .missing small {
    color: var(--warn);
  }
  .missing.disabled {
    opacity: 0.5;
    pointer-events: none;
  }
  .x {
    border: 0;
    min-height: 0;
    width: 26px;
    height: 26px;
    padding: 0;
    display: grid;
    place-items: center;
    color: var(--muted);
    opacity: 0;
  }
  .scan:hover .x,
  .x:focus-visible {
    opacity: 1;
  }
</style>
