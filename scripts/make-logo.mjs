// Writes the SceneScheme mark: a room corner seen from above, its left wall
// still a point cloud (the scan) and the rest solid planes (the scheme).
//
//   node scripts/make-logo.mjs   →  public/logo.svg, public/favicon.svg
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const C = {
  tile: '#2f4578', // primary-container
  floor: '#b0c6ff', // primary
  wall: '#d9e2ff', // on-primary-container
  edge: '#d9e2ff',
};

// Isometric corner: back corner B on the floor, walls rising H.
const B = [32, 33], L = [10, 44], R = [54, 44], F = [32, 55], H = 22;
const up = ([x, y]) => [x, y - H];
const pts = (...p) => p.map(([x, y]) => `${+x.toFixed(2)},${+y.toFixed(2)}`).join(' ');
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

// The scanned wall (B→L): a jittered grid of dots, finer towards the corner
// where it meets the solid wall, as if the scan were resolving into planes.
function dots(r) {
  const out = [];
  const nu = 5, nv = 5;
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      const u = (i + 0.5 + rnd() * 0.35) / nu, v = (j + 0.5 + rnd() * 0.35) / nv;
      const p = lerp(lerp(B, L, u), lerp(up(B), up(L), u), v);
      const ri = r * (0.6 + 0.55 * u);
      out.push(`<circle cx="${+p[0].toFixed(2)}" cy="${+p[1].toFixed(2)}" r="${+ri.toFixed(2)}"/>`);
    }
  }
  return out.join('');
}

function mark({ size, tile, dotR, stroke }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64">
  <title>SceneScheme</title>
  ${tile ? `<rect width="64" height="64" rx="15" fill="${C.tile}"/>` : ''}
  <polygon points="${pts(B, R, F, L)}" fill="${C.floor}"/>
  <polygon points="${pts(B, R, up(R), up(B))}" fill="${C.wall}" fill-opacity="0.55"/>
  <g fill="${C.wall}">${dots(dotR)}</g>
  <polyline points="${pts(up(L), L, F, R, up(R))}" fill="none" stroke="${C.edge}" stroke-width="${stroke}" stroke-linejoin="round" stroke-linecap="round" stroke-opacity="0.9"/>
  <polyline points="${pts(B, up(B))}" fill="none" stroke="${C.edge}" stroke-width="${stroke}" stroke-linecap="round"/>
</svg>
`;
}

const pub = (f) => fileURLToPath(new URL(`../public/${f}`, import.meta.url));
writeFileSync(pub('logo.svg'), mark({ size: 64, tile: true, dotR: 1.15, stroke: 1.6 }));
// Favicon: fewer, bigger dots read better at 16 px.
writeFileSync(pub('favicon.svg'), mark({ size: 32, tile: true, dotR: 1.5, stroke: 2.2 }));
console.log('Wrote public/logo.svg and public/favicon.svg');
