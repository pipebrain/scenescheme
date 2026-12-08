// Generates synthetic LiDAR-style room scans in public/samples (binary
// little-endian PLY, float xyz + uchar rgb) for testing without a phone:
//
// sample-room.ply     living room, 5.2 x 3.8 m, 2.55 m ceiling, rotated 17°,
//                     door in the -Z wall, window in the +X wall, sofa, table
// sample-kitchen.ply  kitchen, 3.4 x 3.0 m, 2.45 m ceiling, rotated -28°,
//                     door in the -X wall, window in the +Z wall, counters,
//                     scanned separately (its own origin and floor level)
//
// Each has 4 mm sensor noise and uneven coverage. Use the two to try linking
// separately scanned rooms through their doors.
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = resolve(dirname(fileURLToPath(import.meta.url)), '../public/samples');

function generate({ file, seed: seed0, W, D, H, floor: FLOOR, yawDeg, walls, furniture, comment, palette = {} }) {
  let seed = seed0;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const YAW = (yawDeg * Math.PI) / 180, NOISE = 0.004;
  const pts = []; // [x, y, z, r, g, b]

  function push(x, y, z, [r, g, b], jitter = 12) {
    // Rotate the room by +YAW about Y and add sensor noise.
    const c = Math.cos(YAW), s = Math.sin(YAW);
    const j = () => Math.round((rnd() - 0.5) * jitter);
    pts.push(
      x * c - z * s + gauss() * NOISE,
      y + FLOOR + gauss() * NOISE,
      x * s + z * c + gauss() * NOISE,
      Math.max(0, Math.min(255, r + j())), Math.max(0, Math.min(255, g + j())), Math.max(0, Math.min(255, b + j())),
    );
  }

  // Sample `n` points uniformly on a rectangle given by origin + u*a + v*b, skipping holes.
  function quad(o, a, b, n, color, holes = []) {
    for (let i = 0; i < n; i++) {
      const u = rnd(), v = rnd();
      if (holes.some(([u0, u1, v0, v1]) => u > u0 && u < u1 && v > v0 && v < v1)) continue;
      push(o[0] + a[0] * u + b[0] * v, o[1] + a[1] * u + b[1] * v, o[2] + a[2] * u + b[2] * v, color);
    }
  }

  // Axis-aligned box (5 visible faces, no bottom).
  function box(cx, cz, w, h, d, n, color, y0 = 0) {
    const x0 = cx - w / 2, z0 = cz - d / 2;
    const per = n / (w * d + 2 * h * (w + d));
    quad([x0, y0 + h, z0], [w, 0, 0], [0, 0, d], per * w * d, color);
    quad([x0, y0, z0], [w, 0, 0], [0, h, 0], per * w * h, color);
    quad([x0, y0, z0 + d], [w, 0, 0], [0, h, 0], per * w * h, color);
    quad([x0, y0, z0], [0, 0, d], [0, h, 0], per * d * h, color);
    quad([x0 + w, y0, z0], [0, 0, d], [0, h, 0], per * d * h, color);
  }

  const density = 9000; // points per m^2 before holes
  const { floor: wood = [150, 108, 72], wall = [222, 218, 208], ceiling: ceil = [240, 240, 236] } = palette;

  // Floor and ceiling (ceiling scanned more sparsely, as phones usually are).
  quad([-W / 2, 0, -D / 2], [W, 0, 0], [0, 0, D], W * D * density, wood);
  quad([-W / 2, H, -D / 2], [W, 0, 0], [0, 0, D], W * D * density * 0.45, ceil);

  // Walls: -Z, +Z, -X, +X, each with optional holes [u0, u1, v0, v1] in metres.
  const holes = (list, len) => list.map(([u0, u1, v0, v1]) => [u0 / len, u1 / len, v0 / H, v1 / H]);
  quad([-W / 2, 0, -D / 2], [W, 0, 0], [0, H, 0], W * H * density, wall, holes(walls.negZ ?? [], W));
  quad([-W / 2, 0, D / 2], [W, 0, 0], [0, H, 0], W * H * density * 0.8, wall, holes(walls.posZ ?? [], W));
  quad([-W / 2, 0, -D / 2], [0, 0, D], [0, H, 0], D * H * density, wall, holes(walls.negX ?? [], D));
  quad([W / 2, 0, -D / 2], [0, 0, D], [0, H, 0], D * H * density, wall, holes(walls.posX ?? [], D));

  furniture(box);

  const count = pts.length / 6;
  const header =
    `ply\nformat binary_little_endian 1.0\ncomment ${comment}\n` +
    `element vertex ${count}\nproperty float x\nproperty float y\nproperty float z\n` +
    'property uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n';
  const headBuf = Buffer.from(header, 'ascii');
  const body = Buffer.alloc(count * 15);
  for (let i = 0; i < count; i++) {
    const o = i * 15, p = i * 6;
    body.writeFloatLE(pts[p], o);
    body.writeFloatLE(pts[p + 1], o + 4);
    body.writeFloatLE(pts[p + 2], o + 8);
    body.writeUInt8(pts[p + 3], o + 12);
    body.writeUInt8(pts[p + 4], o + 13);
    body.writeUInt8(pts[p + 5], o + 14);
  }
  const out = resolve(dir, file);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, Buffer.concat([headBuf, body]));
  console.log(`wrote ${count.toLocaleString()} points to ${out}`);
}

generate({
  file: 'sample-room.ply',
  comment: 'scan2scene synthetic sample room',
  seed: 1234567,
  W: 5.2, D: 3.8, H: 2.55, floor: -1.35, yawDeg: 17,
  // Door 0.9 x 2.05 m in the -Z wall; window 1.4 x 1.1 m, sill 0.9 m, in the +X wall.
  walls: { negZ: [[1.0, 1.9, 0, 2.05]], posX: [[1.2, 2.6, 0.9, 2.0]] },
  furniture(box) {
    box(-0.6, 1.35, 2.1, 0.85, 0.9, 26000, [86, 102, 128]); // sofa against +Z wall
    box(0.9, -0.2, 1.2, 0.04, 0.7, 6000, [92, 62, 40], 0.71); // table top
    for (const [dx, dz] of [[-0.55, -0.3], [0.55, -0.3], [-0.55, 0.3], [0.55, 0.3]]) {
      box(0.9 + dx, -0.2 + dz, 0.05, 0.71, 0.05, 400, [70, 48, 30]); // legs
    }
  },
});

generate({
  file: 'sample-kitchen.ply',
  comment: 'scan2scene synthetic sample kitchen',
  seed: 7654321,
  W: 3.4, D: 3.0, H: 2.45, floor: -1.28, yawDeg: -28,
  // Door 0.9 x 2.05 m in the -X wall; window 1.2 x 1.0 m, sill 1.0 m, in the +Z wall.
  walls: { negX: [[1.1, 2.0, 0, 2.05]], posZ: [[1.1, 2.3, 1.0, 2.0]] },
  // Sage-green walls and a pale tiled floor, unlike the living room.
  palette: { wall: [176, 196, 168], floor: [200, 192, 178] },
  furniture(box) {
    box(1.4, 0, 0.6, 0.9, 2.6, 22000, [210, 214, 220]); // counter run along +X wall
    box(0.2, -1.2, 1.6, 0.9, 0.6, 12000, [200, 204, 210]); // counter along -Z wall
    box(-0.1, 0.5, 1.0, 0.9, 0.7, 9000, [120, 96, 70]); // small island
  },
});
