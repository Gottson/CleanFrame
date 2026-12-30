/* Public Tizen application APIs. No Mac server, network address or credentials. */
(function () {
  'use strict';
  var IDS = {
    youtube: '9Ur5IzDKqV.TizenYouTube',
    tv4play: 'cczN3dzcl6.TV4',
    svtplay: '5exPmCT0nz.svtplay',
    spotify: '3201606009684',
    viaplay: 'niYSnzL6h1.Viaplay',
    primevideo: '3201910019365'
  };
  var STREAMING = ['111299001912', 'rJeHak5zRg.Spotify', '11111300404', 'org.tizen.primevideo',
    'org.tizen.netflix-app', '3201907018807', 'MCmYXNxgcu.DisneyPlus', '3201901017640',
    'com.samsung.tv.aria-video', '3201807016597', 'IkWsFHtOY9.Stremio',
    'org.tizen.apple.apple-music', '5b8c3eb16b.BeamCTVDev', 'cj37Ni3qXM.HBONow',
    '3202301029760', '3201512006963', 'PvWgqxV3Xa.YouTubeTV', 'Jz7aUrV2Q4.Twitch',
    'ckfgqqzvt0.dplus', '3KA0pm7a7V.TubiTV'];
  var CONSUMER_SYSTEM = ['org.tizen.browser', 'com.microsoft.copilot'];
  var EXTRA_BRANDS = {
    '111299001912': 'youtube',
    'rJeHak5zRg.Spotify': 'spotify',
    '11111300404': 'viaplay',
    'org.tizen.primevideo': 'primevideo',
    'org.tizen.netflix-app': 'netflix',
    '3201907018807': 'netflix',
    'MCmYXNxgcu.DisneyPlus': 'disneyplus',
    '3201901017640': 'disneyplus',
    'com.samsung.tv.aria-video': 'appletv',
    '3201807016597': 'appletv',
    'IkWsFHtOY9.Stremio': 'stremio',
    'org.tizen.apple.apple-music': 'applemusic',
    '5b8c3eb16b.BeamCTVDev': 'hbomax',
    'cj37Ni3qXM.HBONow': 'hbomax',
    '3202301029760': 'hbomax',
    '3KA0pm7a7V.TubiTV': 'tubi'
  };
  function brandByName(name) {
    var n = String(name || '').toLowerCase();
    if (/^svt\s*play\b/.test(n)) return 'svtplay';
    if (/^tv4(\s*play)?\b/.test(n)) return 'tv4play';
    if (/^viaplay\b/.test(n)) return 'viaplay';
    if (/^spotify\b/.test(n)) return 'spotify';
    if (/^prime\s*video\b/.test(n)) return 'primevideo';
    if (/^youtube$/.test(n)) return 'youtube';
    if (/^netflix\b/.test(n)) return 'netflix';
    if (/^disney\+/.test(n)) return 'disneyplus';
    if (/^apple\s*tv/.test(n)) return 'appletv';
    if (/^(hbo\s*)?max$/.test(n)) return 'hbomax';
    return '';
  }
  var INTERNAL = ['adplatform.ADPlayer', 'WykOS4t4F0.cmsWebApp', '25emanual3.emanual',
    'd0m1lV1nt2.emanual', '2022ePop01.SmartTV',
    'ZODRT12q2l.WebAccountExtension', 'ByJlgt0XeD.CastSettingsApp', 'tv6pbVMQFF.PrivacyChoices'];
  var SELF = 'nClrkHome1.FrameHome';
  function api() { return window.tizen && window.tizen.application; }
  function selfId() {
    try { return api().getCurrentApplication().appInfo.id || SELF; }
    catch (err) { return SELF; }
  }
  function unavailable(done) {
    done({ message: 'Öppna CleanFrame på TV:n för att använda denna kontroll.', detail: 'Förhandsvisningen i webbläsaren kan inte styra TV:n.' });
  }
  function failure(err) {
    return { message: 'TV:n kunde inte öppna den här vyn.', detail: err && (err.message || err.name) || 'Försök igen, eller tryck på Home-knappen för att återvända.' };
  }
  function bounded(done, timeout) {
    var finished = false, timer = setTimeout(function () { finish({ message: 'TV:n svarade inte. Försök igen.' }); }, timeout || 8000);
    function finish(err, value) { if (finished) return; finished = true; clearTimeout(timer); done(err, value); }
    return finish;
  }
  var sourceCancel = null;
  function cancelSource() { if (sourceCancel) sourceCancel(); }
  function sources(done) {
    var sys = window.tizen && window.tizen.systeminfo, tvw = window.tizen && window.tizen.tvwindow;
    if (!sys || typeof sys.getPropertyValue !== 'function' || !tvw || typeof tvw.setSource !== 'function') { unavailable(done); return; }
    var finish = bounded(done);
    try {
      sys.getPropertyValue('VIDEOSOURCE', function (video) {
        var list = [], byPort = {}, active = null;
        try { if (typeof tvw.getSource === 'function') active = tvw.getSource(); } catch (err) { /* Status may be unavailable while discovery still works. */ }
        function record(src, connected) {
          if (!src || src.type !== 'HDMI' || typeof src.number !== 'number' || !isFinite(src.number) || src.number < 0 || Math.floor(src.number) !== src.number) return;
          var key = String(src.number), item = byPort[key];
          if (!item) {
            item = { number: src.number, name: 'HDMI ' + src.number, connected: false, active: !!(active && active.type === 'HDMI' && active.number === src.number), source: src };
            byPort[key] = item; list.push(item);
          }
          if (connected) { item.connected = true; item.source = src; }
        }
        if (video && Array.isArray(video.disconnected)) video.disconnected.forEach(function (src) { record(src, false); });
        if (video && Array.isArray(video.connected)) video.connected.forEach(function (src) { record(src, true); });
        list.sort(function (a, b) { return a.number - b.number; });
        finish(null, list);
      }, function (err) { finish(failure(err)); });
    } catch (err) { finish(failure(err)); }
  }
  function setSource(port, done) {
    cancelSource();
    var tvw = window.tizen && window.tizen.tvwindow, app = api(), finished = false;
    if (typeof port !== 'number' || !isFinite(port) || port < 0 || Math.floor(port) !== port) { done({ message: 'Denna HDMI-källa är inte tillgänglig.' }); return; }
    if (!tvw || typeof tvw.setSource !== 'function' || !app || typeof app.launch !== 'function') { unavailable(done); return; }
    var timer = setTimeout(function () { finish({ message: 'TV:n svarade inte. Försök igen.' }); }, 8000);
    function finish(err, value) {
      if (finished) return;
      finished = true; clearTimeout(timer);
      if (sourceCancel === cancel) sourceCancel = null;
      done(err, value);
    }
    function cancel() { finish({ message: 'Källbytet avbröts.', cancelled: true }); }
    sourceCancel = cancel;
    sources(function (err, list) {
      if (finished) return;
      if (err) { finish(err); return; }
      var input = null;
      list.some(function (item) { if (item.number === port) { input = item; return true; } return false; });
      if (!input) { finish({ message: 'Denna HDMI-källa är inte längre tillgänglig.' }); return; }
      try {
        tvw.setSource(input.source, function (selected) {
          if (finished) return;
          if (selected && (selected.type !== 'HDMI' || selected.number !== port)) { finish({ message: 'TV:n valde en annan källa. Försök igen.' }); return; }
          try {
            app.launch('org.tizen.tv-viewer', function () { finish(null, input); }, function () {
              finish({ message: 'Källan valdes, men TV-visaren kunde inte öppnas.', detail: 'Använd fjärrkontrollens Source-knapp för att visa källan.' });
            });
          } catch (error) { finish({ message: 'Källan valdes, men TV-visaren kunde inte öppnas.' }); }
        }, function (error) { if (!finished) finish(failure(error)); });
      } catch (error) { finish(failure(error)); }
    });
  }
  function launchApp(id, done) {
    if (!api()) { unavailable(done); return; }
    var finish = bounded(done);
    try { api().launch(id, function () { finish(null); }, function (err) { finish(failure(err)); }); }
    catch (err) { finish(failure(err)); }
  }
  function launch(brand, done) {
    if (!IDS[brand]) { done({message: 'Denna app saknar startmål.'}); return; }
    launchApp(IDS[brand], done);
  }
  function art(done) {
    if (!api()) { unavailable(done); return; }
    var finish = bounded(done);
    try {
      var data = [new tizen.ApplicationControlData('mode', ['fullscreen']), new tizen.ApplicationControlData('requester', ['mobile'])];
      var control = new tizen.ApplicationControl('http://tizen.org/appcontrol/operation/default', null, null, null, data);
      api().launchAppControl(control, 'org.tizen.art-app', function () { finish(null); }, function (err) { finish(failure(err)); });
    } catch (err) { finish(failure(err)); }
  }
  function home(done) { launchApp('com.samsung.tv.csfs', done); }
  /* A 2020 Frame on Tizen 5.5 starts com.samsung.tv.coba.setting without showing it;
     org.tizen.menu opened its visible TV settings. Unknown versions keep the original target. */
  function platformMajor() {
    try { return parseInt(window.tizen.systeminfo.getCapability('http://tizen.org/feature/platform.version'), 10) || 0; }
    catch (err) { return 0; }
  }
  function settingsTarget() {
    var major = platformMajor();
    return major > 0 && major < 6 ? 'org.tizen.menu' : 'com.samsung.tv.coba.setting';
  }
  function settings(done) { launchApp(settingsTarget(), done); }
  function apps(done) {
    if (!api()) { unavailable(done); return; }
    // Large installed catalogues can take longer than a launch response.
    var finish = bounded(done, 20000);
    try {
      api().getAppsInfo(function (list) {
        var known = {}, seen = {}, result = [], self = selfId();
        Object.keys(IDS).forEach(function (brand) { known[IDS[brand]] = brand; });
        list.forEach(function (a) {
          var primary = !!known[a.id], stream = STREAMING.indexOf(a.id) >= 0;
          var consumer = /^[A-Za-z0-9]{10}\.[A-Za-z0-9_-]+$/.test(a.id) || CONSUMER_SYSTEM.indexOf(a.id) >= 0;
          if (a.id === self || INTERNAL.indexOf(a.id) >= 0 || seen[a.id] || !a.name || (!primary && !stream && (!a.show || !consumer))) return;
          if (!primary && /(?:service|worker|preview|promotion|plugin|launcher|test|sdk|^ep[ -]|factory|daemon)/i.test(a.name + ' ' + a.id)) return;
          if (/-dummy$/.test(a.id) || a.id === 'com.samsung.tv.cobalt-yt') return;
          seen[a.id] = true;
          result.push({ appId: a.id, name: a.name, brand: known[a.id] || EXTRA_BRANDS[a.id] || brandByName(a.name), icon: a.iconPath || '', rank: primary ? Object.keys(IDS).indexOf(known[a.id]) : (stream ? 20 : 30) });
        });
        result.sort(function (a, b) { return a.rank - b.rank || a.name.toLowerCase().localeCompare(b.name.toLowerCase()); });
        finish(null, result);
      }, function (err) { finish(failure(err)); });
    } catch (err) { finish(failure(err)); }
  }
  window.FrameDevice = { primaryIds: IDS, launch: launch, launchApp: launchApp, art: art, home: home, settings: settings, apps: apps, sources: sources, setSource: setSource, cancelSource: cancelSource };
}());
