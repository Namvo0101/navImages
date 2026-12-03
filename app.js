import { validateGallery, selectImages } from './gallery-data.mjs';

const $ = id => document.getElementById(id);
const pageSize = 60;
let gallery = null;
let filtered = [];
let shown = 0;
let loading = false;
const number = new Intl.NumberFormat('vi-VN');

function showStatus(title, description) {
  $('status-panel').hidden = false;
  $('status-title').textContent = title;
  $('status-description').textContent = description;
}

function openPreview(item) {
  $('preview-name').textContent = item.name;
  $('preview-link').href = item.imageUrl;
  $('preview-error').hidden = true;
  $('preview-image').hidden = false;
  $('preview-image').alt = item.name;
  $('preview-image').onerror = () => {
    $('preview-image').hidden = true;
    $('preview-error').hidden = false;
  };
  $('preview-image').src = item.imageUrl;
  $('preview-dialog').showModal();
}

function createCard(item) {
  const card = document.createElement('article');
  card.className = 'image-card';
  const preview = document.createElement('button');
  preview.type = 'button';
  preview.className = 'image-preview';
  preview.setAttribute('aria-label', `Xem trước ${item.name}`);
  preview.addEventListener('click', () => openPreview(item));
  const img = document.createElement('img');
  img.alt = item.name;
  img.loading = 'lazy';
  img.decoding = 'async';
  img.referrerPolicy = 'no-referrer';
  const error = document.createElement('span');
  error.className = 'image-error';
  error.textContent = 'Không tải được ảnh. Hãy thử Mở ảnh hoặc kiểm tra quyền chia sẻ.';
  error.hidden = true;
  img.addEventListener('error', () => { img.hidden = true; error.hidden = false; }, { once: true });
  img.src = item.imageUrl;
  preview.append(img, error);

  const info = document.createElement('div');
  info.className = 'image-info';
  const name = document.createElement('h3');
  name.className = 'image-name';
  name.textContent = item.name;
  name.title = item.name;
  const meta = document.createElement('p');
  meta.className = 'image-meta';
  const dimensions = Number.isInteger(item.width) && Number.isInteger(item.height) && item.width > 0 && item.height > 0
    ? ` · ${item.width} × ${item.height}` : '';
  meta.textContent = `${item.mimeType.slice(6).toUpperCase()}${dimensions}`;
  const footer = document.createElement('div');
  footer.className = 'card-footer';
  const label = document.createElement('span');
  label.className = 'preview-label';
  label.textContent = 'Nhấn ảnh để xem lớn';
  const link = document.createElement('a');
  link.className = 'button button-secondary';
  link.textContent = 'Mở ảnh';
  link.href = item.imageUrl;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.setAttribute('aria-label', `Mở ảnh ${item.name} trong tab mới`);
  footer.append(label, link);
  info.append(name, meta, footer);
  card.append(preview, info);
  return card;
}

function appendPage() {
  const fragment = document.createDocumentFragment();
  filtered.slice(shown, shown + pageSize).forEach(item => fragment.append(createCard(item)));
  shown = Math.min(shown + pageSize, filtered.length);
  $('image-grid').append(fragment);
  $('load-more').hidden = shown >= filtered.length;
  $('result-announcement').textContent = `Đang hiển thị ${number.format(shown)} trên ${number.format(filtered.length)} ảnh.`;
}

function render() {
  if (!gallery) return;
  filtered = selectImages(gallery.images, $('search-input').value, $('sort-select').value);
  $('image-grid').replaceChildren();
  shown = 0;
  $('visible-count').textContent = number.format(filtered.length);
  $('status-panel').hidden = true;
  if (gallery.syncedAt === null) {
    showStatus('Thư viện đang chờ lần đồng bộ đầu tiên', 'Chạy đồng bộ Nav Images, sau đó chọn Làm mới danh sách để xem ảnh.');
  } else if (!gallery.images.length) {
    showStatus('Thư mục chưa có ảnh', 'Chưa có file ảnh trực tiếp trong thư mục đã đồng bộ. Thêm ảnh rồi chạy đồng bộ lại.');
  } else if (!filtered.length) {
    showStatus('Không tìm thấy ảnh phù hợp', 'Thử một tên khác hoặc xóa nội dung tìm kiếm để xem tất cả ảnh.');
  }
  appendPage();
}

async function loadGallery() {
  if (loading) return;
  loading = true;
  $('refresh-button').disabled = true;
  $('refresh-button').textContent = 'Đang làm mới…';
  $('image-grid').setAttribute('aria-busy', 'true');
  $('load-error').hidden = true;
  try {
    const url = new URL('./images.json', window.location.href);
    url.searchParams.set('t', Date.now().toString());
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error(`Không đọc được danh sách ảnh (HTTP ${response.status}).`);
    const next = validateGallery(await response.json());
    gallery = next;
    $('sync-time').textContent = gallery.syncedAt === null ? 'Chưa đồng bộ' : new Intl.DateTimeFormat('vi-VN', {
      dateStyle: 'medium', timeStyle: 'short',
    }).format(new Date(gallery.syncedAt));
    $('sync-time').title = gallery.syncedAt === null ? '' : 'Theo múi giờ của thiết bị đang sử dụng';
    $('total-count').textContent = `${number.format(gallery.images.length)} ảnh trong thư viện`;
    render();
  } catch {
    const message = window.location.protocol === 'file:'
      ? 'Hãy mở gallery qua địa chỉ web hoặc máy chủ local để đọc danh sách ảnh.'
      : 'Chưa đọc được danh sách ảnh. Kiểm tra kết nối rồi chọn Làm mới danh sách để thử lại.';
    if (gallery) {
      $('load-error').textContent = `${message} Đang giữ danh sách đã tải trước đó.`;
      $('load-error').hidden = false;
    } else {
      $('sync-time').textContent = 'Chưa đọc được dữ liệu';
      $('total-count').textContent = 'Chưa xác định số ảnh';
      showStatus('Không tải được thư viện', message);
    }
  } finally {
    loading = false;
    $('refresh-button').disabled = false;
    $('refresh-button').textContent = 'Làm mới danh sách';
    $('image-grid').setAttribute('aria-busy', 'false');
  }
}

$('refresh-button').addEventListener('click', loadGallery);
$('search-input').addEventListener('input', render);
$('sort-select').addEventListener('change', render);
$('load-more').addEventListener('click', appendPage);
$('close-preview').addEventListener('click', () => $('preview-dialog').close());
$('preview-dialog').addEventListener('click', event => {
  if (event.target !== $('preview-dialog')) return;
  const rect = $('preview-dialog').getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
    $('preview-dialog').close();
  }
});
$('preview-dialog').addEventListener('close', () => {
  $('preview-image').onerror = null;
  $('preview-image').removeAttribute('src');
});
loadGallery();
