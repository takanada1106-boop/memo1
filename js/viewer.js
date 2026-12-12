// ガチャを引く画面（全画面・黒背景）と演出
import {
  $, sleep, toast, alertDialog, emitChange, setThemeColor, pushOverlay, popOverlay,
} from './ui.js';
import * as store from './store.js';
import { maxRerollsFor } from './gacha.js';

const HOME_THEME = '#ff9cc2';
const REVEAL_MS = 3000;

let viewer;
let img;
let omen;
let particles;
let flashEl;
let ui;
let ratingEl;

// idle → busy → omen → reveal → shown → (rating) → idle
let phase = 'idle';
let token = 0;           // 途中で閉じたときに、進行中の演出を止めるための番号
let currentUrl = null;
let currentPhoto = null;
let session = null;

export function initViewer() {
  viewer = $('#viewer');
  img = $('#viewer-img');
  omen = $('#omen');
  particles = $('#omen-particles');
  flashEl = $('#flash');
  ui = $('#viewer-ui');
  ratingEl = $('#rating');

  // 画面タップで UI を出し入れ
  viewer.addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    if (phase === 'shown') ui.classList.toggle('show');
  });
  $('#btn-reroll').addEventListener('click', reroll);
  $('#btn-keep').addEventListener('click', keep);
  $('#viewer-close').addEventListener('click', () => closeViewer());
  for (const b of ratingEl.querySelectorAll('.star')) {
    b.addEventListener('click', () => rate(Number(b.dataset.stars)));
  }
  // 長押しメニュー（画像の保存など）を出さない
  viewer.addEventListener('contextmenu', (e) => e.preventDefault());
}

export function isViewerOpen() {
  return viewer && !viewer.hidden;
}

function openViewer() {
  viewer.hidden = false;
  document.body.classList.add('lock', 'viewing');
  setThemeColor('#000000');
  pushOverlay(closeViewer);
}

function closeViewer(opts = {}) {
  if (!viewer || viewer.hidden) return;
  token++;
  if (!opts.fromHistory) popOverlay(closeViewer);
  viewer.hidden = true;
  document.body.classList.remove('lock', 'viewing');
  setThemeColor(HOME_THEME);
  ui.classList.remove('show', 'rating-mode');
  ratingEl.hidden = true;
  omen.className = 'omen';
  particles.replaceChildren();
  hideImage();
  img.removeAttribute('src');
  if (currentUrl) URL.revokeObjectURL(currentUrl);
  currentUrl = null;
  phase = 'idle';
  emitChange();
}

// ---------- 引く ----------

function handleDrawError(e) {
  if (e?.code === 'cooldown') toast('まだ引けません');
  else if (e?.code === 'empty') toast('先に写真を追加してね');
  else if (e?.code === 'limit') toast('引き直しはもうできません');
  else if (e?.code === 'phase') toast('先に評価してね');
  else alertDialog('うまくいきませんでした', e?.message || String(e));
}

/** ホームの「引く」から */
export async function startDraw() {
  if (phase !== 'idle') return;
  phase = 'busy';
  let res;
  try {
    res = await store.draw();
  } catch (e) {
    phase = 'idle';
    handleDrawError(e);
    return;
  }
  openViewer();
  await present(res);
}

async function reroll() {
  if (phase !== 'shown') return;
  if (!session || session.rerollsUsed >= maxRerollsFor(session)) return;
  phase = 'busy';
  ui.classList.remove('show');
  let res;
  try {
    res = await store.draw();
  } catch (e) {
    phase = 'shown';
    ui.classList.add('show');
    handleDrawError(e);
    return;
  }
  await present(res);
}

/** 予告の光 → ぼかしが取れていく → ボタン表示 */
async function present(res) {
  const my = ++token;
  session = res.session;
  currentPhoto = res.photo;
  ui.classList.remove('show', 'rating-mode');
  ratingEl.hidden = true;
  hideImage();

  phase = 'omen';
  const urlPromise = loadPhotoUrl(res.photo.id).catch(() => null);
  await playOmen(res.photo.rarity, !!res.fakeOut, my);
  const url = await urlPromise;
  if (my !== token) { if (url) URL.revokeObjectURL(url); return; }
  if (!url) toast('写真を読み込めませんでした');
  setImage(url);

  phase = 'reveal';
  await revealImage();
  if (my !== token) return;

  phase = 'shown';
  updateUI();
  ui.classList.add('show');
}

async function loadPhotoUrl(id) {
  const blob = await store.getImage(id);
  if (!blob) throw new Error('missing');
  const url = URL.createObjectURL(blob);
  const tmp = new Image();
  tmp.src = url;
  try { await tmp.decode(); } catch { /* 表示はできることが多いので続ける */ }
  return url;
}

function setImage(url) {
  if (currentUrl && currentUrl !== url) URL.revokeObjectURL(currentUrl);
  currentUrl = url;
  if (url) img.src = url;
  else img.removeAttribute('src');
}

function hideImage() {
  img.classList.add('instant');
  img.classList.remove('show', 'reveal');
  void img.offsetWidth;
  img.classList.remove('instant');
}

async function revealImage() {
  img.classList.add('show');
  void img.offsetWidth;
  img.classList.add('reveal');
  await sleep(REVEAL_MS);
}

function showImageInstant() {
  img.classList.add('instant', 'show', 'reveal');
  void img.offsetWidth;
  img.classList.remove('instant');
}

function updateUI() {
  const r = currentPhoto?.rarity || 'N';
  const badge = $('#viewer-rarity');
  badge.textContent = r;
  badge.className = `rbadge r-${r}`;
  $('#viewer-cand').hidden = !currentPhoto?.candidate;
  const shown = session?.shown?.length || 1;
  const max = maxRerollsFor(session);
  $('#viewer-count').textContent = `${shown} / ${max + 1}`;
  const left = max - (session?.rerollsUsed || 0);
  $('#btn-reroll').hidden = left <= 0;
  $('#reroll-left').textContent = `あと${left}回`;
  $('#btn-keep').textContent = left <= 0 ? 'これにする（最後の1枚）' : 'これにする';
}

// ---------- 予告の光 ----------

function burst(count, spread = 1) {
  const frag = document.createDocumentFragment();
  const made = [];
  for (let i = 0; i < count; i++) {
    const p = document.createElement('span');
    p.className = 'particle';
    const ang = Math.random() * Math.PI * 2;
    const dist = (90 + Math.random() * 170) * spread;
    p.style.setProperty('--dx', `${Math.cos(ang) * dist}px`);
    p.style.setProperty('--dy', `${Math.sin(ang) * dist}px`);
    p.style.setProperty('--s', `${4 + Math.random() * 8}px`);
    p.style.setProperty('--d', `${Math.random() * 0.35}s`);
    p.style.setProperty('--t', `${0.8 + Math.random() * 0.7}s`);
    frag.append(p);
    made.push(p);
  }
  particles.append(frag);
  setTimeout(() => made.forEach((p) => p.remove()), 2000);
}

function flash(big = false) {
  flashEl.classList.remove('go', 'big');
  void flashEl.offsetWidth;
  flashEl.classList.add(big ? 'big' : 'go');
}

function shake() {
  viewer.classList.remove('shake');
  void viewer.offsetWidth;
  viewer.classList.add('shake');
  setTimeout(() => viewer.classList.remove('shake'), 600);
}

async function goGold(my, wait = 1150) {
  flash();
  omen.className = 'omen on gold';
  burst(24, 1.25);
  await sleep(wait);
  return my === token;
}

async function goRainbow(my, wait = 1750) {
  flash();
  omen.className = 'omen on rainbow';
  burst(40, 1.6);
  await sleep(wait);
  return my === token;
}

/**
 * 予告の光。N:青 / R:青→金 / SR:青→金→虹
 * fake（逆転演出）のときは、N と同じように青で終わりかけてから化ける。
 */
async function playOmen(rarity, fake, my) {
  particles.replaceChildren();
  omen.className = 'omen on';
  burst(14);

  if (rarity === 'N' || fake) {
    // 青のまま…終わりそう
    await sleep(1200);
    if (my !== token) return;
    omen.className = 'omen on ending';
    await sleep(fake ? 700 : 380);
    if (my !== token) return;
    if (fake) {
      // ピキッ → 化ける
      shake();
      if (rarity === 'R') {
        if (!(await goGold(my, 1400))) return;
      } else if (Math.random() < 0.5) {
        if (!(await goRainbow(my, 2000))) return; // 青からいきなり虹
      } else {
        if (!(await goGold(my, 1000))) return;
        if (!(await goRainbow(my))) return;
      }
    }
  } else {
    await sleep(1000);
    if (my !== token) return;
    if (!(await goGold(my))) return;
    if (rarity === 'SR' && !(await goRainbow(my))) return;
  }

  flash(true);
  omen.className = 'omen';
  await sleep(120);
}

// ---------- これにする・評価 ----------

async function keep() {
  if (phase !== 'shown') return;
  phase = 'busy';
  try {
    session = await store.keepCurrent();
  } catch (e) {
    phase = 'shown';
    alertDialog('うまくいきませんでした', e?.message || String(e));
    return;
  }
  showRating();
}

function showRating() {
  phase = 'rating';
  for (const s of ratingEl.querySelectorAll('.star')) s.classList.remove('on');
  ui.classList.add('show', 'rating-mode');
  ratingEl.hidden = false;
}

async function rate(stars) {
  if (phase !== 'rating') return;
  phase = 'busy';
  for (const s of ratingEl.querySelectorAll('.star')) {
    s.classList.toggle('on', Number(s.dataset.stars) <= stars);
  }
  await sleep(450);
  let updated = null;
  try {
    updated = await store.rateAndFinish(stars);
  } catch (e) {
    phase = 'rating';
    alertDialog('うまくいきませんでした', e?.message || String(e));
    return;
  }
  const becameCandidate = updated?.candidate && !currentPhoto?.candidate;
  closeViewer();
  toast(becameCandidate ? '★3が3回続いたので「昇格候補」にしました' : 'またあした♡');
}

// ---------- 途中から再開 ----------

export async function resumeSession() {
  if (phase !== 'idle') return;
  phase = 'busy';
  const s = await store.getSession();
  const photo = s ? await store.getPhoto(s.current) : null;
  if (!s || !photo) {
    if (s) {
      await store.discardSession();
      toast('写真が見つからなかったので、引き直せるようにしました');
    }
    phase = 'idle';
    emitChange();
    return;
  }
  session = s;
  currentPhoto = photo;
  openViewer();
  const my = ++token;
  const url = await loadPhotoUrl(photo.id).catch(() => null);
  if (my !== token) { if (url) URL.revokeObjectURL(url); return; }
  setImage(url);
  showImageInstant();
  updateUI();
  if (s.phase === 'rating') {
    showRating();
  } else {
    phase = 'shown';
    ui.classList.add('show');
  }
}
