// Downloads a curated set of CC0 models from Poly Haven (glTF, 1k textures)
// into public/assets/polyhaven/<id>/ and writes public/assets/polyhaven/catalog.json.
//   node scripts/fetch-polyhaven.mjs
// Poly Haven assets are CC0: https://polyhaven.com/license
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../public/assets/polyhaven');
const UA = { 'User-Agent': 'scenescheme-asset-fetch' };

/** id -> [display name, category] */
const SET = {
  Sofa_01: ['Sofa', 'seating'],
  ArmChair_01: ['Armchair', 'seating'],
  Ottoman_01: ['Ottoman', 'seating'],
  dining_chair_02: ['Dining chair', 'seating'],
  WoodenChair_01: ['Wooden chair', 'seating'],
  CoffeeTable_01: ['Coffee table', 'tables'],
  dining_table: ['Dining table', 'tables'],
  side_table_01: ['Side table', 'tables'],
  ClassicNightstand_01: ['Nightstand', 'tables'],
  old_bed_frame: ['Bed frame', 'bedroom'],
  wooden_bookshelf_worn: ['Bookshelf', 'storage'],
  drawer_cabinet: ['Drawer cabinet', 'storage'],
  modern_wooden_cabinet: ['Wooden cabinet', 'storage'],
  painted_wooden_shelves: ['Shelves', 'storage'],
  Television_01: ['Television', 'electronics'],
  desk_lamp_arm_01: ['Desk lamp', 'lighting'],
  potted_plant_01: ['Potted plant', 'decor'],
  ceramic_vase_01: ['Ceramic vase', 'decor'],
};

const get = async (url, as = 'json') => {
  const r = await fetch(url, { headers: UA });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return as === 'json' ? r.json() : Buffer.from(await r.arrayBuffer());
};

/** Keep downloaded paths inside the asset folder. */
const safeJoin = (base, rel) => {
  const p = resolve(base, normalize(rel));
  if (!p.startsWith(base + sep)) throw new Error(`unsafe path ${rel}`);
  return p;
};

const catalog = [];
let bytes = 0;
for (const [id, [name, category]] of Object.entries(SET)) {
  const [info, files] = await Promise.all([get(`https://api.polyhaven.com/info/${id}`), get(`https://api.polyhaven.com/files/${id}`)]);
  const g = files.gltf?.['1k']?.gltf;
  if (!g) {
    console.warn(`skip ${id}: no 1k glTF`);
    continue;
  }
  const dir = resolve(ROOT, id);
  mkdirSync(dir, { recursive: true });
  const main = `${id}.gltf`;
  const todo = [[main, g.url], ...Object.entries(g.include ?? {}).map(([rel, f]) => [rel, f.url])];
  for (const [rel, url] of todo) {
    const out = safeJoin(dir, rel);
    if (!existsSync(out)) {
      mkdirSync(dirname(out), { recursive: true });
      const buf = await get(url, 'buf');
      writeFileSync(out, buf);
      bytes += buf.length;
    }
  }
  const thumb = resolve(dir, 'thumb.webp');
  if (!existsSync(thumb)) {
    const buf = await get(`https://cdn.polyhaven.com/asset_img/thumbs/${id}.png?width=256&height=256&format=webp`, 'buf');
    writeFileSync(thumb, buf);
    bytes += buf.length;
  }
  catalog.push({
    id: `polyhaven:${id}`,
    name,
    category,
    url: `assets/polyhaven/${id}/${main}`,
    thumb: `assets/polyhaven/${id}/thumb.webp`,
    // Poly Haven publishes real-world dimensions in millimetres (x, y, z)
    dimensions: info.dimensions ? info.dimensions.map((v) => Math.round(v) / 1000) : null,
    license: 'CC0-1.0',
    authors: Object.keys(info.authors ?? {}),
    source: `https://polyhaven.com/a/${id}`,
  });
  console.log(`${id}: ok`);
}
writeFileSync(resolve(ROOT, 'catalog.json'), JSON.stringify({ source: 'Poly Haven', license: 'CC0-1.0', assets: catalog }, null, 2));
console.log(`done: ${catalog.length} assets, ${(bytes / 1e6).toFixed(1)} MB downloaded`);
