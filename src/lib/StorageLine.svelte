<script lang="ts">
  // How much this browser keeps for the project (scans, photos, pictures,
  // relief maps, your models), what nothing uses any more (and freeing it),
  // and whether the browser may clear it when the disk runs low.
  import { onMount } from 'svelte';
  import { store } from '../model/store.svelte';
  import { deleteStored } from '../model/persist';
  import { forgetImages } from '../model/images';
  import { fmtBytes, KIND_LABELS, measureStorage, type StorageReport } from '../model/storage';

  interface Props {
    /**
     * The stored project has been loaded into the store. Before that, every
     * stored item would look unused, so nothing is measured.
     */
    ready: boolean;
    /** Loading, or something half-made (a material being cut): don't free unused items now. */
    holdFree?: boolean;
  }
  let { ready, holdFree = false }: Props = $props();

  let report = $state.raw<StorageReport | null>(null);
  let quota = $state<number | null>(null);
  /** null: unknown (the browser doesn't say). */
  let persisted = $state<boolean | null>(null);
  let note = $state('');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let again = false;

  async function refresh() {
    if (running) return void (again = true);
    running = true;
    try {
      report = await measureStorage(store.allVersions);
      const est = await navigator.storage?.estimate?.();
      quota = est?.quota ?? null;
      persisted = navigator.storage?.persisted ? await navigator.storage.persisted() : null;
    } catch (e) {
      console.warn('Could not measure storage', e);
    } finally {
      running = false;
      if (again) (again = false), refresh();
    }
  }

  /** Measure again a moment after the project changes (images are stored before the change lands). */
  function soon(ms = 1200) {
    clearTimeout(timer);
    timer = setTimeout(refresh, ms);
  }

  onMount(() => {
    const off = store.onCommit(() => ready && soon());
    return () => {
      off?.();
      clearTimeout(timer);
    };
  });
  $effect(() => {
    if (ready) refresh();
  });

  const unused = $derived(report?.kinds.find((k) => k.kind === 'unused'));

  async function freeUnused() {
    if (!ready || holdFree) return;
    // Measure again now: only what is unused at this moment goes.
    const now = await measureStorage(store.allVersions);
    const u = now.kinds.find((k) => k.kind === 'unused');
    report = now;
    if (!u) return;
    const n = now.unusedKeys.length;
    if (!confirm(`Delete ${n} unused item${n === 1 ? '' : 's'} (${fmtBytes(u.bytes)}) from this browser?\n\nNothing in this project or its undo history uses them. This can't be undone (a saved .scan2scene file still has its own copies).`)) return;
    await deleteStored(now.unusedKeys);
    forgetImages(now.unusedImages);
    note = `Freed ${fmtBytes(u.bytes)}.`;
    await refresh();
  }

  async function keep() {
    const ok = await navigator.storage?.persist?.();
    persisted = !!ok;
    note = ok ? 'Kept: the browser won’t clear it to make room.' : 'The browser said no (it decides by how much the site is used; saving .scan2scene files keeps a copy either way).';
  }
</script>

{#if ready && report}
  <details class="storage">
    <summary title="What this browser keeps for this project">
      <span>Stored here</span>
      <b>{fmtBytes(report.total)}</b>
      {#if unused}<small class="warn">· {fmtBytes(unused.bytes)} unused</small>{/if}
      {#if persisted === false}<small class="warn">· may be cleared</small>{/if}
    </summary>
    <table>
      <tbody>
        {#each report.kinds as k (k.kind)}
          <tr class:unused={k.kind === 'unused'}>
            <td>{KIND_LABELS[k.kind]}</td>
            <td class="n">{k.kind === 'project' ? '' : k.count}</td>
            <td class="b">{fmtBytes(k.bytes)}</td>
          </tr>
        {/each}
      </tbody>
    </table>
    {#if unused}
      <p class="note">Unused: images and scans nothing in this project uses any more (left by removed photos, features or materials, or by a project opened over this one).</p>
      <button onclick={freeUnused} disabled={holdFree} title={holdFree ? 'Close the material panel first' : 'Delete them from this browser'}>Free {fmtBytes(unused.bytes)}</button>
    {/if}
    {#if quota}<p class="note">The browser allows this site up to {fmtBytes(quota)}.</p>{/if}
    {#if persisted === false}
      <p class="note warn">The browser may clear this to make room when the disk runs low, and your scans are only here and in the files you picked them from.</p>
      <button onclick={keep} title="Ask the browser to keep this site's storage">Keep it</button>
    {:else if persisted}
      <p class="note">Kept: the browser won’t clear it to make room.</p>
    {/if}
    {#if note}<p class="note">{note}</p>{/if}
  </details>
{/if}

<style>
  .storage {
    margin-top: 8px;
    font-size: 12px;
    color: var(--muted);
  }
  summary {
    cursor: pointer;
    display: flex;
    gap: 6px;
    align-items: baseline;
    list-style-position: inside;
  }
  summary b {
    color: var(--text);
    font-weight: 500;
    font-variant-numeric: tabular-nums;
  }
  .warn {
    color: var(--warn);
  }
  table {
    width: 100%;
    border-collapse: collapse;
    margin: 6px 0;
    font-variant-numeric: tabular-nums;
  }
  td {
    padding: 1px 0;
  }
  td.n {
    text-align: right;
    padding-right: 10px;
    color: var(--muted);
  }
  td.b {
    text-align: right;
    color: var(--text);
    width: 70px;
  }
  tr.unused td {
    color: var(--warn);
  }
  .note {
    margin: 4px 0;
    font-size: 11px;
    line-height: 1.4;
  }
  button {
    margin: 2px 0 4px;
  }
</style>
