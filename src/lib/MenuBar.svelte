<script lang="ts" module>
  export interface MenuItem {
    label?: string;
    /** Shortcut shown on the right. */
    key?: string;
    /** A check mark (toggles and choices). */
    checked?: boolean;
    disabled?: boolean;
    run?: () => void;
    /** A rule between groups of items. */
    divider?: boolean;
    /** Opens a link in a new tab. */
    href?: string;
    /** Opens a file picker. */
    file?: { accept: string; multiple?: boolean; onfiles: (files: FileList | null) => void };
  }
  export interface Menu {
    label: string;
    items: MenuItem[];
  }
</script>

<script lang="ts">
  import Icon from './Icon.svelte';

  interface Props {
    menus: Menu[];
  }
  let { menus }: Props = $props();

  let open = $state<string | null>(null);
  let bar: HTMLElement;

  function items(): HTMLElement[] {
    return [...bar.querySelectorAll<HTMLElement>('.menu.open [role="menuitem"]:not([aria-disabled="true"])')];
  }

  function show(label: string, focusFirst = false) {
    open = label;
    if (focusFirst) requestAnimationFrame(() => items()[0]?.focus());
  }

  function close(refocus = false) {
    const was = open;
    open = null;
    if (refocus && was) bar.querySelector<HTMLElement>(`button[data-menu="${CSS.escape(was)}"]`)?.focus();
  }

  function pick(it: MenuItem) {
    if (it.disabled) return;
    close();
    it.run?.();
  }

  function onKey(e: KeyboardEvent) {
    if (!open) return;
    const i = menus.findIndex((m) => m.label === open);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const next = menus[(i + (e.key === 'ArrowRight' ? 1 : menus.length - 1)) % menus.length];
      show(next.label, true);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const list = items();
      const at = list.indexOf(document.activeElement as HTMLElement);
      const n = list.length;
      list[(at + (e.key === 'ArrowDown' ? 1 : n - 1) + n) % n]?.focus();
    }
  }

  // One file input for every "Open…" item: the menu closes (and its items go) before the picker answers.
  let fileInput: HTMLInputElement;
  let fileSpec = $state<NonNullable<MenuItem['file']> | null>(null);
  function pickFile(f: NonNullable<MenuItem['file']>) {
    close();
    fileSpec = f;
    fileInput.accept = f.accept;
    fileInput.multiple = !!f.multiple;
    fileInput.click();
  }

  function onWindowDown(e: PointerEvent) {
    if (open && !bar.contains(e.target as Node)) close();
  }
</script>

<svelte:window onpointerdown={onWindowDown} />

<input
  type="file"
  hidden
  bind:this={fileInput}
  onchange={(e) => {
    fileSpec?.onfiles(e.currentTarget.files);
    e.currentTarget.value = '';
  }}
/>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<nav class="menubar" aria-label="Menu" bind:this={bar} onkeydown={onKey}>
  {#each menus as m (m.label)}
    <div class="menu" class:open={open === m.label}>
      <button
        class="top"
        data-menu={m.label}
        aria-haspopup="menu"
        aria-expanded={open === m.label}
        onclick={() => (open === m.label ? close() : show(m.label))}
        onpointerenter={() => open && open !== m.label && show(m.label)}
        onkeydown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            show(m.label, true);
          }
        }}>{m.label}</button
      >
      {#if open === m.label}
        <div class="list" role="menu" aria-label={m.label}>
          {#each m.items as it, i (i)}
            {#if it.divider}
              <div class="rule" role="separator"></div>
            {:else if it.file}
              {@const f = it.file}
              <button class="item" role="menuitem" tabindex="-1" aria-disabled={it.disabled} disabled={it.disabled} onclick={() => pickFile(f)}>
                <span class="mark"></span>
                <span class="label">{it.label}</span>
                <kbd class:none={!it.key}>{it.key}</kbd>
              </button>
            {:else if it.href}
              <a class="item" role="menuitem" tabindex="-1" href={it.href} target="_blank" rel="noopener" onclick={() => close()}>
                <span class="mark"></span>
                <span class="label">{it.label}</span>
                <kbd class="none"></kbd>
              </a>
            {:else}
              <button class="item" role="menuitem" tabindex="-1" aria-disabled={it.disabled} disabled={it.disabled} onclick={() => pick(it)}>
                <span class="mark">{#if it.checked}<Icon name="check" size={14} />{/if}</span>
                <span class="label">{it.label}</span>
                <kbd class:none={!it.key}>{it.key}</kbd>
              </button>
            {/if}
          {/each}
        </div>
      {/if}
    </div>
  {/each}
</nav>

<style>
  .menubar {
    display: flex;
    gap: 2px;
  }
  .menu {
    position: relative;
  }
  .top {
    border: 0;
    color: var(--text);
    border-radius: var(--md-sys-shape-corner-small);
    padding: 4px 10px;
    min-height: 30px;
    font: var(--md-sys-typescale-body-medium);
    font-size: 13px;
  }
  .open .top {
    background-color: var(--md-sys-color-surface-container-highest);
  }
  .list {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    z-index: 40;
    min-width: 248px;
    padding: 6px 0;
    display: flex;
    flex-direction: column;
    background: var(--md-sys-color-surface-container);
    border-radius: var(--md-sys-shape-corner-small);
    box-shadow: var(--md-sys-elevation-level2);
  }
  .item {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 32px;
    padding: 0 14px 0 10px;
    border: 0;
    border-radius: 0;
    color: var(--text);
    text-align: left;
    text-decoration: none;
    font: var(--md-sys-typescale-body-medium);
    font-size: 13px;
    cursor: pointer;
    box-shadow: inset 0 0 0 100vmax var(--state, transparent);
  }
  .item:hover:not(:disabled),
  .item:focus-visible {
    --state: color-mix(in srgb, currentColor var(--md-sys-state-hover), transparent);
    outline: none;
  }
  .item[aria-disabled='true'] {
    color: color-mix(in srgb, var(--md-sys-color-on-surface) var(--md-sys-state-disabled-content), transparent);
    cursor: default;
  }
  .mark {
    width: 16px;
    display: flex;
    justify-content: center;
    color: var(--accent);
  }
  .label {
    flex: 1;
    white-space: nowrap;
  }
  kbd.none {
    visibility: hidden;
  }
  .rule {
    height: 1px;
    margin: 6px 0;
    background: var(--line);
  }
</style>
