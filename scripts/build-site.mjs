import { readFile, mkdir, copyFile, readdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateGallery } from '../gallery-data.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = resolve(root, '_site');
validateGallery(JSON.parse(await readFile(resolve(root, 'images.json'), 'utf8')));
await mkdir(resolve(output, 'assets'), { recursive: true });
// Publish only gallery files. Scripts, tests, workflow configuration and docs stay out of the site.
for (const path of ['index.html', 'styles.css', 'app.js', 'gallery-data.mjs', 'images.json', '.nojekyll']) {
  await copyFile(resolve(root, path), resolve(output, path));
}
for (const file of await readdir(resolve(root, 'assets'), { withFileTypes: true })) {
  if (file.isFile()) await copyFile(resolve(root, 'assets', file.name), resolve(output, 'assets', file.name));
}
console.log('Gallery đã sẵn sàng trong _site/.');
