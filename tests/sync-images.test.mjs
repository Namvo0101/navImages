import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseFolder, createDriveClient, collectImages, synchronize, toImage } from '../scripts/sync-images.mjs';
import { validateGallery, selectImages } from '../gallery-data.mjs';

const folder = { id: 'folder_1234567890', resourceKey: '' };
const metadata = { id: folder.id, mimeType: 'application/vnd.google-apps.folder', trashed: false };
const image = (id = 'image_1234567890', name = 'Ảnh minh họa.png', date = '2026-12-03T00:00:00Z') => ({
  id, name, mimeType: 'image/png', modifiedTime: date, imageMediaMetadata: { width: 1920, height: 1080 },
});
const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const queuedFetch = responses => async () => {
  if (!responses.length) throw new Error('Unexpected request');
  const next = responses.shift();
  if (next instanceof Error) throw next;
  return next;
};
const published = { schemaVersion: 1, syncedAt: '2026-12-01T00:00:00.000Z', images: [toImage(image())] };

async function outputFile(t, initial = published) {
  const directory = await mkdtemp(join(tmpdir(), 'nav-images-test-'));
  const output = join(directory, 'images.json');
  if (initial !== null) await writeFile(output, JSON.stringify(initial));
  t.after(async () => {
    for (const file of await readdir(directory)) await unlink(join(directory, file));
    await rmdir(directory);
  });
  return output;
}

test('parse ID, folder links and preserve resource keys', () => {
  assert.deepEqual(parseFolder(` https://drive.google.com/drive/folders/${folder.id}?usp=drive_link&resourcekey=0-test `), { id: folder.id, resourceKey: '0-test' });
  assert.deepEqual(parseFolder(`https://drive.google.com/drive/u/0/folders/${folder.id}`), folder);
  assert.deepEqual(parseFolder(folder.id), folder);
});

test('reject foreign URLs, file links, injection, duplicate and conflicting keys', () => {
  for (const input of ['https://example.com/drive/folders/folder_1234567890', 'https://drive.google.com/file/d/image_1234567890/view', "abc' or trashed=false", 'http://drive.google.com/drive/folders/folder_1234567890']) {
    assert.throws(() => parseFolder(input));
  }
  assert.throws(() => parseFolder(`https://drive.google.com/drive/folders/${folder.id}?resourcekey=a&resourcekey=b`));
  assert.throws(() => parseFolder(`https://drive.google.com/drive/folders/${folder.id}?resourcekey=a`, 'b'));
});

test('read all pages including an empty intermediate page and order consistently', async () => {
  const calls = [];
  const answers = [metadata, { files: [image('image_older_1234', 'z.png', '2026-01-01T00:00:00Z')], nextPageToken: 'second' },
    { files: [], nextPageToken: 'third' }, { files: [image('image_newer_1234', 'a.png')] }];
  const result = await collectImages(async (path, params) => { calls.push({ path, params }); return answers.shift(); }, folder);
  assert.equal(calls.length, 4);
  assert.equal(calls[2].params.pageToken, 'second');
  assert.equal(calls[3].params.pageToken, 'third');
  assert.match(calls[1].params.q, /trashed = false/);
  assert.deepEqual(result.map(item => item.id), ['image_newer_1234', 'image_older_1234']);
});

test('filter non-image files and deduplicate repeated file IDs', async () => {
  const answers = [metadata, { files: [image(), image(), { mimeType: 'application/pdf' }] }];
  assert.equal((await collectImages(async () => answers.shift(), folder)).length, 1);
});

test('tie-breaking is deterministic for equal timestamps', async () => {
  const answers = [metadata, { files: [image('image_zzzz_1234', 'b.png'), image('image_aaaa_1234', 'a.png'), image('image_bbbb_1234', 'a.png')] }];
  assert.deepEqual((await collectImages(async () => answers.shift(), folder)).map(item => item.id), ['image_aaaa_1234', 'image_bbbb_1234', 'image_zzzz_1234']);
});

test('reject unreadable folders, files masquerading as folders and trashed folders', async () => {
  for (const value of [{ ...metadata, capabilities: { canListChildren: false } }, { ...metadata, mimeType: 'image/png' }, { ...metadata, trashed: true }]) {
    await assert.rejects(collectImages(async () => value, folder));
  }
});

test('reject partial search, missing arrays and repeated page tokens', async () => {
  for (const page of [{ files: [], incompleteSearch: true }, {}]) {
    const answers = [metadata, page];
    await assert.rejects(collectImages(async () => answers.shift(), folder));
  }
  const answers = [metadata, { files: [], nextPageToken: 'repeat' }, { files: [], nextPageToken: 'repeat' }];
  await assert.rejects(collectImages(async () => answers.shift(), folder), /phân trang lặp/);
});

test('image URL matches NAV Book and carries resource key when present', () => {
  assert.equal(toImage(image()).imageUrl, 'https://lh3.googleusercontent.com/d/image_1234567890');
  assert.equal(new URL(toImage({ ...image(), resourceKey: '0-key' }).imageUrl).searchParams.get('resourcekey'), '0-key');
  assert.throws(() => toImage({ ...image(), modifiedTime: 'bad-date' }));
  assert.throws(() => toImage({ ...image(), resourceKey: 'bad/key' }));
});

test('API key stays in a header; folder resource key uses Drive resource header', async () => {
  const client = createDriveClient({ apiKey: 'test-secret', fetchImpl: async (url, options) => {
    assert.equal(url.searchParams.has('key'), false);
    assert.equal(options.headers['X-Goog-Api-Key'], 'test-secret');
    assert.equal(options.headers['X-Goog-Drive-Resource-Keys'], `${folder.id}/0-key`);
    return jsonResponse(metadata);
  } });
  await client(`files/${folder.id}`, {}, { ...folder, resourceKey: '0-key' });
});

test('retry rate limits and transient network failures', async () => {
  let sleeps = 0;
  const client = createDriveClient({ apiKey: 'test', sleep: async () => { sleeps++; }, fetchImpl: queuedFetch([
    new Error('network'), jsonResponse({ error: {} }, 429), jsonResponse(metadata),
  ]) });
  assert.deepEqual(await client('files', {}), metadata);
  assert.equal(sleeps, 2);
});

test('do not retry permission errors or leak response body credentials', async () => {
  let calls = 0;
  const client = createDriveClient({ apiKey: 'sensitive-key', sleep: async () => assert.fail('No retry expected'), fetchImpl: async () => {
    calls++;
    return jsonResponse({ error: { message: 'sensitive-key must not appear', errors: [{ reason: 'forbidden' }] } }, 403);
  } });
  await assert.rejects(client('files', {}), error => error.message.includes('403') && !error.message.includes('sensitive-key'));
  assert.equal(calls, 1);
});

test('missing secret fails before making API calls', () => {
  assert.throws(() => createDriveClient({ apiKey: '' }), /GOOGLE_DRIVE_API_KEY/);
});

test('successful empty folder replaces the previous gallery with an empty list', async t => {
  const output = await outputFile(t);
  const result = await synchronize({ folderInput: folder.id, apiKey: 'test', output,
    fetchImpl: queuedFetch([jsonResponse(metadata), jsonResponse({ files: [] })]), now: () => new Date('2026-12-03T06:00:00Z') });
  assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), { schemaVersion: 1, syncedAt: '2026-12-03T06:00:00.000Z', images: [] });
  assert.equal(result.skipped, false);
});

test('failure on a later page preserves the exact previous file', async t => {
  const output = await outputFile(t);
  const before = await readFile(output, 'utf8');
  await assert.rejects(synchronize({ folderInput: folder.id, apiKey: 'test', output,
    fetchImpl: queuedFetch([jsonResponse(metadata), jsonResponse({ files: [image()], nextPageToken: 'next' }), jsonResponse({ error: {} }, 403)]) }));
  assert.equal(await readFile(output, 'utf8'), before);
});

test('an incomplete search never publishes even if some files were returned', async t => {
  const output = await outputFile(t);
  const before = await readFile(output, 'utf8');
  await assert.rejects(synchronize({ folderInput: folder.id, apiKey: 'test', output,
    fetchImpl: queuedFetch([jsonResponse(metadata), jsonResponse({ files: [image()], incompleteSearch: true })]) }));
  assert.equal(await readFile(output, 'utf8'), before);
});

test('first sync creates a valid file with Vietnamese filenames preserved', async t => {
  const output = await outputFile(t, null);
  await synchronize({ folderInput: folder.id, apiKey: 'test', output, runNumber: 9,
    fetchImpl: queuedFetch([jsonResponse(metadata), jsonResponse({ files: [image()] })]) });
  const data = JSON.parse(await readFile(output, 'utf8'));
  assert.equal(data.images[0].name, 'Ảnh minh họa.png');
  assert.equal(data.syncRunNumber, 9);
  assert.equal('folderId' in data, false);
  assert.equal('downloadUrl' in data.images[0], false);
  assert.doesNotThrow(() => validateGallery(data));
});

test('older queued workflow cannot overwrite a newer completed sync', async t => {
  const output = await outputFile(t, { ...published, syncRunNumber: 12 });
  const before = await readFile(output, 'utf8');
  const result = await synchronize({ folderInput: folder.id, apiKey: 'test', output, runNumber: 11,
    fetchImpl: () => assert.fail('Stale requests must not access Drive') });
  assert.equal(result.skipped, true);
  assert.equal(await readFile(output, 'utf8'), before);
});

test('invalid image data cannot replace the previous published file', async t => {
  const output = await outputFile(t);
  const before = await readFile(output, 'utf8');
  await assert.rejects(synchronize({ folderInput: folder.id, apiKey: 'test', output,
    fetchImpl: queuedFetch([jsonResponse(metadata), jsonResponse({ files: [{ ...image(), id: '../bad' }] })]) }));
  assert.equal(await readFile(output, 'utf8'), before);
});

test('gallery rejects invalid schema, unsafe image URLs, duplicate IDs and invalid run markers', () => {
  assert.throws(() => validateGallery({ ...published, schemaVersion: 2 }));
  assert.throws(() => validateGallery({ ...published, images: [{ ...published.images[0], imageUrl: 'javascript:alert(1)' }] }));
  assert.throws(() => validateGallery({ ...published, images: [...published.images, ...published.images] }));
  assert.throws(() => validateGallery({ ...published, syncRunNumber: '12' }));
  assert.doesNotThrow(() => validateGallery({ schemaVersion: 1, syncedAt: null, images: [] }));
});

test('search ignores Vietnamese accents and preserves filenames as plain strings', () => {
  const items = [toImage(image('image_first_1234', 'Đồ thị doanh thu.png')), toImage(image('image_second_1234', '<img onerror=alert(1)>.png'))];
  assert.equal(selectImages(items, 'do thi')[0].name, 'Đồ thị doanh thu.png');
  assert.equal(selectImages(items, 'ONERROR')[0].name, '<img onerror=alert(1)>.png');
  assert.equal(selectImages(items, 'không có').length, 0);
});
