<script lang="ts">
  import { store } from '../model/store.svelte';
  import { centroid, doorFrame, isAligned, portalMisfit, realign } from '../model/cluster';
  import { fmtLen } from '../model/geometry';
  import type { Portal, PortalEnd } from '../model/types';

  interface Props {
    onError: (message: string) => void;
  }
  let { onError }: Props = $props();

  const W = 240, H = 130, PAD = 18;

  /** Rooms laid out where they are in the plan, scaled to fit the panel. */
  const layout = $derived.by(() => {
    const rooms = store.project.rooms.filter((r) => r.outline.length >= 3);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const r of rooms) for (const v of r.outline) {
      minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x);
      minZ = Math.min(minZ, v.z); maxZ = Math.max(maxZ, v.z);
    }
    const k = Math.min((W - 2 * PAD) / Math.max(1e-6, maxX - minX), (H - 2 * PAD) / Math.max(1e-6, maxZ - minZ));
    const ox = (W - (maxX - minX) * k) / 2, oz = (H - (maxZ - minZ) * k) / 2;
    const to = (v: { x: number; z: number }) => ({ x: ox + (v.x - minX) * k, y: oz + (v.z - minZ) * k });
    return {
      rooms: rooms.map((r) => ({ room: r, points: r.outline.map(to).map((p) => `${p.x},${p.y}`).join(' '), c: to(centroid(r.outline)) })),
      to,
    };
  });

  function label(end: PortalEnd) {
    const r = store.room(end.roomId);
    const doors = r?.openings.filter((o) => o.kind === 'door') ?? [];
    const n = doors.findIndex((o) => o.id === end.openingId) + 1;
    return `${r?.name ?? '?'} · door ${n}`;
  }

  function fix(portal: Portal) {
    const r = realign(store.project, portal);
    if ('error' in r) onError(r.error);
    else store.set(r);
  }
</script>

{#if store.project.rooms.length >= 2}
  <section>
    <h2>Room graph <small>({store.project.portals.length} connection{store.project.portals.length === 1 ? '' : 's'})</small></h2>
    <svg viewBox="0 0 {W} {H}" role="img" aria-label="Rooms and the doors connecting them">
      {#each layout.rooms as n (n.room.id)}
        <polygon
          points={n.points}
          class:sel={store.selection?.roomId === n.room.id}
          role="button"
          tabindex="-1"
          onclick={() => store.select({ roomId: n.room.id })}
          onkeydown={() => {}}
        />
      {/each}
      {#each store.project.portals as portal (portal.id)}
        {@const a = layout.rooms.find((n) => n.room.id === portal.a.roomId)}
        {@const b = layout.rooms.find((n) => n.room.id === portal.b.roomId)}
        {@const fa = doorFrame(store.project, portal.a)}
        {@const m = portalMisfit(store.project, portal)}
        {#if a && b && fa && m}
          {@const d = layout.to(fa.centre)}
          <polyline class="edge" class:off={!isAligned(m)} points="{a.c.x},{a.c.y} {d.x},{d.y} {b.c.x},{b.c.y}" />
          <circle class="door" class:off={!isAligned(m)} cx={d.x} cy={d.y} r="3.5" />
        {/if}
      {/each}
      {#each layout.rooms as n (n.room.id)}
        <circle class="node" cx={n.c.x} cy={n.c.y} r="4" />
        <text x={n.c.x} y={n.c.y - 7}>{n.room.name}</text>
      {/each}
    </svg>
    {#if store.project.portals.length === 0}
      <p class="empty">Select a door, then choose <em>Connect to</em> to join two rooms. The second room moves so the doors meet.</p>
    {:else}
      <ul class="links">
        {#each store.project.portals as portal (portal.id)}
          {@const m = portalMisfit(store.project, portal)}
          <li>
            <button class="link" onclick={() => store.select({ roomId: portal.a.roomId, openingId: portal.a.openingId })}>
              {label(portal.a)} ⇄ {label(portal.b)}
            </button>
            {#if m && !isAligned(m)}
              <span class="warn" title="The doors were edited after linking">{fmtLen(m.metres)}{m.degrees >= 0.5 ? `, ${m.degrees.toFixed(0)}°` : ''} off</span>
              <button onclick={() => fix(portal)} title="Move {store.room(portal.b.roomId)?.name} back so the doors meet">Re-align</button>
            {/if}
            <button class="x" onclick={() => store.removePortal(portal.id)} title="Unlink (the rooms stay where they are)">✕</button>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
{/if}

<style>
  svg {
    width: 100%;
    height: auto;
    background: var(--bg-inset);
    border: 1px solid var(--line);
    border-radius: 6px;
  }
  polygon {
    fill: var(--md-sys-color-surface-container-highest);
    stroke: var(--md-sys-color-outline);
    stroke-width: 1;
    cursor: pointer;
  }
  polygon.sel {
    fill: var(--selected-bg);
    stroke: var(--accent);
  }
  .edge {
    fill: none;
    stroke: var(--good);
    stroke-width: 1.5;
  }
  .door {
    fill: var(--good);
  }
  .edge.off {
    stroke: var(--warn);
    stroke-dasharray: 3 2;
  }
  .door.off {
    fill: var(--warn);
  }
  .node {
    fill: var(--selected-fg);
    pointer-events: none;
  }
  text {
    fill: var(--text);
    font-size: 9px;
    text-anchor: middle;
    pointer-events: none;
    paint-order: stroke;
    stroke: var(--bg);
    stroke-width: 3px;
  }
  .empty {
    margin: 0;
    color: var(--muted);
  }
  .links {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .links li {
    display: flex;
    gap: 4px;
    align-items: center;
  }
  .links .link {
    flex: 1;
    min-width: 0;
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .warn {
    color: var(--warn);
    font-size: 11px;
    white-space: nowrap;
  }
  .x {
    padding: 2px 8px;
  }
</style>
