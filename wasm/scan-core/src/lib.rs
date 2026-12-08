//! scan-core: point cloud processing for SceneScheme, compiled to WebAssembly.
//!
//! Conventions: positions are packed `[x, y, z, x, y, z, ...]` in metres, Y is up
//! (ARKit convention; the importer converts Z-up files before calling in here).
//! Colors are packed `[r, g, b, ...]` in 0..1, or empty when the scan has none.

use std::collections::HashMap;
use std::hash::{BuildHasherDefault, Hasher};
use wasm_bindgen::prelude::*;

mod room;
pub use room::*;

// ---------------------------------------------------------------------------
// Small, fast hasher for integer voxel keys (FxHash). SipHash is needlessly
// slow for millions of trusted integer keys.
// ---------------------------------------------------------------------------

#[derive(Default)]
struct FxHasher(u64);

impl Hasher for FxHasher {
    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.write_u64(b as u64);
        }
    }
    #[inline]
    fn write_u64(&mut self, v: u64) {
        self.0 = (self.0.rotate_left(5) ^ v).wrapping_mul(0x51_7c_c1_b7_27_22_0a_95);
    }
    #[inline]
    fn finish(&self) -> u64 {
        self.0
    }
}

type FxMap<K, V> = HashMap<K, V, BuildHasherDefault<FxHasher>>;

#[inline]
fn voxel_key(x: f32, y: f32, z: f32, inv: f32) -> u64 {
    // 21 bits per axis, offset so negative coordinates fit: +-1 048 576 voxels per axis.
    const OFF: i64 = 1 << 20;
    const MASK: u64 = (1 << 21) - 1;
    let ix = ((x * inv).floor() as i64 + OFF) as u64 & MASK;
    let iy = ((y * inv).floor() as i64 + OFF) as u64 & MASK;
    let iz = ((z * inv).floor() as i64 + OFF) as u64 & MASK;
    (ix << 42) | (iy << 21) | iz
}

// ---------------------------------------------------------------------------
// Voxel downsampling
// ---------------------------------------------------------------------------

/// A packed point set returned to JavaScript.
#[wasm_bindgen]
pub struct PointSet {
    positions: Vec<f32>,
    colors: Vec<f32>,
}

#[wasm_bindgen]
impl PointSet {
    /// Packed XYZ positions (copied into a new Float32Array).
    #[wasm_bindgen(getter)]
    pub fn positions(&self) -> Vec<f32> {
        self.positions.clone()
    }

    /// Packed RGB colors in 0..1 (empty if the input had none).
    #[wasm_bindgen(getter)]
    pub fn colors(&self) -> Vec<f32> {
        self.colors.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn count(&self) -> usize {
        self.positions.len() / 3
    }
}

#[derive(Clone, Copy, Default)]
struct Acc {
    p: [f64; 3],
    c: [f32; 3],
    n: u32,
}

/// Replace all points inside each `voxel`-sized cube with their centroid
/// (and mean color). Output order follows first appearance in the input.
#[wasm_bindgen]
pub fn voxel_downsample(positions: &[f32], colors: &[f32], voxel: f32) -> PointSet {
    let n = positions.len() / 3;
    let has_color = colors.len() >= n * 3 && n > 0;
    if voxel <= 0.0 || n == 0 {
        return PointSet {
            positions: positions.to_vec(),
            colors: if has_color { colors.to_vec() } else { Vec::new() },
        };
    }

    let inv = 1.0 / voxel;
    let mut index: FxMap<u64, u32> = FxMap::default();
    index.reserve(n / 4);
    let mut accs: Vec<Acc> = Vec::with_capacity(n / 4);

    for i in 0..n {
        let (x, y, z) = (positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
        if !(x.is_finite() && y.is_finite() && z.is_finite()) {
            continue;
        }
        let key = voxel_key(x, y, z, inv);
        let slot = *index.entry(key).or_insert_with(|| {
            accs.push(Acc::default());
            (accs.len() - 1) as u32
        });
        let a = &mut accs[slot as usize];
        a.p[0] += x as f64;
        a.p[1] += y as f64;
        a.p[2] += z as f64;
        if has_color {
            a.c[0] += colors[i * 3];
            a.c[1] += colors[i * 3 + 1];
            a.c[2] += colors[i * 3 + 2];
        }
        a.n += 1;
    }

    let mut out_p = Vec::with_capacity(accs.len() * 3);
    let mut out_c = Vec::with_capacity(if has_color { accs.len() * 3 } else { 0 });
    for a in &accs {
        let k = a.n as f64;
        out_p.push((a.p[0] / k) as f32);
        out_p.push((a.p[1] / k) as f32);
        out_p.push((a.p[2] / k) as f32);
        if has_color {
            let kc = a.n as f32;
            out_c.push(a.c[0] / kc);
            out_c.push(a.c[1] / kc);
            out_c.push(a.c[2] / kc);
        }
    }
    PointSet { positions: out_p, colors: out_c }
}

// ---------------------------------------------------------------------------
// Room analysis
// ---------------------------------------------------------------------------

/// Result of `analyze_room`.
#[wasm_bindgen]
pub struct RoomAnalysis {
    /// Floor height (Y) in metres.
    pub floor: f32,
    /// Ceiling height (Y) in metres.
    pub ceiling: f32,
    /// Rotation about +Y, in degrees within [0, 90), that best aligns the walls
    /// with the X and Z axes. Squaring the cloud up is a rotation about +Y by
    /// `+yaw_deg` in the right-handed convention three.js uses for `rotation.y`.
    pub yaw_deg: f32,
    /// Fraction of all points within 3 cm of the floor or ceiling planes.
    pub plane_support: f32,
    /// Bounds of the cloud after alignment, X/Z min and max.
    pub min_x: f32,
    pub max_x: f32,
    pub min_z: f32,
    pub max_z: f32,
    histogram: Vec<u32>,
    hist_min: f32,
    hist_bin: f32,
}

#[wasm_bindgen]
impl RoomAnalysis {
    /// Height histogram along Y (point counts per bin), for display.
    #[wasm_bindgen(getter)]
    pub fn histogram(&self) -> Vec<u32> {
        self.histogram.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn hist_min(&self) -> f32 {
        self.hist_min
    }
    #[wasm_bindgen(getter)]
    pub fn hist_bin(&self) -> f32 {
        self.hist_bin
    }
}

/// Find floor and ceiling heights and the dominant wall direction.
///
/// Assumes a gravity-aligned scan (true for ARKit/LiDAR captures), so the floor
/// and ceiling are horizontal planes that show up as the strongest peaks in a
/// height histogram near the bottom and top of the cloud.
#[wasm_bindgen]
pub fn analyze_room(positions: &[f32]) -> RoomAnalysis {
    let n = positions.len() / 3;
    let bin = 0.02_f32;

    // --- height range (robust: ignore the extreme 0.1 % on each side) ---
    let mut ys: Vec<f32> = (0..n).map(|i| positions[i * 3 + 1]).filter(|v| v.is_finite()).collect();
    if ys.len() < 16 {
        return RoomAnalysis {
            floor: 0.0, ceiling: 2.5, yaw_deg: 0.0, plane_support: 0.0,
            min_x: -1.0, max_x: 1.0, min_z: -1.0, max_z: 1.0,
            histogram: Vec::new(), hist_min: 0.0, hist_bin: bin,
        };
    }
    let lo_i = ys.len() / 1000;
    let hi_i = ys.len() - 1 - ys.len() / 1000;
    let (_, lo, _) = ys.select_nth_unstable_by(lo_i, |a, b| a.total_cmp(b));
    let lo = *lo;
    let (_, hi, _) = ys.select_nth_unstable_by(hi_i, |a, b| a.total_cmp(b));
    let hi = *hi;
    let range = (hi - lo).max(bin);

    // --- histogram ---
    let bins = ((range / bin).ceil() as usize + 1).max(1);
    let mut hist = vec![0u32; bins];
    for &y in &ys {
        if y >= lo && y <= hi {
            let b = (((y - lo) / bin) as usize).min(bins - 1);
            hist[b] += 1;
        }
    }

    // Strongest peak in the bottom / top 35 % of the range.
    let band = ((bins as f32) * 0.35).ceil() as usize;
    let argmax = |from: usize, to: usize| -> usize {
        let mut best = from;
        for i in from..to {
            if hist[i] > hist[best] {
                best = i;
            }
        }
        best
    };
    let fb = argmax(0, band.min(bins));
    let cb = argmax(bins.saturating_sub(band), bins);

    // Refine each peak to the mean height of points within one bin of it.
    let refine = |b: usize| -> f32 {
        let center = lo + (b as f32 + 0.5) * bin;
        let (mut s, mut k) = (0.0f64, 0u32);
        for &y in &ys {
            if (y - center).abs() <= bin * 1.5 {
                s += y as f64;
                k += 1;
            }
        }
        if k == 0 { center } else { (s / k as f64) as f32 }
    };
    let floor = refine(fb);
    let ceiling = refine(cb);

    let support = ys
        .iter()
        .filter(|&&y| (y - floor).abs() < 0.03 || (y - ceiling).abs() < 0.03)
        .count() as f32
        / ys.len() as f32;

    // --- dominant wall direction ---
    let yaw = dominant_yaw(positions, floor, ceiling);

    // --- aligned bounds ---
    let (s, c) = yaw.to_radians().sin_cos();
    let (mut min_x, mut max_x, mut min_z, mut max_z) = (f32::MAX, f32::MIN, f32::MAX, f32::MIN);
    for i in 0..n {
        let (x, z) = (positions[i * 3], positions[i * 3 + 2]);
        if !(x.is_finite() && z.is_finite()) {
            continue;
        }
        // Rotation about +Y by angle a: x' = x cos a + z sin a, z' = -x sin a + z cos a
        let rx = x * c + z * s;
        let rz = -x * s + z * c;
        min_x = min_x.min(rx);
        max_x = max_x.max(rx);
        min_z = min_z.min(rz);
        max_z = max_z.max(rz);
    }

    RoomAnalysis {
        floor,
        ceiling,
        yaw_deg: yaw,
        plane_support: support,
        min_x, max_x, min_z, max_z,
        histogram: hist,
        hist_min: lo,
        hist_bin: bin,
    }
}

/// Wall direction search ("Manhattan world" assumption).
///
/// Takes points between floor and ceiling (mostly walls and furniture), rotates
/// their XZ footprint through 0..90 degrees, and scores how sharply the points
/// pile up into thin lines along X and Z. Walls aligned to an axis put many
/// points in very few bins, which maximises the sum of squared bin counts.
fn dominant_yaw(positions: &[f32], floor: f32, ceiling: f32) -> f32 {
    let n = positions.len() / 3;
    let margin = ((ceiling - floor) * 0.12).max(0.15);
    let (y0, y1) = (floor + margin, ceiling - margin);

    let mut pts: Vec<(f32, f32)> = Vec::new();
    for i in 0..n {
        let y = positions[i * 3 + 1];
        if y > y0 && y < y1 {
            let (x, z) = (positions[i * 3], positions[i * 3 + 2]);
            if x.is_finite() && z.is_finite() {
                pts.push((x, z));
            }
        }
    }
    if pts.len() < 32 {
        return 0.0;
    }
    // Subsample to keep the search cheap.
    const MAX: usize = 80_000;
    if pts.len() > MAX {
        let step = pts.len() as f64 / MAX as f64;
        pts = (0..MAX).map(|i| pts[(i as f64 * step) as usize]).collect();
    }

    // Centre the footprint so rotated coordinates stay within a known radius.
    let (mut cx, mut cz) = (0.0f64, 0.0f64);
    for &(x, z) in &pts {
        cx += x as f64;
        cz += z as f64;
    }
    let (cx, cz) = ((cx / pts.len() as f64) as f32, (cz / pts.len() as f64) as f32);
    let mut radius = 0.0f32;
    for p in pts.iter_mut() {
        p.0 -= cx;
        p.1 -= cz;
        radius = radius.max((p.0 * p.0 + p.1 * p.1).sqrt());
    }

    let bin = 0.03_f32;
    let nb = ((2.0 * radius / bin).ceil() as usize + 2).max(4);
    let mut hx = vec![0u32; nb];
    let mut hz = vec![0u32; nb];

    let mut score = |deg: f32| -> f64 {
        hx.iter_mut().for_each(|v| *v = 0);
        hz.iter_mut().for_each(|v| *v = 0);
        let (s, c) = deg.to_radians().sin_cos();
        for &(x, z) in &pts {
            let rx = x * c + z * s;
            let rz = -x * s + z * c;
            let bx = (((rx + radius) / bin) as usize).min(nb - 1);
            let bz = (((rz + radius) / bin) as usize).min(nb - 1);
            hx[bx] += 1;
            hz[bz] += 1;
        }
        let mut sum = 0.0f64;
        for i in 0..nb {
            sum += (hx[i] as f64).powi(2) + (hz[i] as f64).powi(2);
        }
        sum
    };

    // Coarse search over a quarter turn, then refine around the best angle.
    let mut best = (0.0f32, f64::MIN);
    let mut a = 0.0f32;
    while a < 90.0 {
        let s = score(a);
        if s > best.1 {
            best = (a, s);
        }
        a += 0.5;
    }
    let center = best.0;
    let mut a = center - 0.5;
    while a <= center + 0.5 {
        let s = score(a);
        if s > best.1 {
            best = (a, s);
        }
        a += 0.05;
    }
    best.0.rem_euclid(90.0)
}

// ---------------------------------------------------------------------------
// Tests (native: `cargo test`)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    /// A 4 x 3 m box room, 2.5 m tall, floor at y = -1.2, rotated by `yaw` degrees.
    fn box_room(yaw: f32) -> Vec<f32> {
        let mut p = Vec::new();
        let (w, d, f, h) = (4.0f32, 3.0f32, -1.2f32, 2.5f32);
        let step = 0.04;
        let mut push = |x: f32, y: f32, z: f32| {
            let (s, c) = yaw.to_radians().sin_cos();
            // rotate by +yaw about Y (inverse of the alignment rotation)
            p.extend_from_slice(&[x * c - z * s, y, x * s + z * c]);
        };
        let mut x = -w / 2.0;
        while x <= w / 2.0 {
            let mut z = -d / 2.0;
            while z <= d / 2.0 {
                push(x, f, z);
                push(x, f + h, z);
                z += step;
            }
            x += step;
        }
        let mut y = f;
        while y <= f + h {
            let mut x = -w / 2.0;
            while x <= w / 2.0 {
                push(x, y, -d / 2.0);
                push(x, y, d / 2.0);
                x += step;
            }
            let mut z = -d / 2.0;
            while z <= d / 2.0 {
                push(-w / 2.0, y, z);
                push(w / 2.0, y, z);
                z += step;
            }
            y += step;
        }
        p
    }

    #[test]
    fn finds_floor_ceiling_and_yaw() {
        let pts = box_room(23.0);
        let r = analyze_room(&pts);
        assert!((r.floor - -1.2).abs() < 0.02, "floor {}", r.floor);
        assert!((r.ceiling - 1.3).abs() < 0.03, "ceiling {}", r.ceiling);
        assert!((r.yaw_deg - 23.0).abs() < 0.3, "yaw {}", r.yaw_deg);
        assert!((r.max_x - r.min_x - 4.0).abs() < 0.1, "width {}", r.max_x - r.min_x);
        assert!((r.max_z - r.min_z - 3.0).abs() < 0.1, "depth {}", r.max_z - r.min_z);
    }

    #[test]
    fn downsample_merges_points_in_a_voxel() {
        let p = [0.01, 0.01, 0.01, 0.02, 0.02, 0.02, 1.0, 1.0, 1.0];
        let c = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.5, 0.5, 0.5];
        let out = voxel_downsample(&p, &c, 0.1);
        assert_eq!(out.count(), 2);
        assert!((out.positions[0] - 0.015).abs() < 1e-6);
        assert!((out.colors[0] - 0.5).abs() < 1e-6 && (out.colors[2] - 0.5).abs() < 1e-6);
    }
}
