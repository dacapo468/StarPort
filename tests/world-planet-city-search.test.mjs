import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { PLANET_CITIES, offlineCities } from '../public/world/engine/planet-cities.js';
import { PLANET_ENV_KEY } from '../public/world/engine/planet-environment.js';
import { createPlanetController } from '../public/world/shell/planet-controller.js';
import { mountPlanetSettings } from '../public/world/shell/planet-settings.js';
import { createWorldWeather } from '../src/world-weather.mjs';
import { CITY_ALIASES, exactCityAlias } from '../src/world-city-aliases.mjs';

class Node extends EventTarget {
  dataset = {};
  children = [];
  valueWrites = 0;
  #text = '';
  #value = '';
  attributes = {};

  get value() { return this.#value; }
  set value(value) { this.#value = String(value); this.valueWrites++; }
  get textContent() { return this.#text + this.children.map(child => child.textContent).join(''); }
  set textContent(text) { this.#text = text; this.children = []; }
  set innerHTML(_) { assert.fail('Upstream data must be rendered as text'); }
  replaceChildren(...nodes) {
    this.children = nodes;
    if (nodes[0]?.selected) this.#value = nodes[0].value;
  }
  append(...nodes) { this.children.push(...nodes); }
  setAttribute(name, value) { this.attributes[name] = value; }
  focus() { document.activeElement = this; }
  emit(type, fields = {}) { this.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), fields)); }
}

const i18nFile = readFileSync(new URL('../public/i18n.js', import.meta.url), 'utf8');
const worldHtml = readFileSync(new URL('../public/world/index.html', import.meta.url), 'utf8');
const ny = PLANET_CITIES.find(city => city.en === 'New York');
const nyIndex = String(PLANET_CITIES.indexOf(ny));
const nearby = { ...ny, zh: '', en: '', name: 'Nearby Town' };
const result = { ...nearby, name: '<town>', region: 'New Jersey · United States' };

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const nodes = new Map();
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, new Node());
    return nodes.get(id);
  };
  const window = new Node();
  const data = new Map([['starport-language', 'zh']]);
  const localStorage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
  const sandbox = { localStorage };
  runInNewContext(i18nFile, sandbox);
  const globals = {
    window, localStorage, StarportI18n: sandbox.StarportI18n,
    document: { createElement: () => new Node(), activeElement: null },
    Option: class extends Node {
      constructor(text, value) { super(); this.textContent = text; this.value = value; }
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
  }
  const controller = new AbortController();
  const requests = [];
  const selections = [];
  let request;
  let ui;
  const planet = {
    config: { mode: 'real', location: null },
    environment: { minute: 720, phase: 'day', weather: 'clear', source: 'local' },
    chooseLocation(city) {
      selections.push(city);
      this.config.location = city;
      ui.refresh();
    },
    locate() {},
    cancelSearch() {
      if (request) request.cancelled = true;
      request = null;
    },
    search(query, language) {
      request = { query, language, ...Promise.withResolvers() };
      requests.push(request);
      return request.promise;
    },
  };
  const sourceText = get('source-text');
  sourceText.dataset.planetText = '天气来源：';
  for (const id of ['planet-locate', 'planet-common-hint', 'planet-city-query']) {
    const tag = worldHtml.match(new RegExp('<[^>]+ id="' + id + '"[^>]*>'))[0];
    for (const [, attribute, text] of tag.matchAll(/data-planet-(\w+)="([^"]+)"/g)) {
      get(id).dataset['planet' + attribute[0].toUpperCase() + attribute.slice(1)] = text;
    }
  }
  const root = {
    querySelector: selector => get(selector.slice(1)),
    querySelectorAll(selector) {
      const property = /^\[data-planet-(text|label|placeholder|title)\]$/.exec(selector)?.[1];
      return property ? [...nodes.values()].filter(node => node.dataset['planet' + property[0].toUpperCase() + property.slice(1)]) : [];
    },
  };
  ui = mountPlanetSettings(root, planet, controller.signal);
  ui.setOpen(true);
  t.after(() => controller.abort());
  const input = get('planet-city-query');
  return {
    ui, get, planet, controller, requests, selections, input,
    setLanguage(value) {
      localStorage.setItem('starport-language', value);
      window.emit('storage', { key: 'starport-language' });
    },
    type(value, fields) { input.value = value; input.emit('input', fields); },
    submit() { get('planet-search').emit('submit'); },
    tick(ms = 300) { t.mock.timers.tick(ms); },
    async finish(index, cities) { requests[index].resolve(cities); await Promise.resolve(); },
  };
}

test('reality settings localize status and synchronize named common cities without redundant value writes', t => {
  const { get, planet, ui, setLanguage, selections } = setup(t);
  const common = get('planet-common');
  const location = get('planet-location');
  assert.equal(location.textContent, '未选位置');
  assert.equal(common.children[0].disabled, true);
  assert.equal(common.value, '');
  common.emit('change');
  assert.deepEqual(selections, []);
  common.value = nyIndex;
  common.emit('change');
  assert.deepEqual(selections[0], ny);
  assert.equal(common.value, nyIndex);
  assert.equal(location.textContent, '当前位置：纽约');
  const writes = common.valueWrites;
  ui.refresh();
  ui.setOpen(false);
  ui.setOpen(true);
  assert.equal(common.valueWrites, writes);
  setLanguage('en');
  assert.equal(common.value, nyIndex);
  assert.equal(common.children[Number(nyIndex) + 1].textContent, 'New York');
  assert.equal(location.textContent, 'Current location: New York');

  // Controller refresh after receiving another tab's location.
  planet.config.location = { lat: 40.71, lon: -74.01, name: 'NEW YORK' };
  ui.refresh();
  assert.equal(common.value, nyIndex);
  planet.config.location = { lat: 40.7, lon: -74 };
  ui.refresh();
  assert.equal(common.value, '');
  assert.equal(location.textContent, 'Current location (city-level)');
  setLanguage('zh');
  assert.equal(location.textContent, '当前位置（约城市级）');
  planet.config.location = nearby;
  ui.refresh();
  assert.equal(common.value, '');
  assert.equal(location.textContent, '当前位置：Nearby Town');
  get('planet-clear').emit('click');
  assert.equal(common.value, '');
  assert.equal(location.textContent, '未选位置');
  planet.config.mode = 'manual';
  ui.refresh();
  assert.equal(get('planet-source').hidden, true);
  planet.config.mode = 'real';
  ui.refresh();
  assert.equal(get('planet-source').hidden, false);
});

test('localized reality settings keep the location tooltip, hint, placeholder and attribution in sync', t => {
  const { get, input, setLanguage } = setup(t);
  const locate = get('planet-locate');
  const hint = get('planet-common-hint');
  const source = get('source-text');
  const check = (button, title, hintText, placeholder, label, credit) => {
    assert.deepEqual([locate.textContent, locate.title, hint.textContent, input.placeholder,
      input.attributes['aria-label'], source.textContent], [button, title, hintText, placeholder, label, credit]);
  };
  const checkChinese = () => check('获取当前位置', '仅保留约城市级精度，不记录精确地址', '仅含常用城市，其余请搜索',
    '搜索更多城市（中/英文/拼音）', '搜索城市', '天气来源：');
  checkChinese();
  setLanguage('en');
  check('Use current location', 'Stores city-level location only. Your exact address is never saved.',
    'Popular cities only; search for more.', 'Search more cities', 'Search cities', 'Weather source: ');
  setLanguage('zh');
  checkChinese();
  const attribution = worldHtml.match(/<small id="planet-source"[^>]*>([\s\S]*?)<\/small>/)[1];
  assert.match(attribution, /<span data-planet-text="天气来源：">天气来源：<\/span><a [^>]+>Open-Meteo<\/a>/);
  assert.deepEqual([...attribution.matchAll(/<a [^>]+>([^<]+)<\/a>/g)].map(match => match[1]), ['Open-Meteo', 'CC BY 4.0']);
});

test('named common-city aliases match current and saved coordinates through the inclusive tolerance', t => {
  const { get, planet, ui } = setup(t);
  const select = get('planet-common');
  const taipei = PLANET_CITIES.find(city => city.en === 'Taipei');
  assert.deepEqual([taipei.lat, taipei.lon], [25.1, 121.5]);
  const check = (name, lat, lon, expected) => {
    planet.config.location = { name, lat, lon };
    ui.refresh();
    assert.equal(select.value, expected, name);
    const writes = select.valueWrites;
    ui.refresh();
    assert.equal(select.valueWrites, writes);
  };
  for (const name of ['台北市', '臺北市', ' ＴＡＩＰＥＩ City ']) {
    check(name, 25, 121.6, String(PLANET_CITIES.indexOf(taipei)));
    check(name, 25.25, 121.65, String(PLANET_CITIES.indexOf(taipei)));
    check(name, 25.251, 121.65, '');
  }
  for (const name of ['紐約市', 'New York City']) check(name, ny.lat, ny.lon, nyIndex);
  for (const name of ['Nearby Town', '']) check(name, ny.lat, ny.lon, '');
  assert.equal(offlineCities('táiběi', 'en')[0].name, 'Taipei');
  assert.equal(offlineCities('臺北市', 'zh')[0].name, '台北');
  assert.equal(offlineCities('ＮＥＷ ＹＯＲＫ ＣＩＴＹ', 'zh')[0].name, '纽约');
});

test('real-time suggestions debounce, honor composition, dedupe, and render and select plain-text results', async t => {
  const s = setup(t);
  s.type('n');
  s.tick();
  assert.equal(s.requests.length, 0);
  s.submit();
  assert.equal(s.requests[0].query, 'n');
  s.type('ne');
  s.tick(200);
  s.type('new');
  s.tick(299);
  assert.equal(s.requests.length, 1);
  assert.equal(s.requests[0].cancelled, true);
  s.tick(1);
  assert.equal(s.requests[1].query, 'new');
  s.type('NEW ');
  s.tick();
  assert.equal(s.requests.length, 2);
  await s.finish(1, [result]);
  const results = s.get('planet-city-results');
  assert.equal(results.textContent, '<town> · New Jersey · United States');
  await s.finish(0, [ny]);
  assert.equal(results.textContent, '<town> · New Jersey · United States');
  s.type('new');
  s.tick();
  assert.equal(s.requests.length, 2);
  s.setLanguage('en');
  assert.equal(s.requests[2].query, 'new');
  assert.equal(s.requests[2].language, 'en');
  await s.finish(2, [result]);
  results.children[0].children[0].onclick();
  assert.equal(s.selections.at(-1), result);
  assert.equal(s.input.value, '');
  assert.equal(results.children.length, 0);
  assert.equal(document.activeElement, s.input);

  s.type('sea');
  s.input.emit('compositionstart');
  s.type('bei', { isComposing: true });
  s.submit();
  s.tick();
  assert.equal(s.requests.length, 3);
  s.input.value = '北';
  s.input.emit('compositionend');
  s.tick();
  assert.equal(s.requests[3].query, '北');
  s.type('  ');
  assert.equal(s.requests[3].cancelled, true);
  await s.finish(3, [ny]);
  assert.equal(results.children.length, 0);
  s.type('tok');
  s.submit();
  assert.equal(s.requests[4].query, 'tok');
  s.tick();
  assert.equal(s.requests.length, 5);
});

test('search work is cancelled on window and settings lifecycle transitions', async t => {
  const s = setup(t);
  for (const cancel of [
    () => s.get('planet-locate').emit('click'),
    () => s.get('planet-clear').emit('click'),
    () => { s.get('planet-common').value = nyIndex; s.get('planet-common').emit('change'); },
    () => { s.planet.config.mode = 'manual'; s.ui.refresh(); },
    () => s.ui.setOpen(false),
    () => s.controller.abort(),
  ]) {
    const index = s.requests.length;
    s.type('morning');
    s.submit();
    cancel();
    assert.equal(s.requests[index].cancelled, true);
    await s.finish(index, [result]);
    assert.equal(s.get('planet-city-results').children.length, 0);
    s.planet.config.mode = 'real';
    s.ui.setOpen(true);
    s.ui.refresh();
  }
});

test('abort discards scheduled suggestions before dispatch', t => {
  const s = setup(t);
  s.type('tok');
  s.controller.abort();
  s.tick();
  assert.equal(s.requests.length, 0);
});

test('proxy, controller and offline lookup return at most ten cities and proxy keeps its minute cap', async () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({
    name: 'City ' + i, latitude: 40, longitude: -74, timezone: 'America/New_York',
    admin1: 'New Jersey', country: 'United States',
  }));
  let calls = 0;
  const service = createWorldWeather({ fetch: async url => {
    calls++;
    assert.equal(url.searchParams.get('count'), '10');
    return Response.json({ results: rows });
  } });
  const request = async q => (await service.handle('/api/world/weather/cities', 'GET', new URLSearchParams({ q, lang: 'en' }))).data;
  try {
    for (let i = 0; i < 15; i++) {
      const data = await request('City ' + i);
      assert.equal(data.cities.length, 10);
      assert.equal(data.cities[0].region, 'New Jersey · United States');
    }
    assert.equal((await request('City 15')).reason, 'rate-limit');
    assert.equal(calls, 15);
  } finally { service.close(); }

  assert.equal(offlineCities('n', 'en').length, 10);
  const data = new Map([[PLANET_ENV_KEY, JSON.stringify({ mode: 'real' })]]);
  const controller = createPlanetController({
    storage: { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) },
    request: async () => ({ cities: rows.map(row => ({ ...row, lat: row.latitude, lon: row.longitude, region: 'New Jersey · United States' })) }),
    update() {},
  });
  try {
    controller.setActive(true);
    const results = await controller.search('City', 'en');
    assert.equal(results.length, 10);
    assert.equal(results[0].region, 'New Jersey · United States');
  } finally { controller.dispose(); }
});

const cityQuery = async (service, q, lang = 'zh', signal) =>
  (await service.handle('/api/world/weather/cities', 'GET', new URLSearchParams({ q, lang }), signal)).data;
const row = (name, lat, lon, timezone, region = 'Upstream region') =>
  ({ name, latitude: lat, longitude: lon, timezone, admin1: region });

test('the lightweight alias list covers common cross-script city names', () => {
  assert.ok(CITY_ALIASES.length >= 500 && CITY_ALIASES.length <= 800);
  for (const [q, en] of [
    ['澳門', 'Macao'], ['福岡', 'Fukuoka'], ['橫濱', 'Yokohama'], ['首爾', 'Seoul'],
    ['溫哥華', 'Vancouver'], ['舊金山', 'San Francisco'], ['特羅姆瑟', 'Tromsø'],
    ['臺灣', undefined], ['台中市', 'Taichung'], ['喀什地区', 'Kashgar'],
    ['桃園', 'Taoyuan'], ['無錫', 'Wuxi'], ['嘉興', 'Jiaxing'], ['紹興', 'Shaoxing'],
    ['維也納', 'Vienna'], ['奧斯陸', 'Oslo'], ['奧克蘭', 'Auckland'], ['愛丁堡', 'Edinburgh'],
    ['鹿兒島', 'Kagoshima'], ['汕頭', 'Shantou'], ['包頭', 'Baotou'], ['神戶', 'Kobe'],
    ['里約熱內盧', 'Rio de Janeiro'], ['曼徹斯特', 'Manchester'], ['盧森堡', 'Luxembourg'], ['庫斯科', 'Cusco'],
  ]) assert.equal(exactCityAlias(q)?.en, en, q);
});

test('Chinese exact aliases send one English query, display canonical names and merge nearby duplicates', async () => {
  const examples = [
    ['台北', 'Taipei', '台北', '臺北市', 25.05, 121.53, 'Asia/Taipei'],
    ['臺北市', 'Taipei', '台北', '台北市', 25.05, 121.53, 'Asia/Taipei'],
    ['纽约', 'New York', '纽约', '紐約市', 40.71, -74.01, 'America/New_York'],
    ['东京', 'Tokyo', '东京', '東京', 35.69, 139.69, 'Asia/Tokyo'],
    ['伦敦', 'London', '伦敦', '倫敦', 51.51, -.13, 'Europe/London'],
    ['首尔', 'Seoul', '首尔', '首爾特別市', 37.56, 126.98, 'Asia/Seoul'],
    ['大阪', 'Osaka', '大阪', '大阪市', 34.69, 135.5, 'Asia/Tokyo'],
    ['西雅图', 'Seattle', '西雅图', '西雅圖', 47.61, -122.33, 'America/Los_Angeles'],
    ['台中', 'Taichung', '台中', '臺中市', 24.15, 120.68, 'Asia/Taipei'],
  ];
  for (const [q, en, zh, traditional, lat, lon, zone] of examples) {
    let count = 0;
    const service = createWorldWeather({ fetch: async url => {
      count++;
      assert.deepEqual(Object.fromEntries(url.searchParams), { name: en, language: 'zh', count: '10' });
      return Response.json({ results: [row(en + ' District', lat, lon, zone), row(traditional, lat, lon, zone),
        row(en, lat + .02, lon, zone), row(en, lat + 5, lon, zone)] });
    } });
    try {
      const result = await cityQuery(service, q);
      assert.equal(count, 1);
      assert.equal(result.cities.length, 3, q);
      assert.deepEqual([result.cities[0].name, result.cities[0].zh, result.cities[0].en, result.cities[0].timezone,
        result.cities[0].region], [zh, zh, en, zone, 'Upstream region']);
    } finally { service.close(); }
  }
});

test('exact aliases share a cache within a language and empty online results still include matching presets', async () => {
  const calls = [];
  const service = createWorldWeather({ fetch: async url => {
    const params = Object.fromEntries(url.searchParams);
    calls.push(params);
    return params.name === 'Taichung' ? Response.json({ results: [row('Taichung City', 24, 121, 'Asia/Taipei')] })
      : Response.json({ generationtime_ms: 1 });
  } });
  try {
    const taipei = await cityQuery(service, '台北');
    assert.deepEqual([taipei.source, taipei.cities[0].name], ['open-meteo', '台北']);
    assert.equal((await cityQuery(service, '臺北市')).cached, true);
    assert.equal((await cityQuery(service, '臺北市', 'en')).cities[0].name, 'Taipei');
    assert.equal((await cityQuery(service, '臺中', 'en')).cities[0].name, 'Taichung');
    assert.equal((await cityQuery(service, 'New York', 'en')).cities[0].name, 'New York');
    assert.deepEqual(calls.map(({ name, language }) => [name, language]),
      [['Taipei', 'zh'], ['Taipei', 'en'], ['Taichung', 'en'], ['New York', 'en']]);
  } finally { service.close(); }
});

test('Chinese exact aliases retry the original spelling after an empty upstream result without changing other cities', async () => {
  const calls = [];
  const service = createWorldWeather({ fetch: async url => {
    const name = url.searchParams.get('name');
    calls.push(name);
    if (name === '蘇州市') return Response.json({ results: [
      row('宿州', 33.6, 117.0, 'Asia/Shanghai', '安徽'),
      row('Suzhou', 34.0, 117.3, 'Asia/Shanghai', 'Another region'),
      row('蘇州市', 31.3, 120.6, 'Asia/Shanghai', '江苏'),
    ] });
    if (name === '海南藏族自治州') return Response.json({ results: [
      row(name, 36.3, 100.6, 'Asia/Shanghai', '青海'),
    ] });
    return Response.json({ results: [] });
  } });
  try {
    assert.deepEqual((await cityQuery(service, '苏州')).cities, []);
    const found = await cityQuery(service, '蘇州市');
    assert.deepEqual(found.cities.map(({ name, zh, region }) => [name, zh, region]),
      [['苏州', '苏州', '江苏'], ['宿州', undefined, '安徽'], ['Suzhou', undefined, 'Another region']]);
    assert.equal((await cityQuery(service, '蘇州市')).cached, true);
    assert.equal((await cityQuery(service, '海南藏族自治州')).cities[0].name, '海南藏族自治州');
    assert.deepEqual(calls, ['Suzhou, Jiangsu', '苏州', 'Suzhou, Jiangsu', '蘇州市',
      'Hainan Tibetan Autonomous Prefecture', '海南藏族自治州']);
  } finally { service.close(); }
});

test('English fallback drops an unsuccessful qualifier and keeps upstream labels for homonyms', async () => {
  const calls = [];
  const service = createWorldWeather({ fetch: async url => {
    const name = url.searchParams.get('name');
    calls.push([name, url.searchParams.get('language')]);
    return Response.json({ results: name === 'Suzhou' ? [
      row('Suzhou', 33.6, 117.0, 'Asia/Shanghai', 'Anhui'),
      row('Suzhou', 31.3, 120.6, 'Asia/Shanghai', 'Jiangsu'),
    ] : [] });
  } });
  try {
    const found = await cityQuery(service, '苏州', 'en');
    assert.deepEqual(found.cities.map(({ name, zh, region }) => [name, zh, region]),
      [['Suzhou', undefined, 'Anhui'], ['Suzhou', undefined, 'Jiangsu']]);
    assert.deepEqual((await cityQuery(service, '台中', 'en')).cities, []);
    assert.deepEqual(calls, [['Suzhou, Jiangsu', 'en'], ['Suzhou', 'en'], ['Taichung', 'en']]);
  } finally { service.close(); }
});

test('exact alias retries consume and respect the city minute budget', async () => {
  const calls = [];
  let clock = 0;
  const service = createWorldWeather({ monotonicNow: () => clock, fetch: async url => {
    calls.push(url.searchParams.get('name'));
    return Response.json({ results: [] });
  } });
  try {
    for (let i = 0; i < 13; i++) await cityQuery(service, 'First ' + i, 'en');
    assert.equal((await cityQuery(service, '苏州')).reason, null);
    assert.deepEqual(calls.slice(13), ['Suzhou, Jiangsu', '苏州']);
    assert.equal((await cityQuery(service, '台中')).reason, 'rate-limit');
    assert.equal(calls.length, 15);

    clock += 60_000;
    for (let i = 0; i < 14; i++) await cityQuery(service, 'Second ' + i, 'en');
    assert.equal((await cityQuery(service, '苏州', 'en')).reason, 'rate-limit');
    assert.deepEqual(calls.slice(29), ['Suzhou, Jiangsu']);
  } finally { service.close(); }
});

test('an unknown Chinese query gets at most one suffix or unique-prefix retry within the minute budget', async () => {
  const calls = [];
  let clock = 0;
  const service = createWorldWeather({ monotonicNow: () => clock, fetch: async url => {
    const name = url.searchParams.get('name');
    calls.push(name);
    return Response.json(name === 'Buenos Aires' ? { results: [row('Buenos Aires', -34.6, -58.4, 'America/Argentina/Buenos_Aires')] }
      : { results: [] });
  } });
  try {
    for (const q of ['测试镇', '示例市']) assert.deepEqual((await cityQuery(service, q)).cities, []);
    assert.equal((await cityQuery(service, '布宜')).cities[0].name, '布宜诺斯艾利斯');
    assert.deepEqual(calls, ['测试镇', '测试镇市', '示例市', '示例', '布宜', 'Buenos Aires']);
    for (let i = 0; i < 8; i++) await cityQuery(service, 'Other ' + i, 'en');
    assert.equal((await cityQuery(service, '冷门测试')).reason, 'rate-limit');
    assert.equal(calls.length, 15);
    assert.equal(calls.at(-1), '冷门测试');
    clock += 60_000;
    assert.equal((await cityQuery(service, '冷门测试')).reason, null);
    assert.deepEqual(calls.slice(15), ['冷门测试', '冷门测试市']);
  } finally { service.close(); }
});

test('the last cancelled subscriber prevents a Chinese retry and leaves its key available again', async () => {
  const first = Promise.withResolvers();
  const controller = new AbortController();
  const calls = [];
  const service = createWorldWeather({ fetch: async (url, { signal }) => {
    calls.push([url.searchParams.get('name'), signal]);
    return calls.length === 1 ? first.promise : Response.json({ results: [] });
  } });
  try {
    const cancel = cityQuery(service, '测试镇', 'zh', controller.signal);
    controller.abort();
    first.resolve(Response.json({ results: [] }));
    await assert.rejects(cancel, { name: 'AbortError' });
    assert.equal(calls[0][1].aborted, true);
    assert.equal((await cityQuery(service, '测试镇')).cached, false);
    assert.deepEqual(calls.map(([name]) => name), ['测试镇', '测试镇', '测试镇市']);
  } finally { service.close(); }
});

test('Chinese retries count toward the independent 800-request daily city budget', async () => {
  let clock = 0, calls = 0;
  const service = createWorldWeather({ monotonicNow: () => clock, fetch: async () => {
    calls++;
    return Response.json({ results: [] });
  } });
  try {
    for (let i = 0; i < 400; i++) {
      clock = Math.floor(i / 7) * 60_000;
      assert.equal((await cityQuery(service, '测试' + i)).degraded, false);
    }
    assert.equal((await cityQuery(service, '测试超限')).reason, 'rate-limit');
    assert.equal(calls, 800);
  } finally { service.close(); }
});
