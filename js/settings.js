// 設定画面（排出率・天井・休眠・クールダウン、バックアップ、保存場所）
import {
  $, toast, emitChange, confirmDialog, alertDialog, dialog, fmtBytes, fmtDateTime,
} from './ui.js';
import * as store from './store.js';
import { RARITIES, DEFAULT_SETTINGS } from './gacha.js';
import {
  buildBackup, readBackup, applyBackup, backupFileName,
} from './backup.js';

let backupFile = null;
let backupUrl = null;
let busy = false;

export function initSettings() {
  const form = $('#settings-form');
  form.addEventListener('input', updateRateTotal);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    await save();
  });
  $('#settings-reset').addEventListener('click', async () => {
    const ok = await confirmDialog('はじめの設定に戻す', '排出率・天井・休眠・クールダウン・溜めボーナス・逆転演出を、はじめの値に戻します。写真や評価はそのままです。', '戻す');
    if (!ok) return;
    await store.saveSettings(DEFAULT_SETTINGS);
    await fillForm();
    toast('はじめの設定に戻しました');
    emitChange();
  });

  $('#backup-make').addEventListener('click', makeBackup);
  $('#backup-share').addEventListener('click', shareBackup);
  $('#restore-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) await restore(file);
  });
  $('#storage-persist').addEventListener('click', async () => {
    let ok = false;
    try { ok = await navigator.storage?.persist?.(); } catch { ok = false; }
    toast(ok ? '消されにくくする設定が有効です' : 'ブラウザに断られました（ホーム画面に追加すると通りやすくなります）', 3200);
    await renderStorage();
  });
}

export async function renderSettings() {
  await fillForm();
  await renderStorage();
}

async function fillForm() {
  const s = await store.getSettings();
  const f = $('#settings-form');
  for (const r of RARITIES) {
    f.elements[`rate-${r}`].value = s.rates[r];
    f.elements[`dormant-${r}`].value = s.dormantDays[r];
  }
  f.elements.pity.value = s.pityCount;
  f.elements.cooldown.value = s.cooldownHours;
  f.elements['bonus-reroll'].value = s.bonusRerollHours;
  f.elements['bonus-top'].value = s.bonusTopHours;
  f.elements.fakeout.value = s.fakeOutRate;
  updateRateTotal();
}

function readRates() {
  const f = $('#settings-form');
  const rates = {};
  for (const r of RARITIES) rates[r] = Number(f.elements[`rate-${r}`].value) || 0;
  return rates;
}

function updateRateTotal() {
  const rates = readRates();
  const total = Math.round(Object.values(rates).reduce((a, b) => a + b, 0) * 100) / 100;
  const el = $('#rate-total');
  el.textContent = `合計 ${total}%`;
  el.classList.toggle('warn', total !== 100);
}

async function save() {
  const f = $('#settings-form');
  const rates = readRates();
  const total = Object.values(rates).reduce((a, b) => a + b, 0);
  if (total <= 0) {
    await alertDialog('排出率', 'どれか1つは 0 より大きくしてください。');
    return;
  }
  if (Math.abs(total - 100) > 0.001) {
    const ok = await confirmDialog('排出率の合計が100%ではありません', `合計 ${total}% です。このまま保存すると、比率として使います（例：合計が200%なら、それぞれ半分の確率）。`, 'このまま保存');
    if (!ok) return;
  }
  const dormantDays = {};
  for (const r of RARITIES) dormantDays[r] = f.elements[`dormant-${r}`].value;
  await store.saveSettings({
    rates,
    dormantDays,
    pityCount: f.elements.pity.value,
    cooldownHours: f.elements.cooldown.value,
    bonusRerollHours: f.elements['bonus-reroll'].value,
    bonusTopHours: f.elements['bonus-top'].value,
    fakeOutRate: f.elements.fakeout.value,
  });
  await fillForm();
  toast('設定を保存しました');
  emitChange();
}

// ---------- 保存場所 ----------

async function renderStorage() {
  const el = $('#storage-info');
  const photos = await store.listPhotos();
  let usage = NaN;
  let persisted = false;
  try {
    const est = await navigator.storage?.estimate?.();
    usage = est?.usage;
  } catch { /* 取れない端末もある */ }
  try { persisted = !!(await navigator.storage?.persisted?.()); } catch { persisted = false; }
  el.textContent = [
    `写真 ${photos.length}枚・使用量 ${fmtBytes(usage)}`,
    `消されにくくする設定：${persisted ? '有効 ♡' : '無効'}`,
    persisted ? '' : '※ ホーム画面に追加して使うと有効になりやすいです。念のためバックアップも作っておいてね。',
  ].filter(Boolean).join('\n');
  el.style.whiteSpace = 'pre-line';
  $('#storage-persist').hidden = persisted;
}

// ---------- バックアップ ----------

async function makeBackup() {
  if (busy) return;
  busy = true;
  const btn = $('#backup-make');
  const prog = $('#backup-progress');
  const bar = $('#backup-progress-bar');
  const text = $('#backup-progress-text');
  btn.disabled = true;
  $('#backup-ready').hidden = true;
  prog.hidden = false;
  bar.style.width = '0%';
  text.textContent = 'まとめています…';
  try {
    const { blob, count } = await buildBackup((done, total) => {
      bar.style.width = `${Math.round((done / total) * 100)}%`;
      text.textContent = `まとめています… ${done} / ${total}`;
    });
    const name = backupFileName();
    backupFile = new File([blob], name, { type: 'application/zip' });
    if (backupUrl) URL.revokeObjectURL(backupUrl);
    backupUrl = URL.createObjectURL(backupFile);
    const a = $('#backup-download');
    a.href = backupUrl;
    a.download = name;
    let canShare = false;
    try { canShare = !!navigator.canShare?.({ files: [backupFile] }); } catch { canShare = false; }
    $('#backup-share').hidden = !canShare;
    $('#backup-ready-text').textContent = `写真 ${count}枚・${fmtBytes(blob.size)} のバックアップができました。下のボタンから保存してください（iPhoneは「共有メニューから保存」→「"ファイル"に保存」がおすすめ）。`;
    $('#backup-ready').hidden = false;
  } catch (e) {
    await alertDialog('バックアップを作れませんでした', e?.message || String(e));
  } finally {
    prog.hidden = true;
    btn.disabled = false;
    busy = false;
  }
}

async function shareBackup() {
  if (!backupFile) return;
  try {
    await navigator.share({ files: [backupFile], title: backupFile.name });
  } catch (e) {
    if (e?.name !== 'AbortError') {
      await alertDialog('共有できませんでした', '「ファイルとしてダウンロード」を試してください。');
    }
  }
}

async function restore(file) {
  if (busy) return;
  busy = true;
  const prog = $('#backup-progress');
  const bar = $('#backup-progress-bar');
  const text = $('#backup-progress-text');
  prog.hidden = false;
  bar.style.width = '0%';
  text.textContent = 'バックアップを確認しています…';
  try {
    const backup = await readBackup(file, (done, total) => {
      bar.style.width = `${total ? Math.round((done / total) * 100) : 100}%`;
      text.textContent = `バックアップを確認しています… ${done} / ${total}`;
    });
    prog.hidden = true;
    if (backup.items.length === 0 && backup.broken > 0) {
      await alertDialog('復元できません', 'バックアップの中の写真が壊れていて読み込めませんでした。');
      return;
    }
    const current = (await store.listPhotos()).length;
    const lines = [
      `${backup.exportedAt ? fmtDateTime(backup.exportedAt) : '日時不明'} に作ったバックアップです。`,
      `写真 ${backup.items.length}枚${backup.broken ? `（壊れていた${backup.broken}枚は除きます）` : ''}`,
      '',
      `今のデータ（写真 ${current}枚・評価・天井カウント・設定）は、すべてこのバックアップの内容に置き換わります。`,
    ];
    const choice = await dialog({
      title: 'バックアップから復元',
      message: lines.join('\n'),
      buttons: [
        { label: '置き換えて復元する', value: 'ok', kind: 'danger' },
        { label: 'やめる', value: 'no', kind: 'ghost' },
      ],
    });
    if (choice !== 'ok') return;
    prog.hidden = false;
    text.textContent = '復元しています…';
    bar.style.width = '100%';
    await applyBackup(backup);
    toast(`写真 ${backup.items.length}枚を復元しました`);
    emitChange();
    await renderSettings();
  } catch (e) {
    const msg = e?.name === 'QuotaExceededError'
      ? '端末の空き容量が足りませんでした。今のデータはそのままです。'
      : (e?.message || String(e));
    await alertDialog('復元できませんでした', msg);
  } finally {
    prog.hidden = true;
    busy = false;
  }
}
