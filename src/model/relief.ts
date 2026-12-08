// Relief: a feature's height map, taken from the scan mesh face-on, and the
// normal map made from it.
//
// Heights are metres out of the feature's front (+ towards the viewer), on a
// grid over the front's bounding rectangle, rows from the top. They're stored
// as a 16-bit PNG: red the high byte, green the low; 0 is −range, 65535 is
// +range. PNG is lossless, so the 16 bits come back exactly.
import { imageBlob } from './images';

export interface HeightMap {
  w: number;
  h: number;
  /** Metres out of the front, row 0 at the top. */
  data: Float32Array;
}

/** Heights are kept within ± this of the front (m): deeper is clipped (a firebox shows as a recess). */
export const RELIEF_RANGE = 0.08;

/**
 * Clean up raw heights from the scan (NaN where nothing was scanned): level
 * them to the main surface (a plane fitted to it is taken off, so a slight
 * lean of the wall isn't relief), clip to ±range, fill the gaps, then take
 * out spikes (3 × 3 median) and the mesh's facets (a light blur). Null if
 * almost nothing was scanned.
 */
export function cleanHeights(raw: Float32Array, w: number, h: number, range = RELIEF_RANGE): HeightMap | null {
  const n = w * h;
  const valid: number[] = [];
  for (let k = 0; k < n; k++) if (Number.isFinite(raw[k])) valid.push(raw[k]);
  if (valid.length < n * 0.05) return null;
  valid.sort((a, b) => a - b);
  const median = valid[valid.length >> 1];

  // Fit h = a·x + b·y + c to the main surface (within 2 cm, then 1 cm, of it).
  let plane = { a: 0, b: 0, c: median };
  for (const band of [0.02, 0.01]) {
    const p = fitPlane(raw, w, h, (x, y, v) => Math.abs(v - (plane.a * x + plane.b * y + plane.c)) < band);
    if (p) plane = p;
  }
  const out = new Float32Array(n);
  const ok = new Uint8Array(n);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const k = y * w + x;
      const v = raw[k];
      if (!Number.isFinite(v)) continue;
      out[k] = Math.max(-range, Math.min(range, v - (plane.a * x + plane.b * y + plane.c)));
      ok[k] = 1;
    }
  }
  fillFloat(out, ok, w, h);
  const med = median3(out, w, h);
  return { w, h, data: blur3(med, w, h) };
}

/** Least-squares plane through the samples `keep` accepts (x, y in pixels), or null if too few. */
function fitPlane(raw: Float32Array, w: number, h: number, keep: (x: number, y: number, v: number) => boolean) {
  // Normal equations for [x y 1]·[a b c] = v.
  let sxx = 0, sxy = 0, sx = 0, syy = 0, sy = 0, s1 = 0, sxv = 0, syv = 0, sv = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = raw[y * w + x];
      if (!Number.isFinite(v) || !keep(x, y, v)) continue;
      sxx += x * x; sxy += x * y; sx += x; syy += y * y; sy += y; s1++;
      sxv += x * v; syv += y * v; sv += v;
    }
  }
  if (s1 < 50) return null;
  const m = [sxx, sxy, sx, sxy, syy, sy, sx, sy, s1];
  const det = (q: number[]) => q[0] * (q[4] * q[8] - q[5] * q[7]) - q[1] * (q[3] * q[8] - q[5] * q[6]) + q[2] * (q[3] * q[7] - q[4] * q[6]);
  const d = det(m);
  if (Math.abs(d) < 1e-9) return { a: 0, b: 0, c: sv / s1 };
  const r = [sxv, syv, sv];
  const col = (i: number) => det(m.map((e, j) => (j % 3 === i ? r[Math.floor(j / 3)] : e)));
  return { a: col(0) / d, b: col(1) / d, c: col(2) / d };
}

/** Fill the samples where `ok` is 0 from their surroundings (pull-push, as for the scan pictures). */
export function fillFloat(data: Float32Array, ok: Uint8Array, w: number, h: number) {
  type Level = { w: number; h: number; v: Float32Array; a: Float32Array };
  const base: Level = { w, h, v: new Float32Array(w * h), a: new Float32Array(w * h) };
  let any = false, all = true;
  for (let k = 0; k < w * h; k++) {
    if (ok[k]) (base.v[k] = data[k]), (base.a[k] = 1), (any = true);
    else all = false;
  }
  if (!any || all) return;
  const levels: Level[] = [base];
  while (levels.at(-1)!.w > 1 || levels.at(-1)!.h > 1) {
    const f = levels.at(-1)!;
    const nw = Math.max(1, Math.ceil(f.w / 2)), nh = Math.max(1, Math.ceil(f.h / 2));
    const l: Level = { w: nw, h: nh, v: new Float32Array(nw * nh), a: new Float32Array(nw * nh) };
    for (let y = 0; y < nh; y++) {
      for (let x = 0; x < nw; x++) {
        let a = 0, v = 0;
        for (let dy = 0; dy < 2; dy++) {
          const sy = Math.min(f.h - 1, y * 2 + dy);
          for (let dx = 0; dx < 2; dx++) {
            const s = sy * f.w + Math.min(f.w - 1, x * 2 + dx);
            a += f.a[s];
            v += f.v[s] * f.a[s];
          }
        }
        l.a[y * nw + x] = Math.min(1, a);
        l.v[y * nw + x] = a > 0 ? v / a : 0;
      }
    }
    levels.push(l);
  }
  for (let li = levels.length - 2; li >= 0; li--) {
    const f = levels[li], c = levels[li + 1];
    for (let y = 0; y < f.h; y++) {
      const cy = Math.min(c.h - 1, Math.max(0, (y + 0.5) / 2 - 0.5));
      const y0 = Math.floor(cy), y1 = Math.min(c.h - 1, y0 + 1), ty = cy - y0;
      for (let x = 0; x < f.w; x++) {
        const o = y * f.w + x;
        const a = f.a[o];
        if (a >= 1) continue;
        const cx = Math.min(c.w - 1, Math.max(0, (x + 0.5) / 2 - 0.5));
        const x0 = Math.floor(cx), x1 = Math.min(c.w - 1, x0 + 1), tx = cx - x0;
        const v = (c.v[y0 * c.w + x0] * (1 - tx) + c.v[y0 * c.w + x1] * tx) * (1 - ty) + (c.v[y1 * c.w + x0] * (1 - tx) + c.v[y1 * c.w + x1] * tx) * ty;
        f.v[o] = f.v[o] * a + v * (1 - a);
        f.a[o] = 1;
      }
    }
  }
  for (let k = 0; k < w * h; k++) if (!ok[k]) data[k] = base.v[k];
}

function median3(d: Float32Array, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  const win = new Float32Array(9);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = Math.min(h - 1, Math.max(0, y + dy));
        for (let dx = -1; dx <= 1; dx++) win[n++] = d[yy * w + Math.min(w - 1, Math.max(0, x + dx))];
      }
      win.sort();
      out[y * w + x] = win[4];
    }
  }
  return out;
}

/** 1-2-1 blur, both ways. */
function blur3(d: Float32Array, w: number, h: number): Float32Array {
  const t = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) t[y * w + x] = (d[y * w + Math.max(0, x - 1)] + 2 * d[y * w + x] + d[y * w + Math.min(w - 1, x + 1)]) / 4;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = (t[Math.max(0, y - 1) * w + x] + 2 * t[y * w + x] + t[Math.min(h - 1, y + 1) * w + x]) / 4;
  return out;
}

/** The height map as a 16-bit PNG (red high byte, green low). */
export function encodeHeight(map: HeightMap, range: number): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = map.w;
  canvas.height = map.h;
  const img = new ImageData(map.w, map.h);
  for (let k = 0; k < map.w * map.h; k++) {
    const q = Math.round((Math.max(-1, Math.min(1, map.data[k] / range)) * 0.5 + 0.5) * 65535);
    img.data[k * 4] = q >> 8;
    img.data[k * 4 + 1] = q & 255;
    img.data[k * 4 + 3] = 255;
  }
  canvas.getContext('2d')!.putImageData(img, 0, 0);
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Could not encode the height map'))), 'image/png'));
}

export async function decodeHeight(blob: Blob, range: number): Promise<HeightMap> {
  const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const canvas = document.createElement('canvas');
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const data = new Float32Array(canvas.width * canvas.height);
  for (let k = 0; k < data.length; k++) data[k] = (((px[k * 4] << 8) | px[k * 4 + 1]) / 65535 * 2 - 1) * range;
  return { w: canvas.width, h: canvas.height, data };
}

const cache = new Map<string, Promise<HeightMap | null>>();

/** A stored height map (decoded once), or null if this browser doesn't have it. */
export function loadHeight(id: string, range: number): Promise<HeightMap | null> {
  const key = `${id}:${range}`;
  let p = cache.get(key);
  if (!p) {
    p = imageBlob(id).then((b) => (b ? decodeHeight(b, range) : null)).catch(() => null);
    cache.set(key, p);
  }
  return p;
}

/** Height at (u, v), 0..1 with v up (bilinear). */
export function sampleHeight(map: HeightMap, u: number, v: number): number {
  const x = Math.min(map.w - 1, Math.max(0, u * map.w - 0.5));
  const y = Math.min(map.h - 1, Math.max(0, (1 - v) * map.h - 0.5));
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(map.w - 1, x0 + 1), y1 = Math.min(map.h - 1, y0 + 1);
  const tx = x - x0, ty = y - y0, d = map.data, w = map.w;
  return (d[y0 * w + x0] * (1 - tx) + d[y0 * w + x1] * tx) * (1 - ty) + (d[y1 * w + x0] * (1 - tx) + d[y1 * w + x1] * tx) * ty;
}

/**
 * A tangent-space normal map (OpenGL / glTF: green up) from the heights, for
 * a front `width` × `height` metres. Rows from the top, like the heights.
 */
export function normalCanvas(map: HeightMap, width: number, height: number): HTMLCanvasElement {
  const { w, h, data: d } = map;
  const sx = 2 * (width / w), sy = 2 * (height / h);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const img = new ImageData(w, h);
  for (let y = 0; y < h; y++) {
    const up = Math.max(0, y - 1), down = Math.min(h - 1, y + 1);
    for (let x = 0; x < w; x++) {
      const left = Math.max(0, x - 1), right = Math.min(w - 1, x + 1);
      const dx = (d[y * w + right] - d[y * w + left]) / sx;
      const dy = (d[up * w + x] - d[down * w + x]) / sy; // rows run down, y runs up
      const l = Math.hypot(dx, dy, 1);
      const o = (y * w + x) * 4;
      img.data[o] = Math.round((-dx / l * 0.5 + 0.5) * 255);
      img.data[o + 1] = Math.round((-dy / l * 0.5 + 0.5) * 255);
      img.data[o + 2] = Math.round((1 / l * 0.5 + 0.5) * 255);
      img.data[o + 3] = 255;
    }
  }
  canvas.getContext('2d')!.putImageData(img, 0, 0);
  return canvas;
}
