// 画面まわりの小さな道具

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** データが変わったことを各画面に知らせる */
export function emitChange() {
  window.dispatchEvent(new CustomEvent('memo:changed'));
}
export function onChange(fn) {
  window.addEventListener('memo:changed', fn);
}

/** 別の画面（タブ）へ移動する */
export function navigate(view) {
  window.dispatchEvent(new CustomEvent('memo:nav', { detail: view }));
}

// ---------- 重ねて開く画面（Android の「戻る」で閉じられるように） ----------
const overlayStack = [];
let skipPops = 0;

export function pushOverlay(close) {
  overlayStack.push(close);
  history.pushState({ overlay: overlayStack.length }, '');
}

/** 画面のボタンで閉じたときに呼ぶ（履歴も1つ戻す） */
export function popOverlay(close) {
  const i = overlayStack.lastIndexOf(close);
  if (i < 0) return;
  overlayStack.splice(i, 1);
  skipPops++;
  history.back();
}

window.addEventListener('popstate', () => {
  if (skipPops > 0) { skipPops--; return; }
  const close = overlayStack.pop();
  if (close) close({ fromHistory: true });
});

// ---------- トースト ----------
let toastTimer = 0;
export function toast(message, ms = 2400) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

// ---------- ダイアログ ----------
/**
 * buttons: [{ label, value, kind: 'primary' | 'ghost' | 'danger' }]
 * 戻り値: 押されたボタンの value（背景タップは null）
 */
export function dialog({ title = '', message = '', buttons = [{ label: 'OK', value: true, kind: 'primary' }] }) {
  const modal = $('#modal');
  const actions = $('#modal-actions');
  $('#modal-title').textContent = title;
  $('#modal-msg').textContent = message;
  actions.replaceChildren();
  return new Promise((resolve) => {
    const close = (v) => {
      modal.hidden = true;
      modal.onclick = null;
      resolve(v);
    };
    for (const b of buttons) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `btn btn-${b.kind || 'ghost'}`;
      btn.textContent = b.label;
      btn.addEventListener('click', (e) => { e.stopPropagation(); close(b.value); });
      actions.append(btn);
    }
    modal.onclick = (e) => { if (e.target === modal) close(null); };
    modal.hidden = false;
  });
}

export async function confirmDialog(title, message, okLabel = 'OK', danger = false) {
  const v = await dialog({
    title,
    message,
    buttons: [
      { label: okLabel, value: true, kind: danger ? 'danger' : 'primary' },
      { label: 'やめる', value: false, kind: 'ghost' },
    ],
  });
  return v === true;
}

export function alertDialog(title, message) {
  return dialog({ title, message, buttons: [{ label: 'OK', value: true, kind: 'primary' }] });
}

// ---------- 表示用の書式 ----------
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const pad = (n) => String(n).padStart(2, '0');

export function fmtDateTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日(${WD[d.getDay()]}) ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fmtDate(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

/** 残り時間を「12:34:05」の形に */
export function fmtClock(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${h}:${pad(m)}:${pad(sec)}`;
}

export function fmtBytes(n) {
  if (!Number.isFinite(n)) return '—';
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function starsText(n) {
  return '★'.repeat(n) + '☆'.repeat(3 - n);
}

/** ブラウザの上のバー（ステータスバー）の色を変える */
export function setThemeColor(color) {
  const m = document.querySelector('meta[name="theme-color"]');
  if (m) m.setAttribute('content', color);
}
