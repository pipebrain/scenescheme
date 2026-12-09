<script lang="ts">
  import { store } from '../model/store.svelte';
  import { assetInfo, loadAsset } from '../assets/library';
  import type { ObjectPhysics, PlacedObject, Vec3 } from '../model/types';
  import { estimateMass } from '../play/mass';
  import Advanced from './Advanced.svelte';
  import { fromBlender, rotationFromBlender, rotationToBlender, scaleFromBlender, scaleToBlender, toBlender } from '../engine/axes';

  interface Props {
    onDuplicate: () => void;
    onOpenLibrary: () => void;
    /** Show the list of models (the outliner has it in the new layout). */
    showList?: boolean;
  }
  let { onDuplicate, onOpenLibrary, showList = true }: Props = $props();

  const obj = $derived(store.selectedObject);
  const info = $derived(obj ? assetInfo(obj.assetId) : undefined);

  /** Model size at scale 1 (m), once loaded. */
  let baseSize = $state<Vec3 | null>(null);
  $effect(() => {
    const id = obj?.assetId;
    baseSize = null;
    if (!id) return;
    let live = true;
    loadAsset(id)
      .then((a) => live && (baseSize = { x: a.size.x, y: a.size.y, z: a.size.z }))
      .catch(() => {});
    return () => (live = false);
  });

  let uniform = $state(true);
  const axes = ['x', 'y', 'z'] as const;

  function patch(fn: (o: PlacedObject) => PlacedObject) {
    if (obj) store.updateObject(obj.id, fn);
  }

  function num(e: Event): number | null {
    const v = parseFloat((e.currentTarget as HTMLInputElement).value);
    return Number.isFinite(v) ? v : null;
  }

  // The fields show Blender's axes (Z up), so the numbers match Blender after export.
  const loc = $derived(obj ? toBlender(obj.position) : null);
  const rot = $derived(obj ? rotationToBlender(obj.rotation) : null);
  const scl = $derived(obj ? scaleToBlender(obj.scale) : null);

  function setPos(axis: 'x' | 'y' | 'z', e: Event) {
    const v = num(e);
    if (v !== null) patch((o) => ({ ...o, position: fromBlender({ ...toBlender(o.position), [axis]: v }) }));
  }
  function setRot(axis: 'x' | 'y' | 'z', e: Event) {
    const v = num(e);
    if (v !== null) patch((o) => ({ ...o, rotation: rotationFromBlender({ ...rotationToBlender(o.rotation), [axis]: v }) }));
  }
  function setScale(axis: 'x' | 'y' | 'z', e: Event) {
    const v = num(e);
    if (v === null || v <= 0) return;
    patch((o) => {
      const b = scaleToBlender(o.scale);
      if (!uniform) return { ...o, scale: scaleFromBlender({ ...b, [axis]: v }) };
      const k = v / (b[axis] || 1);
      return { ...o, scale: { x: +(o.scale.x * k).toFixed(3), y: +(o.scale.y * k).toFixed(3), z: +(o.scale.z * k).toFixed(3) } };
    });
  }
  /** Mass play mode would use if none is set: from the kind of model and its size. */
  const estimate = $derived(
    obj && baseSize ? estimateMass(info?.category, { x: baseSize.x * obj.scale.x, y: baseSize.y * obj.scale.y, z: baseSize.z * obj.scale.z }) : null,
  );

  /** Change physics settings, dropping the block entirely when it's back to defaults. */
  function setPhysics(change: Partial<ObjectPhysics>) {
    patch((o) => {
      const next: ObjectPhysics = { ...o.physics, ...change };
      for (const k of Object.keys(next) as (keyof ObjectPhysics)[]) if (next[k] === undefined || next[k] === false) delete next[k];
      const { physics: _, ...rest } = o;
      return Object.keys(next).length ? { ...rest, physics: next } : rest;
    });
  }

  function setMass(e: Event) {
    const raw = (e.currentTarget as HTMLInputElement).value.trim();
    if (raw === '') return setPhysics({ mass: undefined });
    const v = num(e);
    if (v !== null && v > 0) setPhysics({ mass: Math.min(5000, Math.round(v * 10) / 10) });
  }

  /** Real size (m) along Blender's axes: X width, Y depth, Z height. */
  const dims = $derived(obj && baseSize ? scaleToBlender({ x: baseSize.x * obj.scale.x, y: baseSize.y * obj.scale.y, z: baseSize.z * obj.scale.z }) : null);

  /** Set the real size along one (Blender) axis by scaling. */
  function setSize(axis: 'x' | 'y' | 'z', e: Event) {
    const v = num(e);
    if (v === null || v <= 0 || !dims) return;
    const k = v / dims[axis];
    // Blender X, Y, Z are the model's own x, z, y.
    const own = ({ x: 'x', y: 'z', z: 'y' } as const)[axis];
    patch((o) =>
      uniform
        ? { ...o, scale: { x: +(o.scale.x * k).toFixed(3), y: +(o.scale.y * k).toFixed(3), z: +(o.scale.z * k).toFixed(3) } }
        : { ...o, scale: { ...o.scale, [own]: +(o.scale[own] * k).toFixed(3) } },
    );
  }
</script>

{#if showList}
<section>
  <h2>Models <small>({store.project.objects.length})</small></h2>
  {#if store.project.objects.length === 0}
    <p class="empty">No models yet. Open the library with <kbd>M</kbd> and click one to place it.</p>
  {:else}
    <ul class="list">
      {#each store.project.objects as o (o.id)}
        <li>
          <button class:active={o.id === store.selection?.objectId} onclick={() => store.select({ objectId: o.id })}>
            <span>{o.name}</span>
          </button>
        </li>
      {/each}
    </ul>
  {/if}
  <button onclick={onOpenLibrary}>Add a model… <kbd>M</kbd></button>
</section>
{/if}

{#if obj}
  <section>
    <h2>Model</h2>
    <label class="row">
      <span>Name</span>
      <input class="wide" value={obj.name} onchange={(e) => patch((o) => ({ ...o, name: e.currentTarget.value || o.name }))} />
    </label>
    <div class="vec head" title="Blender's axes: Z is up"><span></span><span class="ax x">X</span><span class="ax y">Y</span><span class="ax z">Z</span></div>
    {#if loc && rot && scl}
      <div class="vec">
        <span>Location m</span>
        {#each axes as a (a)}
          <input type="number" step="0.01" value={loc[a].toFixed(2)} onchange={(e) => setPos(a, e)} aria-label="Location {a.toUpperCase()}" />
        {/each}
      </div>
      <div class="vec">
        <span>Rotation °</span>
        {#each axes as a (a)}
          <input type="number" step="15" value={+rot[a].toFixed(1)} onchange={(e) => setRot(a, e)} aria-label="Rotation {a.toUpperCase()}" />
        {/each}
      </div>
      <div class="vec">
        <span>Scale</span>
        {#each axes as a (a)}
          <input type="number" step="0.05" min="0.01" value={scl[a].toFixed(2)} onchange={(e) => setScale(a, e)} aria-label="Scale {a.toUpperCase()}" />
        {/each}
      </div>
    {/if}
    {#if dims}
      <div class="vec">
        <span>Dimensions m</span>
        {#each axes as a (a)}
          <input type="number" step="0.01" min="0.01" value={dims[a].toFixed(2)} onchange={(e) => setSize(a, e)} aria-label="Dimension {a.toUpperCase()}" />
        {/each}
      </div>
    {/if}
    <label class="check"><input type="checkbox" bind:checked={uniform} /> Keep proportions</label>
    <div class="buttons">
      <button onclick={onDuplicate} title="Duplicate (⌘D)">Duplicate</button>
      <button onclick={() => patch((o) => ({ ...o, position: { ...o.position, y: 0 } }))} title="Stand it on the floor">To floor</button>
      <button class="danger" onclick={() => store.deleteSelection()} title="Delete">Delete</button>
    </div>
    <Advanced id="model-physics" title={obj.physics ? 'Play physics (changed)' : 'Play physics'}>
      <p class="note">How the model behaves when you walk around in play mode.</p>
      <div class="phys">
        <label class="row" title="Leave empty to use the estimate from the model's kind and size">
          <span>Mass kg</span>
          <input
            class="wide"
            type="number"
            step="0.5"
            min="0.1"
            value={obj.physics?.mass ?? ''}
            placeholder={estimate !== null ? `≈ ${estimate} (estimated)` : 'estimated'}
            onchange={setMass}
            aria-label="Mass in kilograms"
          />
        </label>
        <label class="check" title="In play mode it can't be pushed or knocked over">
          <input type="checkbox" checked={!!obj.physics?.fixed} onchange={(e) => setPhysics({ fixed: e.currentTarget.checked })} /> Fixed in place
        </label>
      </div>
    </Advanced>
    {#if info}
      <p class="credit">
        {#if info.source}<a href={info.source} target="_blank" rel="noreferrer">{info.name}</a>{:else}{info.name}{/if}
        {#if info.authors.length}by {info.authors.join(', ')}{/if} · {info.license}
      </p>
    {:else}
      <p class="credit warn">This model is not in the library on this browser.</p>
    {/if}
  </section>
{/if}

<style>
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 160px;
    overflow-y: auto;
  }
  .list button {
    width: 100%;
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .empty {
    margin: 0;
    color: var(--muted);
  }
  .vec {
    display: grid;
    grid-template-columns: 70px repeat(3, 1fr);
    gap: 4px;
    align-items: center;
    color: var(--muted);
  }
  .vec input {
    min-width: 0;
    width: 100%;
    box-sizing: border-box;
    padding: 3px 4px;
    font-size: 11.5px;
  }
  /* The spinner arrows eat most of a narrow field. */
  .vec input::-webkit-inner-spin-button {
    display: none;
  }
  .vec.head {
    font-size: 10px;
    text-align: center;
    margin-bottom: -4px;
    font-weight: 600;
  }
  /* Blender's axis colours */
  .ax.x {
    color: #ff3352;
  }
  .ax.y {
    color: #8bdc00;
  }
  .ax.z {
    color: #2890ff;
  }
  .note {
    margin: 0;
    color: var(--muted);
    font: var(--md-sys-typescale-body-small);
  }
  .phys {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .phys input[type='number'] {
    min-width: 0;
  }
  .credit {
    margin: 0;
    color: var(--muted);
    font-size: 11px;
  }
  .credit a {
    color: var(--accent);
  }
  .warn {
    color: var(--warn);
  }
</style>
