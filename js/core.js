/**
 * のむナビ — 計算・判定ロジック（純粋関数）
 *
 * 画面（app.js）からも node:test からも同じ関数を読み込む。
 * 数値はいずれも「推定・目安」であり、医学的診断ではない。
 */

export const ALCOHOL_DENSITY = 0.8; // 純アルコール比重（g/ml）
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
/** 現在ペースの窓（分）。1杯の寄与はこの時間で直線的に0まで薄れる */
export const PACE_WINDOW_MIN = 60;
export const PACE_WINDOW_MS = PACE_WINDOW_MIN * MINUTE;
export const ALERT_COOLDOWN_MS = 15 * MINUTE;

/** 性別ごとの基本値（g/日） */
export const GENDER_BASE_LIMIT_G = { male: 40, female: 20 };
/** 血中アルコール濃度の推定に使う r（体内水分量係数） */
export const BAC_R = { male: 0.68, female: 0.55 };
/** 経時減衰（体重1kgあたり1時間に分解される純アルコール量 g） */
export const ELIMINATION_G_PER_KG_HOUR = 0.1;

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function round1(value) {
  return Math.round((Number(value) + Number.EPSILON) * 10) / 10;
}

export function pad2(value) {
  return String(value).padStart(2, '0');
}

/** 純アルコール量(g) = 容量ml × 度数% ÷ 100 × 0.8 */
export function pureAlcoholG(volumeMl, abv) {
  const volume = Number(volumeMl);
  const alcohol = Number(abv);
  if (!Number.isFinite(volume) || !Number.isFinite(alcohol)) return 0;
  if (volume <= 0 || alcohol <= 0) return 0;
  return volume * (alcohol / 100) * ALCOHOL_DENSITY;
}

/** 年齢係数: 65歳以上は 0.8、それ未満は 1.0 */
export function ageCoefficient(age) {
  const value = Number(age);
  if (!Number.isFinite(value) || value <= 0) return 1;
  return value >= 65 ? 0.8 : 1;
}

/** 体重係数: 体重 ÷ 65 を 0.7〜1.3 にクランプ */
export function weightCoefficient(weight) {
  const value = Number(weight);
  if (!Number.isFinite(value) || value <= 0) return 1;
  return clamp(value / 65, 0.7, 1.3);
}

/**
 * 目安量(g/日) = 性別基本値（男40g／女20g）× 年齢係数 × 体重係数
 * 例: 男性30歳65kg → 40.0g ／ 女性70歳50kg → 12.3g
 */
export function dailyLimitG(profile = {}) {
  const base = GENDER_BASE_LIMIT_G[profile.gender] ?? GENDER_BASE_LIMIT_G.male;
  return round1(base * ageCoefficient(profile.age) * weightCoefficient(profile.weight));
}

/** 設定から今日の目安量を決める（自動算出 OFF なら手動入力値） */
export function resolveLimitG(settings = {}) {
  if (settings.autoBasis === false) {
    const manual = Number(settings.manualLimitG);
    return Number.isFinite(manual) && manual > 0 ? round1(manual) : 0;
  }
  return dailyLimitG(settings);
}

/** 設定からペース目安(g/時)を決める（未設定時は 20g/時） */
export function resolvePaceLimitG(settings = {}) {
  const value = Number(settings.paceLimitG);
  return Number.isFinite(value) && value > 0 ? round1(value) : 20;
}

export function startOfLocalDay(timestamp) {
  const date = new Date(timestamp);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function isSameLocalDay(a, b) {
  return startOfLocalDay(a) === startOfLocalDay(b);
}

/**
 * 現在のペース(g/時)。直近60分の飲酒記録を、経過時間に比例して薄めて合計する。
 *   ペース = Σ g_i × max(0, 1 − 経過分_i ÷ 60)
 * 記録直後は記録したgそのもの、60分経過で0（寄与なし）。小数1桁に丸める。
 *
 * 今日まだ飲酒記録がなく、直近60分にも記録がなければ null（画面は「—」）。
 * 今日の記録がある（飲酒中・終了後）のに窓内が空なら 0.0 を返す。
 */
export function paceGPerHour(events = [], now = Date.now()) {
  let total = 0;
  for (const event of events) {
    if (event.type !== 'drink') continue;
    // 端末時刻のずれで未来の記録になっていても、寄与は記録したgを超えない
    const elapsedMin = Math.max(0, (now - Number(event.at)) / MINUTE);
    if (!Number.isFinite(elapsedMin) || elapsedMin >= PACE_WINDOW_MIN) continue;
    total += (Number(event.g) || 0) * (1 - elapsedMin / PACE_WINDOW_MIN);
  }
  const value = round1(total);
  const drankToday = events.some(
    (event) => event.type === 'drink' && isSameLocalDay(event.at, now)
  );
  if (!drankToday && value === 0) return null;
  return value;
}

/** ローカル日付キー（YYYY-MM-DD） */
export function dayKey(timestamp) {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** YYYY-MM-DD をその日のローカル 0:00 のタイムスタンプに戻す（不正なら null） */
export function parseDayKey(key) {
  if (typeof key !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return date.getTime();
}

/** 指定した日（0:00〜23:59）の集計。key は YYYY-MM-DD */
export function summarizeDay(events = [], key = dayKey(Date.now())) {
  const dayEvents = events.filter((event) => dayKey(event.at) === key);
  const drinks = dayEvents.filter((event) => event.type === 'drink');
  const totalG = drinks.reduce((sum, event) => sum + (Number(event.g) || 0), 0);
  return {
    key,
    totalG: round1(totalG),
    cups: drinks.length,
    waterCount: dayEvents.filter((event) => event.type === 'water').length,
    drinks,
    events: [...dayEvents].sort((a, b) => b.at - a.at),
    firstDrinkAt: drinks.length ? Math.min(...drinks.map((event) => event.at)) : null,
    lastDrinkAt: drinks.length ? Math.max(...drinks.map((event) => event.at)) : null,
  };
}

/** 当日（0:00〜23:59）の集計 */
export function summarizeToday(events = [], now = Date.now()) {
  const summary = summarizeDay(events, dayKey(now));
  return { ...summary, pace: paceGPerHour(events, now) };
}

/** 最後の1杯からの経過（分単位）。1分未満は「1分未満」 */
export function formatSinceDrink(ms) {
  const minutes = Math.floor(Math.max(0, Number(ms) || 0) / MINUTE);
  if (minutes < 1) return '1分未満';
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours > 0 ? `${hours}時間${rest}分` : `${rest}分`;
}

/** 記録した場合の影響（バッジ・確認画面の警告に使う） */
export function recordImpact({
  todayG = 0,
  g = 0,
  limitG = 40,
  pace = null,
  paceLimitG = 20,
} = {}) {
  const limit = Number(limitG) || 0;
  const postTotalG = round1(Number(todayG) + Number(g));
  const ratio = limit > 0 ? postTotalG / limit : 0;
  const nearThreshold = round1(limit * 0.8);
  const over = limit > 0 && postTotalG > limit;
  const near = !over && limit > 0 && postTotalG >= nearThreshold;
  const paceAfter = round1((pace === null || pace === undefined ? 0 : Number(pace)) + Number(g));
  const overPace = paceAfter > Number(paceLimitG);
  return {
    postTotalG,
    ratio,
    over,
    near,
    level: over ? 'over' : near ? 'near' : 'none',
    paceAfter,
    overPace,
  };
}

/** カレンダー用の月グリッド（日曜始まり・7列）。weeks[] は 7 要素の配列 */
export function monthMatrix(year, month) {
  const first = new Date(year, month, 1);
  const firstWeekday = first.getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const totalCells = Math.ceil((firstWeekday + daysInMonth) / 7) * 7;
  const weeks = [];
  for (let index = 0; index < totalCells; index += 1) {
    const dayNumber = index - firstWeekday + 1;
    const inMonth = dayNumber >= 1 && dayNumber <= daysInMonth;
    const cell = inMonth
      ? { day: dayNumber, inMonth: true, key: `${year}-${pad2(month + 1)}-${pad2(dayNumber)}` }
      : { day: null, inMonth: false, key: null };
    if (index % 7 === 0) weeks.push([]);
    weeks[weeks.length - 1].push(cell);
  }
  return weeks;
}

/** 10/25（土）形式 */
export function formatDayLabel(key) {
  const timestamp = parseDayKey(key);
  if (timestamp === null) return key;
  const date = new Date(timestamp);
  const weekdays = ['日', '月', '火', '水', '木', '金', '土'];
  return `${date.getMonth() + 1}/${date.getDate()}（${weekdays[date.getDay()]}）`;
}

/**
 * 警告の判定。
 * 黄色（near）＝今日の量が目安の80%以上／ポップアップ（over）＝目安超過 or 現在ペースが目安超。
 */
export function warningState({
  todayG = 0,
  pace = null,
  limitG = 0,
  paceLimitG = 20,
  enabled = true,
} = {}) {
  const limit = Number(limitG) || 0;
  const ratio = limit > 0 ? Number(todayG) / limit : 0;
  const nearThreshold = round1(limit * 0.8);
  const overTotal = limit > 0 && Number(todayG) > limit;
  const overPace =
    pace !== null && pace !== undefined && Number(pace) > Number(paceLimitG);
  const conditions = [];
  if (overTotal) conditions.push('total');
  if (overPace) conditions.push('pace');

  let level = 'none';
  if (enabled) {
    if (conditions.length > 0) level = 'over';
    else if (limit > 0 && Number(todayG) >= nearThreshold) level = 'near';
  }

  return {
    level,
    ratio,
    overTotal,
    overPace,
    conditions,
    thresholdG: nearThreshold,
    amountPercent: limit > 0 ? clamp((Number(todayG) / limit) * 100, 0, 100) : 0,
  };
}

/* ------------------------------------------ アルコール分解の目安（v1.4） */

/**
 * 分解速度（純アルコール g/時）。厚生労働省「アルコールウォッチ」の参考値
 * 「純アルコール10gあたり約2.5時間」をそのまま使う（年齢・性別・体重は使わない）。
 */
export const ELIMINATION_G_PER_HOUR = 4;
/** 目安の対象にする飲酒記録の範囲（直近24時間） */
export const BREAKDOWN_WINDOW_MS = 24 * HOUR;

/** 目安の対象になる飲酒記録（直近24時間・water と 0g を除く・時刻昇順） */
export function breakdownDrinks(events = [], now = Date.now()) {
  const from = now - BREAKDOWN_WINDOW_MS;
  return events
    .filter((event) => event.type === 'drink' && Number(event.g) > 0)
    // 端末時刻のずれで未来の記録になっていても、現在時刻として扱う
    .map((event) => ({ at: Math.min(Number(event.at) || 0, now), g: Number(event.g) || 0 }))
    .filter((event) => event.at >= from)
    .sort((a, b) => a.at - b.at);
}

/**
 * アルコール分解の目安。
 *
 * 残存アルコールは「飲んだ順に 4g/時 で消化していく」方式で求める（二重計算の回避）:
 *   記録を時刻昇順に処理し、finish = max(finish, t_i) + g_i / 4 時間
 * 推定分解完了時刻 = 最後の finish。残存g = 4 × (完了時刻 − 現在時刻)（0未満は0）。
 * 例: 20g@19:00・20g@23:30 → 1杯目 0:00 完了、残り 2g + 20g = 22g → 5:00 完了。
 *
 * 表示はすべて「見込み・目安・推定」であり、分解を保証するものではない。
 */
export function breakdownEstimate(events = [], now = Date.now()) {
  const drinks = breakdownDrinks(events, now);
  const totalG = round1(drinks.reduce((sum, drink) => sum + drink.g, 0));
  const empty = {
    hasData: false,
    totalG: 0,
    overnightG: 0,
    finishAt: null,
    remainingG: 0,
    remainingMs: 0,
    durationMin: 0,
    percent: 0,
    complete: false,
    lastDrinkAt: null,
  };
  if (drinks.length === 0 || totalG <= 0) return empty;

  let finish = 0;
  for (const drink of drinks) {
    finish = Math.max(finish, drink.at) + (drink.g / ELIMINATION_G_PER_HOUR) * HOUR;
  }

  const todayKey = dayKey(now);
  const overnightG = round1(
    drinks.filter((drink) => dayKey(drink.at) !== todayKey).reduce((sum, drink) => sum + drink.g, 0)
  );
  const remainingMs = Math.max(0, finish - now);
  const remainingG = round1((ELIMINATION_G_PER_HOUR * remainingMs) / HOUR);
  const durationMin = Math.round((totalG / ELIMINATION_G_PER_HOUR) * 60);
  const percent =
    totalG > 0 ? clamp(Math.round(((totalG - remainingG) / totalG) * 100), 0, 100) : 0;

  return {
    hasData: true,
    totalG,
    overnightG,
    finishAt: finish,
    remainingG,
    remainingMs,
    durationMin,
    percent: remainingMs === 0 ? 100 : percent,
    complete: remainingMs === 0,
    lastDrinkAt: Math.max(...drinks.map((drink) => drink.at)),
  };
}

/** 残り時間の表記「あと約◯時間◯分」「あと約◯分」「まもなく」 */
export function formatBreakdownRemaining(ms) {
  const total = Number(ms);
  if (!Number.isFinite(total) || total <= 0) return 'まもなく';
  // 残りは切り捨て（多めに見せない）。1分未満は「まもなく」
  const minutes = Math.floor(total / MINUTE);
  if (minutes < 1) return 'まもなく';
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours > 0) return rest > 0 ? `あと約${hours}時間${rest}分` : `あと約${hours}時間`;
  return `あと約${rest}分`;
}

/** 推定分解時間の表記「9時間54分」「54分」「9時間」（1分単位に丸め） */
export function formatBreakdownDuration(minutes) {
  const total = Math.max(0, Math.round(Number(minutes) || 0));
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (hours > 0) return rest > 0 ? `${hours}時間${rest}分` : `${hours}時間`;
  return `${rest}分`;
}

/**
 * 推定時刻の表記（必ず「頃」を付ける）
 *   当日中=「今日 21:40頃」／翌日0:00〜11:59=「翌朝 5:56頃」／
 *   翌日12:00以降=「明日 21:40頃」／2日以上先=「11/17 3:20頃」
 */
export function formatEtaLabel(timestamp, now = Date.now()) {
  const value = Number(timestamp);
  if (!Number.isFinite(value)) return '—';
  const date = new Date(value);
  // 「翌朝 5:56頃」のように時は0埋めしない（タイムラインの formatClock とは別表記）
  const clock = `${date.getHours()}:${pad2(date.getMinutes())}`;
  const dayDiff = Math.round((startOfLocalDay(value) - startOfLocalDay(now)) / (24 * HOUR));
  if (dayDiff <= 0) return `今日 ${clock}頃`;
  if (dayDiff === 1) return date.getHours() < 12 ? `翌朝 ${clock}頃` : `明日 ${clock}頃`;
  return `${date.getMonth() + 1}/${date.getDate()} ${clock}頃`;
}

/** ゲージ: 0〜目安ペースの1.5倍を 0〜100% に写像する */
export function gaugePercent(pace, paceLimitG) {
  const limit = Number(paceLimitG);
  if (pace === null || pace === undefined) return 0;
  if (!Number.isFinite(limit) || limit <= 0) return 0;
  return clamp((Number(pace) / (limit * 1.5)) * 100, 0, 100);
}

/** 目安ペースの目盛りの位置（%） */
export function gaugeTickPercent() {
  return (1 / 1.5) * 100;
}

/**
 * 推定血中アルコール濃度。
 * 純アルコールg × 100 ÷ (体重kg × r)、体重×0.1g/時で経時減衰。
 * mgPer100ml は式の出力そのもの、percent は % 表記に直した値。
 */
export function estimatedBac(drinks = [], profile = {}, now = Date.now()) {
  const list = drinks.filter((drink) => drink.type === 'drink' || Number(drink.g) > 0);
  const weight = Number(profile.weight) || 0;
  if (list.length === 0 || weight <= 0) {
    return { remainingG: 0, mgPer100ml: 0, percent: 0 };
  }
  const r = BAC_R[profile.gender] ?? BAC_R.male;
  const totalG = list.reduce((sum, drink) => sum + (Number(drink.g) || 0), 0);
  const firstAt = Math.min(...list.map((drink) => drink.at));
  const hours = Math.max(0, (now - firstAt) / HOUR);
  const remainingG = Math.max(0, totalG - weight * ELIMINATION_G_PER_KG_HOUR * hours);
  const mgPer100ml = (remainingG * 100) / (weight * r);
  return {
    remainingG: round1(remainingG),
    mgPer100ml: round1(mgPer100ml),
    percent: Math.round((mgPer100ml / 1000) * 1000) / 1000,
  };
}

export function formatG(value) {
  const number = Number(value);
  return (Number.isFinite(number) ? number : 0).toFixed(1);
}

export function formatClock(timestamp) {
  const date = new Date(timestamp);
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function formatDateLabel(timestamp) {
  const date = new Date(timestamp);
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

/** 経過時間（1時間未満は MM:SS、1時間以上は H:MM:SS） */
export function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return hours > 0
    ? `${hours}:${pad2(minutes)}:${pad2(seconds)}`
    : `${pad2(minutes)}:${pad2(seconds)}`;
}

/** 記録の表示名（例: ビール・中ジョッキ） */
export function recordLabel(record = {}) {
  const name = record.name ?? record.drinkName ?? '';
  const size = record.sizeLabel ?? '';
  if (name && size) return `${name}・${size}`;
  return name || size || '飲酒';
}

/** プリセットのお酒。favorite が true の4種がお気に入り初期値。 */
export const PRESET_DRINKS = [
  {
    id: 'beer',
    name: 'ビール',
    abv: 5,
    icon: 'beer',
    color: 'amber',
    favorite: true,
    order: 0,
    sizes: [
      { label: '缶 350', volumeMl: 350 },
      { label: '中ジョッキ', volumeMl: 500 },
      { label: '缶 500', volumeMl: 500 },
      { label: 'グラス', volumeMl: 250 },
      { label: '瓶 小', volumeMl: 334 },
      { label: '瓶 中', volumeMl: 500 },
      { label: '瓶 大', volumeMl: 633 },
      { label: '大ジョッキ', volumeMl: 1000 },
    ],
  },
  {
    id: 'highball',
    name: 'ハイボール',
    abv: 7,
    icon: 'highball',
    color: 'sky',
    favorite: true,
    order: 1,
    sizes: [
      { label: 'グラス', volumeMl: 250 },
      { label: '缶 350', volumeMl: 350 },
      { label: '缶 500', volumeMl: 500 },
      { label: 'ジョッキ', volumeMl: 500 },
    ],
  },
  {
    id: 'chuhai',
    name: 'チューハイ・サワー',
    abv: 5,
    icon: 'chuhai',
    color: 'mint',
    favorite: true,
    order: 2,
    sizes: [
      { label: '缶 350', volumeMl: 350 },
      { label: '缶 500', volumeMl: 500 },
      { label: 'グラス', volumeMl: 250 },
      { label: 'ジョッキ', volumeMl: 500 },
    ],
  },
  {
    id: 'whisky',
    name: 'ウイスキー',
    abv: 40,
    icon: 'whisky',
    color: 'lilac',
    favorite: true,
    order: 3,
    sizes: [
      { label: 'シングル', volumeMl: 30 },
      { label: 'ダブル', volumeMl: 60 },
      { label: 'ロック', volumeMl: 30 },
    ],
  },
  {
    id: 'whisky-wari',
    name: 'ウイスキー割り',
    abv: 10,
    icon: 'highball',
    color: 'lilac',
    favorite: false,
    order: 4,
    sizes: [
      { label: '水割り', volumeMl: 180 },
      { label: 'お湯割り', volumeMl: 180 },
      { label: 'ロング', volumeMl: 240 },
    ],
  },
  {
    id: 'strong',
    name: 'ストロング系',
    abv: 9,
    icon: 'chuhai',
    color: 'mint',
    favorite: false,
    order: 5,
    sizes: [
      { label: '缶 350', volumeMl: 350 },
      { label: '缶 500', volumeMl: 500 },
    ],
  },
  {
    id: 'sake',
    name: '日本酒',
    abv: 15,
    icon: 'sake',
    color: 'sand',
    favorite: false,
    order: 6,
    sizes: [
      { label: '1合', volumeMl: 180 },
      { label: '半合', volumeMl: 90 },
      { label: '2合', volumeMl: 360 },
      { label: 'ワンカップ', volumeMl: 180 },
      { label: '1勺', volumeMl: 18 },
    ],
  },
  {
    id: 'wine',
    name: 'ワイン',
    abv: 12,
    icon: 'wine',
    color: 'rose',
    favorite: false,
    order: 7,
    sizes: [
      { label: 'ワイングラス', volumeMl: 125 },
      { label: 'グラス', volumeMl: 250 },
      { label: 'ハーフボトル', volumeMl: 375 },
      { label: 'ボトル', volumeMl: 750 },
    ],
  },
  {
    id: 'sparkling',
    name: 'スパークリングワイン',
    abv: 11,
    icon: 'wine',
    color: 'rose',
    favorite: false,
    order: 8,
    sizes: [
      { label: 'グラス', volumeMl: 125 },
      { label: 'ハーフボトル', volumeMl: 375 },
    ],
  },
  {
    id: 'shochu',
    name: '焼酎',
    abv: 25,
    icon: 'shochu',
    color: 'sky',
    favorite: false,
    order: 9,
    sizes: [
      { label: 'ロック', volumeMl: 90 },
      { label: 'ストレート', volumeMl: 90 },
      { label: '1合', volumeMl: 180 },
    ],
  },
  {
    id: 'shochu-wari',
    name: '焼酎割り',
    abv: 12.5,
    icon: 'shochu',
    color: 'sky',
    favorite: false,
    order: 10,
    sizes: [
      { label: '水割り', volumeMl: 180 },
      { label: 'お湯割り', volumeMl: 180 },
      { label: 'ソーダ割り', volumeMl: 180 },
      { label: 'お茶割り', volumeMl: 180 },
    ],
  },
  {
    id: 'umeshu',
    name: '梅酒',
    abv: 12,
    icon: 'wine',
    color: 'rose',
    favorite: false,
    order: 11,
    sizes: [
      { label: 'ロック', volumeMl: 90 },
      { label: 'ストレート', volumeMl: 60 },
    ],
  },
  {
    id: 'umeshu-soda',
    name: '梅酒ソーダ',
    abv: 6,
    icon: 'highball',
    color: 'rose',
    favorite: false,
    order: 12,
    sizes: [
      { label: 'グラス', volumeMl: 180 },
      { label: 'ロング', volumeMl: 240 },
    ],
  },
  {
    id: 'cocktail',
    name: 'カクテル',
    abv: 8,
    icon: 'cocktail',
    color: 'mint',
    favorite: false,
    order: 13,
    sizes: [
      { label: 'グラス', volumeMl: 200 },
      { label: 'ロング', volumeMl: 300 },
    ],
  },
  {
    id: 'cider',
    name: 'シードル',
    abv: 5,
    icon: 'beer',
    color: 'amber',
    favorite: false,
    order: 14,
    sizes: [
      { label: '缶 350', volumeMl: 350 },
      { label: '瓶 330', volumeMl: 330 },
    ],
  },
];

export const DEFAULT_SETTINGS = {
  id: 'main',
  age: 30,
  gender: 'male',
  weight: 65,
  autoBasis: true,
  manualLimitG: 40,
  paceLimitG: 20,
  warnEnabled: true,
  session: { startedAt: null, startEventId: null },
  alertShown: { total: 0, pace: 0 },
  seededAt: null,
};

/** お酒編集用のアイコン候補 */
export const ICON_KEYS = [
  'beer',
  'highball',
  'chuhai',
  'whisky',
  'sake',
  'wine',
  'shochu',
  'cocktail',
];
