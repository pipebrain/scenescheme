// Copies three.js' Draco and Basis (KTX2) decoders into public/libs so uploaded
// compressed glTF models can be decoded. Runs before dev and build.
import { cpSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const libs = resolve(root, 'node_modules/three/examples/jsm/libs');
for (const [from, to, files] of [
  ['draco/gltf', 'draco', ['draco_decoder.js', 'draco_decoder.wasm', 'draco_wasm_wrapper.js']],
  ['basis', 'basis', ['basis_transcoder.js', 'basis_transcoder.wasm']],
]) {
  const dest = resolve(root, 'public/libs', to);
  mkdirSync(dest, { recursive: true });
  for (const f of files) cpSync(resolve(libs, from, f), resolve(dest, f));
}
console.log('decoders copied to public/libs');
