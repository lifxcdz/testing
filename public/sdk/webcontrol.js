/*!
 * WebControl SDK v1.0.0
 * Pasang: <script async src="https://DASHBOARD/sdk/webcontrol.js" data-site="wc_xxxxxxxx"></script>
 *
 * - Tidak memakai cookie; hanya ID acak di localStorage/sessionStorage. Tidak mengirim data pribadi.
 * - Menghormati Do Not Track (atur data-respect-dnt="false" untuk mematikan) dan WebControl.optOut().
 * - TIDAK PERNAH memerlukan Secret Key. Site ID bersifat publik; server memvalidasi Origin.
 */
(function (win, doc) {
  'use strict';
  if (win.__webcontrolLoaded) return;
  win.__webcontrolLoaded = true;

  var VERSION = '1.0.0';
  var script = doc.currentScript || (function () {
    var s = doc.querySelectorAll('script[data-site]');
    return s[s.length - 1];
  })();
  if (!script) return;

  var SITE = script.getAttribute('data-site');
  if (!SITE) { try { console.warn('[WebControl] atribut data-site belum diisi'); } catch (e) {} return; }
  var ENDPOINT = script.getAttribute('data-endpoint');
  if (!ENDPOINT) {
    try { ENDPOINT = new URL(script.src, win.location.href).origin + '/api/collect'; } catch (e) { return; }
  }
  var RESPECT_DNT = script.getAttribute('data-respect-dnt') !== 'false';
  var NO_ERRORS = script.getAttribute('data-errors') === 'false';
  var NO_PERF = script.getAttribute('data-performance') === 'false';
  var DEBUG = script.getAttribute('data-debug') === 'true';

  function log() { if (DEBUG) try { console.log.apply(console, ['[WebControl]'].concat([].slice.call(arguments))); } catch (e) {} }

  // ---------- penyimpanan aman ----------
  function store(kind) {
    try { var s = win[kind]; s.setItem('__wc_t', '1'); s.removeItem('__wc_t'); return s; } catch (e) { return null; }
  }
  var ls = store('localStorage');
  var ss = store('sessionStorage');
  var mem = {};
  function rid(n) {
    var a = new Uint8Array(n), out = '';
    if (win.crypto && win.crypto.getRandomValues) win.crypto.getRandomValues(a);
    else for (var i = 0; i < n; i++) a[i] = Math.floor(Math.random() * 256);
    var chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    for (var j = 0; j < n; j++) out += chars[a[j] % chars.length];
    return out;
  }
  function getId(storage, key, len) {
    var v = null;
    try { v = storage && storage.getItem(key); } catch (e) {}
    v = v || mem[key];
    if (!v) { v = rid(len); mem[key] = v; try { storage && storage.setItem(key, v); } catch (e) {} }
    return v;
  }

  var optedOut = false;
  try { optedOut = !!(ls && ls.getItem('__wc_optout') === '1'); } catch (e) {}
  if (RESPECT_DNT && (navigator.doNotTrack === '1' || win.doNotTrack === '1')) optedOut = true;

  var visitorId = getId(ls, '__wc_v', 16);
  var sessionId = getId(ss, '__wc_s', 12);
  var newSession = false;
  try { newSession = !(ss && ss.getItem('__wc_seen')); if (ss) ss.setItem('__wc_seen', '1'); } catch (e) { newSession = !mem.__seen; mem.__seen = 1; }

  // ---------- antrean & pengiriman ----------
  var queue = [];
  var timer = null;
  function enqueue(ev, urgent) {
    if (optedOut) return;
    queue.push(ev);
    if (queue.length >= 20) return flush();
    if (!timer) timer = setTimeout(flush, urgent ? 800 : 5000);
  }
  function flush(useBeacon) {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!queue.length || optedOut) return;
    var payload = JSON.stringify({ s: SITE, v: visitorId, i: sessionId, sv: VERSION, e: queue.splice(0, 25) });
    log('kirim', payload.length, 'byte');
    var sent = false;
    if (useBeacon && navigator.sendBeacon) {
      try { sent = navigator.sendBeacon(ENDPOINT, new Blob([payload], { type: 'text/plain;charset=UTF-8' })); } catch (e) {}
    }
    if (!sent) {
      try {
        fetch(ENDPOINT, { method: 'POST', body: payload, headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, keepalive: true, credentials: 'omit', __wc: 1 }).catch(function () {});
      } catch (e) {}
    }
    if (queue.length) timer = setTimeout(flush, 500);
  }

  // ---------- halaman & sesi ----------
  var curPath = '';
  function pathOf() { return win.location.pathname || '/'; }
  function pageview() {
    var p = pathOf();
    if (p === curPath) return;
    var prev = curPath;
    curPath = p;
    enqueue({ t: 'pv', p: p, u: win.location.href.slice(0, 300), r: prev ? win.location.origin + prev : (doc.referrer || '').slice(0, 300), ns: !prev && newSession ? 1 : 0 });
    pageApi = {};
    if (!prev) detectNavigationStatus();
  }

  var origPush = history.pushState, origReplace = history.replaceState;
  history.pushState = function () { var r = origPush.apply(this, arguments); setTimeout(pageview, 0); return r; };
  history.replaceState = function () { var r = origReplace.apply(this, arguments); setTimeout(pageview, 0); return r; };
  win.addEventListener('popstate', function () { setTimeout(pageview, 0); });

  // Detak jantung untuk "pengunjung aktif" (hanya saat tab terlihat)
  setInterval(function () { if (!doc.hidden) enqueue({ t: 'hb', p: pathOf() }); }, 30000);

  // ---------- error ----------
  var errCount = 0, recent = {};
  function report(kind, msg, extra) {
    if (NO_ERRORS || optedOut) return;
    if (errCount >= 20) return;
    var key = kind + '|' + String(msg).slice(0, 120) + '|' + ((extra && extra.ru) || '');
    var now = Date.now();
    if (recent[key] && now - recent[key] < 10000) return;
    recent[key] = now;
    errCount++;
    var ev = { t: 'err', k: kind, m: String(msg).slice(0, 500), u: win.location.href.slice(0, 300) };
    if (extra) for (var k in extra) if (extra[k] != null) ev[k] = extra[k];
    enqueue(ev, true);
  }

  if (!NO_ERRORS) {
    win.addEventListener('error', function (e) {
      var t = e.target;
      if (t && t !== win && (t.src || t.href)) {
        // kegagalan memuat sumber daya (img/script/link)
        var url = t.src || t.href;
        report('resource_error', 'Gagal memuat ' + (t.tagName || '').toLowerCase() + ': ' + url, { ru: String(url).slice(0, 300) });
        return;
      }
      report('js_error', e.message || 'Script error', { s: e.error && e.error.stack ? String(e.error.stack).slice(0, 2000) : (e.filename ? 'at ' + e.filename + ':' + e.lineno + ':' + e.colno : '') });
    }, true);
    win.addEventListener('unhandledrejection', function (e) {
      var r = e.reason;
      report('js_error', 'Unhandled rejection: ' + (r && r.message ? r.message : String(r)), { s: r && r.stack ? String(r.stack).slice(0, 2000) : '' });
    });
  }

  // ---------- fetch / XHR ----------
  var pageApi = {};
  function apiKey(method, url) {
    try { var u = new URL(url, win.location.href); return String(method || 'GET').toUpperCase() + ' ' + u.pathname.replace(/\/(\d{5,}|[0-9a-f]{8}-[0-9a-f-]{27,})(?=\/|$)/gi, '/:id'); } catch (e) { return null; }
  }
  function isApiUrl(url) { return /\/(api|graphql|v\d+)\b/i.test(String(url).split('?')[0]); }
  function isSelf(url) { return String(url).indexOf(ENDPOINT) === 0; }
  function trackRequest(method, url, status, ms, failed) {
    if (isSelf(url)) return;
    var k = apiKey(method, url);
    if (k && (isApiUrl(url) || /\.json(\?|$)/.test(url))) {
      var a = pageApi[k] || (pageApi[k] = { k: k, n: 0, ms: 0, f: 0 });
      a.n++; a.ms += Math.round(ms); if (failed || status >= 400) a.f++;
    }
    if (NO_ERRORS) return;
    var api = isApiUrl(url);
    var extra = { ru: String(url).slice(0, 300), md: String(method || 'GET').toUpperCase(), st: status || 0, d: Math.round(ms) };
    var human = extra.md + ' ' + String(url).split('?')[0] + ' → ' + (status || 'gagal');
    if (failed) report(api ? 'api_failure' : 'network_failure', human, extra);
    else if (status >= 500) report(api ? 'api_failure' : 'http_500', human, extra);
    else if (status === 404) report(api ? 'api_failure' : 'http_404', human, extra);
    else if (status >= 400) report(api ? 'api_failure' : 'http_4xx', human, extra);
  }

  if (win.fetch) {
    var origFetch = win.fetch;
    win.fetch = function (input, init) {
      if (init && init.__wc) return origFetch.apply(this, arguments);
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      var method = (init && init.method) || (input && input.method) || 'GET';
      var t0 = performance.now();
      return origFetch.apply(this, arguments).then(function (res) {
        try { trackRequest(method, new URL(url, win.location.href).href, res.status, performance.now() - t0, false); } catch (e) {}
        return res;
      }, function (err) {
        var aborted = err && err.name === 'AbortError';
        if (!aborted) { try { trackRequest(method, new URL(url, win.location.href).href, 0, performance.now() - t0, true); } catch (e) {} }
        throw err;
      });
    };
  }
  if (win.XMLHttpRequest) {
    var xo = XMLHttpRequest.prototype.open, xs = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (m, u) { this.__wc = { m: m, u: u }; return xo.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function () {
      var x = this, t0 = performance.now();
      if (x.__wc) {
        x.addEventListener('loadend', function () {
          try {
            var url = new URL(x.__wc.u, win.location.href).href;
            if (x.status === 0 && x.__wcAborted) return;
            trackRequest(x.__wc.m, url, x.status, performance.now() - t0, x.status === 0);
          } catch (e) {}
        });
        x.addEventListener('abort', function () { x.__wcAborted = true; });
      }
      return xs.apply(this, arguments);
    };
  }

  // Status HTTP halaman itu sendiri (404/5xx) lewat Navigation Timing Level 2
  function detectNavigationStatus() {
    try {
      var nav = performance.getEntriesByType('navigation')[0];
      var st = nav && nav.responseStatus;
      if (st >= 400) {
        var kind = st === 404 ? 'http_404' : st >= 500 ? 'http_500' : 'http_4xx';
        report(kind, 'Halaman ' + win.location.pathname + ' → HTTP ' + st, { st: st, ru: win.location.href.slice(0, 300), md: 'GET', r: (doc.referrer || '').slice(0, 300) });
      }
    } catch (e) {}
  }

  // ---------- performa (Core Web Vitals) ----------
  var perf = { lcp: null, fcp: null, cls: 0, inp: null, ttfb: null, load: null };
  var perfSent = false;
  if (!NO_PERF && win.PerformanceObserver) {
    function observe(type, cb, opts) {
      try {
        var po = new PerformanceObserver(function (l) { cb(l.getEntries()); });
        po.observe(Object.assign({ type: type, buffered: true }, opts || {}));
      } catch (e) {}
    }
    observe('largest-contentful-paint', function (es) { var e = es[es.length - 1]; if (e) perf.lcp = Math.round(e.startTime); });
    observe('paint', function (es) { es.forEach(function (e) { if (e.name === 'first-contentful-paint') perf.fcp = Math.round(e.startTime); }); });
    var sessVal = 0, sessEntries = [], maxVal = 0;
    observe('layout-shift', function (es) {
      es.forEach(function (e) {
        if (e.hadRecentInput) return;
        var first = sessEntries[0], last = sessEntries[sessEntries.length - 1];
        if (sessEntries.length && e.startTime - last.startTime < 1000 && e.startTime - first.startTime < 5000) { sessVal += e.value; sessEntries.push(e); }
        else { sessVal = e.value; sessEntries = [e]; }
        if (sessVal > maxVal) maxVal = sessVal;
        perf.cls = Math.round(maxVal * 1000) / 1000;
      });
    });
    // INP (perkiraan): interaksi terlama
    observe('event', function (es) {
      es.forEach(function (e) { if (e.interactionId && (perf.inp == null || e.duration > perf.inp)) perf.inp = Math.round(e.duration); });
    }, { durationThreshold: 40 });
  }
  function readNav() {
    try {
      var nav = performance.getEntriesByType('navigation')[0];
      if (nav) {
        perf.ttfb = Math.round(nav.responseStart);
        if (nav.loadEventEnd > 0) perf.load = Math.round(nav.loadEventEnd);
      }
    } catch (e) {}
  }
  function sendPerf() {
    if (perfSent || NO_PERF || optedOut) return;
    readNav();
    var has = perf.lcp != null || perf.fcp != null || perf.ttfb != null || perf.load != null;
    var apis = [];
    for (var k in pageApi) apis.push(pageApi[k]);
    if (!has && !apis.length) return;
    perfSent = true;
    var ev = { t: 'perf', p: curPath || pathOf(), apis: apis.slice(0, 20) };
    ['lcp', 'fcp', 'ttfb', 'load', 'inp'].forEach(function (k) { if (perf[k] != null) ev[k] = perf[k]; });
    if (has) ev.cls = perf.cls;
    queue.push(ev);
  }

  doc.addEventListener('visibilitychange', function () { if (doc.visibilityState === 'hidden') { sendPerf(); flush(true); } });
  win.addEventListener('pagehide', function () { sendPerf(); flush(true); });

  // ---------- API publik ----------
  win.WebControl = {
    version: VERSION,
    optOut: function () { optedOut = true; try { ls && ls.setItem('__wc_optout', '1'); } catch (e) {} queue = []; },
    optIn: function () { optedOut = false; try { ls && ls.removeItem('__wc_optout'); } catch (e) {} },
    // Laporkan error secara manual: WebControl.captureError(err, { context: 'checkout' })
    captureError: function (err, ctx) {
      var msg = err && err.message ? err.message : String(err);
      report('js_error', (ctx && ctx.context ? '[' + ctx.context + '] ' : '') + msg, { s: err && err.stack ? String(err.stack).slice(0, 2000) : '' });
    },
    flush: function () { flush(true); }
  };

  if (doc.readyState === 'complete') pageview();
  else { pageview(); win.addEventListener('load', function () { setTimeout(readNav, 0); }); }
  log('aktif untuk', SITE, '→', ENDPOINT);
})(window, document);
