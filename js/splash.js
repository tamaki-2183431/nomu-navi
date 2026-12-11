/**
 * のむナビ — 起動スプラッシュ
 * 1080×1920 基準 / 総尺 2.0秒 / 外部通信・外部アセットなし（すべてインラインSVG）
 * 仕様: design_handoff_nomunavi_splash/README.md
 */
(function () {
  'use strict';

  var BASE_W = 1080;
  var BASE_H = 1920;
  var DURATION = 2.0;
  var MIN_HOLD = 1.74;
  var STORAGE_KEY = 'nomunavi.splashDate';
  var FREEZE = typeof window.SPLASH_FREEZE === 'number' ? window.SPLASH_FREEZE : null;

  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function today() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  if (FREEZE === null) {
    // 検証用: ?splash=off を付けたときは起動スプラッシュを表示しない
  try {
    if (new URLSearchParams(location.search).get('splash') === 'off') return;
  } catch (e) { /* 続行 */ }
  try { if (localStorage.getItem(STORAGE_KEY) === today()) return; } catch (e) { /* 保存不可でも続行 */ }
  }

  var reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function seg(t, a, b) { return clamp((t - a) / (b - a), 0, 1); }
  function piecewise(p, xs, ys) {
    for (var i = 1; i < xs.length; i++) {
      if (p <= xs[i]) {
        var k = (p - xs[i - 1]) / (xs[i] - xs[i - 1]);
        return ys[i - 1] + (ys[i] - ys[i - 1]) * k;
      }
    }
    return ys[ys.length - 1];
  }
  var E = {
    outCubic: function (p) { return 1 - Math.pow(1 - p, 3); },
    inCubic: function (p) { return p * p * p; },
    inOutCubic: function (p) { return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2; },
    inOutSine: function (p) { return -(Math.cos(Math.PI * p) - 1) / 2; },
    outBack: function (p) { var c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2); }
  };

  var FOAM = [
    [180, 186, 22, 0.40], [206, 168, 27, 0.44], [239, 158, 31, 0.48],
    [272, 166, 28, 0.52], [298, 184, 23, 0.56], [222, 186, 22, 0.46],
    [258, 188, 22, 0.50], [306, 206, 12, 0.66], [304, 228, 8, 0.74]
  ];
  var BUBBLES = [[222, 0.55, 5], [258, 0.75, 4], [240, 1.0, 6], [214, 1.25, 4], [266, 1.45, 5]];

  var root = document.createElement('div');
  root.className = 'splash';
  root.setAttribute('aria-hidden', 'true');

  var stage = document.createElement('div');
  stage.className = 'splash-stage';
  var scene = document.createElement('div');
  scene.className = 'splash-scene';

  var tile = document.createElement('div');
  tile.className = 'splash-tile';

  var svgNs = 'http://www.w3.org/2000/svg';
  var svg = document.createElementNS(svgNs, 'svg');
  svg.setAttribute('viewBox', '0 0 512 512');
  svg.setAttribute('class', 'splash-mug');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');

  var body = document.createElementNS(svgNs, 'path');
  body.setAttribute('class', 'splash-line splash-body');
  body.setAttribute('pathLength', '1');
  body.setAttribute('d', 'M217 176 H261 A30 30 0 0 1 291 206 V339 A30 30 0 0 1 261 369 H217 A30 30 0 0 1 187 339 V206 A30 30 0 0 1 217 176 Z');
  svg.appendChild(body);

  var handle = document.createElementNS(svgNs, 'path');
  handle.setAttribute('class', 'splash-line splash-handle');
  handle.setAttribute('pathLength', '1');
  handle.setAttribute('d', 'M302 237 H326 a25 25 0 0 1 0 50 H302');
  svg.appendChild(handle);

  var bubbleG = document.createElementNS(svgNs, 'g');
  bubbleG.setAttribute('class', 'splash-bubbles');
  var bubbleEls = BUBBLES.map(function (b) {
    var c = document.createElementNS(svgNs, 'circle');
    c.setAttribute('cx', b[0]);
    c.setAttribute('cy', 350);
    c.setAttribute('r', b[2]);
    bubbleG.appendChild(c);
    return c;
  });
  svg.appendChild(bubbleG);

  var barEls = [1, 2].map(function (i) {
    var r = document.createElementNS(svgNs, 'rect');
    r.setAttribute('class', 'splash-bar');
    r.setAttribute('x', i === 1 ? 209 : 246);
    r.setAttribute('y', 322);
    r.setAttribute('width', 21);
    r.setAttribute('height', 0);
    r.setAttribute('rx', 10.5);
    svg.appendChild(r);
    return r;
  });

  var foamG = document.createElementNS(svgNs, 'g');
  foamG.setAttribute('class', 'splash-foam');
  var foamEls = FOAM.map(function (f) {
    var c = document.createElementNS(svgNs, 'circle');
    c.setAttribute('cx', f[0]);
    c.setAttribute('cy', f[1]);
    c.setAttribute('r', 0);
    c.dataset.r = f[2];
    c.dataset.s = f[3];
    foamG.appendChild(c);
    return c;
  });
  var foamBand = document.createElementNS(svgNs, 'rect');
  foamBand.setAttribute('class', 'splash-foam-band');
  foamBand.setAttribute('x', 176);
  foamBand.setAttribute('y', 180);
  foamBand.setAttribute('width', 126);
  foamBand.setAttribute('height', 0);
  foamBand.setAttribute('rx', 13);
  foamG.appendChild(foamBand);
  svg.appendChild(foamG);

  tile.appendChild(svg);

  var word = document.createElement('div');
  word.className = 'splash-word';
  var chars = ['の', 'む', 'ナ', 'ビ'];
  var charEls = chars.map(function (c) {
    var s = document.createElement('span');
    s.textContent = c;
    word.appendChild(s);
    return s;
  });

  var tag = document.createElement('div');
  tag.className = 'splash-tag';
  tag.textContent = '楽しく、健康に。お酒をもっと安心に。';

  scene.appendChild(tile);
  scene.appendChild(word);
  scene.appendChild(tag);
  stage.appendChild(scene);
  root.appendChild(stage);

  function fit() {
    var s = Math.min(window.innerWidth / BASE_W, window.innerHeight / BASE_H);
    stage.style.transform = 'scale(' + s + ')';
  }

  function render(t) {
    var out = E.inCubic(seg(t, MIN_HOLD, DURATION));
    scene.style.transform = 'scale(' + (1 + 0.025 * E.inOutSine(seg(t, 0, DURATION))) + ')';

    var pop = E.outCubic(seg(t, 0, 0.34));
    var s0 = piecewise(pop, [0, 0.7, 1], [0.2, 1.08, 1]);
    var squash = 1 + 0.035 * Math.sin(seg(t, 0.78, 1.0) * Math.PI);
    var rise = E.inOutCubic(seg(t, 0.82, 1.18));
    tile.style.transform = 'translateY(' + (-150 * rise) + 'px) scale(' + (s0 * squash * (1 + 0.06 * out)) + ')';
    tile.style.opacity = String(Math.min(seg(t, 0, 0.08), 1 - out));
    tile.style.boxShadow = '0 ' + (24 + 10 * rise) + 'px 60px rgba(190,110,10,' + (0.22 * s0) + ')';

    body.style.strokeDashoffset = String(1 - E.inOutCubic(seg(t, 0.14, 0.52)));
    handle.style.strokeDashoffset = String(1 - E.outCubic(seg(t, 0.36, 0.60)));

    foamEls.forEach(function (c) {
      var p = E.outBack(seg(t, parseFloat(c.dataset.s), parseFloat(c.dataset.s) + 0.24));
      c.setAttribute('r', String(Math.max(0, parseFloat(c.dataset.r) * p)));
    });
    foamBand.setAttribute('height', String(26 * E.outCubic(seg(t, 0.40, 0.62))));

    var b1 = Math.max(0, 70 * E.outBack(seg(t, 0.50, 0.80)));
    var b2 = Math.max(0, 70 * E.outBack(seg(t, 0.60, 0.90)));
    barEls[0].setAttribute('height', String(b1));
    barEls[0].setAttribute('y', String(322 - b1));
    barEls[1].setAttribute('height', String(b2));
    barEls[1].setAttribute('y', String(322 - b2));

    bubbleEls.forEach(function (c, i) {
      var b = BUBBLES[i];
      var p = seg(t, b[1], b[1] + 0.55);
      if (p <= 0 || p >= 1) { c.style.opacity = '0'; return; }
      c.setAttribute('cx', String(b[0] + Math.sin(p * 9 + i) * 3));
      c.setAttribute('cy', String(350 - p * 130));
      c.style.opacity = String(0.6 * Math.sin(p * Math.PI));
    });

    charEls.forEach(function (s, i) {
      var p = seg(t, 0.92 + i * 0.06, 1.28 + i * 0.06);
      s.style.opacity = String(E.outCubic(p));
      s.style.transform = 'translateY(' + ((1 - E.outBack(p)) * 46) + 'px)';
      s.style.filter = reduced ? 'none' : 'blur(' + ((1 - p) * 8) + 'px)';
    });
    word.style.opacity = String(1 - out);
    word.style.transform = 'translateY(' + (-14 * out) + 'px)';

    var tp = E.outCubic(seg(t, 1.24, 1.5));
    tag.style.opacity = String(tp * (1 - out));
    tag.style.transform = 'translateY(' + ((1 - tp) * 16) + 'px)';
  }

  function mount() {
    document.body.appendChild(root);
    fit();
    window.addEventListener('resize', fit);
    window.addEventListener('orientationchange', fit);
  }

  if (document.body) mount();
  else document.addEventListener('DOMContentLoaded', mount, { once: true });

  // プレビュー用（デザイン確認で任意の時刻を静止表示）
  if (FREEZE !== null) {
    var applyFreeze = function () { render(FREEZE); };
    if (document.body) { fit(); applyFreeze(); } else { document.addEventListener('DOMContentLoaded', function () { fit(); applyFreeze(); }, { once: true }); }
    window.addEventListener('resize', function () { fit(); applyFreeze(); });
    return;
  }

  var appReady = false;
  var done = false;
  var tOffset = 0;

  function markReady() { appReady = true; }
  (function watchApp() {
    var started = Date.now();
    var tick = function () {
      var main = document.getElementById('main');
      if (main && main.querySelector('.view')) { markReady(); return; }
      if (Date.now() - started > 8000) { markReady(); return; }
      setTimeout(tick, 100);
    };
    tick();
  })();

  function finish() {
    if (done) return;
    done = true;
    window.removeEventListener('resize', fit);
    root.classList.add('is-out');
    try { localStorage.setItem(STORAGE_KEY, today()); } catch (e) { /* 保存不可でも続行 */ }
    setTimeout(function () {
      if (root.parentNode) root.parentNode.removeChild(root);
    }, 340);
  }

  function skip() {
    if (done) return;
    var now = (performance.now() - startedAt) / 1000 + tOffset;
    if (now < MIN_HOLD) tOffset += MIN_HOLD - now;
  }

  var startedAt = performance.now();
  root.addEventListener('pointerdown', skip, { passive: true });
  window.addEventListener('keydown', skip);

  if (reduced) {
    render(1.5);
    var readyCheck = setInterval(function () {
      if (appReady) { clearInterval(readyCheck); finish(); }
    }, 80);
    return;
  }

  function loop(now) {
    var t = (now - startedAt) / 1000 + tOffset;
    if (t >= DURATION) {
      render(DURATION);
      if (appReady) { finish(); return; }
      requestAnimationFrame(loop);
      return;
    }
    render(t);
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
})();
