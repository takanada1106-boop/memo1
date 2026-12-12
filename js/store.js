// アプリのデータ操作（IndexedDB の上に、ガチャのルールを組み合わせる）
import { tx, reqP, get, getAll } from './db.js';
import {
  TOP, normalizeRarity, normalizeSettings, pickPhoto, applyRating, nextDrawAt,
  computeBonus, maxRerollsFor,
} from './gacha.js';

export function newId() {
  if (crypto.randomUUID) return crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  const a = new Uint8Array(10);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

// ---------- 設定・状態 ----------

export async function getSettings() {
  return normalizeSettings(await get('kv', 'settings'));
}

export async function saveSettings(settings) {
  const s = normalizeSettings(settings);
  await tx('kv', 'readwrite', (st) => { st.kv.put(s, 'settings'); });
  return s;
}

function normalizeState(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  return {
    pity: Math.max(0, Math.floor(Number(s.pity) || 0)),
    lastSessionEndAt: Number(s.lastSessionEndAt) || 0,
  };
}

export async function getState() {
  return normalizeState(await get('kv', 'state'));
}

export async function getSession() {
  return (await get('kv', 'session')) || null;
}

// ---------- 写真 ----------

export function normalizePhoto(raw) {
  const p = raw && typeof raw === 'object' ? raw : {};
  return {
    id: String(p.id),
    rarity: normalizeRarity(p.rarity),
    type: typeof p.type === 'string' && p.type.startsWith('image/') ? p.type : 'image/jpeg',
    addedAt: Number(p.addedAt) || Date.now(),
    views: Math.max(0, Math.floor(Number(p.views) || 0)),
    lastShownAt: Number(p.lastShownAt) || 0,
    ratings: Array.isArray(p.ratings)
      ? p.ratings
        .filter((r) => r && [1, 2, 3].includes(Number(r.stars)))
        .map((r) => ({ at: Number(r.at) || 0, stars: Number(r.stars) }))
        .slice(-30)
      : [],
    streak3: Math.max(0, Math.floor(Number(p.streak3) || 0)),
    candidate: !!p.candidate && normalizeRarity(p.rarity) !== TOP,
    width: Number(p.width) || 0,
    height: Number(p.height) || 0,
  };
}

/** 前の版のデータ（SSR など）を今の形に直す。起動時に1回呼ぶ */
export async function migrate() {
  await tx('photos', 'readwrite', async (s) => {
    const list = await reqP(s.photos.getAll());
    for (const p of list) {
      if (p.rarity !== normalizeRarity(p.rarity) || !p.type) s.photos.put(normalizePhoto(p));
    }
  });
}

export async function listPhotos() {
  const list = await getAll('photos');
  return list.sort((a, b) => b.addedAt - a.addedAt);
}

export const getPhoto = (id) => get('photos', id);
export const getImage = (id) => get('images', id);

/** 小さなぼかし用画像を全部取る（Map: id → Blob） */
export function getAllThumbs() {
  return tx('thumbs', 'readonly', async (s) => {
    const [keys, values] = await Promise.all([
      reqP(s.thumbs.getAllKeys()),
      reqP(s.thumbs.getAll()),
    ]);
    const map = new Map();
    keys.forEach((k, i) => map.set(k, values[i]));
    return map;
  });
}

export async function addPhoto({ full, thumb, width, height, type }, rarity) {
  const photo = normalizePhoto({ id: newId(), rarity, type, addedAt: Date.now(), width, height });
  await tx(['photos', 'images', 'thumbs'], 'readwrite', (s) => {
    s.photos.put(photo);
    s.images.put(full, photo.id);
    s.thumbs.put(thumb, photo.id);
  });
  return photo;
}

/** レア度を変える（昇格候補マークと★3の連続回数はリセット） */
export async function setRarity(id, rarity) {
  return tx('photos', 'readwrite', async (s) => {
    const p = await reqP(s.photos.get(id));
    if (!p) return null;
    const updated = { ...p, rarity: normalizeRarity(rarity), candidate: false, streak3: 0 };
    s.photos.put(updated);
    return updated;
  });
}

export async function clearCandidate(id) {
  return tx('photos', 'readwrite', async (s) => {
    const p = await reqP(s.photos.get(id));
    if (!p) return null;
    const updated = { ...p, candidate: false, streak3: 0 };
    s.photos.put(updated);
    return updated;
  });
}

export async function deletePhoto(id) {
  await tx(['photos', 'images', 'thumbs'], 'readwrite', (s) => {
    s.photos.delete(id);
    s.images.delete(id);
    s.thumbs.delete(id);
  });
}

// ---------- ガチャ ----------

export class DrawError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/**
 * 1回引く（最初の1枚でも、引き直しでも）。
 * 最初の1枚のときに溜めボーナスを確定させ、セッションに記録する。
 * 選んだ写真の表示回数・最終表示日時、天井カウント、セッションを1回の保存でまとめて更新する。
 */
export async function draw(now = Date.now(), rand = Math.random) {
  const [photos, settings, state, session] = await Promise.all([
    getAll('photos'), getSettings(), getState(), getSession(),
  ]);
  if (photos.length === 0) throw new DrawError('empty', '写真がありません');

  let bonus = null;
  let forced;
  let forcedBy = null;
  if (session) {
    if (session.phase !== 'viewing') throw new DrawError('phase', '評価がまだです');
    if (session.rerollsUsed >= maxRerollsFor(session)) throw new DrawError('limit', '引き直しはもうできません');
    forced = state.pity >= settings.pityCount;
    if (forced) forcedBy = 'pity';
  } else {
    if (now < nextDrawAt(state, settings)) throw new DrawError('cooldown', 'まだ引けません');
    const b = computeBonus(state, settings, now);
    bonus = { extraRerolls: b.extraRerolls, guaranteeTop: b.guaranteeTop, waitedMs: b.waitedMs };
    const byPity = state.pity >= settings.pityCount;
    forced = byPity || b.guaranteeTop;
    if (forced) forcedBy = byPity ? 'pity' : 'bonus';
  }

  const res = pickPhoto(photos, {
    settings, now, rand, forceTop: forced, exclude: new Set(session?.shown || []),
  });
  const photo = { ...res.photo, views: (res.photo.views || 0) + 1, lastShownAt: now };
  const newState = { ...state, pity: photo.rarity === TOP ? 0 : state.pity + 1 };
  const newSession = session
    ? {
      ...session,
      shown: [...session.shown, photo.id],
      current: photo.id,
      rerollsUsed: session.rerollsUsed + 1,
    }
    : { startedAt: now, shown: [photo.id], current: photo.id, rerollsUsed: 0, phase: 'viewing', bonus };

  // 逆転演出（R・SRのときに、設定の割合で）
  const fakeOut = photo.rarity !== 'N' && rand() * 100 < settings.fakeOutRate;

  await tx(['photos', 'kv'], 'readwrite', (s) => {
    s.photos.put(photo);
    s.kv.put(newState, 'state');
    s.kv.put(newSession, 'session');
  });
  return { photo, session: newSession, state: newState, forced, forcedBy, fakeOut };
}

/** 「これにする」：評価待ちにする */
export async function keepCurrent() {
  const session = await getSession();
  if (!session) return null;
  const updated = { ...session, phase: 'rating' };
  await tx('kv', 'readwrite', (s) => { s.kv.put(updated, 'session'); });
  return updated;
}

/** 評価してセッションを終える（ここからクールダウンと溜めの時間が始まる） */
export async function rateAndFinish(stars, now = Date.now()) {
  const [session, state] = await Promise.all([getSession(), getState()]);
  if (!session) return null;
  const photo = await getPhoto(session.current);
  const updated = photo ? applyRating(photo, stars, now) : null;
  await tx(['photos', 'kv'], 'readwrite', (s) => {
    if (updated) s.photos.put(updated);
    s.kv.delete('session');
    s.kv.put({ ...state, lastSessionEndAt: now }, 'state');
  });
  return updated;
}

/** 進行中セッションの写真が消されていた場合などに、セッションだけ破棄する */
export async function discardSession() {
  await tx('kv', 'readwrite', (s) => { s.kv.delete('session'); });
}

// ---------- バックアップ復元用 ----------

/** 全データを入れ替える（1回のトランザクション。失敗したら元のまま） */
export async function replaceAll({ photos, settings, state }) {
  await tx(['photos', 'images', 'thumbs', 'kv'], 'readwrite', (s) => {
    s.photos.clear();
    s.images.clear();
    s.thumbs.clear();
    s.kv.clear();
    for (const item of photos) {
      const p = normalizePhoto(item.photo);
      s.photos.put(p);
      s.images.put(item.full, p.id);
      s.thumbs.put(item.thumb, p.id);
    }
    s.kv.put(normalizeSettings(settings), 'settings');
    s.kv.put(normalizeState(state), 'state');
  });
}
