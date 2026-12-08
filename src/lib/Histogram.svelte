<script lang="ts">
  // Height histogram of the scan (Y), drawn bottom-to-top like a section view,
  // with the detected floor and ceiling marked.
  interface Props {
    histogram: Uint32Array;
    histMin: number;
    histBin: number;
    floor: number;
    ceiling: number;
  }
  let { histogram, histMin, histBin, floor, ceiling }: Props = $props();

  const W = 220;
  const H = 120;

  const bars = $derived.by(() => {
    const n = histogram.length;
    if (n === 0) return '';
    let max = 1;
    for (const v of histogram) max = Math.max(max, Math.sqrt(v));
    // sqrt scale so walls stay visible next to the floor/ceiling spikes
    let d = '';
    for (let i = 0; i < n; i++) {
      const y = H - ((i + 1) / n) * H;
      const w = (Math.sqrt(histogram[i]) / max) * W;
      d += `M0 ${y.toFixed(1)}h${w.toFixed(1)}v${(H / n).toFixed(2)}h${(-w).toFixed(1)}z`;
    }
    return d;
  });

  const yOf = (h: number) => H - ((h - histMin) / (histogram.length * histBin)) * H;
</script>

<svg viewBox="0 0 {W} {H}" width="100%" role="img" aria-label="Height histogram with floor and ceiling marked">
  <path d={bars} fill="var(--muted)" />
  <line x1="0" x2={W} y1={yOf(floor)} y2={yOf(floor)} stroke="var(--floor)" stroke-width="1.5" />
  <line x1="0" x2={W} y1={yOf(ceiling)} y2={yOf(ceiling)} stroke="var(--ceiling)" stroke-width="1.5" />
  <text x={W - 2} y={yOf(floor) - 3} text-anchor="end" fill="var(--floor)">floor</text>
  <text x={W - 2} y={yOf(ceiling) + 10} text-anchor="end" fill="var(--ceiling)">ceiling</text>
</svg>

<style>
  svg {
    display: block;
    background: var(--bg-inset);
    border-radius: 4px;
  }
  text {
    font-size: 9px;
  }
</style>
