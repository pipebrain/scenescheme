<script lang="ts">
  import type { PlayState } from '../play/session';
  import type { ScanLook } from '../engine/viewer';

  interface Props {
    state: PlayState | null;
    loading: boolean;
    onStop: (keep: boolean) => void;
    onCamera: () => void;
    onCapture: () => void;
    /** Null where the browser can't record video. */
    recording: boolean | null;
    onRecord: () => void;
    /** How the scan shows (shared with the 3D view). */
    scanLook: ScanLook;
    hasScan: boolean;
    /** A mesh scan is loaded (the textured mesh can show). */
    canMesh: boolean;
    onScanLook: (look: ScanLook) => void;
    /** Null where the page can't go full screen. */
    fullscreen: boolean | null;
    onFullscreen: () => void;
    /** An error to show (the status bar is hidden in play). */
    message: string;
  }
  let { state, loading, onStop, onCamera, onCapture, recording, onRecord, scanLook, hasScan, canMesh, onScanLook, fullscreen, onFullscreen, message }: Props =
    $props();

  /** The camera button says which camera comes next. */
  const NEXT = { first: '3rd person', third: 'Dollhouse', doll: '1st person' } as const;
  const doll = $derived(state?.camera === 'doll');
</script>

{#if !doll}
  <div class="crosshair" class:on={!!state?.aim} aria-hidden="true"></div>
{/if}

{#if state?.aim}
  <div class="aim">
    <strong>{state.aim.name}</strong>
    <span>{state.aim.mass < 10 ? state.aim.mass.toFixed(1) : Math.round(state.aim.mass)} kg</span>
    <small>{state.aim.fixed ? 'fixed in place' : 'click to push'}</small>
  </div>
{/if}

<div class="playbar">
  {#if loading}
    <span>Building the physics world…</span>
  {:else}
    <div class="buttons">
      {#if state && !state.locked && state.canLock}
        <button onclick={onCapture} title="Lock the mouse to the view (Esc releases it and stops)">Capture mouse</button>
      {/if}
      {#if recording !== null}
        <button class:rec={recording} onclick={onRecord} title="Record a video of the view (V)">{recording ? '■ Stop recording' : '● Record'} <kbd>V</kbd></button>
      {/if}
      {#if hasScan}
        <select
          value={scanLook}
          title="How the scan shows (the same setting as the 3D view)"
          onchange={(e) => {
            onScanLook(e.currentTarget.value as ScanLook);
            e.currentTarget.blur(); // so the movement keys don't change it
          }}
        >
          <option value="points">Scan: points</option>
          <option value="mesh" disabled={!canMesh}>Scan: textured mesh</option>
          <option value="hidden">Scan: hidden</option>
        </select>
      {/if}
      <button onclick={onCamera} title="Switch camera: 1st person, 3rd person, dollhouse (C)">{NEXT[state?.camera ?? 'first']} <kbd>C</kbd></button>
      {#if fullscreen !== null}
        <button onclick={onFullscreen} title={fullscreen ? 'Leave full screen (F or Esc)' : 'Fill the whole screen (F)'}>{fullscreen ? 'Exit full screen' : 'Full screen'} <kbd>F</kbd></button>
      {/if}
      <button onclick={() => onStop(false)} title="Stop and put every model back (Esc)">Stop <kbd>Esc</kbd></button>
      <button class="primary" onclick={() => onStop(true)} title="Stop and keep where the models ended up; undoable (Enter)">Keep <kbd>Enter</kbd></button>
    </div>
    <div class="keys">
      <kbd>W A S D</kbd> move · <kbd>Shift</kbd> run · <kbd>Space</kbd> jump · {state?.locked ? 'move the mouse' : 'drag'} to {doll ? 'turn' : 'look'} ·
      {doll ? 'scroll to zoom · click to push what’s in front' : 'click to push'} · <kbd>R</kbd> respawn
    </div>
    {#if message}
      <div class="message" role="alert">{message}</div>
    {/if}
  {/if}
</div>

<style>
  .crosshair {
    position: absolute;
    left: 50%;
    top: 50%;
    width: 6px;
    height: 6px;
    margin: -3px 0 0 -3px;
    border-radius: 50%;
    background: #fffc;
    box-shadow: 0 0 0 1px #0008;
    pointer-events: none;
  }
  .crosshair.on {
    width: 14px;
    height: 14px;
    margin: -7px 0 0 -7px;
    background: transparent;
    border: 2px solid var(--good);
  }
  .aim {
    position: absolute;
    left: 50%;
    top: calc(50% + 18px);
    transform: translateX(-50%);
    display: flex;
    gap: 8px;
    align-items: baseline;
    background: var(--scrim);
    padding: 4px 10px;
    border-radius: 6px;
    pointer-events: none;
    white-space: nowrap;
  }
  .aim small {
    color: var(--muted);
  }
  .playbar {
    position: absolute;
    top: 12px;
    /* Centred without left: 50%, which would cap its width at half the view. */
    left: 12px;
    right: 12px;
    margin: 0 auto;
    width: fit-content;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    background: var(--scrim);
    padding: 8px 10px;
    border-radius: 8px;
    box-sizing: border-box;
  }
  .buttons {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    justify-content: center;
  }
  .rec {
    color: var(--danger);
  }
  .message {
    color: var(--danger);
    font-size: 12px;
    max-width: 60ch;
    text-align: center;
  }
  .keys {
    color: var(--text);
    font-size: 11.5px;
    text-align: center;
    line-height: 1.7;
  }
</style>
