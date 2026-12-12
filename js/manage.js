// 写真の管理画面（ぼかし表示の一覧・詳細・レア度変更・削除）
import {
  $, $$, emitChange, toast, confirmDialog, fmtDate, fmtDateTime, starsText,
  pushOverlay, popOverlay,
} from './ui.js';
import * as store from './store.js';
import { RARITIES, isDormant, dormantUntil, isNew } from './gacha.js';

let filter = 'all';
let tileUrls = [];
let detailId = null;
let detailUrl = null;
let rendering = 0;

export function initManage() {
  for (const c of $$('#manage-filters .chip')) {
    c.addEventListener('click', () => {
      filter = c.dataset.filter;
      for (const x of $$('#manage-filters .chip')) x.classList.toggle('active', x === c);
      renderManage();
    });
  }
  $('#manage-grid').addEventListener('click', (e) => {
    const tile = e.target.closest('.tile');
    if (tile) openDetail(tile.dataset.id);
  });

  $('#detail-close').addEventListener('click', () => closeDetail());
  $('#detail-photo').addEventListener('click', () => {
    $('#detail-photo').classList.toggle('revealed');
  });
  $('#detail-photo').addEventListener('contextmenu', (e) => e.preventDefault());
  for (const b of $$('#detail-rarity-picker .rp')) {
    b.addEventListener('click', () => changeRarity(b.dataset.rarity));
  }
  $('#detail-uncand').addEventListener('click', async () => {
    if (!detailId) return;
    await store.clearCandidate(detailId);
    toast('昇格候補マークを外しました');
    await refreshDetail();
    emitChange();
  });
  $('#detail-delete').addEventListener('click', deleteCurrent);
}

/** 管理画面からフィルタを指定して開く（ホームの「昇格候補」から） */
export function setFilter(f) {
  filter = f;
  for (const x of $$('#manage-filters .chip')) x.classList.toggle('active', x.dataset.filter === f);
}

function releaseTiles() {
  for (const u of tileUrls) URL.revokeObjectURL(u);
  tileUrls = [];
}

export function releaseManage() {
  releaseTiles();
  $('#manage-grid').replaceChildren();
}

export async function renderManage() {
  const my = ++rendering;
  const [photos, thumbs, settings] = await Promise.all([
    store.listPhotos(), store.getAllThumbs(), store.getSettings(),
  ]);
  if (my !== rendering) return;
  const now = Date.now();

  // フィルタの件数
  const counts = { all: photos.length, candidate: photos.filter((p) => p.candidate).length };
  for (const r of RARITIES) counts[r] = photos.filter((p) => p.rarity === r).length;
  for (const c of $$('#manage-filters .chip')) {
    const f = c.dataset.filter;
    const label = f === 'all' ? 'すべて' : f === 'candidate' ? '昇格候補' : f;
    c.replaceChildren(document.createTextNode(label));
    const small = document.createElement('small');
    small.textContent = counts[f];
    c.append(small);
  }

  const list = photos.filter((p) => {
    if (filter === 'all') return true;
    if (filter === 'candidate') return p.candidate;
    return p.rarity === filter;
  });

  releaseTiles();
  const grid = $('#manage-grid');
  const frag = document.createDocumentFragment();
  for (const p of list) {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'tile';
    tile.dataset.id = p.id;
    tile.setAttribute('aria-label', `${p.rarity} の写真`);
    const blob = thumbs.get(p.id);
    if (blob) {
      const url = URL.createObjectURL(blob);
      tileUrls.push(url);
      const im = document.createElement('img');
      im.alt = '';
      im.draggable = false;
      im.decoding = 'async';
      im.src = url;
      tile.append(im);
    }
    const tag = document.createElement('span');
    tag.className = `tag r-${p.rarity}`;
    tag.textContent = p.rarity;
    tile.append(tag);
    if (p.candidate) {
      const m = document.createElement('span');
      m.className = 'mark';
      m.textContent = '候補';
      tile.append(m);
    }
    if (isDormant(p, settings, now)) {
      const z = document.createElement('span');
      z.className = 'zz';
      z.textContent = 'おやすみ';
      tile.append(z);
    } else if (isNew(p)) {
      const n = document.createElement('span');
      n.className = 'new';
      n.textContent = '新着';
      tile.append(n);
    }
    frag.append(tile);
  }
  grid.replaceChildren(frag);

  const empty = $('#manage-empty');
  if (photos.length === 0) {
    empty.textContent = 'まだ写真がありません。「追加」から入れてね。';
    empty.hidden = false;
  } else if (list.length === 0) {
    empty.textContent = 'この条件の写真はありません。';
    empty.hidden = false;
  } else {
    empty.hidden = true;
  }
}

// ---------- 詳細 ----------

async function openDetail(id) {
  const photo = await store.getPhoto(id);
  if (!photo) return;
  detailId = id;
  const blob = await store.getImage(id);
  if (detailUrl) URL.revokeObjectURL(detailUrl);
  detailUrl = blob ? URL.createObjectURL(blob) : null;
  const im = $('#detail-img');
  if (detailUrl) im.src = detailUrl; else im.removeAttribute('src');
  $('#detail-photo').classList.remove('revealed'); // 最初はぼかし
  await fillDetail(photo);
  $('#detail').hidden = false;
  $('#detail').scrollTop = 0;
  document.body.classList.add('lock');
  pushOverlay(closeDetail);
}

function closeDetail(opts = {}) {
  const d = $('#detail');
  if (d.hidden) return;
  if (!opts.fromHistory) popOverlay(closeDetail);
  d.hidden = true;
  document.body.classList.remove('lock');
  $('#detail-img').removeAttribute('src');
  if (detailUrl) URL.revokeObjectURL(detailUrl);
  detailUrl = null;
  detailId = null;
}

async function refreshDetail() {
  if (!detailId) return;
  const photo = await store.getPhoto(detailId);
  if (photo) await fillDetail(photo);
}

async function fillDetail(photo) {
  const settings = await store.getSettings();
  const now = Date.now();
  const badge = $('#detail-rarity');
  badge.textContent = photo.rarity;
  badge.className = `rbadge r-${photo.rarity}`;
  $('#detail-cand').hidden = !photo.candidate;
  $('#detail-new').hidden = !isNew(photo);
  $('#detail-uncand').hidden = !photo.candidate;

  const rows = [
    ['追加した日', fmtDate(photo.addedAt)],
    ['表示した回数', `${photo.views || 0}回`],
    ['最後に表示', photo.lastShownAt ? fmtDateTime(photo.lastShownAt) : 'まだ'],
    ['休眠', isDormant(photo, settings, now) ? `${fmtDateTime(dormantUntil(photo, settings))} まで` : 'なし'],
    ['最近の評価', photo.ratings?.length ? photo.ratings.slice(-5).map((r) => starsText(r.stars)).join('  ') : 'まだ'],
    ['★3の連続', `${photo.streak3 || 0}回`],
    ['大きさ', photo.width ? `${photo.width} × ${photo.height}` : '—'],
  ];
  const dl = $('#detail-info');
  dl.replaceChildren();
  for (const [k, v] of rows) {
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = v;
    dl.append(dt, dd);
  }
  for (const b of $$('#detail-rarity-picker .rp')) {
    b.classList.toggle('active', b.dataset.rarity === photo.rarity);
  }
}

async function changeRarity(r) {
  if (!detailId) return;
  const photo = await store.getPhoto(detailId);
  if (!photo || photo.rarity === r) return;
  await store.setRarity(detailId, r);
  toast(`${r} に変更しました`);
  await refreshDetail();
  emitChange();
}

async function deleteCurrent() {
  if (!detailId) return;
  const ok = await confirmDialog('この写真を削除', 'この端末から完全に削除します。元に戻せません。\n（バックアップに入っていれば、復元で戻せます）', '削除する', true);
  if (!ok) return;
  const id = detailId;
  await store.deletePhoto(id);
  closeDetail();
  toast('削除しました');
  emitChange();
}
