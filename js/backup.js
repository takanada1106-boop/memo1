// バックアップ（写真＋データを1つの zip に）と復元
import { createZip, openZip } from './zip.js';
import {
  listPhotos, getImage, getSettings, getState, replaceAll,
} from './store.js';
import { get } from './db.js';
import { thumbFromBlob } from './images.js';

const FORMAT = 2;
const APP_ID = 'memo-gacha';
const ZIP_LIMIT = 0xffffffff - 64 * 1024 * 1024; // zip の上限（約4GB）に余裕を持たせる

const EXT = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
  'image/heic': 'heic', 'image/heif': 'heif', 'image/avif': 'avif',
};
const TYPE_OF_EXT = Object.fromEntries(Object.entries(EXT).map(([t, e]) => [e, t]));

function pad(n) { return String(n).padStart(2, '0'); }

export function backupFileName(d = new Date()) {
  return `memo-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.zip`;
}

/** zip を作る。onProgress(done, total) */
export async function buildBackup(onProgress) {
  const [photos, settings, state] = await Promise.all([listPhotos(), getSettings(), getState()]);
  const files = [];
  let total = 0;
  for (const p of photos) {
    const full = await getImage(p.id);
    const thumb = await get('thumbs', p.id);
    const ext = EXT[full?.type || p.type] || 'jpg';
    files.push({ p, full, thumb, name: `photos/${p.id}.${ext}`, thumbName: `thumbs/${p.id}.jpg` });
    total += (full?.size || 0) + (thumb?.size || 0) + 200;
  }
  if (total > ZIP_LIMIT) {
    throw new Error('写真の合計が大きすぎて（約4GB以上）、1つのファイルにまとめられません。いらない写真を減らしてからお試しください。');
  }

  const meta = {
    app: APP_ID,
    format: FORMAT,
    exportedAt: Date.now(),
    settings,
    state,
    photos: files.map(({ p, full, name, thumbName }) => ({
      ...p, type: full?.type || p.type, file: name, thumb: thumbName,
    })),
  };
  const entries = [{ name: 'data.json', data: JSON.stringify(meta) }];
  for (const f of files) {
    if (f.full) entries.push({ name: f.name, data: f.full });
    if (f.thumb) entries.push({ name: f.thumbName, data: f.thumb });
  }
  const blob = await createZip(entries, onProgress);
  return { blob, count: photos.length };
}

function typeFor(p, fileName) {
  if (typeof p.type === 'string' && p.type.startsWith('image/')) return p.type;
  const ext = fileName.split('.').pop().toLowerCase();
  return TYPE_OF_EXT[ext] || 'image/jpeg';
}

/** zip を読んで中身を確認する（まだ保存はしない） */
export async function readBackup(file, onProgress) {
  const zip = await openZip(file);
  const json = await zip.text('data.json');
  if (!json) throw new Error('このファイルはバックアップではないようです');
  let meta;
  try { meta = JSON.parse(json); } catch { throw new Error('バックアップの中身が壊れています'); }
  if (!meta || meta.app !== APP_ID || !Array.isArray(meta.photos)) {
    throw new Error('このファイルはバックアップではないようです');
  }
  if (meta.format > FORMAT) throw new Error('新しい版で作られたバックアップです。アプリを更新してください');

  const items = [];
  let broken = 0;
  const total = meta.photos.length;
  for (let i = 0; i < total; i++) {
    if (onProgress) onProgress(i, total);
    const p = meta.photos[i];
    if (!p || p.id == null) { broken++; continue; }
    const fileName = typeof p.file === 'string' ? p.file : `photos/${p.id}.jpg`;
    const thumbName = typeof p.thumb === 'string' ? p.thumb : `thumbs/${p.id}.jpg`;
    if (!zip.entries.has(fileName) || !(await zip.verify(fileName))) { broken++; continue; }
    const type = typeFor(p, fileName);
    const full = await zip.blob(fileName, type);
    let thumb = null;
    if (zip.entries.has(thumbName) && (await zip.verify(thumbName))) {
      thumb = await zip.blob(thumbName, 'image/jpeg');
    } else {
      try { thumb = await thumbFromBlob(full); } catch { thumb = full; }
    }
    const { file: _f, thumb: _t, ...photo } = p;
    items.push({ photo: { ...photo, type }, full, thumb });
  }
  if (onProgress) onProgress(total, total);
  return {
    items,
    broken,
    settings: meta.settings,
    state: meta.state,
    exportedAt: Number(meta.exportedAt) || 0,
  };
}

/** 読み込んだバックアップで、今のデータを全部置き換える */
export async function applyBackup(backup) {
  await replaceAll({ photos: backup.items, settings: backup.settings, state: backup.state });
}
