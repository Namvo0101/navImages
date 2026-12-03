import { readFile, appendFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const base = new URL(process.env.PAGE_URL);
if (base.protocol !== 'https:' || base.username || base.password || base.hostname !== 'namvo0101.github.io') {
  throw new Error('Địa chỉ Pages không hợp lệ.');
}
if (!base.pathname.endsWith('/')) base.pathname += '/';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const paths = ['index.html', 'images.json', 'styles.css', 'app.js', 'gallery-data.mjs'];
const builtFiles = await Promise.all(paths.map(path => readFile(`_site/${path}`)));
const version = builtFiles[0].toString('utf8').match(/src="\.\/app\.js\?v=([a-f0-9]{16})"/)?.[1];
if (!version) throw new Error('Bản build thiếu mã phiên bản của giao diện.');
const expectedDigests = builtFiles.map(digest);

let verified = false;
for (let attempt = 0; attempt < 12; attempt++) {
  try {
    const matches = await Promise.all(paths.map(async (path, index) => {
      const url = new URL(path === 'index.html' ? '' : path, base);
      if (path === 'index.html' || path === 'images.json') {
        url.searchParams.set('verify', `${process.env.GITHUB_RUN_ID || Date.now()}-${attempt}`);
      } else {
        url.searchParams.set('v', version);
      }
      const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
      return response.ok && digest(Buffer.from(await response.arrayBuffer())) === expectedDigests[index];
    }));
    if (matches.every(Boolean)) { verified = true; break; }
  } catch { /* A deployment or CDN may take a moment to become visible. */ }
  if (attempt < 11) await delay(5000);
}
if (!verified) throw new Error('Chưa xác nhận được dữ liệu và giao diện mới trên URL gallery. Kiểm tra Pages và chạy lại workflow.');
console.log(`Đã đồng bộ và xuất bản thành công: ${base.href}`);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY,
  `## Nav Images\n\nĐã kiểm tra dữ liệu và giao diện mới tại [Mở gallery](${base.href}).\n\n${JSON.parse(builtFiles[1].toString('utf8')).images.length} ảnh.\n`);
