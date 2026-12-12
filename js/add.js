// 写真を追加する画面
import { $, $$, emitChange, alertDialog } from './ui.js';
import { processFile } from './images.js';
import * as store from './store.js';

const QUALITY_KEY = 'memo-quality';
const QUALITY_NOTE = {
  original: '撮ったままの画質で保存します。容量を多く使います。',
  small: '長辺2000pxに縮小して保存します。スマホの画面で見るには十分きれいで、容量を節約できます。',
};

let rarity = 'N';
let quality = 'original';
let importing = false;

export function initAdd() {
  for (const b of $$('#add-rarity .rp')) {
    b.addEventListener('click', () => setRarity(b.dataset.rarity));
  }
  for (const b of $$('#add-quality .seg-btn')) {
    b.addEventListener('click', () => setQuality(b.dataset.quality));
  }
  setRarity('N');
  let saved = 'original';
  try { saved = localStorage.getItem(QUALITY_KEY) || 'original'; } catch { /* 使えなくても大丈夫 */ }
  setQuality(saved);

  const input = $('#file-input');
  input.addEventListener('change', async () => {
    const files = Array.from(input.files || []);
    input.value = '';
    if (files.length) await importFiles(files);
  });
}

function setRarity(r) {
  rarity = r;
  for (const b of $$('#add-rarity .rp')) {
    const on = b.dataset.rarity === r;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', on ? 'true' : 'false');
  }
  $('#add-pick-label').textContent = `${r} で写真を選ぶ`;
}

function setQuality(q) {
  quality = q === 'small' ? 'small' : 'original';
  for (const b of $$('#add-quality .seg-btn')) {
    const on = b.dataset.quality === quality;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', on ? 'true' : 'false');
  }
  $('#add-quality-note').textContent = QUALITY_NOTE[quality];
  try { localStorage.setItem(QUALITY_KEY, quality); } catch { /* 使えなくても大丈夫 */ }
}

async function importFiles(files) {
  if (importing) return;
  importing = true;
  const pick = $('#add-pick');
  const prog = $('#add-progress');
  const bar = $('#add-progress-bar');
  const text = $('#add-progress-text');
  const result = $('#add-result');
  const target = rarity;
  const q = quality;
  pick.classList.add('disabled');
  result.hidden = true;
  prog.hidden = false;
  bar.style.width = '0%';

  let ok = 0;
  let failed = 0;
  let quota = false;
  try {
    for (let i = 0; i < files.length; i++) {
      text.textContent = `取り込み中… ${i + 1} / ${files.length}`;
      try {
        const processed = await processFile(files[i], q);
        await store.addPhoto(processed, target);
        ok++;
      } catch (e) {
        if (e?.name === 'QuotaExceededError') { quota = true; break; }
        failed++;
      }
      bar.style.width = `${Math.round(((i + 1) / files.length) * 100)}%`;
    }
  } finally {
    importing = false;
    pick.classList.remove('disabled');
    prog.hidden = true;
  }

  result.replaceChildren();
  const main = document.createElement('div');
  main.textContent = ok ? `${ok}枚を ${target} で追加しました ♡` : '追加できた写真はありませんでした';
  result.append(main);
  if (failed) {
    const n = document.createElement('p');
    n.className = 'note';
    n.textContent = `${failed}枚は読み込めませんでした（この端末で開けない形式の可能性があります）。`;
    result.append(n);
  }
  result.hidden = false;
  if (ok) emitChange();
  if (quota) {
    await alertDialog('容量がいっぱいです', '端末の空き容量が足りず、途中で止まりました。いらない写真を削除するか、「軽く保存」にしてから、もう一度お試しください。');
  }
}
