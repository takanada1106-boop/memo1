// ガチャのルール（画面や保存とは切り離した純粋なロジック）

export const RARITIES = ['N', 'R', 'SR'];
export const TOP = 'SR';                 // いちばん上のレア度（天井・溜めボーナスで確定するもの）
export const DAY = 24 * 60 * 60 * 1000;
export const HOUR = 60 * 60 * 1000;

export const DEFAULT_SETTINGS = {
  rates: { N: 50, R: 32, SR: 18 },        // 排出率（%）
  pityCount: 10,                           // この回数SRが出なかったら次はSR確定
  dormantDays: { N: 7, R: 7, SR: 14 },     // 表示後に出なくなる日数
  cooldownHours: 24,                       // セッション終了後、次に引けるまで
  bonusRerollHours: 48,                    // 前回終了からこの時間待つと引き直し+1（0で無効）
  bonusTopHours: 72,                       // 前回終了からこの時間待つとSR確定（0で無効）
  fakeOutRate: 25,                         // R・SRのとき逆転演出になる割合（%）
};

export const MAX_REROLLS = 2;         // 引き直しは2回まで（1セッション最大3枚）
export const NEW_BONUS_VIEWS = 2;     // 表示回数がこれ未満なら新着扱い
export const NEW_BONUS_WEIGHT = 3;    // 新着の出やすさ（倍）
export const PROMOTE_STREAK = 3;      // ★3がこの回数続いたら昇格候補

/** 古いデータ（SSR）や不正値を、今のレア度に直す */
export function normalizeRarity(r) {
  if (r === 'SSR') return 'SR';
  return RARITIES.includes(r) ? r : 'N';
}

/** 保存されている設定を、欠けや不正値を補って正しい形にする */
export function normalizeSettings(raw) {
  const d = DEFAULT_SETTINGS;
  const s = raw && typeof raw === 'object' ? raw : {};
  const num = (v, def, min, max) => {
    const n = Number(v);
    if (v === '' || v === null || v === undefined || !Number.isFinite(n)) return def;
    return Math.min(max, Math.max(min, n));
  };
  const rates = {};
  const dormantDays = {};
  for (const r of RARITIES) {
    rates[r] = num(s.rates?.[r], d.rates[r], 0, 100);
    dormantDays[r] = num(s.dormantDays?.[r], d.dormantDays[r], 0, 365);
  }
  return {
    rates,
    pityCount: Math.round(num(s.pityCount, d.pityCount, 1, 999)),
    dormantDays,
    cooldownHours: num(s.cooldownHours, d.cooldownHours, 0, 24 * 30),
    bonusRerollHours: num(s.bonusRerollHours, d.bonusRerollHours, 0, 24 * 60),
    bonusTopHours: num(s.bonusTopHours, d.bonusTopHours, 0, 24 * 60),
    fakeOutRate: num(s.fakeOutRate, d.fakeOutRate, 0, 100),
  };
}

/** 排出率に従ってレア度を1つ決める */
export function rollRarity(rates, rand = Math.random) {
  const weights = RARITIES.map((r) => Math.max(0, Number(rates?.[r]) || 0));
  const total = weights.reduce((a, b) => a + b, 0);
  if (total <= 0) return 'N';
  let x = rand() * total;
  for (let i = 0; i < RARITIES.length; i++) {
    if (x < weights[i]) return RARITIES[i];
    x -= weights[i];
  }
  for (let i = RARITIES.length - 1; i >= 0; i--) if (weights[i] > 0) return RARITIES[i];
  return 'N';
}

/** 休眠が明ける時刻（休眠していなければ 0 以下の値） */
export function dormantUntil(photo, settings) {
  if (!photo.lastShownAt) return 0;
  const days = settings.dormantDays?.[photo.rarity] ?? 0;
  return photo.lastShownAt + days * DAY;
}

export function isDormant(photo, settings, now) {
  return dormantUntil(photo, settings) > now;
}

export function isNew(photo) {
  return (photo.views || 0) < NEW_BONUS_VIEWS;
}

function weightedPick(list, rand) {
  const weights = list.map((p) => (isNew(p) ? NEW_BONUS_WEIGHT : 1));
  const total = weights.reduce((a, b) => a + b, 0);
  let x = rand() * total;
  for (let i = 0; i < list.length; i++) {
    if (x < weights[i]) return list[i];
    x -= weights[i];
  }
  return list[list.length - 1];
}

/** 休眠明けが一番近いもの（同点ならランダム） */
function soonestAwake(list, settings, rand) {
  let best = [];
  let bestT = Infinity;
  for (const p of list) {
    const t = dormantUntil(p, settings);
    if (t < bestT) { bestT = t; best = [p]; }
    else if (t === bestT) best.push(p);
  }
  return best[Math.floor(rand() * best.length)] || best[0];
}

/**
 * 1枚選ぶ。
 * - forceTop が true（天井・溜めボーナス）なら SR 確定。
 *   SR が全部休眠中でも「確定」を優先し、休眠明けが一番近い SR を出す。SR が1枚も無い時だけ下のレア度へ。
 * - 通常は、狙ったレア度が全部休眠中（または写真が無い）なら 1つ下 → さらに下 … と探す。
 *   下に無ければ上のレア度から探す。全部休眠中なら、休眠明けが一番近い写真を出す。
 * - exclude（このセッションで既に出た写真）は、他に候補がある限り出さない。
 * - 同じレア度の中では、新着（表示回数2回未満）が3倍出やすい。
 */
export function pickPhoto(photos, { settings, now, rand = Math.random, forceTop = false, exclude = new Set() }) {
  if (!photos || photos.length === 0) return null;
  const rolled = forceTop ? TOP : rollRarity(settings.rates, rand);

  const notExcluded = photos.filter((p) => !exclude.has(p.id));
  const pool = notExcluded.length ? notExcluded : photos;
  const awake = pool.filter((p) => !isDormant(p, settings, now));

  if (forceTop) {
    const tops = pool.filter((p) => p.rarity === TOP);
    if (tops.length) {
      const awakeTops = tops.filter((p) => !isDormant(p, settings, now));
      if (awakeTops.length) return { photo: weightedPick(awakeTops, rand), rolled, fallback: 'none' };
      return { photo: soonestAwake(tops, settings, rand), rolled, fallback: 'dormant-top' };
    }
  }

  const idx = RARITIES.indexOf(rolled);
  const order = [];
  for (let i = idx; i >= 0; i--) order.push(RARITIES[i]);
  for (let i = idx + 1; i < RARITIES.length; i++) order.push(RARITIES[i]);

  for (const r of order) {
    const cands = awake.filter((p) => p.rarity === r);
    if (cands.length) return { photo: weightedPick(cands, rand), rolled, fallback: r === rolled ? 'none' : 'rarity' };
  }
  return { photo: soonestAwake(pool, settings, rand), rolled, fallback: 'soonest' };
}

/** 評価を反映した写真データを返す（★3が続いた回数と昇格候補マーク） */
export function applyRating(photo, stars, now) {
  const p = { ...photo };
  const ratings = Array.isArray(p.ratings) ? p.ratings.slice(-29) : [];
  ratings.push({ at: now, stars });
  p.ratings = ratings;
  p.streak3 = stars === 3 ? (p.streak3 || 0) + 1 : 0;
  if (p.streak3 >= PROMOTE_STREAK && p.rarity !== TOP) p.candidate = true;
  return p;
}

/** 次に引ける時刻 */
export function nextDrawAt(state, settings) {
  if (!state?.lastSessionEndAt) return 0;
  return state.lastSessionEndAt + settings.cooldownHours * HOUR;
}

/** 天井まであと何回か（0 なら次はSR確定） */
export function pityLeft(state, settings) {
  return Math.max(0, settings.pityCount - (state?.pity || 0));
}

/**
 * 溜めボーナス：前回のセッションを終えてから待った時間で決まる。
 * 一度もガチャを終えていない時はボーナスなし。
 */
export function computeBonus(state, settings, now) {
  const last = state?.lastSessionEndAt || 0;
  if (!last) return { waitedMs: 0, extraRerolls: 0, guaranteeTop: false, rerollAt: 0, topAt: 0 };
  const waited = Math.max(0, now - last);
  const rerollAt = settings.bonusRerollHours > 0 ? last + settings.bonusRerollHours * HOUR : 0;
  const topAt = settings.bonusTopHours > 0 ? last + settings.bonusTopHours * HOUR : 0;
  return {
    waitedMs: waited,
    extraRerolls: rerollAt && now >= rerollAt ? 1 : 0,
    guaranteeTop: !!(topAt && now >= topAt),
    rerollAt,
    topAt,
  };
}

/** このセッションで使える引き直しの回数 */
export function maxRerollsFor(session) {
  return MAX_REROLLS + (session?.bonus?.extraRerolls || 0);
}
