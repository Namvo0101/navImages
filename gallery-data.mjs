const ID_PATTERN = /^[A-Za-z0-9_-]{10,200}$/;

export function isImageUrl(value, id) {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port
      && url.hostname === 'lh3.googleusercontent.com' && url.pathname === `/d/${id}`;
  } catch { return false; }
}

export function validateGallery(data) {
  if (!data || data.schemaVersion !== 1 || !Array.isArray(data.images)) {
    throw new Error('Danh sách ảnh không đúng định dạng.');
  }
  if (data.syncedAt !== null && (typeof data.syncedAt !== 'string' || !Number.isFinite(Date.parse(data.syncedAt)))) {
    throw new Error('Thời điểm đồng bộ không hợp lệ.');
  }
  if (data.syncedAt === null && data.images.length) throw new Error('Danh sách chưa có thời điểm đồng bộ.');
  if (data.syncRunNumber !== undefined && (!Number.isSafeInteger(data.syncRunNumber) || data.syncRunNumber < 1)) {
    throw new Error('Số thứ tự đồng bộ không hợp lệ.');
  }
  const ids = new Set();
  for (const item of data.images) {
    if (!item || typeof item.id !== 'string' || !ID_PATTERN.test(item.id) || ids.has(item.id)
      || typeof item.name !== 'string' || !item.name.trim()
      || typeof item.mimeType !== 'string' || !item.mimeType.startsWith('image/')
      || !isImageUrl(item.imageUrl, item.id)
      || (item.modifiedTime !== undefined && (typeof item.modifiedTime !== 'string' || !Number.isFinite(Date.parse(item.modifiedTime))))) {
      throw new Error('Thông tin của một ảnh không hợp lệ.');
    }
    ids.add(item.id);
  }
  return data;
}

export function searchText(value) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLocaleLowerCase('vi');
}

export function selectImages(images, query, sort = 'recent') {
  const text = searchText(query.trim());
  const result = images.filter(item => searchText(item.name).includes(text));
  if (sort === 'name') result.sort((a, b) => a.name.localeCompare(b.name, 'vi', { numeric: true }) || a.id.localeCompare(b.id));
  return result;
}
