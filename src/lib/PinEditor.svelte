<script lang="ts">
  // Four corner pins on an image (bottom-left, bottom-right, top-right,
  // top-left), dragged onto the corners of something in it: a wall for wall
  // photos, one tile for tiling materials. A loupe magnifies the pin in hand.
  import type { Snippet } from 'svelte';

  interface Props {
    bmp: ImageBitmap;
    pins: [number, number][];
    /** Live, while a pin is dragged or nudged. */
    onchange: (pins: [number, number][]) => void;
    /** Around a drag (one undo step). */
    onbegin?: () => void;
    onend?: () => void;
    /** What the pins mark, for the screen reader label. */
    label?: string;
    /** Beside the loupe. */
    children?: Snippet;
  }
  let { bmp, pins, onchange, onbegin = () => {}, onend = () => {}, label = 'Image with four corner pins', children }: Props = $props();

  const names = ['bottom-left', 'bottom-right', 'top-right', 'top-left'];
  const short = ['BL', 'BR', 'TR', 'TL'];
  const pinColors = ['#ffa94d', '#4dd0e1', '#8bdc00', '#ff5ca8'];

  let canvas = $state<HTMLCanvasElement | null>(null);
  let loupe = $state<HTMLCanvasElement | null>(null);
  let boxW = $state(320);
  /** Margin around the image (px) so pins can sit a little outside it. */
  const M = 22;
  let active = $state<number | null>(null);
  let hover = $state<number | null>(null);

  const geom = $derived.by(() => {
    const w = boxW - 2 * M;
    const h = Math.min(420, (w * bmp.height) / bmp.width);
    const iw = (h * bmp.width) / bmp.height;
    return { x: M + (w - iw) / 2, y: M, w: iw, h, cw: boxW, ch: h + 2 * M };
  });

  const toPx = (p: [number, number]) => [geom.x + p[0] * geom.w, geom.y + p[1] * geom.h];

  $effect(() => {
    // Redraw when the image, pins or layout change.
    const c = canvas, g = geom, b = bmp, ps = pins;
    void active;
    void hover;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(g.cw * dpr);
    c.height = Math.round(g.ch * dpr);
    c.style.height = `${g.ch}px`;
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, g.cw, g.ch);
    ctx.drawImage(b, g.x, g.y, g.w, g.h);
    // The pinned quad: the bottom edge (BL to BR) solid, the others dashed.
    const pts = ps.map(toPx);
    ctx.lineWidth = 1.5;
    for (let i = 0; i < 4; i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % 4];
      ctx.strokeStyle = '#ffffffd0';
      ctx.setLineDash(i === 0 ? [] : [5, 4]);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    pts.forEach(([x, y], i) => {
      ctx.beginPath();
      ctx.arc(x, y, i === active || i === hover ? 8 : 6.5, 0, Math.PI * 2);
      ctx.fillStyle = pinColors[i];
      ctx.fill();
      ctx.strokeStyle = '#15171c';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.font = '600 10px system-ui, sans-serif';
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = '#15171ccc';
      ctx.lineWidth = 3;
      const lx = x + (i === 0 || i === 3 ? -22 : 10), ly = y + (i < 2 ? 18 : -10);
      ctx.strokeText(short[i], lx, ly);
      ctx.fillText(short[i], lx, ly);
    });
    drawLoupe();
  });

  function drawLoupe() {
    const l = loupe, b = bmp;
    const i = active ?? hover;
    if (!l) return;
    const size = 120, zoom = 4;
    const dpr = window.devicePixelRatio || 1;
    l.width = l.height = size * dpr;
    const ctx = l.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#0d0f13';
    ctx.fillRect(0, 0, size, size);
    if (i === null) return;
    // Source pixels around the pin, at `zoom` × the canvas scale.
    const scale = geom.w / b.width;
    const px = pins[i][0] * b.width, py = pins[i][1] * b.height;
    const half = size / 2 / (scale * zoom);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(b, px - half, py - half, half * 2, half * 2, 0, 0, size, size);
    ctx.strokeStyle = pinColors[i];
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(size / 2, 0);
    ctx.lineTo(size / 2, size);
    ctx.moveTo(0, size / 2);
    ctx.lineTo(size, size / 2);
    ctx.stroke();
  }

  function pinAt(x: number, y: number): number | null {
    let best: number | null = null;
    let bd = 14;
    pins.forEach((p, i) => {
      const [px, py] = toPx(p);
      const d = Math.hypot(px - x, py - y);
      if (d < bd) (bd = d), (best = i);
    });
    return best;
  }

  function local(e: PointerEvent) {
    const r = canvas!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  let grab = { dx: 0, dy: 0 };
  function onDown(e: PointerEvent) {
    if (e.button !== 0) return;
    const p = local(e);
    const i = pinAt(p.x, p.y);
    if (i === null) return;
    const [px, py] = toPx(pins[i]);
    grab = { dx: px - p.x, dy: py - p.y };
    active = i;
    onbegin();
    canvas!.setPointerCapture(e.pointerId);
    e.preventDefault();
  }
  function onMove(e: PointerEvent) {
    const p = local(e);
    if (active === null) {
      hover = pinAt(p.x, p.y);
      canvas!.style.cursor = hover !== null ? 'grab' : '';
      return;
    }
    // Shift: fine (a quarter of the pointer's movement) for the last few pixels.
    const k = e.shiftKey ? 0.25 : 1;
    const i = active;
    const cur = toPx(pins[i]);
    const tx = p.x + grab.dx, ty = p.y + grab.dy;
    const nx = cur[0] + (tx - cur[0]) * k, ny = cur[1] + (ty - cur[1]) * k;
    if (e.shiftKey) grab = { dx: nx - p.x, dy: ny - p.y };
    const u = Math.max(-0.25, Math.min(1.25, (nx - geom.x) / geom.w));
    const v = Math.max(-0.25, Math.min(1.25, (ny - geom.y) / geom.h));
    onchange(pins.map((q, j) => (j === i ? [+u.toFixed(5), +v.toFixed(5)] : q)) as [number, number][]);
  }
  function onUp(e: PointerEvent) {
    if (active === null) return;
    active = null;
    if (canvas?.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    onend();
  }

  /** Nudge the hovered (or active) pin by one image pixel with the arrow keys (Shift: ten). */
  function onKey(e: KeyboardEvent) {
    const i = hover ?? active;
    if (i === null) return;
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!d) return;
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    onchange(pins.map((q, j) => (j === i ? [q[0] + (d[0] * step) / bmp.width, q[1] + (d[1] * step) / bmp.height] : q)) as [number, number][]);
  }
</script>

<div class="pins" bind:clientWidth={boxW}>
  <canvas
    bind:this={canvas}
    tabindex="0"
    aria-label="{label}: {names.join(', ')}"
    onpointerdown={onDown}
    onpointermove={onMove}
    onpointerup={onUp}
    onpointercancel={onUp}
    onpointerleave={() => active === null && (hover = null)}
    onkeydown={onKey}
  ></canvas>
</div>
<div class="row2">
  <canvas class="loupe" bind:this={loupe} style="width: 120px; height: 120px" aria-hidden="true"></canvas>
  <div class="controls">
    {@render children?.()}
  </div>
</div>

<style>
  .pins canvas {
    display: block;
    width: 100%;
    border-radius: 6px;
    background: var(--bg-inset);
    touch-action: none;
  }
  .row2 {
    display: flex;
    gap: 10px;
    align-items: flex-start;
  }
  .loupe {
    border-radius: 6px;
    border: 1px solid var(--line);
    flex: none;
  }
  .controls {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }
</style>
