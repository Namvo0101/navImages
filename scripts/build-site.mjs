import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, copyFile, readdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateGallery } from '../gallery-data.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = resolve(root, '_site');
validateGallery(JSON.parse(await readFile(resolve(root, 'images.json'), 'utf8')));
await mkdir(resolve(output, 'assets'), { recursive: true });

const [html, css, app, galleryData] = await Promise.all(
  ['index.html', 'styles.css', 'app.js', 'gallery-data.mjs'].map(path => readFile(resolve(root, path), 'utf8')),
);
const version = createHash('sha256').update(JSON.stringify([css, app, galleryData])).digest('hex').slice(0, 16);
// A new HTML page must load the matching styles and modules even if the browser cached their old URLs.
const publishedHtml = html
  .replace('./styles.css"', `./styles.css?v=${version}"`)
  .replace('./app.js"', `./app.js?v=${version}"`);
const publishedApp = app.replace("'./gallery-data.mjs'", `'./gallery-data.mjs?v=${version}'`);
await Promise.all([
  writeFile(resolve(output, 'index.html'), publishedHtml),
  writeFile(resolve(output, 'app.js'), publishedApp),
  writeFile(resolve(output, 'styles.css'), css),
  writeFile(resolve(output, 'gallery-data.mjs'), galleryData),
]);

// Publish only gallery files. Scripts, tests, workflow configuration and docs stay out of the site.
for (const path of ['images.json', '.nojekyll']) {
  await copyFile(resolve(root, path), resolve(output, path));
}
for (const file of await readdir(resolve(root, 'assets'), { withFileTypes: true })) {
  if (file.isFile()) await copyFile(resolve(root, 'assets', file.name), resolve(output, 'assets', file.name));
}
console.log('Gallery đã sẵn sàng trong _site/.');
