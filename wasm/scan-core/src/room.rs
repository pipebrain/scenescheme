//! Room-shell helpers that work in the *world* frame: the scan squared up to its
//! walls, floor at y = 0 (see `to_world`). Used by the plan editor for the
//! tracing underlay, wall snapping and door/window detection.

use wasm_bindgen::prelude::*;

/// Transform raw scan positions into the world frame:
/// rotate about +Y by `yaw_deg` (three.js `rotation.y` convention), then add the offset.
#[wasm_bindgen]
pub fn to_world(positions: &[f32], yaw_deg: f32, ox: f32, oy: f32, oz: f32) -> Vec<f32> {
    let (s, c) = yaw_deg.to_radians().sin_cos();
    let mut out = Vec::with_capacity(positions.len());
    for p in positions.chunks_exact(3) {
        out.push(p[0] * c + p[2] * s + ox);
        out.push(p[1] + oy);
        out.push(-p[0] * s + p[2] * c + oz);
    }
    out
}

// ---------------------------------------------------------------------------
// Wall map: a top-down density image plus candidate wall lines
// ---------------------------------------------------------------------------

#[wasm_bindgen]
pub struct WallMap {
    pub width: u32,
    pub height: u32,
    pub origin_x: f32,
    pub origin_z: f32,
    pub cell: f32,
    density: Vec<u8>,
    lines_x: Vec<f32>,
    lines_z: Vec<f32>,
}

#[wasm_bindgen]
impl WallMap {
    /// Row-major `width * height` image, row `j` at z = origin_z + j * cell.
    /// 0..255 on a log scale of point counts in the wall band.
    #[wasm_bindgen(getter)]
    pub fn density(&self) -> Vec<u8> {
        self.density.clone()
    }
    /// Packed `[position, strength, ...]` of walls running along Z (constant x).
    #[wasm_bindgen(getter)]
    pub fn lines_x(&self) -> Vec<f32> {
        self.lines_x.clone()
    }
    /// Packed `[position, strength, ...]` of walls running along X (constant z).
    #[wasm_bindgen(getter)]
    pub fn lines_z(&self) -> Vec<f32> {
        self.lines_z.clone()
    }
}

/// Build the wall map from world-frame points of a room `room_height` tall.
#[wasm_bindgen]
pub fn wall_map(world: &[f32], room_height: f32, cell: f32) -> WallMap {
    let cell = cell.max(0.005);
    let (mut min_x, mut max_x, mut min_z, mut max_z) = (f32::MAX, f32::MIN, f32::MAX, f32::MIN);
    for p in world.chunks_exact(3) {
        if p[0].is_finite() && p[2].is_finite() {
            min_x = min_x.min(p[0]);
            max_x = max_x.max(p[0]);
            min_z = min_z.min(p[2]);
            max_z = max_z.max(p[2]);
        }
    }
    if min_x > max_x {
        return WallMap {
            width: 0, height: 0, origin_x: 0.0, origin_z: 0.0, cell,
            density: Vec::new(), lines_x: Vec::new(), lines_z: Vec::new(),
        };
    }
    let w = (((max_x - min_x) / cell).ceil() as usize + 1).min(4096);
    let h = (((max_z - min_z) / cell).ceil() as usize + 1).min(4096);

    // Image band: everything between floor and ceiling (furniture included,
    // it helps orientation). Line band: high up, above most furniture.
    let (img_lo, img_hi) = (0.12, room_height - 0.12);
    let (line_lo, line_hi) = ((room_height * 0.45).min(1.2), room_height - 0.15);

    let mut counts = vec![0u32; w * h];
    let mut hx = vec![0f32; w];
    let mut hz = vec![0f32; h];
    for p in world.chunks_exact(3) {
        let (x, y, z) = (p[0], p[1], p[2]);
        if !(x.is_finite() && y.is_finite() && z.is_finite()) {
            continue;
        }
        let ix = (((x - min_x) / cell) as usize).min(w - 1);
        let iz = (((z - min_z) / cell) as usize).min(h - 1);
        if y > img_lo && y < img_hi {
            counts[iz * w + ix] += 1;
        }
        if y > line_lo && y < line_hi {
            hx[ix] += 1.0;
            hz[iz] += 1.0;
        }
    }

    let max_c = counts.iter().copied().max().unwrap_or(1).max(1) as f32;
    let norm = (1.0 + max_c).ln();
    let density = counts
        .iter()
        .map(|&c| if c == 0 { 0 } else { ((1.0 + c as f32).ln() / norm * 255.0).round() as u8 })
        .collect();

    WallMap {
        width: w as u32,
        height: h as u32,
        origin_x: min_x,
        origin_z: min_z,
        cell,
        density,
        lines_x: find_lines(&hx, min_x, cell),
        lines_z: find_lines(&hz, min_z, cell),
    }
}

/// Peaks of a 1-D histogram: walls perpendicular to the axis pile points into
/// a few bins. Returns packed `[position, strength 0..1, ...]`, strongest first.
fn find_lines(hist: &[f32], origin: f32, cell: f32) -> Vec<f32> {
    let n = hist.len();
    if n < 3 {
        return Vec::new();
    }
    // Light smoothing so a wall split across two bins still reads as one peak.
    let mut sm = vec![0f32; n];
    for i in 0..n {
        let a = if i > 0 { hist[i - 1] } else { 0.0 };
        let b = if i + 1 < n { hist[i + 1] } else { 0.0 };
        sm[i] = 0.25 * a + 0.5 * hist[i] + 0.25 * b;
    }
    let max = sm.iter().copied().fold(0.0, f32::max);
    if max <= 0.0 {
        return Vec::new();
    }
    // A peak must rise clearly above its surroundings (a background of
    // furniture and walls running the other way) and above a global floor.
    let window = ((0.3 / cell).round() as usize).max(3);
    let mut peaks: Vec<(usize, f32)> = Vec::new();
    for i in 0..n {
        let v = sm[i];
        if v < max * 0.08 {
            continue;
        }
        let lo = i.saturating_sub(window);
        let hi = (i + window + 1).min(n);
        let is_max = (lo..hi).all(|j| sm[j] <= v || j == i) && (lo..hi).filter(|&j| sm[j] == v).min() == Some(i);
        if !is_max {
            continue;
        }
        let mut bg = 0f32;
        let mut k = 0;
        for j in lo..hi {
            if (j as isize - i as isize).unsigned_abs() > 3 {
                bg += sm[j];
                k += 1;
            }
        }
        let bg = if k > 0 { bg / k as f32 } else { 0.0 };
        if v > bg * 2.5 {
            peaks.push((i, v));
        }
    }
    peaks.sort_by(|a, b| b.1.total_cmp(&a.1));
    let mut out = Vec::with_capacity(peaks.len() * 2);
    for (i, v) in peaks {
        // Refine to the weighted mean of the raw histogram around the peak.
        let lo = i.saturating_sub(2);
        let hi = (i + 3).min(n);
        let (mut s, mut wsum) = (0f64, 0f64);
        for j in lo..hi {
            s += (j as f64 + 0.5) * hist[j] as f64;
            wsum += hist[j] as f64;
        }
        let pos = if wsum > 0.0 { origin + (s / wsum) as f32 * cell } else { origin + (i as f32 + 0.5) * cell };
        out.push(pos);
        out.push(v / max);
    }
    out
}

// ---------------------------------------------------------------------------
// Door / window detection
// ---------------------------------------------------------------------------

/// Look for rectangular gaps in the scan along one wall.
///
/// The wall is the segment `a -> b` on the floor (world frame), `room_height`
/// tall. Points within `tolerance` of the wall plane are binned into 5 cm cells
/// along the wall (u) and up (v). A run of columns that each have a tall empty
/// vertical span is a door (span starts at the floor) or a window.
///
/// Returns packed `[u0, u1, sill, top, ...]` in metres along the wall from `a`.
#[wasm_bindgen]
pub fn detect_openings(
    world: &[f32],
    ax: f32, az: f32, bx: f32, bz: f32,
    room_height: f32,
    tolerance: f32,
) -> Vec<f32> {
    const CELL: f32 = 0.05;
    const MIN_SPAN: f32 = 0.55; // tallest empty run that counts as an opening column
    const MIN_WIDTH: f32 = 0.45;

    let (dx, dz) = (bx - ax, bz - az);
    let len = (dx * dx + dz * dz).sqrt();
    if len < MIN_WIDTH + 0.2 || room_height <= 0.5 {
        return Vec::new();
    }
    let (ux, uz) = (dx / len, dz / len);
    let (nx, nz) = (uz, -ux);

    let cols = (len / CELL).ceil() as usize;
    let rows = (room_height / CELL).ceil() as usize;
    let mut occ = vec![false; cols * rows];
    let mut col_hits = vec![0u32; cols];
    for p in world.chunks_exact(3) {
        let (rx, y, rz) = (p[0] - ax, p[1], p[2] - az);
        let dist = rx * nx + rz * nz;
        if dist.abs() > tolerance || y < 0.0 || y >= room_height {
            continue;
        }
        let u = rx * ux + rz * uz;
        if u < 0.0 || u >= len {
            continue;
        }
        let c = ((u / CELL) as usize).min(cols - 1);
        let r = ((y / CELL) as usize).min(rows - 1);
        occ[r * cols + c] = true;
        col_hits[c] += 1;
    }

    // Ignore the bottom and top few cells: floor/ceiling points bleed into them.
    let r_lo = 2usize;
    let r_hi = rows.saturating_sub(2);
    let min_run = (MIN_SPAN / CELL).ceil() as usize;

    // Longest empty vertical run per column.
    let mut runs: Vec<Option<(usize, usize)>> = vec![None; cols];
    for c in 0..cols {
        let (mut best, mut start) = (None::<(usize, usize)>, None::<usize>);
        for r in r_lo..=r_hi {
            let empty = r < r_hi && !occ[r * cols + c];
            match (empty, start) {
                (true, None) => start = Some(r),
                (false, Some(s)) => {
                    if best.map_or(true, |(a, b)| r - s > b - a) {
                        best = Some((s, r));
                    }
                    start = None;
                }
                _ => {}
            }
        }
        if let Some((s, e)) = best {
            if e - s >= min_run {
                runs[c] = Some((s, e));
            }
        }
    }

    // Group neighbouring opening columns whose empty spans overlap.
    let mut out = Vec::new();
    let mut c = 0;
    while c < cols {
        let Some(first) = runs[c] else {
            c += 1;
            continue;
        };
        let start = c;
        let mut sills = vec![first.0];
        let mut tops = vec![first.1];
        let (mut lo, mut hi) = first;
        c += 1;
        while c < cols {
            match runs[c] {
                Some((s, e)) if s < hi && e > lo => {
                    sills.push(s);
                    tops.push(e);
                    lo = lo.max(s);
                    hi = hi.min(e);
                    c += 1;
                }
                _ => break,
            }
        }
        let end = c; // exclusive
        let width = (end - start) as f32 * CELL;
        let touches_end = start == 0 || end >= cols;
        // A gap over most of the wall is an unscanned wall, not an opening.
        if width >= MIN_WIDTH && width < len * 0.8 && !(touches_end && width > len * 0.5) {
            sills.sort_unstable();
            tops.sort_unstable();
            let sill_r = sills[sills.len() / 2];
            let top_r = tops[tops.len() / 2];
            let mut sill = sill_r as f32 * CELL;
            if sill_r <= r_lo + 1 {
                sill = 0.0; // reaches the floor: a door
            }
            let top = (top_r as f32 * CELL).min(room_height);
            out.extend_from_slice(&[start as f32 * CELL, end as f32 * CELL, sill, top]);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A wall along +X from (0,0,0) to (4,0,0), 2.5 m tall, with a door at
    /// u 0.8..1.7 (2.0 m tall) and a window at u 2.5..3.5, sill 0.9, top 2.0.
    fn wall_with_holes() -> Vec<f32> {
        let mut p = Vec::new();
        let step = 0.02;
        let mut u = 0.0f32;
        while u < 4.0 {
            let mut y = 0.0f32;
            while y < 2.5 {
                let door = u > 0.8 && u < 1.7 && y < 2.0;
                let window = u > 2.5 && u < 3.5 && y > 0.9 && y < 2.0;
                if !door && !window {
                    p.extend_from_slice(&[u, y, 0.003]);
                }
                y += step;
            }
            u += step;
        }
        p
    }

    #[test]
    fn detects_door_and_window() {
        let pts = wall_with_holes();
        let o = detect_openings(&pts, 0.0, 0.0, 4.0, 0.0, 2.5, 0.1);
        assert_eq!(o.len(), 8, "openings: {:?}", o);
        let (d, w) = (&o[0..4], &o[4..8]);
        assert!((d[0] - 0.8).abs() < 0.1 && (d[1] - 1.7).abs() < 0.1, "door u {:?}", d);
        assert_eq!(d[2], 0.0, "door sill");
        assert!((d[3] - 2.0).abs() < 0.1, "door top {:?}", d);
        assert!((w[0] - 2.5).abs() < 0.1 && (w[1] - 3.5).abs() < 0.1, "window u {:?}", w);
        assert!((w[2] - 0.9).abs() < 0.1 && (w[3] - 2.0).abs() < 0.1, "window v {:?}", w);
    }

    #[test]
    fn wall_lines_found() {
        // Two walls along Z at x = -1 and x = 2, one along X at z = 0.5, 2.4 m tall.
        let mut p = Vec::new();
        let mut t = -1.0f32;
        while t < 2.0 {
            let mut y = 0.0f32;
            while y < 2.4 {
                p.extend_from_slice(&[-1.0, y, t, 2.0, y, t, t, y, 0.5]);
                y += 0.03;
            }
            t += 0.03;
        }
        let m = wall_map(&p, 2.4, 0.02);
        let xs: Vec<f32> = m.lines_x.chunks(2).map(|c| c[0]).collect();
        let zs: Vec<f32> = m.lines_z.chunks(2).map(|c| c[0]).collect();
        assert!(xs.iter().any(|x| (x + 1.0).abs() < 0.03), "xs {:?}", xs);
        assert!(xs.iter().any(|x| (x - 2.0).abs() < 0.03), "xs {:?}", xs);
        assert!(zs.iter().any(|z| (z - 0.5).abs() < 0.03), "zs {:?}", zs);
    }
}
