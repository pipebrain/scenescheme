const LOOK_SENSITIVITY = 0.0025; // radians per pixel

/**
 * Keyboard and mouse for play mode.
 *
 * Uses pointer lock when the browser grants it (the mouse turns the view
 * freely, a click is an action), and falls back to click-and-drag to look
 * where it doesn't (embedded frames, some webviews); there a click without
 * dragging is the action.
 */
export class PlayInput {
  yaw = 0;
  pitch = 0;
  minPitch = -1.45;
  maxPitch = 1.45;
  /** A primary click (push what you're looking at). */
  onAction: () => void = () => {};
  /** Esc (or the browser releasing pointer lock): stop, resetting the scene. */
  onExit: () => void = () => {};
  /** Enter: stop and keep where things ended up. */
  onKeep: () => void = () => {};
  /** Other keys pressed once (C camera, R respawn). */
  onKey: (code: string) => void = () => {};
  /** The mouse wheel turned (positive: towards you, i.e. zoom out). */
  onWheel: (dy: number) => void = () => {};

  /** The page can't have pointer lock at all (some embedded browsers): only drag-to-look. */
  lockUnavailable = false;
  /** Pointer lock was granted or refused for good (update the UI). */
  onLockState: () => void = () => {};

  private keys = new Set<string>();
  private dragging = false;
  private dragMoved = 0;
  private hadLock = false;
  private active = false;
  /** When the page last went in or out of full screen (ms). */
  private fullscreenAt = -1e9;

  constructor(private dom: HTMLElement) {}

  get locked(): boolean {
    return document.pointerLockElement === this.dom;
  }

  pressed(...codes: string[]) {
    return codes.some((c) => this.keys.has(c));
  }

  start(yaw: number) {
    this.active = true;
    this.yaw = yaw;
    this.pitch = 0;
    this.hadLock = false;
    this.keys.clear();
    this.dom.addEventListener('pointerdown', this.onDown);
    this.dom.addEventListener('pointermove', this.onMove);
    this.dom.addEventListener('pointerup', this.onUp);
    this.dom.addEventListener('pointercancel', this.onUp);
    this.dom.addEventListener('wheel', this.onWheelEvent, { passive: false });
    document.addEventListener('pointerlockchange', this.onLockChange);
    document.addEventListener('fullscreenchange', this.onFullscreen);
    window.addEventListener('keydown', this.onKeyDown, true);
    window.addEventListener('keyup', this.onKeyUp, true);
    window.addEventListener('blur', this.onBlur);
    this.tryLock();
  }

  stop() {
    this.active = false;
    this.dragging = false;
    this.keys.clear();
    this.dom.removeEventListener('pointerdown', this.onDown);
    this.dom.removeEventListener('pointermove', this.onMove);
    this.dom.removeEventListener('pointerup', this.onUp);
    this.dom.removeEventListener('pointercancel', this.onUp);
    this.dom.removeEventListener('wheel', this.onWheelEvent);
    document.removeEventListener('pointerlockchange', this.onLockChange);
    document.removeEventListener('fullscreenchange', this.onFullscreen);
    window.removeEventListener('keydown', this.onKeyDown, true);
    window.removeEventListener('keyup', this.onKeyUp, true);
    window.removeEventListener('blur', this.onBlur);
    if (this.locked) document.exitPointerLock();
  }

  tryLock() {
    if (this.lockUnavailable || !('requestPointerLock' in this.dom)) {
      this.refused();
      return;
    }
    try {
      const r = this.dom.requestPointerLock() as unknown as Promise<void> | undefined;
      // Without a click first the browser says no (NotAllowedError): try again
      // on the next click. Some embedded browsers never allow it: stop offering.
      r?.catch?.((e: DOMException) => {
        if (e?.name === 'WrongDocumentError' || e?.name === 'NotSupportedError') this.refused();
      });
    } catch {
      this.refused();
    }
  }

  private refused() {
    if (this.lockUnavailable) return;
    this.lockUnavailable = true;
    this.onLockState();
  }

  private look(dx: number, dy: number) {
    this.yaw -= dx * LOOK_SENSITIVITY;
    this.pitch = Math.max(this.minPitch, Math.min(this.maxPitch, this.pitch - dy * LOOK_SENSITIVITY));
  }

  private onDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    if (this.locked) {
      this.onAction();
      return;
    }
    this.dragging = true;
    this.dragMoved = 0;
    this.dom.setPointerCapture(e.pointerId);
  };

  private onMove = (e: PointerEvent) => {
    if (this.locked || this.dragging) {
      this.look(e.movementX, e.movementY);
      this.dragMoved += Math.abs(e.movementX) + Math.abs(e.movementY);
    }
  };

  private onUp = (e: PointerEvent) => {
    if (this.dragging && this.dom.hasPointerCapture(e.pointerId)) this.dom.releasePointerCapture(e.pointerId);
    if (this.dragging && this.dragMoved < 4) this.onAction();
    this.dragging = false;
  };

  private onWheelEvent = (e: WheelEvent) => {
    e.preventDefault();
    // Lines (Firefox) and pages count as rough pixel amounts.
    this.onWheel(e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1));
  };

  private onLockChange = () => {
    this.onLockState();
    if (this.locked) this.hadLock = true;
    // The browser releases pointer lock on Esc: treat that as stopping. But
    // not when going in or out of full screen, which can release it too (Esc
    // in full screen leaves full screen first; a second Esc stops).
    // The two events come in either order, so decide a moment later.
    else if (this.active && this.hadLock) {
      const at = performance.now();
      setTimeout(() => {
        if (this.active && !this.locked && Math.abs(this.fullscreenAt - at) > 500) this.onExit();
      }, 250);
    }
  };

  private onFullscreen = () => {
    this.fullscreenAt = performance.now();
  };

  private onKeyDown = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
    // Play owns the keyboard: keep editor shortcuts (V, R, D, ...) from firing.
    e.stopPropagation();
    if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
    if (e.repeat) return;
    if (e.code === 'Escape') return this.onExit();
    if (e.code === 'Enter') return this.onKeep();
    this.keys.add(e.code);
    this.onKey(e.code);
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
  };

  private onBlur = () => this.keys.clear();
}
