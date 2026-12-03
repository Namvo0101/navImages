import { readFile, writeFile, rename, unlink, mkdir, appendFile } from 'node:fs/promises';
import { dirname, basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { validateGallery } from '../gallery-data.mjs';

const ID_PATTERN = /^[A-Za-z0-9_-]{10,200}$/;
const KEY_PATTERN = /^[A-Za-z0-9_-]{1,200}$/;
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const RETRY_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'backendError']);

export class SyncError extends Error {}

export function parseFolder(value, resourceKey = '') {
  if (typeof value !== 'string' || typeof resourceKey !== 'string') throw new SyncError('Thiếu ID thư mục Drive.');
  let id = value.trim();
  let key = resourceKey.trim();
  if (id.startsWith('https://')) {
    let url;
    try { url = new URL(id); } catch { throw new SyncError('Link thư mục Drive không hợp lệ.'); }
    if (url.hostname !== 'drive.google.com' || url.username || url.password || url.port) throw new SyncError('Chỉ nhận link thư mục tại drive.google.com.');
    const match = url.pathname.match(/^\/drive(?:\/u\/\d+)?\/folders\/([A-Za-z0-9_-]{10,200})\/?$/);
    if (!match) throw new SyncError('Link phải trỏ đến một thư mục Google Drive.');
    if (url.searchParams.getAll('resourcekey').length > 1) throw new SyncError('Link chứa nhiều resourcekey.');
    id = match[1];
    const urlKey = url.searchParams.get('resourcekey') || '';
    if (key && urlKey && key !== urlKey) throw new SyncError('Resource key không khớp với link thư mục.');
    key ||= urlKey;
  }
  if (!ID_PATTERN.test(id)) throw new SyncError('ID thư mục không hợp lệ. Chỉ nhận chữ, số, dấu gạch ngang và gạch dưới.');
  if (key && !KEY_PATTERN.test(key)) throw new SyncError('Resource key không hợp lệ.');
  return { id, resourceKey: key };
}

export function createDriveClient({ apiKey, fetchImpl = fetch, sleep = delay }) {
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new SyncError('Thiếu secret GOOGLE_DRIVE_API_KEY.');
  const key = apiKey.trim();
  return async function request(path, params, resource = null) {
    const url = new URL(`https://www.googleapis.com/drive/v3/${path}`);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, String(value));
    const headers = { Accept: 'application/json', 'X-Goog-Api-Key': key };
    if (resource?.resourceKey) headers['X-Goog-Drive-Resource-Keys'] = `${resource.id}/${resource.resourceKey}`;
    for (let attempt = 0; attempt < 4; attempt++) {
      let response;
      try {
        response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(30000) });
      } catch {
        if (attempt < 3) { await sleep(500 * (2 ** attempt)); continue; }
        throw new SyncError('Không kết nối được Google Drive API sau nhiều lần thử.');
      }
      let body;
      try { body = await response.json(); } catch {
        if (response.status >= 500 && attempt < 3) { await sleep(500 * (2 ** attempt)); continue; }
        throw new SyncError('Google Drive API trả về dữ liệu không phải JSON hợp lệ.');
      }
      if (response.ok) {
        if (!body || typeof body !== 'object' || Array.isArray(body) || body.error) throw new SyncError('Phản hồi Google Drive API không hợp lệ.');
        return body;
      }
      const reason = body?.error?.errors?.[0]?.reason;
      if ((response.status === 429 || response.status >= 500 || RETRY_REASONS.has(reason)) && attempt < 3) {
        await sleep(500 * (2 ** attempt));
        continue;
      }
      // Never print the raw URL, headers, or API response: they could include credentials.
      const explanations = {
        400: 'Kiểm tra API key, ID thư mục và cấu hình Drive API.',
        401: 'API key không được chấp nhận.',
        403: 'Kiểm tra Drive API đã bật, giới hạn API key, quyền chia sẻ và hạn mức.',
        404: 'Không tìm thấy thư mục hoặc không có quyền xem bằng liên kết.',
        429: 'Google Drive đang giới hạn số yêu cầu. Hãy thử lại sau.',
      };
      throw new SyncError(`Drive API lỗi HTTP ${response.status}. ${explanations[response.status] || 'Dịch vụ chưa sẵn sàng; hãy thử lại sau.'}`);
    }
  };
}

export function toImage(file) {
  if (!file || typeof file !== 'object' || typeof file.mimeType !== 'string') throw new SyncError('Một file trong phản hồi Drive thiếu MIME type.');
  if (!file.mimeType.startsWith('image/')) return null;
  if (typeof file.id !== 'string' || !ID_PATTERN.test(file.id) || typeof file.name !== 'string' || !file.name.trim()
    || typeof file.modifiedTime !== 'string' || !Number.isFinite(Date.parse(file.modifiedTime))) {
    throw new SyncError('Một file ảnh thiếu ID, tên hoặc thời điểm cập nhật hợp lệ.');
  }
  const url = new URL(`https://lh3.googleusercontent.com/d/${file.id}`);
  if (file.resourceKey) {
    if (typeof file.resourceKey !== 'string' || !KEY_PATTERN.test(file.resourceKey)) throw new SyncError('Resource key của ảnh không hợp lệ.');
    url.searchParams.set('resourcekey', file.resourceKey);
  }
  const item = { id: file.id, name: file.name, mimeType: file.mimeType, modifiedTime: file.modifiedTime, imageUrl: url.href };
  const { width, height } = file.imageMediaMetadata || {};
  if (Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0) {
    item.width = width;
    item.height = height;
  }
  return item;
}

export async function collectImages(request, folder) {
  const metadata = await request(`files/${folder.id}`, {
    fields: 'id,mimeType,trashed,capabilities(canListChildren)', supportsAllDrives: true,
  }, folder);
  if (metadata.id !== folder.id || metadata.mimeType !== FOLDER_MIME || metadata.trashed === true) {
    throw new SyncError('ID không trỏ đến một thư mục Drive đang hoạt động.');
  }
  if (metadata.capabilities?.canListChildren === false) throw new SyncError('Không có quyền đọc danh sách trong thư mục.');
  const images = new Map();
  const tokens = new Set();
  let pageToken;
  do {
    const params = {
      q: `'${folder.id}' in parents and trashed = false and mimeType contains 'image/'`,
      fields: 'nextPageToken,incompleteSearch,files(id,name,mimeType,modifiedTime,resourceKey,imageMediaMetadata(width,height))',
      pageSize: 1000,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    };
    if (pageToken) params.pageToken = pageToken;
    const page = await request('files', params, folder);
    if (page.incompleteSearch === true) throw new SyncError('Drive báo danh sách chưa đầy đủ; giữ nguyên dữ liệu cũ.');
    if (!Array.isArray(page.files)) throw new SyncError('Drive không trả về một danh sách file hợp lệ.');
    for (const file of page.files) {
      const item = toImage(file);
      if (item) images.set(item.id, item);
    }
    pageToken = page.nextPageToken;
    if (pageToken !== undefined && (typeof pageToken !== 'string' || !pageToken.trim())) throw new SyncError('Mã phân trang không hợp lệ.');
    if (pageToken && tokens.has(pageToken)) throw new SyncError('Drive trả về mã phân trang lặp; danh sách có thể chưa đầy đủ.');
    if (pageToken) tokens.add(pageToken);
  } while (pageToken);
  const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  return [...images.values()].sort((a, b) => Date.parse(b.modifiedTime) - Date.parse(a.modifiedTime)
    || compare(a.name, b.name) || compare(a.id, b.id));
}

export async function readPrevious(output) {
  try { return validateGallery(JSON.parse(await readFile(output, 'utf8'))); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new SyncError('images.json hiện tại không hợp lệ; cần kiểm tra trước khi thay thế.');
  }
}

export async function atomicWrite(output, data) {
  validateGallery(data);
  const content = `${JSON.stringify(data, null, 2)}\n`;
  validateGallery(JSON.parse(content));
  await mkdir(dirname(output), { recursive: true });
  const temporary = resolve(dirname(output), `.${basename(output)}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, content, { encoding: 'utf8', flag: 'wx' });
    await rename(temporary, output);
  } finally { await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
}

export async function synchronize({ folderInput, resourceKey = '', apiKey, output = 'images.json', runNumber,
  fetchImpl, sleep, now = () => new Date() }) {
  const folder = parseFolder(folderInput, resourceKey);
  const target = resolve(output);
  const previous = await readPrevious(target);
  let sequence;
  if (runNumber !== undefined && runNumber !== '') {
    if (!/^\d+$/.test(String(runNumber)) || !Number.isSafeInteger(Number(runNumber)) || Number(runNumber) < 1) {
      throw new SyncError('Số thứ tự workflow không hợp lệ.');
    }
    sequence = Number(runNumber);
    if ((previous?.syncRunNumber || 0) > sequence) return { skipped: true, data: previous };
  }
  const request = createDriveClient({ apiKey, fetchImpl, sleep });
  const images = await collectImages(request, folder);
  const data = { schemaVersion: 1, syncedAt: now().toISOString(), ...(sequence ? { syncRunNumber: sequence } : {}), images };
  await atomicWrite(target, data);
  return { skipped: false, data };
}

async function main() {
  const requestId = process.env.REQUEST_ID || '';
  if (requestId && !/^[A-Za-z0-9_.:-]{1,100}$/.test(requestId)) throw new SyncError('request_id chỉ được chứa chữ, số, dấu chấm, gạch ngang, gạch dưới hoặc dấu hai chấm (tối đa 100 ký tự).');
  const result = await synchronize({
    folderInput: process.env.DRIVE_FOLDER_ID,
    resourceKey: process.env.DRIVE_RESOURCE_KEY || '',
    apiKey: process.env.GOOGLE_DRIVE_API_KEY,
    output: process.env.IMAGES_OUTPUT || 'images.json',
    runNumber: process.env.GITHUB_RUN_NUMBER,
  });
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `skipped=${result.skipped}\n`);
  console.log(result.skipped ? 'Bỏ qua yêu cầu cũ vì đã có dữ liệu từ một yêu cầu mới hơn.'
    : `Đã tạo danh sách ${result.data.images.length} ảnh. Đang chờ xuất bản gallery.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error instanceof SyncError ? error.message : 'Đồng bộ thất bại. Dữ liệu đã xuất bản được giữ nguyên.');
    process.exitCode = 1;
  });
}
