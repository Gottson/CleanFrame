// Enhetstester för app/ha-pulse.js med syntetisk XMLHttpRequest och klocka. Ingen nätverkstrafik.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

const source = readFileSync(new URL('../app/ha-pulse.js', import.meta.url), 'utf8');

function harness({ hostname = '', config = null, startTime = Date.parse('2026-12-29T22:25:00+01:00') } = {}) {
  let now = startTime;
  let nextTimer = 0;
  const timers = new Map();
  const requests = [];

  class FakeXHR {
    constructor() {
      this.readyState = 0;
      this.status = 0;
      this.responseText = '';
      this.headers = {};
      this.timeout = 0;
      this.url = '';
      this.method = '';
      this.onreadystatechange = null;
      this.ontimeout = null;
      this.onerror = null;
    }
    open(method, url) {
      this.method = method;
      this.url = url;
    }
    setRequestHeader(k, v) {
      this.headers[k] = v;
    }
    send() {
      requests.push(this);
    }
    succeed(body, status = 200) {
      this.readyState = 4;
      this.status = status;
      this.responseText = typeof body === 'string' ? body : JSON.stringify(body);
      if (this.onreadystatechange) this.onreadystatechange();
    }
    failNetworkAndTimeout() {
      // Verkliga webbläsare/Tizen skjuter ofta både readyState=4 (status 0) OCH onerror/ontimeout.
      this.readyState = 4;
      this.status = 0;
      if (this.onreadystatechange) this.onreadystatechange();
      if (this.onerror) this.onerror();
      if (this.ontimeout) this.ontimeout();
    }
  }

  class FakeDate extends Date {
    constructor(...args) {
      super(...(args.length ? args : [now]));
    }
    static now() {
      return now;
    }
  }

  const window = {
    location: { hostname },
    CleanFrameHAConfig: config
  };

  vm.runInNewContext(source, {
    window,
    Date: FakeDate,
    XMLHttpRequest: FakeXHR,
    setTimeout: (cb, delay) => {
      const id = ++nextTimer;
      timers.set(id, { cb, at: now + delay });
      return id;
    },
    clearTimeout: id => timers.delete(id)
  });

  function advance(ms) {
    now += ms;
    const due = [...timers.entries()].filter(([, t]) => t.at <= now);
    for (const [id, t] of due) {
      if (!timers.has(id)) continue;
      timers.delete(id);
      t.cb();
    }
  }

  return { pulse: window.CleanFramePulse, requests, timers, advance, getNow: () => now };
}

test('dubbla XHR-callbacks (status 0 + onerror + ontimeout) skapar aldrig flera timers', () => {
  const h = harness({
    config: {
      jsonUrl: 'http://homeassistant.local/api/hus-puls.json',
      intervalMs: 30000
    }
  });
  h.pulse.start(() => {});
  assert.equal(h.requests.length, 1);

  h.requests[0].failNetworkAndTimeout();
  assert.equal(h.timers.size, 1, 'Exakt en timer ska vara schemalagd efter misslyckad poll');

  h.advance(30000);
  assert.equal(h.requests.length, 2, 'Ingen exponentiell förgrening av timers');
});

test('jsonUrl gör ett enda token-fritt GET-anrop med cache-busting och utan Authorization-header', () => {
  const h = harness({
    config: {
      jsonUrl: 'http://homeassistant.local/api/hus-puls.json',
      intervalMs: 60000
    }
  });
  const updates = [];
  h.pulse.start(data => updates.push(data));
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].url, 'http://homeassistant.local/api/hus-puls.json?_=' + h.getNow());
  assert.equal(h.requests[0].headers.Authorization, undefined);

  h.requests[0].succeed({
    updated: '2026-12-29T22:24:50+01:00',
    temp: -2.34,
    weather: 'partlycloudy',
    price: 0.876,
    priceLevel: 'billigt',
    soc: 74.6,
    batteryW: -1800,
    solarW: 45
  });
  assert.equal(updates.length, 1);
  assert.deepEqual({ ...updates[0] }, {
    temp: '-2,3°',
    weather: 'partly',
    price: '0,88 kr',
    priceLevel: 'billigt',
    solarW: 45
  });
});

test('cache-busting använder & när jsonUrl redan har query-parametrar', () => {
  const h = harness({
    config: { jsonUrl: 'http://homeassistant.local/api/hus-puls.json?v=1' }
  });
  h.pulse.start(() => {});
  assert.equal(h.requests[0].url, 'http://homeassistant.local/api/hus-puls.json?v=1&_=' + h.getNow());
});

test('inaktuell updated (> 15 min) avvisas och rensar tidigare visad Huspuls', () => {
  const h = harness({
    config: {
      jsonUrl: 'http://homeassistant.local/api/hus-puls.json',
      intervalMs: 60000
    }
  });
  const updates = [];
  h.pulse.start(data => updates.push(data));
  // Färsk data accepteras.
  h.requests[0].succeed({
    updated: '2026-12-29T22:24:00+01:00',
    temp: 6.4
  });
  assert.equal(updates.length, 1);
  assert.equal(h.pulse.get().temp, '6,4°');

  // Nästa poll returnerar en 20 min gammal tidsstämpel -> rensa pillret!
  h.advance(60000);
  h.requests[1].succeed({
    updated: '2026-12-29T22:05:00+01:00',
    temp: 6.4
  });
  assert.equal(updates.length, 2);
  assert.equal(updates[1], null);
  assert.equal(h.pulse.get(), null);
});

test('get() och resume() visar aldrig gammal data efter lång paus i annan TV-app', () => {
  const h = harness({
    config: {
      jsonUrl: 'http://homeassistant.local/api/hus-puls.json',
      intervalMs: 60000,
      maxAgeMs: 120000
    }
  });
  h.pulse.start(() => {});
  h.requests[0].succeed({ updated: '2026-12-29T22:25:00+01:00', temp: 6.4, price: 1.5 });
  assert.equal(h.pulse.get().temp, '6,4°');

  // Pausa (t.ex. användaren tittar på YouTube i 30 minuter).
  h.pulse.pause();
  h.advance(30 * 60 * 1000);

  // Redan innan ny poll svarat ska get() returnera null och resume() rensa gammal data.
  assert.equal(h.pulse.get(), null);
  h.pulse.resume();
  assert.equal(h.pulse.get(), null);
  assert.equal(h.requests.length, 2);
});

test('tillfälligt nätverksfel behåller färsk data men rensar den när den blir äldre än maxAgeMs', () => {
  const h = harness({
    config: {
      jsonUrl: 'http://homeassistant.local/api/hus-puls.json',
      intervalMs: 60000,
      maxAgeMs: 120000
    }
  });
  const updates = [];
  h.pulse.start(data => updates.push(data));
  h.requests[0].succeed({ updated: '2026-12-29T22:25:00+01:00', temp: 6.4 });
  assert.equal(updates.length, 1);

  // Fel efter 1 min (fortfarande färskt inom 2 min) -> behåll pillret.
  h.advance(60000);
  h.requests[1].failNetworkAndTimeout();
  assert.equal(updates.length, 1);
  assert.equal(h.pulse.get().temp, '6,4°');

  // Fel igen efter 3 min (> 2 min) -> rensa pillret.
  h.advance(60000);
  h.requests[2].failNetworkAndTimeout();
  assert.equal(updates.length, 1); // exakt 120000ms är ej > 120000ms
  h.advance(60000);
  h.requests[3].failNetworkAndTimeout();
  assert.equal(updates.length, 2);
  assert.equal(updates[1], null);
  assert.equal(h.pulse.get(), null);
});

test('start(..., false) pollar inte, pause() kastar sena svar och dubbel resume() överlappar inte', () => {
  const h = harness({ hostname: '127.0.0.1' });
  const updates = [];
  h.pulse.start(data => updates.push(data), false);
  assert.equal(h.requests.length, 0);
  assert.equal(h.timers.size, 0);

  // Resume startar exakt en poll; ytterligare resume när den redan är aktiv ignoreras.
  h.pulse.resume();
  h.pulse.resume();
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].url, 'ha-pulse.json?_=' + h.getNow());

  // Pausa medan XHR är pågående → sent svar ignoreras och ingen timer schemaläggs.
  h.pulse.pause();
  h.requests[0].succeed({ temp: 5.0 });
  assert.equal(updates.length, 0);
  assert.equal(h.timers.size, 0);
  assert.equal(h.pulse.get(), null);

  // Återuppta igen → fungerar rent.
  h.pulse.resume();
  assert.equal(h.requests.length, 2);
  h.requests[1].succeed({ temp: 6.2, weather: 'rainy' });
  assert.equal(updates.length, 1);
  assert.equal(updates[0].temp, '6,2°');
  assert.equal(updates[0].weather, 'rain');
  assert.equal(h.timers.size, 1);
});

test('normaliserar valfria events med max 2 poster, tillåtna ikoner och längdgräns', () => {
  const h = harness({
    config: { jsonUrl: 'http://homeassistant.local/api/hus-puls.json' }
  });
  const updates = [];
  h.pulse.start(data => updates.push(data));
  h.requests[0].succeed({
    updated: '2026-12-29T22:25:00+01:00',
    temp: 6.4,
    events: [
      { icon: 'car', text: '  Bilen laddar 78%  ', tone: 'ok' },
      { icon: 'okand_ikon', text: 'En jättelång text som passerar gränsen på trettiotvå tecken', tone: 'warn' },
      { icon: 'door', text: 'Tredje ska klippas bort', tone: 'info' }
    ]
  });
  assert.equal(updates.length, 1);
  assert.equal(updates[0].events.length, 2);
  assert.deepEqual({ ...updates[0].events[0] }, { icon: 'car', text: 'Bilen laddar 78%', tone: 'ok' });
  assert.equal(updates[0].events[1].icon, 'bell');
  assert.equal(updates[0].events[1].tone, 'warn');
  assert.equal(updates[0].events[1].text.length, 32);
  assert.ok(updates[0].events[1].text.endsWith('…'));
});

test('respekterar minsta pollintervall på 15 sekunder', () => {
  const h = harness({
    config: { jsonUrl: 'http://homeassistant.local/api/hus-puls.json', intervalMs: 1000 }
  });
  h.pulse.start(() => {});
  h.requests[0].succeed({ temp: 5.0 });
  h.advance(14999);
  assert.equal(h.requests.length, 1);
  h.advance(1);
  assert.equal(h.requests.length, 2);
});
