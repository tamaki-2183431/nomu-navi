/**
 * のむナビ — インラインSVGアイコン（外部リクエストゼロ）
 * 絵文字はフォント依存で端末差が出るため、すべて自前のSVGで描く。
 */

const ICONS = {
  beer: `<path d="M6 8h9v11a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2Z"/><path d="M15 11h2.2a1.8 1.8 0 0 1 0 3.6H15"/><path d="M6 8c0-1.6 1.3-2.6 3-2.6h3c1.7 0 3 1 3 2.6"/><path d="M9 12.5v4M12 12.5v4" opacity=".55"/>`,
  highball: `<path d="M9 4h6l-.8 15.2a2 2 0 0 1-2 1.8h-.4a2 2 0 0 1-2-1.8Z"/><path d="M9.3 13.5h5.4" opacity=".55"/><circle cx="12" cy="9.6" r="1.6" opacity=".7"/>`,
  chuhai: `<path d="M8.5 4.5h7L14.8 19a2 2 0 0 1-2 1.6h-1.6a2 2 0 0 1-2-1.6Z"/><path d="M9.2 12h5.6" opacity=".55"/><circle cx="11" cy="8.4" r=".9" opacity=".7"/><circle cx="13.4" cy="10.2" r=".8" opacity=".7"/>`,
  whisky: `<path d="M7 10h10l-1 8.4a2 2 0 0 1-2 1.8h-4a2 2 0 0 1-2-1.8Z"/><path d="M7.4 13.4h9.2" opacity=".55"/>`,
  sake: `<path d="M10.5 3.5h3v3.2c0 .9 2.2 2.4 2.2 5.4 0 3.6-1.3 7.4-3.7 7.4s-3.7-3.8-3.7-7.4c0-3 2.2-4.5 2.2-5.4Z"/><path d="M12 9.5v8" opacity=".5"/>`,
  wine: `<path d="M8 4.5h8l-.6 5.4a3.4 3.4 0 0 1-6.8 0Z"/><path d="M12 13.6V19"/><path d="M9 19.5h6"/>`,
  shochu: `<path d="M10 3.5h4v2.2h.6v2h-5.2v-2h.6Z"/><path d="M9.4 7.7h5.2v9.6a2.4 2.4 0 0 1-2.4 2.4h-.4a2.4 2.4 0 0 1-2.4-2.4Z"/><path d="M9.4 13h5.2" opacity=".5"/>`,
  cocktail: `<path d="M5.5 5.5h13L12 13.5Z"/><path d="M12 13.5V19"/><path d="M8.8 19.5h6.4"/><circle cx="10.2" cy="7.6" r="1.2" opacity=".7"/>`,
  water: `<path d="M12 3.8c3 3.4 5.4 6.1 5.4 8.9a5.4 5.4 0 0 1-10.8 0c0-2.8 2.4-5.5 5.4-8.9Z"/><path d="M9.6 13.2a2.6 2.6 0 0 0 2.4 2.6" opacity=".6"/>`,
  start: `<path d="M8 5.5 18 12 8 18.5Z" fill="currentColor" stroke="none"/>`,
  end: `<rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor" stroke="none"/>`,
  home: `<path d="M4 10.6 12 4l8 6.6"/><path d="M6.4 9.6V19a1 1 0 0 0 1 1h9.2a1 1 0 0 0 1-1V9.6"/>`,
  timeline: `<path d="M4 7h10M4 12h16M4 17h7"/><circle cx="17.5" cy="17" r="2.2"/>`,
  plus: `<path d="M12 5.5v13M5.5 12h13"/>`,
  gear: `<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>`,
  back: `<path d="M14.5 5.5 8 12l6.5 6.5"/>`,
  undo: `<path d="M3.5 4.8v5.4h5.4"/><path d="M5 15.6a8 8 0 1 0 1.9-9.6L3.5 10.2"/>`,
  close: `<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>`,
  check: `<path d="M5.5 12.6 10 17l8.5-9.4"/>`,
  warning: `<path d="M12 4.4 21 19.6H3Z"/><path d="M12 9.6v4.6"/><circle cx="12" cy="17" r=".9" fill="currentColor" stroke="none"/>`,
  edit: `<path d="M4.5 19.5h4l10-10a2.1 2.1 0 0 0-3-3l-10 10Z"/><path d="M13.2 5.8l5 5"/>`,
  trash: `<path d="M5 7.5h14"/><path d="M9.5 7.5V5.2h5v2.3"/><path d="M7 7.5l.9 11.2a1.6 1.6 0 0 0 1.6 1.5h5a1.6 1.6 0 0 0 1.6-1.5L17 7.5"/>`,
  star: `<path d="M12 4.4l2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.6-4.8 2.6.9-5.4L4.2 10l5.4-.8Z"/>`,
  starFill: `<path d="M12 4.4l2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.6-4.8 2.6.9-5.4L4.2 10l5.4-.8Z" fill="currentColor"/>`,
  chevron: `<path d="M9.5 5.5 16 12l-6.5 6.5"/>`,
  up: `<path d="M12 18V6M6.5 11.5 12 6l5.5 5.5"/>`,
  down: `<path d="M12 6v12M6.5 12.5 12 18l5.5-5.5"/>`,
  clock: `<circle cx="12" cy="12" r="8"/><path d="M12 7.6V12l3 1.9"/>`,
  cup: `<path d="M6 9h11l-1 9a2 2 0 0 1-2 1.8H9A2 2 0 0 1 7 18Z"/><path d="M17 10.6h1.6a1.7 1.7 0 0 1 0 3.4H17"/>`,
  download: `<path d="M12 4.5v10M8 11l4 4 4-4"/><path d="M5 19.5h14"/>`,
  upload: `<path d="M12 19.5v-10M8 13l4-4 4 4"/><path d="M5 5h14"/>`,
  info: `<circle cx="12" cy="12" r="8"/><path d="M12 11v5.2"/><circle cx="12" cy="8.2" r=".9" fill="currentColor" stroke="none"/>`,
  chart: `<path d="M4.5 19.5h15"/><path d="M7.5 16V11M12 16V6.5M16.5 16v-3.5"/>`,
};

/**
 * @param {string} name アイコン名
 * @param {{size?:number, cls?:string, strokeWidth?:number, label?:string}} [options]
 */
export function icon(name, options = {}) {
  const body = ICONS[name] ?? ICONS.info;
  const size = options.size ?? 24;
  const strokeWidth = options.strokeWidth ?? 1.8;
  const cls = options.cls ? ` ${options.cls}` : '';
  const label = options.label
    ? ` role="img" aria-label="${options.label}"`
    : ' aria-hidden="true"';
  return `<svg class="icon${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"${label}>${body}</svg>`;
}

export function hasIcon(name) {
  return Object.prototype.hasOwnProperty.call(ICONS, name);
}
