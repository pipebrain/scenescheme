// Video recording of the 3D view: the canvas as a media stream, encoded by the
// browser (MediaRecorder). Only the rendered scene is recorded, not the
// panels or the play overlay.

/** Formats in order of preference: MP4 plays everywhere; WebM where MP4 can't be recorded. */
const FORMATS = [
  { mime: 'video/mp4;codecs=avc1.640028', ext: 'mp4' },
  { mime: 'video/mp4;codecs=avc1', ext: 'mp4' },
  { mime: 'video/mp4', ext: 'mp4' },
  { mime: 'video/webm;codecs=vp9', ext: 'webm' },
  { mime: 'video/webm;codecs=vp8', ext: 'webm' },
  { mime: 'video/webm', ext: 'webm' },
];

export interface Recording {
  blob: Blob;
  ext: string;
  seconds: number;
}

export class Recorder {
  private rec: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private chunks: Blob[] = [];
  private ext = 'webm';
  private startedAt = 0;

  static supported(): boolean {
    return typeof MediaRecorder !== 'undefined' && typeof HTMLCanvasElement.prototype.captureStream === 'function' && !!Recorder.format();
  }

  private static format() {
    return FORMATS.find((f) => MediaRecorder.isTypeSupported(f.mime));
  }

  get recording(): boolean {
    return this.rec?.state === 'recording';
  }

  /** Seconds since recording started. */
  get elapsed(): number {
    return this.recording ? (performance.now() - this.startedAt) / 1000 : 0;
  }

  start(canvas: HTMLCanvasElement, fps = 30) {
    if (this.recording) return;
    const f = Recorder.format();
    if (!f) throw new Error('This browser cannot record video.');
    this.stream = canvas.captureStream(fps);
    // ~10 Mbit/s at 1080p, scaled with the canvas size (it may be at 2× pixel ratio).
    const bits = Math.round(Math.min(40e6, Math.max(4e6, canvas.width * canvas.height * fps * 0.16)));
    this.rec = new MediaRecorder(this.stream, { mimeType: f.mime, videoBitsPerSecond: bits });
    this.ext = f.ext;
    this.chunks = [];
    this.rec.ondataavailable = (e) => {
      if (e.data.size) this.chunks.push(e.data);
    };
    this.rec.start(1000); // a chunk a second, so a long take isn't one huge buffer at the end
    this.startedAt = performance.now();
  }

  /** Stop and hand back the video. */
  stop(): Promise<Recording | null> {
    const rec = this.rec;
    if (!rec || rec.state === 'inactive') return Promise.resolve(null);
    const seconds = this.elapsed;
    return new Promise((resolve) => {
      rec.onstop = () => {
        this.stream?.getTracks().forEach((t) => t.stop());
        this.stream = null;
        this.rec = null;
        const blob = new Blob(this.chunks, { type: rec.mimeType || 'video/webm' });
        this.chunks = [];
        resolve(blob.size ? { blob, ext: this.ext, seconds } : null);
      };
      rec.stop();
    });
  }
}
