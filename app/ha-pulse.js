/* Read-only Home Assistant huspuls för CleanFrame (ES5, ingen skrivning). */
(function () {
  'use strict';

  var DEFAULT_MAX_AGE_MS = 15 * 60 * 1000;
  var state = { data: null, fetchedAt: 0, timer: 0, listener: null, running: false, paused: false, seq: 0 };

  function maxAgeMs(cfg) {
    var v = cfg && cfg.maxAgeMs;
    return (typeof v === 'number' && v >= 60000) ? v : DEFAULT_MAX_AGE_MS;
  }

  function withCacheBust(url) {
    return url + (url.indexOf('?') >= 0 ? '&' : '?') + '_=' + Date.now();
  }

  function isStaleTimestamp(updated, limitMs) {
    var ts;
    if (typeof updated !== 'string' || !updated) return false;
    ts = Date.parse(updated);
    if (isNaN(ts)) return false;
    return (Date.now() - ts) > limitMs;
  }

  function isExpired() {
    if (!state.data || !state.fetchedAt) return true;
    return (Date.now() - state.fetchedAt) > maxAgeMs(window.CleanFrameHAConfig);
  }

  function fmtNum(val, decimals) {
    var n = parseFloat(val);
    if (isNaN(n)) return '';
    return n.toFixed(decimals).replace('.', ',');
  }

  function weatherKind(raw) {
    var w = String(raw || '').toLowerCase();
    if (w === 'sunny' || w === 'clear-night') return 'sun';
    if (w.indexOf('rain') >= 0 || w.indexOf('pouring') >= 0 || w.indexOf('lightning') >= 0) return 'rain';
    if (w.indexOf('snow') >= 0 || w.indexOf('hail') >= 0) return 'snow';
    if (w.indexOf('partly') >= 0) return 'partly';
    return 'cloud';
  }

  var EVENT_ICONS = {
    car: true, bolt: true, sun: true, warn: true, door: true,
    lock: true, bell: true, home: true, check: true, thermometer: true
  };
  var EVENT_TONES = { info: true, ok: true, warn: true };

  function normalizeEvents(list) {
    var out = [], i, item, text, icon, tone;
    if (!Array.isArray(list)) return out;
    for (i = 0; i < list.length && out.length < 2; i++) {
      item = list[i];
      if (!item || typeof item !== 'object') continue;
      text = String(item.text || '').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      if (text.length > 32) text = text.slice(0, 31) + '…';
      icon = String(item.icon || '').toLowerCase();
      tone = String(item.tone || '').toLowerCase();
      out.push({
        icon: EVENT_ICONS[icon] ? icon : 'bell',
        text: text,
        tone: EVENT_TONES[tone] ? tone : 'info'
      });
    }
    return out;
  }

  function normalize(raw, limitMs) {
    if (!raw || typeof raw !== 'object') return null;
    if (isStaleTimestamp(raw.updated, limitMs || DEFAULT_MAX_AGE_MS)) return null;
    var out = {};
    if (raw.temp !== undefined && raw.temp !== null && !isNaN(parseFloat(raw.temp))) {
      out.temp = fmtNum(raw.temp, 1) + '°';
    }
    if (raw.weather) out.weather = weatherKind(raw.weather);
    if (raw.price !== undefined && raw.price !== null && !isNaN(parseFloat(raw.price))) {
      out.price = fmtNum(raw.price, 2) + ' kr';
    }
    if (raw.priceLevel) out.priceLevel = String(raw.priceLevel);
    if (raw.solarW !== undefined && raw.solarW !== null && !isNaN(parseFloat(raw.solarW))) {
      out.solarW = Math.round(parseFloat(raw.solarW));
    }
    var events = normalizeEvents(raw.events);
    if (events.length) out.events = events;
    return (out.temp || out.price || out.solarW >= 200 || events.length) ? out : null;
  }

  function fetchJSON(url, done) {
    var xhr, settled = false;
    function finish(val) {
      if (settled) return;
      settled = true;
      if (xhr) {
        xhr.onreadystatechange = null;
        xhr.ontimeout = null;
        xhr.onerror = null;
      }
      done(val);
    }
    try { xhr = new XMLHttpRequest(); } catch (e) { finish(null); return; }
    try {
      xhr.open('GET', url, true);
      xhr.timeout = 5000;
    } catch (e) { finish(null); return; }
    xhr.onreadystatechange = function () {
      if (xhr.readyState !== 4) return;
      if (xhr.status >= 200 && xhr.status < 300) {
        try { finish(JSON.parse(xhr.responseText)); } catch (e) { finish(null); }
      } else {
        finish(null);
      }
    };
    xhr.ontimeout = function () { finish(null); };
    xhr.onerror = function () { finish(null); };
    try { xhr.send(); } catch (e) { finish(null); }
  }

  function isLocalPreview() {
    var host = window.location && window.location.hostname;
    return host === '127.0.0.1' || host === 'localhost';
  }

  function schedule() {
    clearTimeout(state.timer);
    state.timer = 0;
    if (!state.running || state.paused) return;
    var interval = (window.CleanFrameHAConfig && window.CleanFrameHAConfig.intervalMs) || 60000;
    state.timer = setTimeout(pollOnce, Math.max(15000, interval));
  }

  function pollOnce() {
    if (!state.running || state.paused) return;
    clearTimeout(state.timer);
    state.timer = 0;
    var seq = ++state.seq;
    var cfg = window.CleanFrameHAConfig;
    var limitMs = maxAgeMs(cfg);
    function finish(data, stale) {
      if (seq !== state.seq || !state.running || state.paused) return;
      if (data) {
        state.data = data;
        state.fetchedAt = Date.now();
        if (state.listener) state.listener(data);
      } else if (state.data && (stale || (Date.now() - state.fetchedAt) > limitMs)) {
        state.data = null;
        state.fetchedAt = 0;
        if (state.listener) state.listener(null);
      }
      schedule();
    }
    function handleJson(res) {
      var stale = !!(res && typeof res === 'object' && isStaleTimestamp(res.updated, limitMs));
      finish(stale ? null : normalize(res, limitMs), stale);
    }
    if (isLocalPreview()) {
      fetchJSON(withCacheBust('ha-pulse.json'), handleJson);
    } else if (cfg && cfg.jsonUrl) {
      fetchJSON(withCacheBust(cfg.jsonUrl), handleJson);
    }
  }

  function start(onUpdate, autoStart) {
    state.listener = onUpdate || state.listener;
    state.running = true;
    clearTimeout(state.timer);
    state.timer = 0;
    if (autoStart === false) {
      state.paused = true;
      state.seq++;
      return;
    }
    state.paused = false;
    pollOnce();
  }

  function pause() {
    state.paused = true;
    state.seq++;
    clearTimeout(state.timer);
    state.timer = 0;
  }

  function resume() {
    if (!state.running || !state.paused) return;
    state.paused = false;
    if (state.data && isExpired()) {
      state.data = null;
      state.fetchedAt = 0;
    }
    pollOnce();
  }

  function get() {
    return isExpired() ? null : state.data;
  }

  window.CleanFramePulse = { start: start, pause: pause, resume: resume, get: get };
}());
