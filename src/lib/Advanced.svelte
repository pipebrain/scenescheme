<script lang="ts">
  // A folding "Advanced" section: expert settings stay out of the way until asked for.
  // Whether it's open is remembered per panel.
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';

  interface Props {
    /** Remembers open / closed under this name. */
    id: string;
    title?: string;
    children: Snippet;
  }
  let { id, title = 'Advanced', children }: Props = $props();

  const storeKey = $derived(`scan2scene.advanced.${id}`);
  let open = $state(false);
  $effect(() => {
    open = localStorage.getItem(storeKey) === 'open';
  });

  function toggle() {
    open = !open;
    localStorage.setItem(storeKey, open ? 'open' : 'closed');
  }
</script>

<div class="advanced">
  <button class="toggle" aria-expanded={open} onclick={toggle}>
    <span>{title}</span>
    <span class="chev" class:open><Icon name="chevronDown" size={16} /></span>
  </button>
  {#if open}
    <div class="body">
      {@render children()}
    </div>
  {/if}
</div>

<style>
  .advanced {
    border-top: 1px solid var(--line);
    padding-top: 4px;
  }
  .toggle {
    width: 100%;
    display: flex;
    justify-content: space-between;
    align-items: center;
    border: 0;
    border-radius: var(--md-sys-shape-corner-small);
    color: var(--text);
    padding: 4px 8px;
    min-height: 32px;
  }
  .chev {
    display: flex;
    color: var(--muted);
    transition: transform var(--fast) var(--ease);
  }
  .chev.open {
    transform: rotate(180deg);
  }
  .body {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 6px 0 4px;
  }
</style>
