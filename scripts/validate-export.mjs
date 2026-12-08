// Validate an exported .glb / .gltf with the Khronos glTF validator, then load it
// back with three.js and print the node tree with its extras.
//   node scripts/validate-export.mjs path/to/scene.glb
import { readFileSync } from 'node:fs';
import validator from 'gltf-validator';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// Node has no ProgressEvent; three's FileLoader fires one while reading data: URIs.
globalThis.ProgressEvent ??= class extends Event {
  constructor(type, init = {}) {
    super(type);
    Object.assign(this, init);
  }
};

const file = process.argv[2];
if (!file) {
  console.error('usage: node scripts/validate-export.mjs <file.glb|file.gltf>');
  process.exit(2);
}
const bytes = new Uint8Array(readFileSync(file));
const report = await validator.validateBytes(bytes, { maxIssues: 50 });
const { numErrors, numWarnings, numInfos, messages } = report.issues;
console.log(`validator: ${numErrors} errors, ${numWarnings} warnings, ${numInfos} infos`);
for (const m of messages) console.log(`  [${['error', 'warning', 'info', 'hint'][m.severity]}] ${m.code} ${m.pointer ?? ''}: ${m.message}`);
const info = report.info;
console.log(`info: ${info.totalVertexCount} vertices, ${info.totalTriangleCount} triangles, ${info.drawCallCount} draw calls, materials ${info.materialCount}`);

// Node can't decode images; the tree dump doesn't need them.
const loader = new GLTFLoader().register((parser) => {
  parser.loadTexture = () => Promise.resolve(null);
  return { name: 'skip-textures' };
});
const gltf = await new Promise((res, rej) =>
  loader.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '', res, rej),
);
const walk = (o, d = 0) => {
  const kind = o.isMesh ? `mesh ${o.material?.name ?? ''}` : o.isPoints ? 'points' : 'node';
  const extras = Object.keys(o.userData).length ? ' ' + JSON.stringify(o.userData).slice(0, 140) : '';
  console.log(`${'  '.repeat(d)}- ${o.name || '(unnamed)'} [${kind}]${extras}`);
  o.children.forEach((c) => walk(c, d + 1));
};
walk(gltf.scene);
process.exit(numErrors ? 1 : 0);
