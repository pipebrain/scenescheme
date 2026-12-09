<script lang="ts">
  // The paint tool's swatches: the colours already in the project, a few
  // more, any colour, the tiling materials, the sky, and "the room's" (which
  // takes a surface back to its room's paint). Alt-click in the view, or the
  // picker here, picks up a surface's paint instead.
  import { store } from '../model/store.svelte';
  import { SKY_MATERIAL } from '../model/types';
  import { DEFAULT_ROOM_COLORS } from '../engine/roomMesh';
  import { samePaint, type Paint } from '../model/walls';
  import Icon from './Icon.svelte';

  interface Props {
    paint: Paint;
    /** The next click in the view picks up a surface's paint. */
    picking: boolean;
    onPaint: (p: Paint) => void;
    onPicking: (on: boolean) => void;
  }
  let { paint, picking, onPaint, onPicking }: Props = $props();

  const PRESETS = ['#ffffff', DEFAULT_ROOM_COLORS.walls, '#d8cfc0', '#b9c3ae', '#9db4c6', '#c99f86', '#e3c76f', '#7b7f88', '#34404f'];

  /** Colours in the project first (so walls can match), then the presets. */
  const colours = $derived.by(() => {
    const used: string[] = [];
    for (const r of store.project.rooms) {
      for (const c of [r.colors?.walls, r.colors?.floor, r.colors?.ceiling, ...Object.values(r.wallInfo ?? {}).map((w) => w.color)]) if (c) used.push(c.toLowerCase());
    }
    const all = [...new Set([...used, ...PRESETS])];
    if (paint.kind === 'color' && !all.includes(paint.color.toLowerCase())) all.unshift(paint.color.toLowerCase());
    return all.slice(0, 14);
  });
  const mat = (materialId: string): Paint => ({ kind: 'material', materialId });
  const isColor = (c: string) => paint.kind === 'color' && paint.color.toLowerCase() === c;
</script>

<div class="paintbar" role="toolbar" aria-label="Paint">
  <span class="lbl">Paint</span>
  <button class="sw clear" class:on={paint.kind === 'clear'} aria-pressed={paint.kind === 'clear'} onclick={() => onPaint({ kind: 'clear' })} title="The room's paint: takes a wall back to the room's colour and material" aria-label="The room's paint"></button>
  {#each colours as c (c)}
    <button class="sw" class:on={isColor(c)} aria-pressed={isColor(c)} style:background={c} onclick={() => onPaint({ kind: 'color', color: c })} title={c} aria-label="Colour {c}"></button>
  {/each}
  <label class="sw any" title="Any colour" style:background={paint.kind === 'color' ? paint.color : undefined}>
    <input type="color" value={paint.kind === 'color' ? paint.color : DEFAULT_ROOM_COLORS.walls} oninput={(e) => onPaint({ kind: 'color', color: e.currentTarget.value })} aria-label="Any colour" />
    <span aria-hidden="true">+</span>
  </label>
  {#if store.project.sky || store.project.materials.length}<span class="rule" aria-hidden="true"></span>{/if}
  {#if store.project.sky}
    {@const p = mat(SKY_MATERIAL)}
    <button class="chipbtn sky" class:on={samePaint(paint, p)} aria-pressed={samePaint(paint, p)} onclick={() => onPaint(p)} title="The sky: the surface shows the project's sky, like a window onto far away">Sky</button>
  {/if}
  {#each store.project.materials as m (m.id)}
    {@const p = mat(m.id)}
    <button class="chipbtn" class:on={samePaint(paint, p)} aria-pressed={samePaint(paint, p)} onclick={() => onPaint(p)} title="The tiling material {m.name}"><Icon name="material" size={14} />{m.name}</button>
  {/each}
  <span class="rule" aria-hidden="true"></span>
  <button class="pick" class:on={picking} aria-pressed={picking} onclick={() => onPicking(!picking)} title="Pick up a surface's paint: click it in the view (or Alt-click any time)" aria-label="Pick up paint"><Icon name="picker" size={16} /></button>
</div>

<style>
  .paintbar {
    position: absolute;
    left: 64px;
    top: 50px;
    max-width: calc(100% - 140px);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    padding: 6px 8px;
    background: var(--float-bg);
    border-radius: var(--md-sys-shape-corner-large);
    box-shadow: var(--md-sys-elevation-level2);
    backdrop-filter: blur(8px);
    z-index: 3;
  }
  .lbl {
    font: var(--md-sys-typescale-label-medium);
    color: var(--muted);
    margin-right: 4px;
  }
  .sw {
    position: relative;
    width: 24px;
    height: 24px;
    min-height: 0;
    padding: 0;
    border: 0;
    border-radius: 50%;
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--text) 25%, transparent);
    cursor: pointer;
    display: grid;
    place-items: center;
  }
  .sw.on,
  .chipbtn.on,
  .pick.on {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .clear {
    background: linear-gradient(135deg, transparent 45%, var(--warn) 45%, var(--warn) 55%, transparent 55%), var(--surface, transparent);
  }
  .any {
    background: conic-gradient(#f66, #fd6, #6d8, #6cf, #a7f, #f6c, #f66);
    color: #fff;
    font-weight: 700;
    text-shadow: 0 1px 2px #0008;
  }
  .any input {
    position: absolute;
    inset: 0;
    opacity: 0;
    cursor: pointer;
    width: 100%;
    height: 100%;
  }
  .rule {
    width: 1px;
    height: 20px;
    margin: 0 4px;
    background: var(--line);
  }
  .chipbtn {
    min-height: 26px;
    padding: 0 10px;
    border-radius: 13px;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font: var(--md-sys-typescale-body-small);
    max-width: 140px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .chipbtn.sky {
    background: linear-gradient(#6fa8dc, #cfe3f3);
    color: #10243a;
    border-color: transparent;
  }
  .pick {
    width: 30px;
    height: 30px;
    min-height: 0;
    padding: 0;
    border: 0;
    display: grid;
    place-items: center;
    color: var(--text);
  }
</style>
