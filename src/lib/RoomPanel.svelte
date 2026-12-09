<script lang="ts">
  import { store } from '../model/store.svelte';
  import { clampOpening, edge, fmtLen, signedArea } from '../model/geometry';
  import { SKY_MATERIAL, type Opening, type OpeningKind, type Room, type RoomColors } from '../model/types';
  import { roomColors, wallColor } from '../engine/roomMesh';
  import { wallFacing, wallName } from '../model/walls';
  import SurfaceMaterialRow from './SurfaceMaterialRow.svelte';
  import { connectDoors, doorInPortal, groupOf, isAligned, moveGroup, portalMisfit, realign, turnAbout } from '../model/cluster';

  interface Props {
    canDetect: boolean;
    /** A mesh scan is loaded (its colours can go onto the room's surfaces). */
    canTexture: boolean;
    onDetect: (room: Room) => void;
    /** Colours of a room's surfaces from its scan, or null if there are none. */
    sampleColors: (room: Room) => RoomColors | null;
    onError: (message: string) => void;
    /** After two rooms were joined (the view may want to re-frame). */
    onConnected: (message: string) => void;
    /** Show the list of rooms (the outliner has it in the new layout). */
    showList?: boolean;
    /** Look straight at a wall (the wall view). */
    onFaceWall?: (roomId: string, wall: number) => void;
  }
  let { canDetect, canTexture, onDetect, sampleColors, onError, onConnected, showList = true, onFaceWall }: Props = $props();

  const surfaces: { key: keyof RoomColors; label: string }[] = [
    { key: 'walls', label: 'Walls' },
    { key: 'floor', label: 'Floor' },
    { key: 'ceiling', label: 'Ceiling' },
  ];

  function setColor(key: keyof RoomColors, hex: string) {
    if (!room) return;
    setRoom({ colors: { ...room.colors, [key]: hex } });
  }

  function colorsFromScan() {
    if (!room) return;
    const c = sampleColors(room);
    if (!c) return onError('No scan colours here: the scan has no colours, or none of its points lie on this room\'s surfaces.');
    setRoom({ colors: { ...room.colors, ...c } });
  }

  function resetColors() {
    if (!room) return;
    store.updateRoom(room.id, (r) => {
      const { colors: _, ...rest } = r;
      return rest;
    });
  }

  const doorName = (r: Room, id: string) => `door ${r.openings.filter((o) => o.kind === 'door').findIndex((o) => o.id === id) + 1}`;

  /** Doors in other rooms that are free to connect to. */
  const freeDoors = $derived.by(() => {
    const p = store.project;
    return p.rooms.flatMap((r) =>
      r.id === store.selection?.roomId
        ? []
        : r.openings
            .filter((o) => o.kind === 'door' && !doorInPortal(p, { roomId: r.id, openingId: o.id }))
            .map((o) => ({ value: `${r.id}/${o.id}`, label: `${r.name} · ${doorName(r, o.id)}` })),
    );
  });

  function connect(e: Event) {
    const sel = e.currentTarget as HTMLSelectElement;
    const value = sel.value;
    sel.value = '';
    if (!value || !room || !opening) return;
    const [roomId, openingId] = value.split('/');
    // The other door stays put; this door's room (and everything moving with it) comes to it.
    const res = connectDoors(store.project, { roomId, openingId }, { roomId: room.id, openingId: opening.id });
    if ('error' in res) return onError(res.error);
    store.set(res.project);
    onConnected(`Connected ${room.name} to ${store.room(roomId)?.name}.`);
  }

  function turnRoom(deg: number) {
    if (!room) return;
    const p = store.project;
    store.set(moveGroup(p, groupOf(p, { roomId: room.id }), turnAbout(room, deg)));
  }

  const room = $derived(store.selectedRoom);
  const opening = $derived(store.selectedOpening);
  /** The selected wall of the room, if one is. */
  const wall = $derived(room && store.selection?.wall !== undefined && store.selection.wall < room.outline.length ? store.selection.wall : undefined);
  /** What a wall gets from the room's walls' material ("Oak", "Sky", or ""). */
  const roomWalls = $derived(room?.materials?.walls?.materialId === SKY_MATERIAL ? 'Sky' : (store.material(room?.materials?.walls?.materialId)?.name ?? ''));

  function stepWall(d: number) {
    if (!room || wall === undefined) return;
    const n = room.outline.length;
    store.select({ roomId: room.id, wall: (((wall + d) % n) + n) % n });
  }

  const perimeter = (r: Room) => r.outline.reduce((s, _, i) => s + edge(r.outline, i).length, 0);

  /** Parse a number field and apply it as one undo step. */
  function num(e: Event, fn: (v: number) => void, min = -Infinity, max = Infinity) {
    const v = parseFloat((e.currentTarget as HTMLInputElement).value);
    if (Number.isFinite(v)) fn(Math.max(min, Math.min(max, v)));
  }

  function setRoom(patch: Partial<Room>) {
    if (!room) return;
    store.updateRoom(room.id, (r) => {
      const next = { ...r, ...patch };
      return { ...next, openings: next.openings.map((o) => clampOpening(next, o)) };
    });
  }

  function setOpening(patch: Partial<Opening>) {
    if (!room || !opening) return;
    const r = room;
    store.updateOpening(r.id, opening.id, (o) => clampOpening(r, { ...o, ...patch }));
  }

  function setKind(kind: OpeningKind) {
    // Switching kind adopts sensible sill/height for the new kind.
    setOpening(kind === 'door' ? { kind, sill: 0, height: 2.05 } : { kind, sill: 0.9, height: 1.1 });
  }
</script>

{#if showList}
<section>
  <h2>Rooms</h2>
  {#if store.project.rooms.length === 0}
    <p class="empty">No rooms yet. Use <kbd>R</kbd> to trace one over the scan, or <em>Auto room</em>.</p>
  {:else}
    <ul class="list">
      {#each store.project.rooms as r (r.id)}
        <li>
          <button class:active={r.id === store.selection?.roomId} onclick={() => store.select({ roomId: r.id })}>
            <span>{r.name}</span>
            <small>{Math.abs(signedArea(r.outline)).toFixed(1)} m²</small>
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</section>
{/if}

{#if room && !opening && wall !== undefined}
  {@const e = edge(room.outline, wall)}
  {@const own = room.wallInfo?.[wall]}
  {@const doors = room.openings.filter((o) => o.wall === wall && o.kind === 'door').length}
  {@const windows = room.openings.filter((o) => o.wall === wall && o.kind === 'window').length}
  <section>
    <h2>{wallName(room, wall)} <small>in {room.name}</small></h2>
    <label class="row">
      <span>Name</span>
      <input
        class="wide"
        value={own?.name ?? ''}
        placeholder="Wall {wall + 1}"
        onchange={(ev) => store.setWallInfo(room.id, wall, { name: ev.currentTarget.value.trim() || undefined })}
        title="A name to know this wall by, e.g. Fireplace wall (empty: Wall {wall + 1})"
      />
    </label>
    <dl>
      <dt>Wall</dt><dd>{wall + 1} of {room.outline.length}</dd>
      <dt>Faces</dt><dd>{wallFacing(room, wall)} side of the room</dd>
      <dt>Length</dt><dd>{fmtLen(e.length)} × {fmtLen(room.height)}</dd>
      <dt>Openings</dt><dd>{doors} door{doors === 1 ? '' : 's'}, {windows} window{windows === 1 ? '' : 's'}</dd>
    </dl>
    <div class="wallcolor">
      <span>Colour</span>
      <input type="color" value={wallColor(room, wall)} onchange={(ev) => store.setWallInfo(room.id, wall, { color: ev.currentTarget.value })} aria-label="Wall colour" title="This wall's colour" />
      {#if own?.color}
        <button class="text" onclick={() => store.setWallInfo(room.id, wall, { color: undefined })} title="Back to the room's wall colour">Use the room's</button>
      {:else}
        <small>the room's</small>
      {/if}
    </div>
    {#if store.project.materials.length || store.project.sky || room.materials}
      <div class="mats">
        <SurfaceMaterialRow label="Material" value={room.materials?.wall?.[wall]} inherit={roomWalls} onchange={(v) => store.setSurfaceMaterial(room!.id, wall!, v)} />
      </div>
    {/if}
    <p class="note">Tip: the paint tool (<kbd>B</kbd>) paints walls with a click, and shows the paint before you click.</p>
    <div class="buttons two">
      <button onclick={() => stepWall(-1)} title="The previous wall of this room">‹ Previous wall</button>
      <button onclick={() => stepWall(1)} title="The next wall of this room">Next wall ›</button>
    </div>
    {#if onFaceWall}
      <button onclick={() => onFaceWall(room.id, wall)} title="Look straight at this wall (the wall view: photos, doors and windows)">Face this wall</button>
    {/if}
    <button onclick={() => store.select({ roomId: room.id })} title="Select the whole room (Esc)">Back to {room.name}</button>
  </section>
{/if}

{#if room && !opening && wall === undefined}
  <section>
    <h2>Room</h2>
    <label class="row">
      <span>Name</span>
      <input class="wide" value={room.name} onchange={(e) => setRoom({ name: e.currentTarget.value || room.name })} />
    </label>
    <label class="row">
      <span>Height</span>
      <input type="number" step="0.01" min="1.5" max="6" value={room.height.toFixed(2)} onchange={(e) => num(e, (v) => setRoom({ height: v }), 1.5, 6)} />
      <output>m</output>
    </label>
    <label class="row">
      <span>Walls</span>
      <input type="number" step="0.01" min="0.02" max="0.6" value={room.thickness.toFixed(2)} onchange={(e) => num(e, (v) => setRoom({ thickness: v }), 0.02, 0.6)} />
      <output>m</output>
    </label>
    <dl>
      <dt>Floor area</dt><dd>{Math.abs(signedArea(room.outline)).toFixed(2)} m²</dd>
      <dt>Perimeter</dt><dd>{fmtLen(perimeter(room))}</dd>
      <dt>Corners</dt><dd>{room.outline.length}</dd>
      <dt>Openings</dt><dd>{room.openings.filter((o) => o.kind === 'door').length} doors, {room.openings.filter((o) => o.kind === 'window').length} windows</dd>
    </dl>
    <div class="colors">
      <span>Colours</span>
      {#each surfaces as s (s.key)}
        <label title="{s.label} colour">
          <input type="color" value={roomColors(room)[s.key]} onchange={(e) => setColor(s.key, e.currentTarget.value)} aria-label="{s.label} colour" />
          <small>{s.label}</small>
        </label>
      {/each}
    </div>
    <div class="buttons two">
      <button onclick={colorsFromScan} disabled={!canDetect} title={canDetect ? 'Take the colours of the walls, floor and ceiling from the scan' : 'Needs a scan'}>From scan</button>
      <button onclick={resetColors} disabled={!room.colors} title="Back to the default colours">Default colours</button>
    </div>
    <div class="mats">
      <span>Materials</span>
      {#if store.project.materials.length || store.project.sky || room.materials}
        <SurfaceMaterialRow label="Floor" value={room.materials?.floor} onchange={(v) => store.setSurfaceMaterial(room!.id, 'floor', v)} />
        <SurfaceMaterialRow label="Walls" value={room.materials?.walls} onchange={(v) => store.setSurfaceMaterial(room!.id, 'walls', v)} />
        <SurfaceMaterialRow label="Ceiling" value={room.materials?.ceiling} onchange={(v) => store.setSurfaceMaterial(room!.id, 'ceiling', v)} />
      {:else}
        <small>Make one in Materials below (from a photo or the scan) to lay it on this room.</small>
      {/if}
    </div>
    <label class="check" title={canTexture || room.scanTexture ? "The scan's own colours on the walls, floor and ceiling (photos go over them). Only what is within a few cm of each surface is used, so most furniture stays off." : 'Needs a mesh scan (.glb) loaded'}>
      <input type="checkbox" checked={!!room.scanTexture} disabled={!canTexture && !room.scanTexture} onchange={(e) => setRoom({ scanTexture: e.currentTarget.checked || undefined })} />
      Scan texture on surfaces
    </label>
    <div class="buttons two">
      <button onclick={() => turnRoom(90)} title="Turn this room with its scan, connected rooms and models 90° anticlockwise">Turn ⟲ 90°</button>
      <button onclick={() => turnRoom(-90)} title="Turn this room with its scan, connected rooms and models 90° clockwise">Turn ⟳ 90°</button>
    </div>
    <button onclick={() => onDetect(room)} disabled={!canDetect} title={canDetect ? '' : 'Needs a scan'}>Detect doors &amp; windows</button>
    <button class="danger" onclick={() => store.deleteSelection()}>Delete room</button>
  </section>
{/if}

{#if room && opening}
  <section>
    <h2>{opening.kind === 'door' ? 'Door' : 'Window'} <small>in {room.name}, {wallName(room, opening.wall)}</small></h2>
    <label class="row">
      <span>Type</span>
      <select value={opening.kind} onchange={(e) => setKind(e.currentTarget.value as OpeningKind)}>
        <option value="door">Door</option>
        <option value="window">Window</option>
      </select>
    </label>
    <label class="row">
      <span>Width</span>
      <input type="number" step="0.01" value={opening.width.toFixed(2)} onchange={(e) => num(e, (v) => setOpening({ width: v }), 0.2)} />
      <output>m</output>
    </label>
    <label class="row">
      <span>Height</span>
      <input type="number" step="0.01" value={opening.height.toFixed(2)} onchange={(e) => num(e, (v) => setOpening({ height: v }), 0.2)} />
      <output>m</output>
    </label>
    <label class="row">
      <span>Sill</span>
      <input type="number" step="0.01" value={opening.sill.toFixed(2)} onchange={(e) => num(e, (v) => setOpening({ sill: v }), 0)} />
      <output>m</output>
    </label>
    <label class="row">
      <span>From corner</span>
      <input
        type="number"
        step="0.01"
        value={(opening.offset - opening.width / 2).toFixed(2)}
        onchange={(e) => num(e, (v) => setOpening({ offset: v + opening.width / 2 }), 0)}
      />
      <output>m</output>
    </label>
    {#if opening.wall < room.outline.length}
      {@const wallLen = edge(room.outline, opening.wall).length}
      <label class="row">
        <span>From other corner</span>
        <input
          type="number"
          step="0.01"
          value={(wallLen - opening.offset - opening.width / 2).toFixed(2)}
          onchange={(e) => num(e, (v) => setOpening({ offset: wallLen - v - opening.width / 2 }), 0)}
        />
        <output>m</output>
      </label>
    {/if}
    {#if opening.kind === 'door'}
      {@const portal = doorInPortal(store.project, { roomId: room.id, openingId: opening.id })}
      {#if portal}
        {@const other = portal.a.roomId === room.id ? portal.b : portal.a}
        {@const otherRoom = store.room(other.roomId)}
        {@const m = portalMisfit(store.project, portal)}
        <p class="link" class:off={m && !isAligned(m)}>
          ⇄ Connected to {otherRoom?.name} · {otherRoom ? doorName(otherRoom, other.openingId) : ''}{#if m && !isAligned(m)}, {fmtLen(m.metres)} out of line{/if}
        </p>
        <div class="buttons two">
          <button
            disabled={!m || isAligned(m)}
            onclick={() => {
              const r = realign(store.project, portal);
              if ('error' in r) onError(r.error);
              else store.set(r);
            }}>Re-align</button>
          <button onclick={() => store.removePortal(portal.id)} title="The rooms stay where they are">Unlink</button>
        </div>
      {:else}
        <label class="row">
          <span>Connect to</span>
          <select onchange={connect} disabled={freeDoors.length === 0} title="Join this room to another through this door: this room moves so the doors meet">
            <option value="">{freeDoors.length ? 'Choose a door…' : 'No free doors in other rooms'}</option>
            {#each freeDoors as d (d.value)}
              <option value={d.value}>{d.label}</option>
            {/each}
          </select>
        </label>
      {/if}
    {/if}
    <div class="buttons two">
      <button onclick={() => store.select({ roomId: room.id })}>Back to room</button>
      <button class="danger" onclick={() => store.deleteSelection()}>Delete</button>
    </div>
  </section>
{/if}

<style>
  .mats {
    display: flex;
    flex-direction: column;
    gap: 5px;
    font-size: 12px;
    color: var(--muted);
  }
  .mats small {
    font-size: 11px;
    line-height: 1.4;
  }
  .colors {
    display: grid;
    grid-template-columns: 74px repeat(3, 1fr);
    gap: 6px;
    align-items: center;
    color: var(--muted);
  }
  .colors label {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
  }
  .colors input[type='color'] {
    width: 100%;
    height: 24px;
    padding: 0;
    border: 1px solid var(--line);
    border-radius: 4px;
    background: none;
    cursor: pointer;
  }
  .colors small {
    font-size: 10px;
  }
  .wallcolor {
    display: grid;
    grid-template-columns: 74px 1fr auto;
    gap: 6px;
    align-items: center;
    color: var(--muted);
  }
  .wallcolor input[type='color'] {
    width: 100%;
    height: 26px;
    padding: 0;
    border: 1px solid var(--line);
    border-radius: 4px;
    background: none;
    cursor: pointer;
  }
  .wallcolor small {
    white-space: nowrap;
  }
  .link {
    margin: 0;
    color: var(--good);
  }
  .link.off {
    color: var(--warn);
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .list button {
    width: 100%;
    display: flex;
    justify-content: space-between;
    align-items: baseline;
  }
  .list small {
    color: var(--muted);
  }
  .empty {
    margin: 0;
    color: var(--muted);
  }
</style>
