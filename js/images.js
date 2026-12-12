// 写真の読み込みと保存用の変換（端末の中だけで処理する）

export const SMALL_SIDE = 2000;    // 「軽く保存」のときの長辺
export const THUMB_SIDE = 96;      // 管理画面のぼかし表示用（わざと小さく）
const MAX_CANVAS_PIXELS = 16_000_000; // iPhone のキャンバス上限に収める
// 元の画質で保存しても、どの端末でも表示できる形式
const SAFE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

function loadImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => resolve({ img, url });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('この写真は読み込めませんでした'));
    };
    img.src = url;
  });
}

function canvasToBlob(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('画像の変換に失敗しました'))), 'image/jpeg', quality);
  });
}

function drawScaled(source, sw, sh, scale) {
  const w = Math.max(1, Math.round(sw * scale));
  const h = Math.max(1, Math.round(sh * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff'; // 透過PNGの背景を白に
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, w, h);
  return canvas;
}

const fitSide = (sw, sh, side) => Math.min(1, side / Math.max(sw, sh));
const fitPixels = (sw, sh) => Math.min(1, Math.sqrt(MAX_CANVAS_PIXELS / (sw * sh)));

// iPhone はキャンバスのメモリ上限が厳しいので、使い終わったら解放する
function release(canvas) {
  canvas.width = 0;
  canvas.height = 0;
}

async function makeThumb(source, sw, sh) {
  const c = drawScaled(source, sw, sh, fitSide(sw, sh, THUMB_SIDE));
  try {
    return await canvasToBlob(c, 0.6);
  } finally {
    release(c);
  }
}

function guessType(file) {
  if (file.type && file.type.startsWith('image/')) return file.type.toLowerCase();
  const ext = (file.name || '').split('.').pop().toLowerCase();
  const map = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', heic: 'image/heic', heif: 'image/heif', avif: 'image/avif' };
  return map[ext] || '';
}

/**
 * ファイルを読み込んで、保存用の画像と小さなぼかし用画像を作る。
 * quality: 'original'（元の画質のまま） / 'small'（長辺2000pxに縮小）
 * 元の画質でも、HEIC など表示できない端末がある形式は、同じ大きさの JPEG にする。
 */
export async function processFile(file, quality = 'original') {
  const { img, url } = await loadImage(file);
  try {
    // 画像の向き（EXIF）は最近のブラウザが自動で反映してくれる
    const sw = img.naturalWidth;
    const sh = img.naturalHeight;
    if (!sw || !sh) throw new Error('この写真は読み込めませんでした');
    const thumb = await makeThumb(img, sw, sh);
    const type = guessType(file);

    if (quality === 'original' && SAFE_TYPES.includes(type)) {
      return { full: file.slice(0, file.size, type), thumb, width: sw, height: sh, type };
    }
    const scale = quality === 'small' ? fitSide(sw, sh, SMALL_SIDE) : fitPixels(sw, sh);
    const c = drawScaled(img, sw, sh, scale);
    try {
      const full = await canvasToBlob(c, quality === 'small' ? 0.86 : 0.92);
      return { full, thumb, width: c.width, height: c.height, type: 'image/jpeg' };
    } finally {
      release(c);
    }
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** 復元時に thumb が無い場合に作り直す */
export async function thumbFromBlob(blob) {
  const { img, url } = await loadImage(blob);
  try {
    return await makeThumb(img, img.naturalWidth, img.naturalHeight);
  } finally {
    URL.revokeObjectURL(url);
  }
}
