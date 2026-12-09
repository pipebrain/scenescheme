<script lang="ts">
  // Which tiling material a surface has, and how it's laid (turn, shift).
  import { store } from '../model/store.svelte';
  import { SKY_MATERIAL, type SurfaceMaterial } from '../model/types';

  interface Props {
    label: string;
    /** undefined: none (or, with `inherit`, the room's walls); null: none even if the room's walls have one. */
    value: SurfaceMaterial | null | undefined;
    /** For one wall: what it gets from the room's walls (e.g. "Oak"), offering "same as the room's walls". */
    inherit?: string;
    onchange: (v: SurfaceMaterial | null | undefined) => void;
  }
  let { label, value, inherit, onchange }: Props = $props();

  const NONE = '__none';
  const choice = $derived(value === undefined ? '' : value === null ? NONE : value.materialId);

  function pick(id: string) {
    if (id === '') return onchange(undefined);
    if (id === NONE) return onchange(inherit !== undefined ? null : undefined);
    // Keep how it was laid when swapping one material for another.
    onchange({ materialId: id, rotation: value?.rotation ?? 0, offset: value?.offset ?? [0, 0] });
  }

  function set(patch: Partial<SurfaceMaterial>) {
    if (value) onchange({ ...value, ...patch });
  }

  const num = (e: Event) => parseFloat((e.currentTarget as HTMLInputElement).value);
  const turn = (deg: number) => ((Math.round(deg * 10) / 10) % 360 + 360) % 360;
</script>

<div class="smr">
  <label class="pick">
    <span>{label}</span>
    <select value={choice} onchange={(e) => pick(e.currentTarget.value)} disabled={!store.project.materials.length && !store.project.sky && !value}>
      {#if inherit !== undefined}
        <option value="">Same as walls{inherit ? ` (${inherit})` : ' (none)'}</option>
        <option value={NONE}>None</option>
      {:else}
        <option value="">None</option>
      {/if}
      {#each store.project.materials as m (m.id)}
        <option value={m.id}>{m.name}</option>
      {/each}
      {#if store.project.sky || value?.materialId === SKY_MATERIAL}
        <option value={SKY_MATERIAL}>Sky{store.project.sky ? '' : ' (no sky yet)'}</option>
      {/if}
    </select>
  </label>
  {#if value && value.materialId !== SKY_MATERIAL}
    <div class="lay">
      <label title="Turn the pattern (degrees, anticlockwise)">
        <span>Turn</span>
        <input type="number" step="5" value={value.rotation} onchange={(e) => Number.isFinite(num(e)) && set({ rotation: turn(num(e)) })} />
        <output>°</output>
      </label>
      <button class="mini" title="Turn 90°" onclick={() => set({ rotation: turn(value!.rotation + 90) })}>⟲</button>
      <label title="Shift the pattern (cm): across, up">
        <span>Shift</span>
        <input type="number" step="1" value={Math.round(value.offset[0] * 1000) / 10} onchange={(e) => Number.isFinite(num(e)) && set({ offset: [num(e) / 100, value!.offset[1]] })} />
        <input type="number" step="1" value={Math.round(value.offset[1] * 1000) / 10} onchange={(e) => Number.isFinite(num(e)) && set({ offset: [value!.offset[0], num(e) / 100] })} />
        <output>cm</output>
      </label>
    </div>
  {/if}
</div>

<style>
  .smr {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .pick {
    display: grid;
    grid-template-columns: 56px 1fr;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--muted);
  }
  .pick select {
    min-width: 0;
  }
  .lay {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 8px;
    align-items: center;
    padding-left: 62px;
    font-size: 11px;
    color: var(--muted);
  }
  .lay label {
    display: flex;
    align-items: center;
    gap: 3px;
  }
  .lay input {
    width: 42px;
    padding: 2px 4px;
    font-size: 11px;
  }
  .mini {
    padding: 1px 6px;
    font-size: 12px;
  }
</style>
