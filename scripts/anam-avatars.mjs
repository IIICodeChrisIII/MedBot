// Anam avatars for the patient faces (needs ANAM_API_KEY in .env; the key is never printed).
//   node scripts/anam-avatars.mjs list [search]          stock and own avatars: id, name, tags, description
//   node scripts/anam-avatars.mjs create <name> <image>  a new one-shot avatar from one portrait photo (JPEG/PNG/WebP)
// Put the chosen ids into src/server/avatar.ts (AVATARS).
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'dotenv';

const env = parse(readFileSync('.env'));
const key = env.ANAM_API_KEY?.trim();
if (!key) {
  console.error('No ANAM_API_KEY in .env');
  process.exit(1);
}
const base = (env.ANAM_API_BASE?.trim() || 'https://api.anam.ai').replace(/\/$/, '');
const [cmd = 'list', ...rest] = process.argv.slice(2);

if (cmd === 'list') {
  const search = rest.join(' ');
  const all = [];
  for (let page = 1; page <= 20; page++) {
    const q = new URLSearchParams({ page: String(page), perPage: '100', ...(search ? { search } : {}) });
    const r = await fetch(`${base}/v1/avatars?${q}`, { headers: { Authorization: `Bearer ${key}` } });
    const text = await r.text();
    if (!r.ok) {
      console.error(`HTTP ${r.status}: ${text.slice(0, 300)}`);
      process.exit(1);
    }
    const j = JSON.parse(text);
    const list = Array.isArray(j) ? j : (j.data ?? j.avatars ?? []);
    all.push(...list);
    if (list.length < 100) break;
  }
  const file = path.join('sessions', 'anam-avatars.json');
  try {
    writeFileSync(file, JSON.stringify(all, null, 2));
  } catch {
    /* sessions/ may not exist */
  }
  console.log(`${all.length} avatars${search ? ` matching "${search}"` : ''} (full list in ${file})\n`);
  for (const a of all) {
    const tags = (a.displayTags ?? a.tags ?? []).join(', ');
    const desc = String(a.description ?? '').replace(/\s+/g, ' ').slice(0, 140);
    console.log(`${a.id}  ${a.displayName ?? a.name ?? '?'}${a.variantName ? ` (${a.variantName})` : ''}  [${a.renderStyle ?? ''}] ${tags}\n    ${desc}`);
  }
} else if (cmd === 'create') {
  const [name, image] = rest;
  if (!name || !image) {
    console.error('usage: node scripts/anam-avatars.mjs create <name> <image>');
    process.exit(1);
  }
  const type = /\.png$/i.test(image) ? 'image/png' : /\.webp$/i.test(image) ? 'image/webp' : 'image/jpeg';
  const form = new FormData();
  form.append('displayName', name);
  form.append('imageFile', new Blob([readFileSync(image)], { type }), path.basename(image));
  const r = await fetch(`${base}/v1/avatars`, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form });
  const text = await r.text();
  if (!r.ok) {
    console.error(`HTTP ${r.status}: ${text.slice(0, 400)}`);
    process.exit(1);
  }
  const a = JSON.parse(text);
  console.log(`created ${a.id ?? '?'}  ${a.displayName ?? name}`);
} else {
  console.error(`unknown command ${cmd}`);
  process.exit(1);
}
