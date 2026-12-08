// Perspective correction for corner-pinned photos: the projective map
// (homography) from the unit square onto a quadrilateral in the photo.
//
// A wall rectangle's texture coordinates (u, v) in 0..1 (v up) go to photo
// coordinates (x, y) in 0..1 (y down) as
//   x = (a u + b v + c) / (g u + h v + 1),  y = (d u + e v + f) / (g u + h v + 1)
// with the square's corners (0,0), (1,0), (1,1), (0,1) landing on the four
// pins in that order. Straight lines stay straight, so a photo taken at an
// angle comes out square.

/** Row-major 3×3: [a, b, c, d, e, f, g, h, 1]. */
export type Mat3 = [number, number, number, number, number, number, number, number, number];

/** The homography taking the unit square's corners (0,0), (1,0), (1,1), (0,1) to `q[0..3]`. */
export function squareToQuad(q: readonly (readonly [number, number])[]): Mat3 {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
  const dx3 = x0 - x1 + x2 - x3;
  const dy3 = y0 - y1 + y2 - y3;
  if (Math.abs(dx3) < 1e-12 && Math.abs(dy3) < 1e-12) {
    // A parallelogram: affine.
    return [x1 - x0, x3 - x0, x0, y1 - y0, y3 - y0, y0, 0, 0, 1];
  }
  const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2;
  const det = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(det) < 1e-12) return [x1 - x0, x3 - x0, x0, y1 - y0, y3 - y0, y0, 0, 0, 1];
  const g = (dx3 * dy2 - dx2 * dy3) / det;
  const h = (dx1 * dy3 - dx3 * dy1) / det;
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h, 1];
}

/** Apply a homography to (u, v). */
export function project(m: Mat3, u: number, v: number): [number, number] {
  const w = m[6] * u + m[7] * v + m[8];
  return [(m[0] * u + m[1] * v + m[2]) / w, (m[3] * u + m[4] * v + m[5]) / w];
}

/** Inverse of a homography (scaled so the last entry is 1 where possible). */
export function invert(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  const r: Mat3 = [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d];
  const s = Math.abs(r[8]) > 1e-12 ? r[8] : det;
  return r.map((x) => x / s) as Mat3;
}

/** True if the four points make a convex quadrilateral (in either winding), i.e. a usable pinning. */
export function isConvex(q: readonly (readonly [number, number])[]): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = q[i], [bx, by] = q[(i + 1) % 4], [cx, cy] = q[(i + 2) % 4];
    const z = (bx - ax) * (cy - by) - (by - ay) * (cx - bx);
    if (Math.abs(z) < 1e-12) return false;
    if (sign === 0) sign = Math.sign(z);
    else if (Math.sign(z) !== sign) return false;
  }
  return true;
}

/** Pins covering the whole photo: bottom-left, bottom-right, top-right, top-left. */
export const FULL_PINS: [number, number][] = [
  [0, 1],
  [1, 1],
  [1, 0],
  [0, 0],
];
