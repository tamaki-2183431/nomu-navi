/**
 * のむナビ — 画面・状態管理
 *
 * 保存は IndexedDB のみ。fetch / XHR / WebSocket などの外部通信は行わない。
 * 記録は「サイズ → 確認画面 → 記録」の3ステップ。飲酒開始・終了ボタンは廃止（旧データは表示のみ）。
 */

import {
  ALERT_COOLDOWN_MS,
  DEFAULT_SETTINGS,
  ICON_KEYS,
  PRESET_DRINKS,
  breakdownEstimate,
  dailyLimitG,
  dayKey,
  estimatedBac,
  formatBreakdownDuration,
  formatBreakdownRemaining,
  formatClock,
  formatDateLabel,
  formatDayLabel,
  formatEtaLabel,
  formatG,
  formatSinceDrink,
  gaugePercent,
  gaugeTickPercent,
  monthMatrix,
  parseDayKey,
  pureAlcoholG,
  recordImpact,
  recordLabel,
  resolveLimitG,
  resolvePaceLimitG,
  round1,
  summarizeDay,
  summarizeToday,
  warningState,
} from './core.js';
import {
  STORES,
  bulkPut,
  clearAll,
  createId,
  getAll,
  getOne,
  put,
  remove,
} from './db.js';
import { icon } from './icons.js';

const TOAST_UNDO_MS = 5000;
const TOAST_MS = 2400;
const MINUTE = 60_000;
/** ホーム表示中の現在ペース再計算の間隔（ミリ秒） */
const PACE_TICK_MS = 10_000;

const state = {
  settings: null,
  drinks: [],
  events: [],
  route: { name: 'home', params: [] },
  toastTimer: null,
  toastUndoTimer: null,
  toastUndoEventId: null,
  homeTimer: null,
  calendar: null,
  booted: false,
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

/* ------------------------------------------------------------ 基本ヘルパー */

function byDrinkOrder(a, b) {
  if (Boolean(b.favorite) !== Boolean(a.favorite)) return b.favorite ? 1 : -1;
  const orderA = Number(a.order ?? 999);
  const orderB = Number(b.order ?? 999);
  if (orderA !== orderB) return orderA - orderB;
  return String(a.name).localeCompare(String(b.name), 'ja');
}

function findDrink(drinkId) {
  return state.drinks.find((drink) => drink.id === drinkId) ?? null;
}

function favoriteDrinks() {
  return state.drinks.filter((drink) => drink.favorite);
}

function otherDrinks() {
  return state.drinks.filter((drink) => !drink.favorite);
}

function findEvent(eventId) {
  return state.events.find((event) => event.id === eventId) ?? null;
}

function summaryToday() {
  return summarizeToday(state.events, Date.now());
}

function limitG() {
  return resolveLimitG(state.settings ?? {});
}

function paceLimitG() {
  return resolvePaceLimitG(state.settings ?? {});
}

function warning() {
  const current = summaryToday();
  return warningState({
    todayG: current.totalG,
    pace: current.pace,
    limitG: limitG(),
    paceLimitG: paceLimitG(),
    enabled: state.settings?.warnEnabled !== false,
  });
}

function todayKey() {
  return dayKey(Date.now());
}

async function saveSettings() {
  await put(STORES.settings, state.settings);
}

async function addEvent(event) {
  await put(STORES.events, event);
  state.events.push(event);
  state.events.sort((a, b) => a.at - b.at);
}

async function removeEvent(eventId) {
  await remove(STORES.events, eventId);
  state.events = state.events.filter((event) => event.id !== eventId);
}

/* ---------------------------------------------------------------- 通知類 */

function hideToast() {
  const element = $('#toast');
  const action = $('#toast-action');
  if (element) element.hidden = true;
  if (action) action.hidden = true;
  clearTimeout(state.toastTimer);
  clearInterval(state.toastUndoTimer);
  state.toastUndoTimer = null;
  state.toastUndoEventId = null;
}

function showToast(message, duration = TOAST_MS) {
  const element = $('#toast');
  const text = $('#toast-text');
  const action = $('#toast-action');
  if (!element || !text) return;
  clearTimeout(state.toastTimer);
  clearInterval(state.toastUndoTimer);
  state.toastUndoTimer = null;
  state.toastUndoEventId = null;
  if (action) action.hidden = true;
  text.textContent = message;
  element.hidden = false;
  state.toastTimer = setTimeout(() => {
    element.hidden = true;
  }, duration);
}

/** 記録直後のトースト（5秒間だけ取り消せる） */
function showRecordToast(event) {
  const element = $('#toast');
  const text = $('#toast-text');
  const action = $('#toast-action');
  const counter = $('#toast-count');
  if (!element || !text || !action) return;

  clearTimeout(state.toastTimer);
  clearInterval(state.toastUndoTimer);

  text.innerHTML = `<span class="toast-name">${esc(recordLabel(event))}</span><span class="toast-msg">を記録しました</span>`;
  action.hidden = false;
  element.hidden = false;
  state.toastUndoEventId = event.id;

  const deadline = Date.now() + TOAST_UNDO_MS;
  const tick = () => {
    const left = Math.max(0, deadline - Date.now());
    if (counter) counter.textContent = String(Math.ceil(left / 1000));
    if (left <= 0) hideToast();
  };
  tick();
  state.toastUndoTimer = setInterval(tick, 100);
}

let confirmResolve = null;

function confirmAction({
  title = '削除しますか？',
  text = '',
  okLabel = '削除する',
  cancelLabel = 'キャンセル',
} = {}) {
  return new Promise((resolve) => {
    const dialog = $('#confirm-dialog');
    $('#confirm-title').textContent = title;
    $('#confirm-text').textContent = text;
    const ok = dialog.querySelector('[data-action="confirm-ok"]');
    const cancel = dialog.querySelector('[data-action="confirm-cancel"]');
    ok.textContent = okLabel;
    cancel.textContent = cancelLabel;
    confirmResolve = resolve;
    dialog.showModal();
  });
}

function settleConfirm(value) {
  const dialog = $('#confirm-dialog');
  if (dialog.open) dialog.close();
  if (confirmResolve) {
    const resolve = confirmResolve;
    confirmResolve = null;
    resolve(value);
  }
}

function showAlertDialog() {
  const dialog = $('#alert-dialog');
  const current = summaryToday();
  const warn = warning();
  const guide = limitG();

  $('#alert-icon').innerHTML = icon('warning', { size: 56 });
  $('#alert-total').textContent = formatG(current.totalG);
  $('#alert-limit').textContent = formatG(guide);
  $('#alert-bar-fill').style.width = `${warn.amountPercent}%`;

  const lines = [];
  if (warn.overTotal) {
    lines.push(
      `今日の純アルコール量が目安（${formatG(guide)}g）を超えています。これ以上の飲酒はやめましょう。`
    );
  }
  if (warn.overPace) {
    lines.push(
      `飲むペースが目安（${formatG(paceLimitG())}g/時）を超えています。水・お茶を飲み、少し休むことを検討してください。`
    );
  }
  $('#alert-text').textContent = lines.join(' ');

  const paceEl = $('#alert-pace');
  if (current.pace === null) {
    paceEl.hidden = true;
  } else {
    paceEl.hidden = false;
    paceEl.textContent = `現在のペース ${formatG(current.pace)} g/時（目安 ${formatG(paceLimitG())} g/時・推定）`;
  }

  if (!dialog.open) dialog.showModal();
}

async function maybeShowAlert() {
  if (!state.booted) return;
  if (state.settings?.warnEnabled === false) return;
  const warn = warning();
  if (warn.level !== 'over') return;

  const shown = { total: 0, pace: 0, ...(state.settings.alertShown ?? {}) };
  const now = Date.now();
  const due = warn.conditions.filter((key) => now - (shown[key] ?? 0) >= ALERT_COOLDOWN_MS);
  if (due.length === 0) return;

  due.forEach((key) => {
    shown[key] = now;
  });
  state.settings.alertShown = shown;
  await saveSettings();
  showAlertDialog();
}

function closeAlertDialog() {
  const dialog = $('#alert-dialog');
  if (dialog.open) dialog.close();
}

/* ------------------------------------------------------------------ 記録 */

function buildDrinkEvent(drink, size) {
  const grams = round1(pureAlcoholG(size.volumeMl, drink.abv));
  return {
    id: createId('ev'),
    type: 'drink',
    at: Date.now(),
    drinkId: drink.id,
    name: drink.name,
    sizeLabel: size.label,
    volumeMl: Number(size.volumeMl),
    abv: Number(drink.abv),
    g: grams,
  };
}

async function recordDrink(drink, size) {
  const event = buildDrinkEvent(drink, size);
  await addEvent(event);
  navigate('#/home');
  showRecordToast(event);
  await maybeShowAlert();
}

async function undoLastRecord() {
  const eventId = state.toastUndoEventId;
  if (!eventId) return;
  const event = findEvent(eventId);
  hideToast();
  await removeEvent(eventId);
  closeAlertDialog();
  render();
}

async function addWater() {
  const event = { id: createId('ev'), type: 'water', at: Date.now() };
  await addEvent(event);
  showToast('水・お茶を記録しました');
  render();
}

/* ---------------------------------------------------------------- ルート */

function readRoute() {
  const raw = location.hash.replace(/^#/, '');
  const parts = raw.split('/').filter(Boolean);
  if (parts.length === 0) return { name: 'home', params: [] };
  if (parts[0] === 'settings') {
    if (!parts[1]) return { name: 'settings', params: [] };
    return { name: `settings:${parts[1]}`, params: parts.slice(2) };
  }
  return { name: parts[0], params: parts.slice(1) };
}

function navigate(path) {
  const target = path.startsWith('#') ? path : `#${path}`;
  if (location.hash === target) {
    render();
    return;
  }
  location.hash = target;
}

function goBack(fallback = '#/home') {
  if (history.length > 1) {
    history.back();
  } else {
    navigate(fallback);
  }
}

/* --------------------------------------------------------------- 画面部品 */

function drinkTile(drink) {
  return `<button class="fav-tile tile-${esc(drink.color ?? 'plain')}" type="button" data-action="pick-drink" data-drink-id="${esc(drink.id)}">
    <span class="tile-icon">${icon(drink.icon, { size: 40 })}</span>
    <span class="tile-name">${esc(drink.name)}</span>
  </button>`;
}

/* ---------------------------------------- アルコール分解の目安（v1.4） */

function breakdown() {
  return breakdownEstimate(state.events, Date.now());
}

/** ホーム右側（推定時刻）の文字 */
function summaryEtaText(estimate) {
  if (!estimate.hasData) return '—';
  if (estimate.complete) return '分解済み（目安）';
  return formatEtaLabel(estimate.finishAt, Date.now());
}

/** モーダル① の残り時間の文 */
function breakdownRemainingHtml(estimate) {
  if (!estimate.hasData) return '—';
  if (estimate.complete) return '目安の時刻を過ぎています';
  const remaining = formatBreakdownRemaining(estimate.remainingMs);
  if (remaining === 'まもなく') {
    return '<strong class="breakdown-remaining-time">まもなく</strong><span class="breakdown-remaining-unit">分解される見込みです</span>';
  }
  return `<strong class="breakdown-remaining-time">${remaining}</strong><span class="breakdown-remaining-unit">で分解される見込みです</span>`;
}

function summaryCard() {
  const current = summaryToday();
  const estimate = breakdown();
  const empty = estimate.hasData ? '' : ' is-empty';
  const since = current.cups
    ? `<p class="summary-line" data-testid="summary-since">最後の1杯から <strong id="last-drink-since">${formatSinceDrink(Date.now() - current.lastDrinkAt)}</strong></p>`
    : '<p class="summary-empty" data-testid="summary-empty">今日はまだ記録がありません</p>';
  const etaClass = [
    'summary-eta-time',
    estimate.hasData ? '' : 'is-empty',
    estimate.hasData && estimate.complete ? 'is-done' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return `<section class="card summary-card${empty}" data-testid="summary-card">
    <div class="summary-split">
      <div class="summary-half summary-half-since">${since}</div>
      <button
        class="summary-half summary-half-eta"
        type="button"
        data-action="open-breakdown"
        data-testid="summary-breakdown"
        aria-label="アルコール分解の目安の詳細を開く"
        ${estimate.hasData ? '' : 'aria-disabled="true"'}
      >
        <span class="summary-eta-label">${icon('clock', { size: 14 })}<span>アルコール分解の目安</span></span>
        <span class="${etaClass}" data-testid="summary-eta">${summaryEtaText(estimate)}</span>
      </button>
    </div>
  </section>`;
}

/** 詳細モーダル（ボトムシート）の中身 */
function breakdownSheetHtml(estimate) {
  const now = Date.now();
  return `<div class="breakdown-body">
    <div class="breakdown-head">
      <h2 class="breakdown-title" id="breakdown-title">アルコール分解の目安</h2>
    </div>
    <div class="breakdown-scroll">
      <div class="breakdown-lead">
        <p class="breakdown-remaining" data-testid="breakdown-remaining">${breakdownRemainingHtml(estimate)}</p>
        <p class="breakdown-eta">
          ${icon('clock', { size: 18 })}
          <span class="breakdown-eta-text" data-testid="breakdown-eta">${formatEtaLabel(estimate.finishAt, now)}</span>
        </p>
      </div>

      <div class="breakdown-gauge">
        <div class="gauge-head">
          <span class="gauge-title">目安の経過</span>
          <span class="breakdown-percent" data-testid="breakdown-percent">${estimate.percent}%</span>
        </div>
        <div
          class="gauge-track"
          role="img"
          data-testid="breakdown-gauge"
          aria-label="目安の経過 ${estimate.percent}%"
        >
          <div class="gauge-fill is-alcohol" data-testid="breakdown-fill" style="width:${estimate.percent}%"></div>
        </div>
      </div>

      <div class="breakdown-fact">
        <p class="breakdown-fact-label">純アルコール量</p>
        <p class="breakdown-fact-value"><span data-testid="breakdown-total">${formatG(estimate.totalG)}g</span></p>
        ${
          estimate.overnightG > 0
            ? `<p class="breakdown-fact-note" data-testid="breakdown-overnight">今日 ${formatG(estimate.totalG)}g（うち昨夜分 ${formatG(estimate.overnightG)}g）</p>`
            : ''
        }
      </div>

      <div class="breakdown-fact">
        <p class="breakdown-fact-label">推定分解時間</p>
        <p class="breakdown-fact-value" data-testid="breakdown-duration">約${formatBreakdownDuration(estimate.durationMin)}</p>
        <p class="breakdown-fact-note">計算の目安：純アルコール10gあたり約2.5時間</p>
      </div>

      <div class="breakdown-alert" data-testid="breakdown-alert">
        ${icon('info', { size: 18 })}
        <p>この時間はあくまで目安です。アルコールの分解には個人差があるため、正確な数値ではありません。運転などの安全判断には使用しないでください。</p>
      </div>

      <p class="breakdown-source">計算方法の参考：<a href="https://izonsho.mhlw.go.jp/alcoholwacth/" target="_blank" rel="noopener noreferrer">厚生労働省 アルコールウォッチ</a></p>
    </div>
    <div class="breakdown-foot">
      <button class="btn btn-secondary" type="button" data-action="close-breakdown">閉じる</button>
    </div>
  </div>`;
}

function breakdownOpen() {
  return Boolean($('#breakdown-dialog')?.open);
}

function openBreakdown() {
  const estimate = breakdown();
  if (!estimate.hasData) return;
  const dialog = $('#breakdown-dialog');
  const inner = $('#breakdown-inner');
  if (!dialog || !inner) return;
  inner.innerHTML = breakdownSheetHtml(estimate);
  if (!dialog.open) dialog.showModal();
  startHomeTicker();
}

function closeBreakdown() {
  const dialog = $('#breakdown-dialog');
  if (dialog?.open) dialog.close();
}

/** モーダルを開いたまま10秒ごとに更新する（残り時間・推定時刻・%） */
function syncBreakdownSheet() {
  const dialog = $('#breakdown-dialog');
  if (!dialog?.open) return;
  const estimate = breakdown();
  const remaining = dialog.querySelector('[data-testid="breakdown-remaining"]');
  const eta = dialog.querySelector('[data-testid="breakdown-eta"]');
  const percent = dialog.querySelector('[data-testid="breakdown-percent"]');
  const fill = dialog.querySelector('[data-testid="breakdown-fill"]');
  const track = dialog.querySelector('[data-testid="breakdown-gauge"]');
  if (remaining) remaining.innerHTML = breakdownRemainingHtml(estimate);
  if (eta) eta.textContent = formatEtaLabel(estimate.finishAt, Date.now());
  if (percent) percent.textContent = `${estimate.percent}%`;
  if (fill) fill.style.width = `${estimate.percent}%`;
  if (track) track.setAttribute('aria-label', `目安の経過 ${estimate.percent}%`);
}

/** ホーム右側の推定時刻とタップ可否を今の値に合わせる */
function syncSummaryEta() {
  const estimate = breakdown();
  const eta = $('[data-testid="summary-eta"]');
  if (eta) {
    eta.textContent = summaryEtaText(estimate);
    eta.classList.toggle('is-empty', !estimate.hasData);
    eta.classList.toggle('is-done', estimate.hasData && estimate.complete);
  }
  const button = $('[data-testid="summary-breakdown"]');
  if (button) {
    if (estimate.hasData) button.removeAttribute('aria-disabled');
    else button.setAttribute('aria-disabled', 'true');
  }
}

function paceValueHtml(pace) {
  return pace === null || pace === undefined
    ? '<span class="num is-empty" data-testid="pace">—</span>'
    : `<span class="num" data-testid="pace">${formatG(pace)}</span><span class="unit">g/時</span>`;
}

function warnBannerHtml(warn) {
  if (warn.level === 'none') return '';
  return `<div class="warn-banner ${warn.level === 'over' ? 'warn-over' : 'warn-near'}" data-testid="warn-banner">
          ${icon('warning', { size: 20 })}
          <span>${
            warn.level === 'over'
              ? '今日の量またはペースが目安を超えています（推定）'
              : '今日の量が目安の80%に近づいています（推定）'
          }</span>
        </div>`;
}

function metricsCard() {
  const current = summaryToday();
  const warn = warning();
  const pace = current.pace;
  const paceLimit = paceLimitG();
  const percent = gaugePercent(pace, paceLimit);
  const tick = gaugeTickPercent();
  const guide = limitG();

  const stateClass =
    warn.level === 'near' ? ' is-near' : warn.level === 'over' ? ' is-over' : '';

  return `<section class="card metrics${stateClass}" data-testid="metrics-card">
    <div class="metrics-head">
      <h2 class="metrics-title">今日の記録</h2>
      <span class="metrics-date">${formatDateLabel(Date.now())}</span>
    </div>
    ${warnBannerHtml(warn)}
    <div class="metrics-grid">
      <div class="metric">
        <p class="metric-label">純アルコール量</p>
        <p class="metric-value"><span class="num" data-testid="total-g">${formatG(current.totalG)}</span><span class="unit">g</span></p>
      </div>
      <div class="metric">
        <p class="metric-label">飲んだ杯数</p>
        <p class="metric-value"><span class="num" data-testid="cups">${current.cups}</span><span class="unit">杯</span></p>
      </div>
      <div class="metric">
        <p class="metric-label">現在のペース</p>
        <p class="metric-value" data-pace-value>${paceValueHtml(pace)}</p>
      </div>
    </div>

    <div class="gauge" data-testid="pace-gauge">
      <div class="gauge-head">
        <span class="gauge-title">ペースの目安</span>
        <span class="gauge-legend">${formatG(paceLimit)} g/時</span>
      </div>
      <div class="gauge-track" role="img" aria-label="現在のペース ${formatG(pace)} g/時、目安 ${formatG(paceLimit)} g/時">
        <div class="gauge-fill${warn.level === 'over' ? ' is-over' : ''}" style="width:${percent.toFixed(1)}%"></div>
        <div class="gauge-tick" style="left:${tick.toFixed(1)}%"></div>
      </div>
      <div class="gauge-scale"><span>0</span><span>${formatG(paceLimit * 1.5)} g/時</span></div>
    </div>

    <div class="limit-row">
      <div class="limit-head">
        <span>今日の量 / 目安</span>
        <span class="limit-value"><strong>${formatG(current.totalG)}</strong> / ${formatG(guide)} g</span>
      </div>
      <div class="limit-bar">
        <div class="limit-fill${warn.level === 'over' ? ' is-over' : warn.level === 'near' ? ' is-near' : ''}" style="width:${warn.amountPercent.toFixed(1)}%"></div>
        <div class="limit-mark" style="left:80%"></div>
      </div>
    </div>
  </section>`;
}

function favoritesBlock() {
  const favorites = favoriteDrinks();
  return `<section class="fav-block">
    <div class="section-head">
      <h2 class="section-title">よく飲むお酒（お気に入り）</h2>
      <a class="section-link" href="#/settings/drinks">編集</a>
    </div>
    ${
      favorites.length
        ? `<div class="fav-grid">${favorites.map(drinkTile).join('')}</div>`
        : '<p class="empty-note">お気に入りのお酒がありません。設定 → お酒の管理 から追加できます。</p>'
    }
  </section>`;
}

function viewHome() {
  return `<div class="view view-home">
    ${summaryCard()}
    ${metricsCard()}
    ${favoritesBlock()}
  </div>`;
}

function viewPick(tab = 'favorites') {
  const favorites = favoriteDrinks();
  const others = otherDrinks();
  const isOther = tab === 'other';
  const list = isOther ? others : favorites;
  return `<div class="view view-sheet">
    <p class="sheet-lead">${isOther ? 'その他のお酒' : 'よく飲むお酒（お気に入り）'}</p>
    <div class="segmented" role="tablist">
      <a class="segment${isOther ? '' : ' is-active'}" role="tab" aria-selected="${isOther ? 'false' : 'true'}" href="#/pick">お気に入り</a>
      <a class="segment${isOther ? ' is-active' : ''}" role="tab" aria-selected="${isOther ? 'true' : 'false'}" href="#/pick/other">その他</a>
    </div>
    ${
      list.length
        ? `<div class="fav-grid">${list.map(drinkTile).join('')}</div>`
        : `<p class="empty-note">${isOther ? 'その他のお酒がありません。設定 → お酒の管理 から追加できます。' : 'お気に入りがありません。'}</p>`
    }
    ${
      isOther
        ? ''
        : `<a class="btn btn-outline btn-other" href="#/pick/other">その他のお酒を選ぶ ${icon('chevron', { size: 18 })}</a>`
    }
    <button class="btn btn-secondary" type="button" data-action="cancel-sheet">キャンセル</button>
  </div>`;
}

function impactBadge(impact) {
  if (impact.level === 'over') {
    return `<span class="row-badge badge-over" data-testid="badge-over">${icon('warning', { size: 14 })}目安超過</span>`;
  }
  if (impact.level === 'near') {
    return `<span class="row-badge badge-near" data-testid="badge-near">${icon('warning', { size: 14 })}80%到達</span>`;
  }
  return '';
}

function viewSize(drinkId) {
  const drink = findDrink(drinkId);
  if (!drink) {
    return `<div class="view view-sheet"><p class="empty-note">お酒が見つかりませんでした。</p>
      <button class="btn btn-secondary" type="button" data-action="cancel-sheet">戻る</button></div>`;
  }

  const current = summaryToday();
  const guide = limitG();
  const pace = current.pace;
  const paceGuide = paceLimitG();

  return `<div class="view view-sheet view-size">
    <div class="size-head">
      <span class="size-head-icon tile-${esc(drink.color ?? 'plain')}">${icon(drink.icon, { size: 44 })}</span>
      <p class="size-drink" data-testid="size-drink-name">${esc(drink.name)}</p>
      <p class="size-hint">サイズを選択してください</p>
    </div>
    <p class="size-today" data-testid="size-today">今日 ${formatG(current.totalG)}g <span class="size-today-sep">/</span> 目安 ${formatG(guide)}g</p>
    <p class="size-note">サイズをタップすると確認画面に進みます</p>
    <ul class="size-list">
      ${drink.sizes
        .map((size, index) => {
          const grams = round1(pureAlcoholG(size.volumeMl, drink.abv));
          const impact = recordImpact({
            todayG: current.totalG,
            g: grams,
            limitG: guide,
            pace,
            paceLimitG: paceGuide,
          });
          return `<li>
        <button class="size-row" type="button" data-action="open-confirm" data-drink-id="${esc(drink.id)}" data-size-index="${index}">
          <span class="size-row-icon">${icon(drink.icon, { size: 28 })}</span>
          <span class="size-row-text">
            <span class="size-row-top">
              <span class="size-row-label">${esc(size.label)}</span>
              <span class="size-row-g" data-testid="size-row-g">${formatG(grams)}g</span>
            </span>
            <span class="size-row-meta">約 ${esc(size.volumeMl)}ml（アルコール度数 ${esc(drink.abv)}%）</span>
            ${impactBadge(impact)}
          </span>
          <span class="size-row-chevron" role="img" aria-label="確認画面へ">${icon('chevron', { size: 18 })}</span>
        </button>
      </li>`;
        })
        .join('')}
    </ul>
  </div>`;
}

function viewConfirm(drinkId, sizeIndex) {
  const drink = findDrink(drinkId);
  const size = drink?.sizes[Number(sizeIndex)];
  if (!drink || !size) {
    return `<div class="view view-confirm"><p class="empty-note">お酒が見つかりませんでした。</p>
      <a class="btn btn-secondary" href="#/pick">お酒を選び直す</a></div>`;
  }

  const grams = round1(pureAlcoholG(size.volumeMl, drink.abv));
  const current = summaryToday();
  const guide = limitG();
  const paceGuide = paceLimitG();
  const pace = current.pace;
  const impact = recordImpact({
    todayG: current.totalG,
    g: grams,
    limitG: guide,
    pace,
    paceLimitG: paceGuide,
  });

  const warnings = [];
  if (impact.over) {
    warnings.push({
      level: 'over',
      text: `記録すると今日の量が目安（${formatG(guide)}g）を超えます（推定）`,
    });
  } else if (impact.near) {
    warnings.push({
      level: 'near',
      text: '記録すると今日の量が目安の80%に達します（推定）',
    });
  }
  if (impact.overPace) {
    warnings.push({
      level: 'over',
      text: `直近60分のペースが目安（${formatG(paceGuide)}g/時）を超えます（推定）`,
    });
  }

  return `<div class="view view-confirm">
    <div class="confirm-head">
      <span class="confirm-icon tile-${esc(drink.color ?? 'plain')}">${icon(drink.icon, { size: 44 })}</span>
      <p class="confirm-name" data-testid="confirm-name">${esc(drink.name)}</p>
      <p class="confirm-size" data-testid="confirm-size">${esc(size.label)}</p>
    </div>

    <dl class="detail-list" data-testid="confirm-details">
      <div class="detail-row"><dt>容量</dt><dd>約 ${esc(size.volumeMl)}ml</dd></div>
      <div class="detail-row"><dt>アルコール度数</dt><dd>${esc(drink.abv)}%</dd></div>
      <div class="detail-row"><dt>純アルコール量（推定）</dt><dd><strong data-testid="confirm-g">${formatG(grams)}</strong> g</dd></div>
    </dl>

    <div class="card confirm-total">
      <div class="confirm-total-row">
        <span>今日の合計</span>
        <span data-testid="confirm-today">${formatG(current.totalG)} g</span>
      </div>
      <div class="confirm-total-row is-after">
        <span>記録後の合計</span>
        <span><strong data-testid="confirm-after">${formatG(impact.postTotalG)}</strong> g <span class="confirm-guide">/ 目安 ${formatG(guide)} g</span></span>
      </div>
    </div>

    ${warnings
      .map(
        (entry) => `<div class="confirm-warning ${entry.level === 'over' ? 'is-over' : 'is-near'}" data-testid="confirm-warning">
          ${icon('warning', { size: 20 })}
          <span>${entry.text}</span>
        </div>`
      )
      .join('')}

    <div class="record-actions">
      <button class="btn btn-primary" type="button" data-action="confirm-record" data-drink-id="${esc(drink.id)}" data-size-index="${Number(sizeIndex)}" data-testid="confirm-record-button">
        この内容で記録する
      </button>
      <button class="btn btn-secondary" type="button" data-action="confirm-back" data-testid="confirm-back-button">
        戻る
      </button>
    </div>
  </div>`;
}

function timelineRow(event, { editable }) {
  const time = `<span class="tl-time">${formatClock(event.at)}</span>`;
  if (event.type === 'start') {
    return `<li class="tl-item tl-start">
      ${time}<span class="tl-icon tl-icon-start">${icon('start', { size: 15 })}</span>
      <div class="tl-body"><p class="tl-title">飲酒開始</p><p class="tl-note">飲酒を開始しました</p></div>
    </li>`;
  }
  if (event.type === 'end') {
    return `<li class="tl-item tl-end">
      ${time}<span class="tl-icon tl-icon-end">${icon('end', { size: 14 })}</span>
      <div class="tl-body"><p class="tl-title">飲酒終了</p><p class="tl-note">飲酒を終了しました</p></div>
    </li>`;
  }
  if (event.type === 'water') {
    return `<li class="tl-item tl-water">
      ${time}<span class="tl-icon tl-icon-water">${icon('water', { size: 18 })}</span>
      <div class="tl-body"><p class="tl-title">水・お茶</p><p class="tl-note">水分をとりました</p></div>
    </li>`;
  }
  const drink = findDrink(event.drinkId);
  return `<li class="tl-item tl-drink" data-event-id="${esc(event.id)}" data-testid="drink-row">
    ${time}<span class="tl-icon tl-icon-drink">${icon(drink?.icon ?? 'cup', { size: 18 })}</span>
    <div class="tl-body">
      <p class="tl-title">${esc(recordLabel(event))}</p>
      <p class="tl-note">純アルコール量 <span data-testid="row-g">${formatG(event.g)}</span> g</p>
    </div>
    ${
      editable
        ? `<div class="tl-actions">
      <button class="tl-action" type="button" data-action="edit-record" data-event-id="${esc(event.id)}">編集</button>
      <button class="tl-action tl-action-danger" type="button" data-action="delete-record" data-event-id="${esc(event.id)}" aria-label="削除">${icon('trash', { size: 18 })}</button>
    </div>`
        : ''
    }
  </li>`;
}

function viewTimeline(dateParam) {
  const today = todayKey();
  const key = dateParam && parseDayKey(dateParam) !== null ? dateParam : today;
  const isToday = key === today;
  const day = summarizeDay(state.events, key);
  const dateLabel = formatDayLabel(key);

  return `<div class="view view-timeline">
    <div class="timeline-head">
      <h2 class="timeline-title">${isToday ? '今日のタイムライン' : `${dateLabel}のタイムライン`}</h2>
      <a class="timeline-date" href="#/calendar" data-testid="timeline-date">
        ${isToday ? `今日 ${formatDateLabel(Date.now())}` : dateLabel}
        ${icon('chevron', { size: 14 })}
      </a>
    </div>
    <div class="timeline-summary" data-testid="timeline-summary">
      <span>純アルコール量 <strong data-testid="day-total">${formatG(day.totalG)}</strong> g</span>
      <span data-testid="day-cups">${day.cups} 杯</span>
      <span data-testid="day-water">水・お茶 ${day.waterCount} 回</span>
    </div>
    ${
      !isToday
        ? `<p class="timeline-readonly" data-testid="timeline-readonly">${icon('info', { size: 16 })} 過去の記録は閲覧のみです</p>`
        : ''
    }
    ${
      day.events.length
        ? `<ul class="timeline" data-testid="timeline">${day.events
            .map((event) => timelineRow(event, { editable: isToday && event.type === 'drink' }))
            .join('')}</ul>`
        : `<div class="empty-state" data-testid="timeline-empty">
            <span class="empty-icon">${icon('timeline', { size: 40 })}</span>
            <p class="empty-title">${isToday ? '今日の記録はまだありません' : 'この日の記録はありません'}</p>
            <p class="empty-note">${isToday ? '「お酒を記録」から1杯目を記録してみましょう。' : 'カレンダーから別の日を選べます。'}</p>
          </div>`
    }
    ${
      isToday
        ? `<div class="timeline-foot">
      <button class="btn btn-water-soft" type="button" data-action="add-water" data-testid="quick-water">
        ${icon('water', { size: 20 })}<span>水・お茶を追加</span>
      </button>
    </div>`
        : ''
    }
  </div>`;
}

function monthOfKey(key) {
  const [year, month] = String(key).split('-').map(Number);
  if (!year || !month) return null;
  return { year, month: month - 1 };
}

/** カレンダー本体（カレンダー画面とタイムライン画面で共用） */
function calendarCardHtml({ selectedKey = '' } = {}) {
  const now = new Date();
  if (!state.calendar) {
    state.calendar = { year: now.getFullYear(), month: now.getMonth() };
  }
  const { year, month } = state.calendar;
  const weeks = monthMatrix(year, month);
  const guide = limitG();
  const today = todayKey();
  const weekdays = ['日', '月', '火', '水', '木', '金', '土'];

  const totals = new Map();
  for (const event of state.events) {
    if (event.type !== 'drink') continue;
    const key = dayKey(event.at);
    totals.set(key, round1((totals.get(key) ?? 0) + (Number(event.g) || 0)));
  }

  const cellHtml = (cell) => {
    if (!cell.inMonth) return '<span class="cal-cell is-blank" aria-hidden="true"></span>';
    const total = totals.get(cell.key) ?? 0;
    const impact = recordImpact({ todayG: 0, g: total, limitG: guide });
    const level = total > 0 ? impact.level : 'none';
    const selected = cell.key === selectedKey;
    const label =
      level === 'over' ? '目安超過' : level === 'near' ? '80%以上' : total > 0 ? '記録あり' : '記録なし';
    return `<button class="cal-cell${level === 'over' ? ' is-over' : ''}${level === 'near' ? ' is-near' : ''}${cell.key === today ? ' is-today' : ''}${selected ? ' is-selected' : ''}"
      type="button" data-action="open-day" data-date="${cell.key}"
      data-testid="cal-cell" aria-pressed="${selected ? 'true' : 'false'}"
      aria-label="${month + 1}月${cell.day}日 ${total > 0 ? `${Math.round(total)}g ` : ''}${label}${selected ? ' 表示中' : ''}">
      <span class="cal-num">${cell.day}</span>
      ${total > 0 ? `<span class="cal-g">${Math.round(total)}g</span>` : ''}
      ${level === 'over' ? '<span class="cal-mark cal-mark-over" aria-hidden="true">!</span>' : ''}
      ${level === 'near' ? '<span class="cal-mark cal-mark-near" aria-hidden="true"></span>' : ''}
    </button>`;
  };

  return `<div class="calendar-card">
      <div class="calendar-head">
        <button class="cal-nav" type="button" data-action="cal-prev" aria-label="前月">${icon('back', { size: 20 })}</button>
        <div class="calendar-title-wrap">
          <h2 class="calendar-title" data-testid="calendar-title">${year}年${month + 1}月</h2>
          <button class="cal-this-month" type="button" data-action="cal-today" data-testid="calendar-today-button">今月</button>
        </div>
        <button class="cal-nav" type="button" data-action="cal-next" aria-label="翌月">${icon('chevron', { size: 20 })}</button>
      </div>

      <div class="calendar-weekdays">
        ${weekdays.map((day) => `<span class="cal-weekday">${day}</span>`).join('')}
      </div>
      <div class="calendar-grid" data-testid="calendar-grid">
        ${weeks.map((week) => week.map(cellHtml).join('')).join('')}
      </div>

      <p class="calendar-legend">
        <span class="legend-item"><span class="legend-mark legend-over" aria-hidden="true">!</span>目安超過</span>
        <span class="legend-item"><span class="legend-mark legend-near" aria-hidden="true"></span>目安の80%以上</span>
      </p>
    </div>`;
}

function viewCalendar() {
  return `<div class="view view-calendar">
    ${calendarCardHtml()}
    <p class="calendar-note">日付をタップすると、その日のタイムラインが開きます。過去の日は閲覧のみです。</p>
  </div>`;
}

function viewTimeline(dateParam) {
  const today = todayKey();
  const key = dateParam && parseDayKey(dateParam) !== null ? dateParam : today;
  // 表示する日付が変わったら、カレンダーの月もその日付に合わせる（月送りだけの再描画では維持）
  if (calendarSyncedDay !== key) {
    const monthInfo = monthOfKey(key);
    if (monthInfo) state.calendar = monthInfo;
    calendarSyncedDay = key;
  }
  const isToday = key === today;
  const day = summarizeDay(state.events, key);
  const dateLabel = formatDayLabel(key);

  return `<div class="view view-timeline">
    ${calendarCardHtml({ selectedKey: key })}
    <div class="timeline-head" id="tl-day">
      <h2 class="timeline-title" data-testid="timeline-title">${isToday ? '今日のタイムライン' : `${dateLabel}のタイムライン`}</h2>
    </div>
    <div class="timeline-summary" data-testid="timeline-summary">
      <span>純アルコール量 <strong data-testid="day-total">${formatG(day.totalG)}</strong> g</span>
      <span data-testid="day-cups">${day.cups} 杯</span>
      <span data-testid="day-water">水・お茶 ${day.waterCount} 回</span>
    </div>
    ${
      !isToday
        ? `<p class="timeline-readonly" data-testid="timeline-readonly">${icon('info', { size: 16 })} 過去の記録は閲覧のみです</p>`
        : ''
    }
    ${
      day.events.length
        ? `<ul class="timeline" data-testid="timeline">${day.events
            .map((event) => timelineRow(event, { editable: isToday && event.type === 'drink' }))
            .join('')}</ul>`
        : `<div class="empty-state" data-testid="timeline-empty">
            <span class="empty-icon">${icon('timeline', { size: 40 })}</span>
            <p class="empty-title">${isToday ? '今日の記録はまだありません' : 'この日の記録はありません'}</p>
            <p class="empty-note">${isToday ? '「お酒を記録」から1杯目を記録してみましょう。' : 'カレンダーから別の日を選べます。'}</p>
          </div>`
    }
    ${
      isToday
        ? `<div class="timeline-foot">
      <button class="btn btn-water-soft" type="button" data-action="add-water" data-testid="quick-water">
        ${icon('water', { size: 20 })}<span>水・お茶を追加</span>
      </button>
    </div>`
        : ''
    }
  </div>`;
}

function settingsRow({ href, iconName, label, value = '', testId = '' }) {
  return `<a class="settings-row" href="${href}" ${testId ? `data-testid="${testId}"` : ''}>
    <span class="row-icon">${icon(iconName, { size: 20 })}</span>
    <span class="row-label">${esc(label)}</span>
    ${value ? `<span class="row-value">${esc(value)}</span>` : ''}
    ${icon('chevron', { size: 18, cls: 'row-chevron' })}
  </a>`;
}

function viewSettings() {
  const settings = state.settings;
  const guide = limitG();
  const genderLabel = settings.gender === 'female' ? '女性' : '男性';
  const profileValue = `${settings.age}歳・${genderLabel}・${settings.weight}kg`;
  const limitValue = settings.autoBasis === false ? `${formatG(guide)}g（手動）` : `${formatG(guide)}g（自動）`;

  return `<div class="view view-settings">
    <div class="settings-group">
      <p class="group-title">プロフィール</p>
      ${settingsRow({ href: '#/settings/profile', iconName: 'cup', label: '年齢・性別・体重', value: profileValue, testId: 'row-profile' })}
    </div>
    <div class="settings-group">
      <p class="group-title">お酒の管理</p>
      ${settingsRow({ href: '#/settings/drinks', iconName: 'star', label: 'お気に入りのお酒の編集', value: `${favoriteDrinks().length}件`, testId: 'row-favorites' })}
      ${settingsRow({ href: '#/settings/drinks/new', iconName: 'plus', label: 'お酒の種類を追加', testId: 'row-add-drink' })}
      ${settingsRow({ href: '#/settings/drinks', iconName: 'edit', label: 'サイズ・容量・アルコール度数の編集' })}
    </div>
    <div class="settings-group">
      <p class="group-title">アプリの設定</p>
      ${settingsRow({ href: '#/settings/basis', iconName: 'chart', label: '注意基準の設定', value: limitValue, testId: 'row-basis' })}
      ${settingsRow({ href: '#/settings/data', iconName: 'download', label: 'データの管理', testId: 'row-data' })}
    </div>
    <div class="settings-group">
      <p class="group-title">その他</p>
      ${settingsRow({ href: '#/settings/help', iconName: 'info', label: '使い方・ヘルプ' })}
      ${settingsRow({ href: '#/settings/about', iconName: 'info', label: 'このアプリについて' })}
    </div>
    <p class="settings-disclaimer">
      本アプリの数値は一般的な計算式による<strong>推定・目安</strong>です。体調や体質によって影響は異なります。飲酒の判断はご自身で行ってください。
    </p>
  </div>`;
}

function viewProfile() {
  const settings = state.settings;
  const preview = dailyLimitG(settings);
  return `<div class="view view-form">
    <form data-form="profile">
      <div class="field">
        <label class="field-label" for="profile-age">年齢</label>
        <div class="input-wrap"><input class="input" id="profile-age" name="age" type="number" inputmode="numeric" min="20" max="120" step="1" value="${esc(settings.age)}" required /><span class="input-unit">歳</span></div>
      </div>
      <fieldset class="field">
        <legend class="field-label">性別</legend>
        <div class="radio-row">
          <label class="radio-chip"><input type="radio" name="gender" value="male" ${settings.gender !== 'female' ? 'checked' : ''} /><span>男性</span></label>
          <label class="radio-chip"><input type="radio" name="gender" value="female" ${settings.gender === 'female' ? 'checked' : ''} /><span>女性</span></label>
        </div>
      </fieldset>
      <div class="field">
        <label class="field-label" for="profile-weight">体重</label>
        <div class="input-wrap"><input class="input" id="profile-weight" name="weight" type="number" inputmode="decimal" min="30" max="200" step="0.1" value="${esc(settings.weight)}" required /><span class="input-unit">kg</span></div>
      </div>
      <p class="field-note">${icon('info', { size: 16 })} 年齢・性別・体重から目安量を計算します（推定・目安）。</p>
      <div class="preview-card">
        <p class="preview-label">この条件での目安量</p>
        <p class="preview-value"><strong id="limit-preview">${formatG(preview)}</strong> g/日</p>
        <p class="preview-note">性別基本値 × 年齢係数（65歳以上0.8）× 体重係数（体重÷65・0.7〜1.3）</p>
      </div>
      <button class="btn btn-primary" type="submit">保存する</button>
      <a class="btn btn-secondary" href="#/settings">キャンセル</a>
    </form>
  </div>`;
}

function drinkManageRow(drink, index, total) {
  return `<li class="manage-row" data-drink-id="${esc(drink.id)}">
    <button class="star-btn${drink.favorite ? ' is-on' : ''}" type="button" data-action="toggle-favorite" data-drink-id="${esc(drink.id)}" aria-pressed="${drink.favorite ? 'true' : 'false'}" aria-label="お気に入り">
      ${icon(drink.favorite ? 'starFill' : 'star', { size: 20 })}
    </button>
    <span class="manage-icon tile-${esc(drink.color ?? 'plain')}">${icon(drink.icon, { size: 24 })}</span>
    <span class="manage-text">
      <span class="manage-name">${esc(drink.name)}</span>
      <span class="manage-meta">${esc(drink.abv)}% ・ ${drink.sizes.length}サイズ</span>
    </span>
    <span class="manage-move">
      <button class="move-btn" type="button" data-action="move-drink" data-drink-id="${esc(drink.id)}" data-direction="-1" ${index === 0 ? 'disabled' : ''} aria-label="上へ">${icon('up', { size: 16 })}</button>
      <button class="move-btn" type="button" data-action="move-drink" data-drink-id="${esc(drink.id)}" data-direction="1" ${index === total - 1 ? 'disabled' : ''} aria-label="下へ">${icon('down', { size: 16 })}</button>
    </span>
    <a class="manage-edit" href="#/settings/drinks/${esc(drink.id)}" aria-label="${esc(drink.name)}を編集">${icon('chevron', { size: 18 })}</a>
  </li>`;
}

function viewDrinks() {
  const drinks = [...state.drinks].sort(byDrinkOrder);
  return `<div class="view view-list">
    <p class="list-lead">★ を押すとお気に入りに切り替わります。↑↓ でお気に入り内の並び順を変更できます。</p>
    <ul class="manage-list" data-testid="drink-list">
      ${drinks.map((drink, index) => drinkManageRow(drink, index, drinks.length)).join('')}
    </ul>
    <a class="btn btn-primary" href="#/settings/drinks/new">お酒を追加する</a>
    <a class="btn btn-secondary" href="#/settings">設定に戻る</a>
  </div>`;
}

function sizeEditorRow(size = { label: '', volumeMl: '' }) {
  return `<li class="size-editor-row">
    <input class="input input-sm" type="text" name="sizeLabel" value="${esc(size.label)}" placeholder="グラス" maxlength="12" required />
    <div class="input-wrap input-sm">
      <input class="input" type="number" name="sizeVolume" inputmode="numeric" min="1" max="5000" step="1" value="${esc(size.volumeMl)}" placeholder="250" required />
      <span class="input-unit">ml</span>
    </div>
    <button class="icon-btn-sm" type="button" data-action="remove-size-row" aria-label="サイズを削除">${icon('trash', { size: 18 })}</button>
  </li>`;
}

function viewDrinkEdit(drinkId) {
  const isNew = !drinkId || drinkId === 'new';
  const drink = isNew
    ? { id: '', name: '', abv: 5, icon: 'beer', color: 'amber', favorite: false, sizes: [{ label: '', volumeMl: '' }] }
    : findDrink(drinkId);

  if (!drink) {
    return `<div class="view view-form"><p class="empty-note">お酒が見つかりませんでした。</p>
      <a class="btn btn-secondary" href="#/settings/drinks">一覧に戻る</a></div>`;
  }

  return `<div class="view view-form">
    <form data-form="drink" data-drink-id="${esc(drink.id)}" data-is-new="${isNew ? '1' : '0'}">
      <div class="field">
        <label class="field-label" for="drink-name">名前</label>
        <input class="input" id="drink-name" name="name" type="text" value="${esc(drink.name)}" placeholder="ビール" maxlength="20" required />
      </div>
      <div class="field">
        <label class="field-label" for="drink-abv">アルコール度数</label>
        <div class="input-wrap"><input class="input" id="drink-abv" name="abv" type="number" inputmode="decimal" min="0.1" max="96" step="0.1" value="${esc(drink.abv)}" required /><span class="input-unit">%</span></div>
      </div>
      <fieldset class="field">
        <legend class="field-label">アイコン</legend>
        <div class="icon-picker">
          ${ICON_KEYS.map(
            (key) => `<label class="icon-chip${drink.icon === key ? ' is-active' : ''}">
            <input type="radio" name="icon" value="${key}" ${drink.icon === key ? 'checked' : ''} />
            <span>${icon(key, { size: 24 })}</span>
          </label>`
          ).join('')}
        </div>
      </fieldset>
      <fieldset class="field">
        <legend class="field-label">サイズ・容量</legend>
        <ul class="size-editor" id="size-editor">
          ${drink.sizes.map(sizeEditorRow).join('')}
        </ul>
        <button class="btn-inline" type="button" data-action="add-size-row">${icon('plus', { size: 16 })} サイズを追加</button>
      </fieldset>
      <label class="switch-row">
        <span class="switch-label">お気に入りに表示する</span>
        <input type="checkbox" name="favorite" ${drink.favorite ? 'checked' : ''} />
      </label>
      <button class="btn btn-primary" type="submit">保存する</button>
      <a class="btn btn-secondary" href="#/settings/drinks">キャンセル</a>
      ${
        isNew
          ? ''
          : `<button class="btn btn-danger-outline" type="button" data-action="delete-drink-type" data-drink-id="${esc(drink.id)}">このお酒を削除する</button>`
      }
    </form>
  </div>`;
}

function viewBasis() {
  const settings = state.settings;
  const guide = limitG();
  const current = summaryToday();
  const bac = estimatedBac(current.drinks, settings);
  const auto = settings.autoBasis !== false;

  return `<div class="view view-form">
    <form data-form="basis">
      <section class="card form-card">
        <h2 class="card-title">目安量（g/日）</h2>
        <label class="switch-row">
          <span class="switch-label">年齢・性別・体重から自動算出する</span>
          <input type="checkbox" name="autoBasis" id="auto-basis" ${auto ? 'checked' : ''} />
        </label>
        <p class="auto-value${auto ? '' : ' is-hidden'}" id="auto-value">
          現在の目安量 <strong data-testid="auto-limit">${formatG(dailyLimitG(settings))}</strong> g/日
          <span class="auto-note">（${settings.age}歳・${settings.gender === 'female' ? '女性' : '男性'}・${settings.weight}kg の推定）</span>
        </p>
        <div class="field${auto ? ' is-hidden' : ''}" id="manual-field">
          <label class="field-label" for="manual-limit">目安量を手動で入力</label>
          <div class="input-wrap"><input class="input" id="manual-limit" name="manualLimitG" type="number" inputmode="decimal" min="1" max="200" step="0.1" value="${esc(settings.manualLimitG)}" /><span class="input-unit">g/日</span></div>
        </div>
        <p class="field-note">${icon('info', { size: 16 })} 目安量は「推定・目安」です。医学的な適量を示すものではありません。</p>
      </section>

      <section class="card form-card">
        <h2 class="card-title">ペースの目安</h2>
        <div class="field">
          <label class="field-label" for="pace-limit">1時間あたりの目安</label>
          <div class="input-wrap"><input class="input" id="pace-limit" name="paceLimitG" type="number" inputmode="decimal" min="1" max="100" step="0.1" value="${esc(settings.paceLimitG)}" required /><span class="input-unit">g/時</span></div>
        </div>
        <p class="field-note">現在のペースは、直近60分の純アルコール量を飲んでからの経過時間で薄めて合計します（1杯の寄与は60分かけて0まで減り、記録直後がその1杯のg）。ホームを表示している間は10秒ごとに再計算します。</p>
      </section>

      <section class="card form-card">
        <h2 class="card-title">警告</h2>
        <label class="switch-row">
          <span class="switch-label">警告（黄色・ポップアップ）を表示する</span>
          <input type="checkbox" name="warnEnabled" ${settings.warnEnabled !== false ? 'checked' : ''} />
        </label>
        <p class="field-note">今日の量が目安の80%以上で黄色、目安超過またはペース超過でポップアップを表示します。同じ条件のポップアップは15分に1回までです。</p>
      </section>

      <section class="card form-card">
        <h2 class="card-title">参考: 推定血中アルコール濃度</h2>
        <p class="bac-value" data-testid="bac-value">${formatG(bac.mgPer100ml)} mg/100mL 相当（${bac.percent.toFixed(3)}%）</p>
        <p class="field-note">純アルコールg × 100 ÷（体重kg × r）、r=男0.68／女0.55。体重×0.1g/時で経時減衰させた推定値です。運転や行動の判断には使えません。</p>
      </section>

      <button class="btn btn-primary" type="submit">保存する</button>
      <a class="btn btn-secondary" href="#/settings">キャンセル</a>
    </form>
    <p class="settings-disclaimer">表示される数値はすべて<strong>推定・目安</strong>です。</p>
  </div>`;
}

function viewData() {
  const eventCount = state.events.length;
  return `<div class="view view-form">
    <div class="settings-group">
      ${settingsRow({ href: '#/timeline', iconName: 'chart', label: '過去の記録を見る', testId: 'row-calendar' })}
    </div>
    <section class="card form-card">
      <h2 class="card-title">エクスポート</h2>
      <p class="field-note">記録・お酒の設定・プロフィールを JSON ファイルとして保存します。</p>
      <button class="btn btn-outline" type="button" data-action="export-data" data-testid="export-button">
        ${icon('download', { size: 20 })}<span>JSONを書き出す</span>
      </button>
    </section>
    <section class="card form-card">
      <h2 class="card-title">インポート</h2>
      <p class="field-note">書き出した JSON を読み込みます。今の端末のデータは置き換わります。</p>
      <label class="btn btn-outline" for="import-file">${icon('upload', { size: 20 })}<span>JSONを読み込む</span></label>
      <input type="file" id="import-file" name="import-file" accept="application/json,.json" hidden />
    </section>
    <section class="card form-card">
      <h2 class="card-title">全削除</h2>
      <p class="field-note">この端末に保存された記録（${eventCount}件）と設定をすべて削除します。元に戻せません。</p>
      <button class="btn btn-danger-outline" type="button" data-action="clear-data" data-testid="clear-button">すべてのデータを削除</button>
    </section>
    <a class="btn btn-secondary" href="#/settings">設定に戻る</a>
  </div>`;
}

function viewHelp() {
  return `<div class="view view-static">
    <section class="card form-card">
      <h2 class="card-title">使い方</h2>
      <ol class="help-list">
        <li>ホームの「お酒を記録」から、お酒 → サイズの順に選びます。</li>
        <li>確認画面で内容と純アルコール量を確かめ、「この内容で記録する」で記録します。記録しないときは「戻る」で戻れます。</li>
        <li>記録直後のトーストの「取り消す」を押すと、5秒以内なら記録を取り消せます。</li>
        <li>ホームには今日の杯数・純アルコール量と、最初の1杯からの経過時間が表示されます。</li>
        <li>タイムラインの上のカレンダーで日付をタップすると、その日の記録に切り替わります。過去の日は閲覧のみです。</li>
        <li>設定でプロフィール・お酒・注意基準を変更できます。データはこの端末のブラウザ内だけに保存されます。</li>
      </ol>
    </section>
    <a class="btn btn-secondary" href="#/settings">設定に戻る</a>
  </div>`;
}

function viewAbout() {
  return `<div class="view view-static">
    <section class="card form-card">
      <h2 class="card-title">のむナビ</h2>
      <p class="about-text">飲酒量とペースを記録して、自分の飲み方をふり返るためのアプリです。</p>
      <p class="about-meta">バージョン 1.1.0 ／ オフライン対応（PWA）／ データは端末内のみ</p>
    </section>
    <section class="card form-card">
      <h2 class="card-title">免責事項</h2>
      <p class="about-text">
        本アプリが表示する純アルコール量・目安量・ペース・血中アルコール濃度は、一般的な計算式にもとづく<strong>推定値・目安</strong>です。
        実際の体への影響は、体調・体質・食事・その日のコンディションによって大きく異なります。
        本アプリは医学的な診断・治療・適量の提示を行うものではなく、運転や行動の可否を判断する目的には使えません。
        飲酒に関する判断はご自身の責任で行い、体調に不安がある場合は医療機関にご相談ください。
      </p>
    </section>
    <a class="btn btn-secondary" href="#/settings">設定に戻る</a>
  </div>`;
}

function viewEdit(eventId) {
  const event = findEvent(eventId);
  if (!event || event.type !== 'drink') {
    return `<div class="view view-form"><p class="empty-note">記録が見つかりませんでした。</p>
      <a class="btn btn-secondary" href="#/timeline">タイムラインに戻る</a></div>`;
  }
  if (dayKey(event.at) !== todayKey()) {
    return `<div class="view view-form"><p class="empty-note">過去の記録は閲覧のみです。編集はできません。</p>
      <a class="btn btn-secondary" href="#/timeline/${dayKey(event.at)}">この日の記録に戻る</a></div>`;
  }

  const drinks = [...state.drinks].sort(byDrinkOrder);
  const drink = findDrink(event.drinkId) ?? drinks[0];
  const sizes = drink?.sizes ?? [];
  const sizeIndex = Math.max(
    0,
    sizes.findIndex((size) => Number(size.volumeMl) === Number(event.volumeMl))
  );

  return `<div class="view view-form">
    <form data-form="edit-record" data-event-id="${esc(event.id)}">
      <p class="edit-time">${formatClock(event.at)} の記録</p>
      <div class="field">
        <label class="field-label" for="edit-drink">お酒の種類</label>
        <select class="input select" id="edit-drink" name="drinkId" data-testid="edit-drink">
          ${drinks
            .map(
              (item) =>
                `<option value="${esc(item.id)}" ${item.id === drink?.id ? 'selected' : ''}>${esc(item.name)}（${esc(item.abv)}%）</option>`
            )
            .join('')}
        </select>
      </div>
      <div class="field">
        <label class="field-label" for="edit-size">サイズ</label>
        <select class="input select" id="edit-size" name="sizeIndex" data-testid="edit-size">
          ${sizes
            .map(
              (size, index) =>
                `<option value="${index}" ${index === sizeIndex ? 'selected' : ''}>${esc(size.label)}（約${esc(size.volumeMl)}ml）</option>`
            )
            .join('')}
        </select>
      </div>
      <div class="preview-card">
        <p class="preview-label">純アルコール量（推定）</p>
        <p class="preview-value"><strong id="edit-preview">${formatG(event.g)}</strong> g</p>
      </div>
      <button class="btn btn-primary" type="submit">変更を保存</button>
      <a class="btn btn-secondary" href="#/timeline">キャンセル</a>
      <button class="btn btn-danger-outline" type="button" data-action="delete-record" data-event-id="${esc(event.id)}">この記録を削除する</button>
    </form>
  </div>`;
}

/* ------------------------------------------------------------ ヘッダー等 */

function chromeFor(route) {
  switch (route.name) {
    case 'home':
      return { title: 'のむナビ', subtitle: '楽しく、健康に。お酒をもっと安心に。', back: false, settings: true, nav: 'home' };
    case 'timeline':
      return { title: 'タイムライン', subtitle: '飲酒の流れを確認', back: false, settings: false, nav: 'timeline' };
    case 'calendar':
      return { title: 'カレンダー', subtitle: '日ごとの記録', back: true, settings: false, nav: null };
    case 'settings':
      return { title: '設定', subtitle: 'アプリの設定とデータ管理', back: false, settings: false, nav: 'settings' };
    case 'pick':
      return { title: 'お酒を選択', subtitle: '', back: true, close: true, settings: false, nav: null };
    case 'size': {
      const drink = findDrink(route.params[0]);
      return { title: `${drink?.name ?? 'お酒'}を選択`, subtitle: '', back: true, close: true, settings: false, nav: null };
    }
    case 'confirm':
      return { title: '記録の確認', subtitle: '', back: true, settings: false, nav: null };
    case 'edit':
      return { title: '記録を編集', subtitle: '', back: true, settings: false, nav: null };
    case 'settings:profile':
      return { title: 'プロフィール', subtitle: '', back: true, settings: false, nav: null };
    case 'settings:drinks':
      return {
        title: route.params[0] ? (route.params[0] === 'new' ? 'お酒を追加' : 'お酒を編集') : 'お酒の管理',
        subtitle: '',
        back: true,
        settings: false,
        nav: null,
      };
    case 'settings:basis':
      return { title: '注意基準の設定', subtitle: '', back: true, settings: false, nav: null };
    case 'settings:data':
      return { title: 'データの管理', subtitle: '', back: true, settings: false, nav: null };
    case 'settings:help':
      return { title: '使い方・ヘルプ', subtitle: '', back: true, settings: false, nav: null };
    case 'settings:about':
      return { title: 'このアプリについて', subtitle: '', back: true, settings: false, nav: null };
    default:
      return { title: 'のむナビ', subtitle: '', back: true, settings: false, nav: null };
  }
}

function renderView(route) {
  switch (route.name) {
    case 'home':
      return viewHome();
    case 'pick':
      return viewPick(route.params[0] === 'other' ? 'other' : 'favorites');
    case 'size':
      return viewSize(route.params[0]);
    case 'confirm':
      return viewConfirm(route.params[0], route.params[1]);
    case 'timeline':
      return viewTimeline(route.params[0]);
    case 'calendar':
      return viewCalendar();
    case 'edit':
      return viewEdit(route.params[0]);
    case 'settings':
      return viewSettings();
    case 'settings:profile':
      return viewProfile();
    case 'settings:drinks':
      return route.params[0] ? viewDrinkEdit(route.params[0]) : viewDrinks();
    case 'settings:basis':
      return viewBasis();
    case 'settings:data':
      return viewData();
    case 'settings:help':
      return viewHelp();
    case 'settings:about':
      return viewAbout();
    default:
      return viewHome();
  }
}

function applyChrome(route) {
  const chrome = chromeFor(route);
  const header = $('#app-header');
  const backButton = $('#header-back');
  const settingsLink = $('#header-settings');
  const title = $('#app-title');
  const subtitle = $('#app-subtitle');

  header.dataset.view = route.name;
  title.textContent = chrome.title;
  subtitle.textContent = chrome.subtitle;
  subtitle.hidden = !chrome.subtitle;

  if (chrome.back) {
    backButton.hidden = false;
    backButton.innerHTML = icon(chrome.close ? 'close' : 'back', { size: 22 });
    backButton.setAttribute('aria-label', chrome.close ? '閉じる' : '戻る');
  } else {
    backButton.hidden = true;
  }
  settingsLink.hidden = !chrome.settings;

  const nav = $('#bottom-nav');
  const showNav = Boolean(chrome.nav);
  nav.hidden = !showNav;
  if (showNav) {
    $$('.nav-item', nav).forEach((item) => {
      const isActive = item.dataset.nav === chrome.nav;
      item.classList.toggle('is-active', isActive);
      if (isActive) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    });
  }
  document.body.dataset.view = route.name;
}

let lastRouteKey = null;
let pendingTimelineScroll = false;
let calendarSyncedDay = null;

function render() {
  const route = state.route;
  const main = $('#main');
  main.innerHTML = renderView(route);
  applyChrome(route);

  const routeKey = `${route.name}:${route.params.join('/')}`;
  if (routeKey !== lastRouteKey) {
    window.scrollTo(0, 0);
    lastRouteKey = routeKey;
  }
  if (pendingTimelineScroll && route.name === 'timeline') {
    pendingTimelineScroll = false;
    document.getElementById('tl-day')?.scrollIntoView({ block: 'start' });
  }
  startHomeTicker();
}

/* ------------------------------------------------------------ タイマー類 */

/* ホームの現在ペースとアルコール分解の目安は10秒ごとに再計算する。多重起動しないよう、
   開始時は必ず既存タイマーを止めてから1本だけ張る。 */
function stopHomeTicker() {
  if (state.homeTimer !== null) {
    clearInterval(state.homeTimer);
    state.homeTimer = null;
  }
}

function startHomeTicker() {
  stopHomeTicker();
  if (document.visibilityState === 'hidden') return;
  if (state.route?.name !== 'home' && !breakdownOpen()) return;
  state.homeTimer = setInterval(() => {
    if (document.visibilityState === 'hidden') {
      stopHomeTicker();
      return;
    }
    const onHome = state.route?.name === 'home';
    const sheet = breakdownOpen();
    if (!onHome && !sheet) {
      stopHomeTicker();
      return;
    }
    if (onHome) refreshHomeLive();
    if (sheet) syncBreakdownSheet();
  }, PACE_TICK_MS);
}

/** 再描画せずに、ホームのペース数値・ゲージ・色・状態文だけを今の値に合わせる */
function refreshHomeLive() {
  if (!state.booted || state.route?.name !== 'home') return;
  const card = $('[data-testid="metrics-card"]');
  if (!card) return;

  const current = summaryToday();
  const warn = warning();
  const pace = current.pace;
  const paceLimit = paceLimitG();
  const percent = gaugePercent(pace, paceLimit);

  const valueHost = card.querySelector('[data-pace-value]');
  if (valueHost) valueHost.innerHTML = paceValueHtml(pace);

  const fill = card.querySelector('.gauge-fill');
  if (fill) {
    fill.style.width = `${percent.toFixed(1)}%`;
    fill.classList.toggle('is-over', warn.level === 'over');
  }

  const track = card.querySelector('.gauge-track');
  if (track) {
    track.setAttribute(
      'aria-label',
      `現在のペース ${formatG(pace)} g/時、目安 ${formatG(paceLimit)} g/時`
    );
  }

  card.classList.toggle('is-near', warn.level === 'near');
  card.classList.toggle('is-over', warn.level === 'over');
  syncWarnBanner(card, warn);

  const limitFill = card.querySelector('.limit-fill');
  if (limitFill) {
    limitFill.classList.toggle('is-over', warn.level === 'over');
    limitFill.classList.toggle('is-near', warn.level === 'near');
  }

  const sinceNode = $('#last-drink-since');
  if (sinceNode && current.lastDrinkAt !== null) {
    sinceNode.textContent = formatSinceDrink(Date.now() - current.lastDrinkAt);
  }

  syncSummaryEta();
}

/** 警告バナーはレベルが変わったときだけ差し替える */
function syncWarnBanner(card, warn) {
  const existing = card.querySelector('[data-testid="warn-banner"]');
  if (warn.level === 'none') {
    if (existing) existing.remove();
    return;
  }
  const wanted = warn.level === 'over' ? 'warn-over' : 'warn-near';
  if (existing) {
    if (existing.classList.contains(wanted)) return;
    existing.outerHTML = warnBannerHtml(warn);
    return;
  }
  const head = card.querySelector('.metrics-head');
  if (head) head.insertAdjacentHTML('afterend', warnBannerHtml(warn));
}

/** タブの表示・非表示、bfcache からの復帰でタイマーを止める／再開する */
function onVisibilityChange() {
  if (document.visibilityState === 'hidden') {
    stopHomeTicker();
    return;
  }
  if (state.booted && state.route?.name === 'home') refreshHomeLive();
  if (breakdownOpen()) syncBreakdownSheet();
  startHomeTicker();
}

function onPageShow() {
  if (!state.booted) return;
  if (state.route?.name === 'home') refreshHomeLive();
  if (breakdownOpen()) syncBreakdownSheet();
  startHomeTicker();
}

/* -------------------------------------------------------------- 操作処理 */

function openSize(drinkId) {
  navigate(`#/size/${drinkId}`);
}

function openConfirm(drinkId, sizeIndex) {
  navigate(`#/confirm/${drinkId}/${sizeIndex}`);
}

async function confirmRecord(drinkId, sizeIndex) {
  const drink = findDrink(drinkId);
  const size = drink?.sizes[Number(sizeIndex)];
  if (!drink || !size) return;
  await recordDrink(drink, size);
}

async function deleteRecord(eventId) {
  const event = findEvent(eventId);
  if (!event) return;
  if (dayKey(event.at) !== todayKey()) {
    showToast('過去の記録は削除できません');
    return;
  }
  const ok = await confirmAction({
    title: 'この記録を削除しますか？',
    text: `${formatClock(event.at)} ${recordLabel(event)}（純アルコール量 ${formatG(event.g)}g）の記録を削除します。この操作は元に戻せません。`,
    okLabel: '削除する',
  });
  if (!ok) return;
  await removeEvent(eventId);
  if (state.route.name === 'edit') navigate('#/timeline');
  else render();
  showToast('記録を削除しました');
}

async function toggleFavorite(drinkId) {
  const drink = findDrink(drinkId);
  if (!drink) return;
  drink.favorite = !drink.favorite;
  if (drink.favorite) {
    const maxOrder = Math.max(...state.drinks.map((item) => Number(item.order ?? 0)), 0);
    drink.order = maxOrder + 1;
  }
  await put(STORES.drinks, drink);
  render();
}

async function moveDrink(drinkId, direction) {
  const drink = findDrink(drinkId);
  if (!drink) return;
  const group = state.drinks.filter((item) => item.favorite === drink.favorite).sort(byDrinkOrder);
  const index = group.findIndex((item) => item.id === drink.id);
  const swapWith = group[index + direction];
  if (!swapWith) return;
  const orderA = Number(drink.order ?? index);
  const orderB = Number(swapWith.order ?? index + direction);
  drink.order = orderB;
  swapWith.order = orderA;
  await bulkPut(STORES.drinks, [drink, swapWith]);
  render();
}

async function saveProfile(form) {
  const data = new FormData(form);
  const age = Math.round(Number(data.get('age')));
  const weight = round1(Number(data.get('weight')));
  const gender = data.get('gender') === 'female' ? 'female' : 'male';
  if (!Number.isFinite(age) || age < 20 || age > 120) {
    showToast('年齢は20〜120の範囲で入力してください');
    return;
  }
  if (!Number.isFinite(weight) || weight < 30 || weight > 200) {
    showToast('体重は30〜200kgの範囲で入力してください');
    return;
  }
  state.settings.age = age;
  state.settings.weight = weight;
  state.settings.gender = gender;
  await saveSettings();
  render();
  showToast('プロフィールを保存しました');
}

async function saveBasis(form) {
  const data = new FormData(form);
  const autoBasis = data.get('autoBasis') === 'on';
  const pace = Number(data.get('paceLimitG'));
  const manual = Number(data.get('manualLimitG'));
  if (!Number.isFinite(pace) || pace <= 0) {
    showToast('ペースの目安を入力してください');
    return;
  }
  state.settings.autoBasis = autoBasis;
  state.settings.paceLimitG = round1(pace);
  if (Number.isFinite(manual) && manual > 0) state.settings.manualLimitG = round1(manual);
  state.settings.warnEnabled = data.get('warnEnabled') === 'on';
  await saveSettings();
  render();
  showToast('注意基準を保存しました');
}

async function saveDrinkForm(form) {
  const data = new FormData(form);
  const isNew = form.dataset.isNew === '1';
  const drinkId = form.dataset.drinkId || createId('drink');
  const name = String(data.get('name') ?? '').trim();
  const abv = Number(data.get('abv'));
  const iconKey = String(data.get('icon') ?? 'beer');
  const labels = data.getAll('sizeLabel').map((value) => String(value).trim());
  const volumes = data.getAll('sizeVolume').map((value) => Number(value));
  const sizes = labels
    .map((label, index) => ({ label, volumeMl: volumes[index] }))
    .filter((size) => size.label && Number.isFinite(size.volumeMl) && size.volumeMl > 0);

  if (!name) {
    showToast('名前を入力してください');
    return;
  }
  if (!Number.isFinite(abv) || abv <= 0 || abv > 96) {
    showToast('アルコール度数は0.1〜96%の範囲で入力してください');
    return;
  }
  if (sizes.length === 0) {
    showToast('サイズを1つ以上入力してください');
    return;
  }

  const existing = isNew ? null : findDrink(drinkId);
  const colorByIcon = {
    beer: 'amber',
    highball: 'sky',
    chuhai: 'mint',
    whisky: 'lilac',
    sake: 'sand',
    wine: 'rose',
    shochu: 'sky',
    cocktail: 'mint',
  };
  const drink = {
    id: drinkId,
    name,
    abv: round1(abv),
    icon: iconKey,
    color: existing?.color ?? colorByIcon[iconKey] ?? 'plain',
    favorite: data.get('favorite') === 'on',
    order: existing?.order ?? Math.max(0, ...state.drinks.map((item) => Number(item.order ?? 0))) + 1,
    sizes,
  };

  if (isNew) {
    state.drinks.push(drink);
  } else {
    const index = state.drinks.findIndex((item) => item.id === drinkId);
    if (index >= 0) state.drinks[index] = drink;
    else state.drinks.push(drink);
  }
  await put(STORES.drinks, drink);
  navigate('#/settings/drinks');
  showToast(isNew ? 'お酒を追加しました' : 'お酒を保存しました');
}

async function deleteDrinkType(drinkId) {
  const drink = findDrink(drinkId);
  if (!drink) return;
  const ok = await confirmAction({
    title: `「${drink.name}」を削除しますか？`,
    text: 'お酒の一覧から削除します。過去の記録は残ります（記録したお酒の名前と量はそのまま表示されます）。',
    okLabel: '削除する',
  });
  if (!ok) return;
  await remove(STORES.drinks, drinkId);
  state.drinks = state.drinks.filter((item) => item.id !== drinkId);
  navigate('#/settings/drinks');
  showToast('お酒を削除しました');
}

async function saveRecordEdit(form) {
  const eventId = form.dataset.eventId;
  const event = findEvent(eventId);
  if (!event) return;
  const data = new FormData(form);
  const drink = findDrink(String(data.get('drinkId')));
  if (!drink) {
    showToast('お酒を選択してください');
    return;
  }
  const size = drink.sizes[Number(data.get('sizeIndex'))];
  if (!size) {
    showToast('サイズを選択してください');
    return;
  }
  event.drinkId = drink.id;
  event.name = drink.name;
  event.abv = Number(drink.abv);
  event.sizeLabel = size.label;
  event.volumeMl = Number(size.volumeMl);
  event.g = round1(pureAlcoholG(size.volumeMl, drink.abv));
  await put(STORES.events, event);
  navigate('#/timeline');
  showToast('記録を変更しました');
  maybeShowAlert();
}

async function exportData() {
  const payload = {
    app: 'nomu-navi',
    version: 1,
    exportedAt: new Date().toISOString(),
    settings: state.settings,
    drinks: state.drinks,
    events: state.events,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const now = new Date();
  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  const link = document.createElement('a');
  link.href = url;
  link.download = `nomu-navi-${stamp}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  showToast('JSONファイルを書き出しました');
}

async function importData(file) {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    showToast('JSONを読み込めませんでした');
    return;
  }
  if (!data || data.app !== 'nomu-navi' || !Array.isArray(data.drinks) || !Array.isArray(data.events)) {
    showToast('のむナビのバックアップファイルではありません');
    return;
  }
  const ok = await confirmAction({
    title: 'データを読み込みますか？',
    text: `記録 ${data.events.length}件 とお酒 ${data.drinks.length}件 を読み込みます。今の端末のデータは置き換わります。`,
    okLabel: '読み込む',
  });
  if (!ok) return;

  await clearAll();
  await bulkPut(STORES.drinks, data.drinks);
  await bulkPut(STORES.events, data.events);
  const settings = { ...DEFAULT_SETTINGS, ...(data.settings ?? {}) };
  settings.id = 'main';
  await put(STORES.settings, settings);
  await loadState();
  navigate('#/home');
  showToast('データを読み込みました');
}

async function clearData() {
  const ok = await confirmAction({
    title: 'すべてのデータを削除しますか？',
    text: `この端末の記録 ${state.events.length}件・お酒の設定・プロフィールをすべて削除します。この操作は元に戻せません。`,
    okLabel: 'すべて削除する',
  });
  if (!ok) return;
  await clearAll();
  state.settings = null;
  state.drinks = [];
  state.events = [];
  await loadState();
  navigate('#/home');
  showToast('すべてのデータを削除しました');
}

function moveCalendarMonth(offset) {
  if (!state.calendar) {
    const now = new Date();
    state.calendar = { year: now.getFullYear(), month: now.getMonth() };
  }
  const date = new Date(state.calendar.year, state.calendar.month + offset, 1);
  state.calendar = { year: date.getFullYear(), month: date.getMonth() };
  render();
}

function resetCalendarMonth() {
  const now = new Date();
  state.calendar = { year: now.getFullYear(), month: now.getMonth() };
  render();
}

/* --------------------------------------------------------------- イベント */

async function onClick(event) {
  const target = event.target.closest('[data-action]');
  if (!target) return;
  const action = target.dataset.action;

  switch (action) {
    case 'pick-drink':
      event.preventDefault();
      openSize(target.dataset.drinkId);
      break;
    case 'open-confirm':
      event.preventDefault();
      openConfirm(target.dataset.drinkId, target.dataset.sizeIndex);
      break;
    case 'confirm-record':
      event.preventDefault();
      await confirmRecord(target.dataset.drinkId, target.dataset.sizeIndex);
      break;
    case 'confirm-back':
      event.preventDefault();
      goBack(`#/size/${target.dataset.drinkId ?? ''}`);
      break;
    case 'cancel-sheet':
      event.preventDefault();
      goBack();
      break;
    case 'header-back':
      event.preventDefault();
      goBack();
      break;
    case 'undo-toast':
      event.preventDefault();
      await undoLastRecord();
      break;
    case 'add-water':
      event.preventDefault();
      await addWater();
      break;
    case 'edit-record':
      event.preventDefault();
      navigate(`#/edit/${target.dataset.eventId}`);
      break;
    case 'delete-record':
      event.preventDefault();
      await deleteRecord(target.dataset.eventId);
      break;
    case 'toggle-favorite':
      event.preventDefault();
      await toggleFavorite(target.dataset.drinkId);
      break;
    case 'move-drink':
      event.preventDefault();
      await moveDrink(target.dataset.drinkId, Number(target.dataset.direction));
      break;
    case 'add-size-row': {
      event.preventDefault();
      const list = $('#size-editor');
      if (list) list.insertAdjacentHTML('beforeend', sizeEditorRow());
      break;
    }
    case 'remove-size-row': {
      event.preventDefault();
      const row = target.closest('.size-editor-row');
      const list = $('#size-editor');
      if (row && list && list.children.length > 1) row.remove();
      else showToast('サイズは1つ以上必要です');
      break;
    }
    case 'delete-drink-type':
      event.preventDefault();
      await deleteDrinkType(target.dataset.drinkId);
      break;
    case 'export-data':
      event.preventDefault();
      await exportData();
      break;
    case 'clear-data':
      event.preventDefault();
      await clearData();
      break;
    case 'cal-prev':
      event.preventDefault();
      moveCalendarMonth(-1);
      break;
    case 'cal-next':
      event.preventDefault();
      moveCalendarMonth(1);
      break;
    case 'cal-today':
      event.preventDefault();
      resetCalendarMonth();
      break;
    case 'open-day':
      event.preventDefault();
      if (target.dataset.date) {
        const picked = monthOfKey(target.dataset.date);
        if (picked) state.calendar = picked;
        calendarSyncedDay = target.dataset.date;
        pendingTimelineScroll = true;
        navigate(`#/timeline/${target.dataset.date}`);
      }
      break;
    case 'alert-water':
      event.preventDefault();
      closeAlertDialog();
      await addWater();
      break;
    case 'alert-close':
      event.preventDefault();
      closeAlertDialog();
      break;
    case 'open-breakdown':
      event.preventDefault();
      if (target.getAttribute('aria-disabled') !== 'true') openBreakdown();
      break;
    case 'close-breakdown':
      event.preventDefault();
      closeBreakdown();
      break;
    case 'confirm-ok':
      event.preventDefault();
      settleConfirm(true);
      break;
    case 'confirm-cancel':
      event.preventDefault();
      settleConfirm(false);
      break;
    case 'toast-close':
      event.preventDefault();
      hideToast();
      break;
    default:
      break;
  }
}

async function onSubmit(event) {
  const form = event.target.closest('form[data-form]');
  if (!form) return;
  event.preventDefault();
  const kind = form.dataset.form;
  if (kind === 'profile') await saveProfile(form);
  else if (kind === 'basis') await saveBasis(form);
  else if (kind === 'drink') await saveDrinkForm(form);
  else if (kind === 'edit-record') await saveRecordEdit(form);
}

function onChange(event) {
  const target = event.target;

  if (target.id === 'import-file') {
    const file = target.files?.[0];
    if (file) importData(file);
    target.value = '';
    return;
  }

  if (target.id === 'auto-basis') {
    const manual = $('#manual-field');
    const autoValue = $('#auto-value');
    if (manual) manual.classList.toggle('is-hidden', target.checked);
    if (autoValue) autoValue.classList.toggle('is-hidden', !target.checked);
    return;
  }

  if (target.id === 'edit-drink') {
    const drink = findDrink(target.value);
    const sizeSelect = $('#edit-size');
    if (drink && sizeSelect) {
      sizeSelect.innerHTML = drink.sizes
        .map(
          (size, index) =>
            `<option value="${index}">${esc(size.label)}（約${esc(size.volumeMl)}ml）</option>`
        )
        .join('');
    }
    updateEditPreview();
    return;
  }

  if (target.id === 'edit-size') {
    updateEditPreview();
    return;
  }

  if (target.type === 'radio' && target.name === 'icon') {
    $$('.icon-chip').forEach((chip) => chip.classList.remove('is-active'));
    target.closest('.icon-chip')?.classList.add('is-active');
  }
}

function updateEditPreview() {
  const drink = findDrink($('#edit-drink')?.value);
  const size = drink?.sizes[Number($('#edit-size')?.value)];
  const preview = $('#edit-preview');
  if (preview && drink && size) {
    preview.textContent = formatG(round1(pureAlcoholG(size.volumeMl, drink.abv)));
  }
}

function onInput(event) {
  const target = event.target;
  if (['profile-age', 'profile-weight'].includes(target.id)) {
    const age = Number($('#profile-age')?.value);
    const weight = Number($('#profile-weight')?.value);
    const gender = $('input[name="gender"]:checked')?.value ?? 'male';
    const preview = $('#limit-preview');
    if (preview && Number.isFinite(age) && Number.isFinite(weight)) {
      preview.textContent = formatG(dailyLimitG({ age, weight, gender }));
    }
  }
}

/* ---------------------------------------------------------------- 起動 */

/** 既存ユーザーにも新しいプリセット・サイズを反映する（id/サイズ名が無いものだけ追加。編集済みの値は保持） */
async function syncPresetDrinks() {
  const stored = state.drinks ?? [];
  const known = new Set(stored.map((drink) => drink.id));
  const added = PRESET_DRINKS.filter((drink) => !known.has(drink.id)).map((drink) => ({
    ...drink,
    sizes: drink.sizes.map((size) => ({ ...size })),
  }));

  // シードルはビールと紛らわしいためプリセットから外す（既存端末の登録も削除）
  let removed = false;
  if (known.has('cider')) {
    await remove(STORES.drinks, 'cider');
    removed = true;
  }

  // 既知の不具合: 旧「ウイスキー・ロック 90ml」は純アルコールを約2倍に過大計算していた
  const whisky = stored.find((drink) => drink.id === 'whisky');
  if (whisky && Array.isArray(whisky.sizes)) {
    whisky.sizes = whisky.sizes.map((size) =>
      size.label === 'ロック' && Number(size.volumeMl) === 90 ? { ...size, volumeMl: 30 } : size
    );
  }

  // プリセットに追加されたサイズ（缶・瓶など）を既存の登録にも足し、容量の昇順に並べる
  let updated = false;
  for (const preset of PRESET_DRINKS) {
    const drink = stored.find((d) => d.id === preset.id);
    if (!drink || !Array.isArray(drink.sizes)) continue;
    const labels = new Set(drink.sizes.map((size) => size.label));
    const missing = preset.sizes.filter((size) => !labels.has(size.label)).map((size) => ({ ...size }));
    const before = drink.sizes.map((size) => `${size.label}:${size.volumeMl}`).join('|');
    const next = (missing.length ? drink.sizes.concat(missing) : drink.sizes.slice())
      .sort((a, b) => Number(a.volumeMl) - Number(b.volumeMl));
    const after = next.map((size) => `${size.label}:${size.volumeMl}`).join('|');
    if (before !== after) {
      drink.sizes = next;
      await put(STORES.drinks, drink);
      updated = true;
    }
  }

  if (whisky) await put(STORES.drinks, whisky);
  if (added.length) await bulkPut(STORES.drinks, added);
  if (added.length || removed || updated) {
    state.drinks = (await getAll(STORES.drinks)).sort(byDrinkOrder);
  }
}

async function loadState() {
  let settings = await getOne(STORES.settings, 'main');
  if (!settings) {
    settings = structuredClone(DEFAULT_SETTINGS);
    settings.seededAt = Date.now();
    await put(STORES.settings, settings);
    await bulkPut(
      STORES.drinks,
      PRESET_DRINKS.map((drink) => ({
        ...drink,
        sizes: drink.sizes.map((size) => ({ ...size })),
      }))
    );
  }
  state.settings = {
    ...DEFAULT_SETTINGS,
    ...settings,
    session: { ...DEFAULT_SETTINGS.session, ...(settings.session ?? {}) },
    alertShown: { ...DEFAULT_SETTINGS.alertShown, ...(settings.alertShown ?? {}) },
  };
  state.drinks = (await getAll(STORES.drinks)).sort(byDrinkOrder);
  state.events = (await getAll(STORES.events)).sort((a, b) => a.at - b.at);
  await syncPresetDrinks();
}

function fillNavIcons() {
  $$('[data-icon]').forEach((element) => {
    element.innerHTML = icon(element.dataset.icon, { size: 24 });
  });
  const settingsLink = $('#header-settings');
  if (settingsLink) settingsLink.innerHTML = icon('gear', { size: 22 });
}

async function boot() {
  try {
    fillNavIcons();
    await loadState();
    state.booted = true;
    state.route = readRoute();
    render();
    await maybeShowAlert();

    window.addEventListener('hashchange', () => {
      state.route = readRoute();
      render();
    });
    document.addEventListener('click', onClick);
    document.addEventListener('submit', onSubmit);
    document.addEventListener('change', onChange);
    document.addEventListener('input', onInput);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('pagehide', stopHomeTicker);

    // ボトムシート: 背景タップで閉じる／閉じたらタイマーをホーム用に戻す（Esc は dialog 標準）
    const breakdownDialog = $('#breakdown-dialog');
    if (breakdownDialog) {
      breakdownDialog.addEventListener('click', (event) => {
        if (event.target === breakdownDialog) closeBreakdown();
      });
      breakdownDialog.addEventListener('close', () => {
        startHomeTicker();
      });
    }
  } catch (error) {
    const main = $('#main');
    if (main) {
      main.innerHTML = `<div class="view view-static"><p class="empty-note">データの読み込みに失敗しました。ページを再読み込みしてください。</p></div>`;
    }
    console.error(error);
  }
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !location.protocol.startsWith('http')) return;
  const register = () => {
    navigator.serviceWorker.register('./sw.js').catch((error) => {
      console.info('Service Worker を登録できませんでした', error);
    });
  };
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}

boot();
registerServiceWorker();
