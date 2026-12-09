<script lang="ts" module>
  /** Stroke icons on a 24 px grid (drawn in currentColor). */
  const PATHS = {
    select: 'M6 3l13 7-6 2-2 7z',
    move: 'M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3',
    rotate: 'M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5',
    scale: 'M5 19L19 5M13 5h6v6M5 13v6h6',
    transform: 'M12 3v6M12 15v6M3 12h6M15 12h6M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3',
    room: 'M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8',
    door: 'M6 21V4h12v17M3 21h18M14 12h1',
    window: 'M4 5h16v14H4zM12 5v14M4 12h16',
    model: 'M4 11V8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v3M3 11h18v6H3zM5 17v2M19 17v2',
    cube: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5',
    cubeFlat: 'M5 5h14v14H5zM5 5l3-2h14l-3 2M19 19l3-2V3',
    frameAll: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
    frameSel: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5M12 9.5a2.5 2.5 0 1 1 0 5a2.5 2.5 0 1 1 0-5',
    focus: 'M12 9a3 3 0 1 1 0 6a3 3 0 1 1 0-6M12 3.5v2M12 18.5v2M3.5 12h2M18.5 12h2M6 6l1.4 1.4M16.6 16.6L18 18M6 18l1.4-1.4M16.6 7.4L18 6',
    eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 1 0 6a3 3 0 1 1 0-6',
    eyeOff: 'M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6 0 10 7 10 7a17 17 0 0 1-3.2 3.9M6.6 6.6C3.7 8.4 2 12 2 12s4 7 10 7a9.7 9.7 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2',
    undo: 'M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3',
    redo: 'M15 14l5-5-5-5M20 9H9a5 5 0 0 0 0 10h3',
    play: 'M7 4l13 8-13 8z',
    plus: 'M12 5v14M5 12h14',
    chevronDown: 'M6 9l6 6 6-6',
    chevronRight: 'M9 6l6 6-6 6',
    close: 'M6 6l12 12M18 6L6 18',
    scan: 'M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M8 12h.01M12 9h.01M15 13h.01M11 15h.01M13 11.5h.01',
    material: 'M4 4h7v7H4zM13 13h7v7h-7zM13 4h7v7h-7M4 13h7v7H4',
    feature: 'M4 6h16v12H4zM8 18v2M16 18v2M8 10h8M8 14h5',
    stats: 'M5 20V10M12 20V4M19 20v-7',
    check: 'M5 12l5 5 9-11',
    wall: 'M4 5h16v14H4zM4 9.7h16M4 14.3h16M10 5v4.7M15 9.7v4.6M9 14.3V19',
    paint: 'M5 11l6-6 7 7-6 6zM5 11l3 3M18 12c0 0 2 2.6 2 4a2 2 0 0 1-4 0c0-1.4 2-4 2-4M11 5L8.5 2.5',
    picker: 'M14.5 4.5l5 5M17 2.5l4.5 4.5-3 3-4.5-4.5zM15.5 8.5L6 18l-2.5.5.5-2.5 9.5-9.5',
    wallsUp: 'M3 20h18M6 20V6M12 20V6M18 20V6',
    wallsCutaway: 'M3 20h18M6 20v-4M12 20v-9M18 20V6',
    wallsDown: 'M3 20h18M6 20v-4M12 20v-4M18 20v-4',
  } as const;
  export type IconName = keyof typeof PATHS;
</script>

<script lang="ts">
  interface Props {
    name: IconName;
    size?: number;
  }
  let { name, size = 18 }: Props = $props();
</script>

<svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
  <path d={PATHS[name]} />
</svg>

<style>
  svg {
    display: block;
    flex: none;
  }
</style>
