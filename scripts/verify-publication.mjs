import { readFile, appendFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const base = new URL(process.env.PAGE_URL);
if (base.protocol !== 'https:' || base.username || base.password || base.hostname !== 'namvo0101.github.io') {
  throw new Error('Địa chỉ Pages không hợp lệ.');
}
if (!base.pathname.endsWith('/')) base.pathname += '/';
const expected = await readFile('images.json');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
let verified = false;
for (let attempt = 0; attempt < 12; attempt++) {
  try {
    const json = new URL('images.json', base);
    json.searchParams.set('verify', `${process.env.GITHUB_RUN_ID || Date.now()}-${attempt}`);
    const response = await fetch(json, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    const actual = Buffer.from(await response.arrayBuffer());
    if (response.ok && digest(actual) === digest(expected)) {
      const home = await fetch(base, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
      if (home.ok && (await home.text()).includes('<title>Nav Images</title>')) { verified = true; break; }
    }
  } catch { /* A deployment or CDN may take a moment to become visible. */ }
  if (attempt < 11) await delay(5000);
}
if (!verified) throw new Error('Chưa xác nhận được dữ liệu mới trên URL gallery. Kiểm tra Pages và chạy lại workflow.');
console.log(`Đã đồng bộ và xuất bản thành công: ${base.href}`);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY,
  `## Nav Images\n\nĐã đồng bộ và kiểm tra dữ liệu mới tại [Mở gallery](${base.href}).\n\n${JSON.parse(expected.toString('utf8')).images.length} ảnh.\n`);
