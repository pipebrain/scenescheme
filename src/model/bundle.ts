// Project files. A project without images saves as plain JSON
// (name.scan2scene.json); with photos or materials it saves as a zip bundle
// (name.scan2scene) holding project.json and images/<id>.jpg. Both open.
import { imageBlob, putImage } from './images';
import { parseProject } from './persist';
import type { Project } from './types';
import { isZip, readZip, writeZip, type ZipEntry } from './zip';

export interface SavedProject {
  blob: Blob;
  fileName: string;
  /** Photos the project uses that this browser no longer has (left out). */
  missing: string[];
}

export async function saveBundle(p: Project): Promise<SavedProject> {
  const safe = (p.name || 'project').replace(/[^\w\- ]+/g, '').trim() || 'project';
  const json = JSON.stringify(p, null, 2);
  // Every image the project uses, with a name for each (for the "missing" list).
  const images = new Map<string, string>();
  for (const w of p.wallImages) if (!images.has(w.imageId)) images.set(w.imageId, w.name);
  for (const m of p.materials ?? []) if (!images.has(m.imageId)) images.set(m.imageId, m.name);
  for (const f of p.features ?? []) if (f.image && !images.has(f.image.imageId)) images.set(f.image.imageId, f.name);
  for (const f of p.features ?? []) if (f.relief && !images.has(f.relief.heightId)) images.set(f.relief.heightId, `${f.name} (relief)`);
  if (p.sky?.imageId && !images.has(p.sky.imageId)) images.set(p.sky.imageId, p.sky.name || 'Sky');
  if (!images.size) {
    return { blob: new Blob([json], { type: 'application/json' }), fileName: `${safe}.scan2scene.json`, missing: [] };
  }
  const entries: ZipEntry[] = [{ name: 'project.json', data: new TextEncoder().encode(json) }];
  const missing: string[] = [];
  for (const [id, name] of images) {
    const b = await imageBlob(id);
    if (b) entries.push({ name: `images/${id}.${b.type === 'image/png' ? 'png' : 'jpg'}`, data: new Uint8Array(await b.arrayBuffer()) });
    else missing.push(name);
  }
  return { blob: writeZip(entries), fileName: `${safe}.scan2scene`, missing };
}

/** Open a .scan2scene bundle or a .json project; a bundle's photos go into browser storage. */
export async function openBundle(file: Blob): Promise<Project> {
  const buf = await file.arrayBuffer();
  if (!isZip(buf)) return parseProject(new TextDecoder().decode(buf));
  const entries = await readZip(buf);
  const pj = entries.find((e) => e.name === 'project.json' || e.name.endsWith('/project.json'));
  if (!pj) throw new Error('This zip has no project.json: not a SceneScheme project.');
  const project = parseProject(new TextDecoder().decode(pj.data));
  for (const e of entries) {
    const m = /(?:^|\/)images\/([\w-]+)\.(jpe?g|png)$/i.exec(e.name);
    if (m) await putImage(m[1], new Blob([e.data as BlobPart], { type: m[2].toLowerCase() === 'png' ? 'image/png' : 'image/jpeg' }));
  }
  return project;
}
