import { validateGallery, selectImages } from './gallery-data.mjs';

const $ = id => document.getElementById(id);
const pageSize = 60;
const previewDialog = $('preview-dialog');
const previewImage = $('preview-image');
const previewError = $('preview-error');
const previewOpen = $('preview-open');
let gallery = null;
let orderedImages = [];
let shown = 0;
let loading = false;
const number = new Intl.NumberFormat('vi-VN');

function showStatus(title, description) {
  $('status-panel').hidden = false;
  $('status-title').textContent = title;
  $('status-description').textContent = description;
}

function setOriginalLink(link, item) {
  link.href = item.imageUrl;
  link.setAttribute('aria-label', `Mở ${item.name} trong tab mới`);
}

function openPreview(item) {
  previewError.hidden = true;
  previewImage.hidden = false;
  previewImage.alt = item.name;
  previewImage.src = item.imageUrl;
  setOriginalLink(previewOpen, item);
  previewDialog.showModal();
}

function createImageTile(item) {
  const tile = document.createElement('div');
  tile.className = 'image-tile';

  const previewButton = document.createElement('button');
  previewButton.type = 'button';
  previewButton.className = 'image-trigger';
  previewButton.setAttribute('aria-label', `Xem lớn ${item.name}`);
  previewButton.setAttribute('aria-haspopup', 'dialog');
  previewButton.addEventListener('click', () => openPreview(item));

  const link = document.createElement('a');
  link.className = 'image-action open-original';
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.title = 'Mở ảnh trong tab mới';
  setOriginalLink(link, item);
  link.append($('eye-icon').content.cloneNode(true));

  const img = document.createElement('img');
  img.alt = item.name;
  img.loading = 'lazy';
  img.decoding = 'async';
  img.referrerPolicy = 'no-referrer';
  const error = document.createElement('span');
  error.className = 'image-error';
  error.textContent = 'Không tải được ảnh';
  error.hidden = true;
  img.addEventListener('error', () => { img.hidden = true; error.hidden = false; }, { once: true });
  img.src = item.imageUrl;
  previewButton.append(img, error);
  tile.append(previewButton, link);
  return tile;
}

function appendPage() {
  const fragment = document.createDocumentFragment();
  for (const item of orderedImages.slice(shown, shown + pageSize)) {
    fragment.append(createImageTile(item));
  }
  shown = Math.min(shown + pageSize, orderedImages.length);
  $('image-grid').append(fragment);
  $('load-more').hidden = shown >= orderedImages.length;
  $('result-announcement').textContent = `Đang hiển thị ${number.format(shown)} trên ${number.format(orderedImages.length)} ảnh.`;
}

function render() {
  if (!gallery) return;
  orderedImages = selectImages(gallery.images, '', $('sort-select').value);
  $('image-grid').replaceChildren();
  shown = 0;
  $('status-panel').hidden = true;
  if (gallery.syncedAt === null) {
    showStatus('Thư viện đang chờ lần đồng bộ đầu tiên', 'Chạy đồng bộ Nav Images, sau đó chọn Làm mới danh sách để xem ảnh.');
  } else if (!gallery.images.length) {
    showStatus('Thư mục chưa có ảnh', 'Chưa có file ảnh trực tiếp trong thư mục đã đồng bộ. Thêm ảnh rồi chạy đồng bộ lại.');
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
    $('sync-time').textContent = gallery.syncedAt === null ? 'Chưa đồng bộ' : `Đồng bộ lúc ${new Intl.DateTimeFormat('vi-VN', {
      dateStyle: 'medium', timeStyle: 'short',
    }).format(new Date(gallery.syncedAt))}`;
    $('sync-time').title = gallery.syncedAt === null ? '' : 'Theo múi giờ của thiết bị đang sử dụng';
    $('total-count').textContent = `${number.format(gallery.images.length)} ảnh`;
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
$('sort-select').addEventListener('change', render);
$('load-more').addEventListener('click', appendPage);

previewOpen.append($('eye-icon').content.cloneNode(true));
previewImage.addEventListener('error', () => {
  previewImage.hidden = true;
  previewError.hidden = false;
});
$('close-preview').addEventListener('click', () => previewDialog.close());
previewDialog.addEventListener('click', event => {
  if (event.target !== previewDialog) return;
  const { left, top, right, bottom } = previewDialog.getBoundingClientRect();
  if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) {
    previewDialog.close();
  }
});
previewDialog.addEventListener('close', () => {
  if (!previewDialog.open) previewImage.removeAttribute('src');
});

loadGallery();
