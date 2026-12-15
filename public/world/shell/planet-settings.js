import { cityNames, nearbyCityCoordinates, PLANET_CITIES } from '../engine/planet-cities.js';
import { WEATHERS, customSunWindow, weatherPercent } from '../engine/planet-environment.js';

const phaseNames = { dawn: '清晨淡金', day: '日间暖阳', evening: '落日余晖', night: '星空暖夜' };
const weatherNames = { clear: '晴朗', cloudy: '多云', rain: '小雨', storm: '雷雨', snow: '下雪', meteor: '流星' };
const sourceNames = { manual: '固定时段', local: '本机时间',
  city: '城市时间', stale: '近期缓存', 'open-meteo': '现实同步' };
const statusLabels = { locating: '正在获取城市级位置…', denied: '无法获取位置，可以手动选择城市。',
  unavailable: '此页面无法使用定位，可以手动选择城市。', disconnected: '天气暂不可用，已自动回退。', offline: '天气暂不可用，已自动回退。', stale: '正在使用近期天气缓存。' };

const interpolate = (text, values) => text.replace(/\{(\w+)\}/g, (match, key) => values?.[key] ?? match);
const clockAt = minute => [Math.floor(minute / 60), minute % 60].map(n => String(n).padStart(2, '0')).join(':');
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u;

export function planetDurationHint(custom, t = interpolate, locale = 'zh') {
  const { riseMinute, setMinute, polar } = customSunWindow(custom);
  const format = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const rate = custom.dayLengthMinutes < 24
    ? t('现实 1 分钟 ≈ 星球 {hours} 小时', { hours: format.format(24 / custom.dayLengthMinutes) })
    : t('现实 {minutes} 分钟 ≈ 星球 1 小时', { minutes: format.format(custom.dayLengthMinutes / 24) });
  const daylight = polar ? t(polar === 'day' ? '极昼 · 光影全天为日间' : '极夜 · 光影全天为星空') :
    t('日出 {rise} · 日落 {set}', { rise: clockAt(Math.round(riseMinute)), set: clockAt(Math.round(setMinute) % 1440) });
  return [rate, daylight].join(' · ');
}

export function mountPlanetSettings(root, planet, signal) {
  const one = selector => root.querySelector(selector);
  const all = selector => [...root.querySelectorAll(selector)];
  const listen = (node, type, handler) => node.addEventListener(type, handler, { signal });
  const language = () => {
    let saved = null;
    try { saved = localStorage.getItem('starport-language'); } catch {}
    if (saved === 'zh' || saved === 'en') return saved;
    return globalThis.StarportI18n?.language === 'en' ? 'en' : 'zh';
  };
  const t = (text, values) => interpolate(language() === 'en' ? globalThis.StarportI18n?.english?.[text] ?? text : text, values);
  const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  const cityButton = one('#planet-common');
  const cityQuery = one('#planet-city-query');
  const citySearch = one('#planet-search');
  const cityResults = one('#planet-city-results');
  const searchStatus = one('#planet-search-status');
  const nameInput = one('#planet-name');
  const weatherButton = one('#planet-reroll');
  const weights = new Map();
  let open = false;
  let searchGeneration = 0;
  let searched = '';
  let results = [];
  let pending = false;
  let searchTimer;
  let composing = false;
  let previousMode;
  let previousLocation;
  let previousLanguage;
  let reportedWeather;

  function translatedCity(city) { return city[language()] || city.name || city.zh || city.en; }

  function syncCommonCity(location) {
    let index = -1;
    if (location) {
      const names = cityNames(location);
      if (names.length && Number.isFinite(location.lat) && Number.isFinite(location.lon)) {
        index = PLANET_CITIES.findIndex(city => nearbyCityCoordinates(city, location) &&
          cityNames(city).some(name => names.includes(name)));
      }
    }
    const value = index < 0 ? '' : String(index);
    if (cityButton.value !== value) cityButton.value = value;
    return PLANET_CITIES[index];
  }

  function renderResults() {
    cityResults.replaceChildren(...results.map(city => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'bar-btn';
      // These strings may come from an upstream service.
      button.textContent = translatedCity(city);
      if (city.region) {
        const region = document.createElement('span');
        region.className = 'planet-city-region';
        region.textContent = ' · ' + city.region;
        button.append(region);
      }
      button.onclick = () => {
        cityQuery.value = '';
        clearResults();
        planet.chooseLocation(city);
        cityQuery.focus();
      };
      const item = document.createElement('li');
      item.append(button);
      return item;
    }));
    setText(searchStatus, pending ? t('正在搜索…') : searched && !results.length ? t('未找到城市') : '');
  }

  function clearResults() {
    clearTimeout(searchTimer);
    planet.cancelSearch();
    searchGeneration++;
    searched = '';
    results = [];
    pending = false;
    renderResults();
  }

  async function findCities(query) {
    const generation = ++searchGeneration;
    searched = query;
    pending = true;
    results = [];
    renderResults();
    const found = await planet.search(query, language());
    if (generation !== searchGeneration) return;
    pending = false;
    if (!found) searched = '';
    results = found || [];
    renderResults();
  }

  function queryText() {
    return cityQuery.value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().normalize('NFKC');
  }

  function queueSearch() {
    if (!open || planet.config.mode !== 'real') return;
    const query = queryText();
    if (query && query.toLowerCase() === searched.toLowerCase()) return;
    clearResults();
    if (!query || ([...query].length < 2 && !cjk.test(query))) return;
    searchTimer = setTimeout(() => { void findCities(query); }, 300);
  }

  function setValue(node, value) {
    if (document.activeElement !== node && node.value !== String(value)) node.value = value;
  }

  function refresh() {
    if (!open || !planet.environment) return;
    const { mode, preset, custom, location } = planet.config;
    const env = planet.environment;
    if (previousMode !== mode || previousLocation !== location) {
      previousMode = mode;
      previousLocation = location;
      clearResults();
    }
    for (const button of all('[data-planet-mode], [data-planet-preset], [data-lighting]')) {
      const selected = button.dataset.planetMode ? button.dataset.planetMode === mode
        : mode === 'manual' && (button.dataset.planetPreset || button.dataset.lighting) === preset;
      button.setAttribute('aria-pressed', String(selected));
    }
    for (const pane of all('[data-planet-pane]')) pane.hidden = pane.dataset.planetPane !== mode;
    const clock = clockAt(Math.floor(env.minute + 1e-8) % 1440);
    setText(one('#planet-summary'), [clock, t(phaseNames[env.phase]), t(weatherNames[env.weather]),
      mode === 'custom' ? custom.name || t('自定义星球') : t(sourceNames[env.source])].join(' · '));
    one('#planet-summary-note').hidden = mode !== 'custom';
    one('#planet-source').hidden = mode !== 'real';
    const common = syncCommonCity(location);
    const city = location && translatedCity(common || location);
    setText(one('#planet-location'), city ? t('当前位置：{city}', { city }) :
      t(location ? '当前位置（约城市级）' : '未选位置'));
    setText(one('#planet-location-status'), t(statusLabels[planet.status] || ''));
    one('#planet-clear').disabled = !location && planet.status !== 'locating';
    one('#planet-locate').disabled = planet.status === 'locating';
    if (mode !== 'custom') return;
    if (reportedWeather !== env.weather) setText(one('#planet-weather-feedback'), '');
    setValue(nameInput, custom.name);
    for (const button of all('[data-planet-jump]')) {
      const pressed = String(button.dataset.planetJump === env.phase);
      if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed);
    }
    weatherButton.disabled = WEATHERS.filter(key => custom.weights[key] > 0).length < 2;
    setText(one('#planet-weather-disabled'), weatherButton.disabled ? t('为至少两种天气填写比例，即可手动切换。') : '');
    setText(one('#planet-duration-hint'), planetDurationHint(custom, t, language()));
    const lengths = { dayLengthMinutes: custom.dayLengthMinutes, dayMinutes: custom.dayMinutes,
      nightMinutes: custom.dayLengthMinutes - custom.dayMinutes };
    for (const input of all('[data-planet-length]')) {
      if (input.dataset.planetLength !== 'dayLengthMinutes') input.max = custom.dayLengthMinutes;
      setValue(input, Number(lengths[input.dataset.planetLength].toFixed(2)));
    }
    const percent = weatherPercent(custom.weights);
    for (const [key, { input, output }] of weights) {
      setValue(input, custom.weights[key]);
      setText(output, new Intl.NumberFormat(language(), { style: 'percent', maximumFractionDigits: 1 }).format(percent[key] / 100));
    }
  }

  for (const key of WEATHERS) {
    const row = document.createElement('label');
    const name = document.createElement('span'), output = document.createElement('output'), input = document.createElement('input');
    name.dataset.planetText = weatherNames[key];
    input.type = 'number';
    input.min = '0';
    input.max = '100';
    input.step = 'any';
    input.id = 'planet-weight-' + key;
    output.htmlFor = input.id;
    row.append(name, input, output);
    one('#planet-weights').append(row);
    weights.set(key, { input, output });
    listen(input, 'input', () => planet.editCustom(key, input.valueAsNumber));
    listen(input, 'change', () => { input.value = planet.config.custom.weights[key]; });
  }

  function localize() {
    for (const node of all('[data-planet-text]')) setText(node, t(node.dataset.planetText));
    for (const node of all('[data-planet-label]')) node.setAttribute('aria-label', t(node.dataset.planetLabel));
    for (const node of all('[data-planet-title]')) node.title = t(node.dataset.planetTitle);
    for (const node of all('[data-planet-placeholder]')) node.placeholder = t(node.dataset.planetPlaceholder);
    const placeholder = new Option(t('选择常用城市'), '');
    placeholder.disabled = true;
    placeholder.selected = true;
    cityButton.replaceChildren(placeholder, ...PLANET_CITIES.map((city, index) => new Option(translatedCity(city), index)));
    syncCommonCity(planet.config.location);
    nameInput.placeholder = t('自定义星球');
    const locale = language();
    const query = previousLanguage !== locale && open && searched;
    previousLanguage = locale;
    refresh();
    if (query && query === searched) {
      clearResults();
      void findCities(query);
    }
  }

  for (const button of all('[data-planet-mode]')) listen(button, 'click', () => planet.setMode(button.dataset.planetMode));
  for (const button of all('[data-planet-preset], [data-lighting]')) {
    listen(button, 'click', () => planet.setPreset(button.dataset.planetPreset || button.dataset.lighting));
  }
  listen(one('#planet-locate'), 'click', () => { clearResults(); planet.locate(); });
  listen(one('#planet-clear'), 'click', () => { clearResults(); planet.chooseLocation(null); });
  listen(cityButton, 'change', () => {
    if (!cityButton.value) return;
    const city = PLANET_CITIES[Number(cityButton.value)];
    if (!city) return;
    clearResults();
    planet.chooseLocation(city);
  });
  listen(cityQuery, 'compositionstart', () => {
    composing = true;
    clearResults();
  });
  listen(cityQuery, 'compositionend', () => {
    composing = false;
    queueSearch();
  });
  listen(cityQuery, 'input', event => {
    if (!composing && !event.isComposing) queueSearch();
  });
  listen(citySearch, 'submit', event => {
    event.preventDefault();
    if (composing || !open || planet.config.mode !== 'real') return;
    const query = queryText();
    clearResults();
    if (query) void findCities(query);
  });
  for (const input of all('[data-planet-length]')) {
    const key = input.dataset.planetLength;
    listen(input, 'input', () => {
      const number = input.valueAsNumber;
      if (input.validity.valid && Number.isFinite(number)) planet.editCustom(key, number);
    });
    listen(input, 'change', () => {
      planet.editCustom(key, input.valueAsNumber);
      const { dayLengthMinutes, dayMinutes } = planet.config.custom;
      const value = key === 'dayLengthMinutes' ? dayLengthMinutes : key === 'dayMinutes' ? dayMinutes : dayLengthMinutes - dayMinutes;
      input.value = Number(value.toFixed(2));
    });
  }
  listen(nameInput, 'change', () => {
    planet.setCustomName(nameInput.value);
    nameInput.value = planet.config.custom.name;
  });
  listen(nameInput, 'keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); nameInput.blur(); }
  });
  for (const button of all('[data-planet-jump]')) listen(button, 'click', () => planet.jumpToPhase(button.dataset.planetJump));
  listen(weatherButton, 'click', () => {
    const changed = planet.rerollWeather();
    reportedWeather = planet.environment.weather;
    setText(one('#planet-weather-feedback'), changed ? t('已切换为{weather}', { weather: t(weatherNames[reportedWeather]) }) :
      t('这次仍是相同天气，可以再试一次。'));
  });
  listen(window, 'starport-language-changed', localize);
  listen(window, 'storage', event => {
    if (event.key === 'starport-language' || event.key === null) localize();
  });
  signal?.addEventListener('abort', clearResults, { once: true });
  localize();

  return {
    refresh,
    setOpen(value) {
      if (value === open) return;
      open = value;
      if (open) refresh();
      else {
        composing = false;
        clearResults();
      }
    },
  };
}
