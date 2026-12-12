// 起動・画面切り替え・ホーム
import {
  $, $$, toast, onChange, fmtClock, fmtDateTime, navigate,
} from './ui.js';
import * as store from './store.js';
import {
  RARITIES, TOP, HOUR, nextDrawAt, pityLeft, computeBonus, maxRerollsFor,
} from './gacha.js';
import {
  initViewer, startDraw, resumeSession, isViewerOpen,
} from './viewer.js';
import { initAdd } from './add.js';
import {
  initManage, renderManage, releaseManage, setFilter,
} from './manage.js';
import { initSettings, renderSettings } from './settings.js';

export const APP_VERSION = '2.0.1';

let currentView = 'home';
let homeTimer = 0;
let bonusTimer = 0;
let homeMode = 'ready';
let homeNextAt = 0;
let homeData = null; // 直近に読んだ { photos, settings, state, session }

// ---------- 起動演出 ----------
function setupSplash() {
  const splash = $('#splash');
  if (!splash) return;
  const finish = () => {
    if (!splash.isConnected) return;
    splash.classList.add('done');
    setTimeout(() => splash.remove(), 350);
  };
  splash.addEventListener('click', finish, { once: true });
  splash.addEventListener('animationend', (e) => {
    if (e.target === splash && e.animationName === 'splash-out') splash.remove();
  });
}

// ---------- オフライン対応・保存の保護 ----------
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('./sw.js').catch(() => { /* オフライン非対応でも動く */ });
}

async function requestPersistentStorage() {
  try {
    if (navigator.storage?.persist) await navigator.storage.persist();
  } catch { /* 対応していない端末もある */ }
}

// ---------- 画面切り替え ----------
function showView(name) {
  if (currentView === 'manage' && name !== 'manage') releaseManage();
  currentView = name;
  for (const v of $$('.view')) v.classList.toggle('active', v.id === `view-${name}`);
  for (const t of $$('.tab')) t.classList.toggle('active', t.dataset.view === name);
  window.scrollTo(0, 0);
  if (name === 'home') renderHome();
  if (name === 'manage') renderManage();
  if (name === 'settings') renderSettings();
}

// ---------- ホーム ----------
async function renderHome() {
  const [photos, settings, state, session] = await Promise.all([
    store.listPhotos(), store.getSettings(), store.getState(), store.getSession(),
  ]);
  const now = Date.now();
  const btn = $('#draw-btn');
  const ring = $('#draw-ring');
  const label = $('#draw-label');
  const sub = $('#draw-sub');
  const status = $('#home-status');
  const pity = $('#home-pity');

  clearInterval(homeTimer);
  homeTimer = 0;
  btn.classList.remove('ready', 'cooling');
  ring.classList.remove('cooling');
  pity.classList.remove('max');

  if (session) {
    homeMode = 'resume';
    if (session.phase === 'rating') {
      label.textContent = '評価';
      sub.textContent = '★をつけてね';
    } else {
      label.textContent = 'つづき';
      sub.textContent = `引き直し あと${Math.max(0, maxRerollsFor(session) - session.rerollsUsed)}回`;
    }
    btn.classList.add('ready');
    status.textContent = '引いている途中です';
  } else if (photos.length === 0) {
    homeMode = 'empty';
    label.textContent = '追加';
    sub.textContent = '写真を入れてね';
    status.textContent = 'まだ写真がありません';
  } else {
    homeNextAt = nextDrawAt(state, settings);
    if (now < homeNextAt) {
      homeMode = 'cooling';
      btn.classList.add('cooling');
      ring.classList.add('cooling');
      status.textContent = `次は ${fmtDateTime(homeNextAt)} から`;
      const span = Math.max(1, settings.cooldownHours * 3600 * 1000);
      const tick = () => {
        const left = homeNextAt - Date.now();
        if (left <= 0) { renderHome(); return; }
        label.textContent = fmtClock(left);
        sub.textContent = 'あと';
        ring.style.setProperty('--p', String(Math.min(100, Math.max(0, (1 - left / span) * 100))));
      };
      tick();
      homeTimer = setInterval(tick, 1000);
    } else {
      homeMode = 'ready';
      label.textContent = '引く';
      sub.textContent = '';
      btn.classList.add('ready');
      status.textContent = '今日の1枚を引けます ♡';
    }
  }

  // 天井
  const hasTop = photos.some((p) => p.rarity === TOP);
  if (!hasTop) {
    pity.textContent = '';
  } else if (pityLeft(state, settings) === 0) {
    pity.textContent = '✦ 次はSR確定 ✦';
    pity.classList.add('max');
  } else {
    pity.textContent = `天井 ${state.pity} / ${settings.pityCount}`;
  }

  // 溜めボーナス（1分ごとに表示を更新）
  homeData = { photos, settings, state, session };
  renderBonus();
  clearInterval(bonusTimer);
  bonusTimer = setInterval(renderBonus, 60 * 1000);

  // 枚数
  const counts = $('#home-counts');
  counts.replaceChildren();
  if (photos.length) {
    for (const r of RARITIES) {
      const n = photos.filter((p) => p.rarity === r).length;
      const chip = document.createElement('span');
      chip.className = 'count-chip';
      const tag = document.createElement('span');
      tag.className = `tag r-${r}`;
      tag.textContent = r;
      chip.append(tag, document.createTextNode(`${n}`));
      counts.append(chip);
    }
    const cand = photos.filter((p) => p.candidate).length;
    if (cand) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'count-chip';
      const m = document.createElement('span');
      m.className = 'cbadge';
      m.textContent = '昇格候補';
      chip.append(m, document.createTextNode(`${cand}`));
      chip.addEventListener('click', () => { setFilter('candidate'); navigate('manage'); });
      counts.append(chip);
    }
  }
}

function fmtWait(ms) {
  if (ms >= HOUR) return `${Math.ceil(ms / HOUR)}時間`;
  return `${Math.max(1, Math.ceil(ms / 60000))}分`;
}

function renderBonus() {
  const el = $('#home-bonus');
  el.replaceChildren();
  if (!homeData || currentView !== 'home') return;
  const { photos, settings, state, session } = homeData;
  if (!photos.length) return;
  const chip = (text, cls = '') => {
    const c = document.createElement('span');
    c.className = `bonus-chip ${cls}`;
    c.textContent = text;
    el.append(c);
  };

  // 引いている途中：このセッションで使っているボーナスだけ表示
  if (session) {
    if (session.bonus?.extraRerolls) chip('溜め 引き直し+1');
    return;
  }
  if (!state.lastSessionEndAt) return; // まだ1回も終えていない

  const now = Date.now();
  const b = computeBonus(state, settings, now);
  if (b.guaranteeTop) chip('溜め SR確定', 'top');
  if (b.extraRerolls) chip('溜め 引き直し+1');

  const upcoming = [];
  if (b.rerollAt && now < b.rerollAt) upcoming.push([b.rerollAt, '引き直し+1']);
  if (b.topAt && now < b.topAt) upcoming.push([b.topAt, 'SR確定']);
  upcoming.sort((x, y) => x[0] - y[0]);
  if (upcoming.length) {
    const [t, what] = upcoming[0];
    const next = document.createElement('span');
    next.className = 'bonus-next';
    next.textContent = `あと${fmtWait(t - now)}待つと ${what}`;
    el.append(next);
  }
}

function onDrawButton() {
  if (homeMode === 'ready') startDraw();
  else if (homeMode === 'resume') resumeSession();
  else if (homeMode === 'empty') navigate('add');
  else if (homeMode === 'cooling') toast(`次は ${fmtDateTime(homeNextAt)} から引けます`);
}

// ---------- 起動 ----------
function boot() {
  setupSplash();
  registerServiceWorker();
  requestPersistentStorage();

  $('#app-version').textContent = APP_VERSION;
  for (const t of $$('.tab')) t.addEventListener('click', () => showView(t.dataset.view));
  window.addEventListener('memo:nav', (e) => showView(e.detail));
  $('#draw-btn').addEventListener('click', onDrawButton);

  initViewer();
  initAdd();
  initManage();
  initSettings();

  onChange(() => {
    if (currentView === 'home') renderHome();
    if (currentView === 'manage' && $('#detail').hidden) renderManage();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && currentView === 'home' && !isViewerOpen()) renderHome();
  });

  store.migrate()
    .catch(() => { /* 古いデータが無ければ何もしない */ })
    .then(() => renderHome())
    .catch((e) => {
      console.error(e);
      toast('データを読み込めませんでした');
    });
}

boot();
