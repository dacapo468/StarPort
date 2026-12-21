// Shared by the browser and Node. Only validated values can reach CSS.
(function (root) {
  'use strict';
  const format = 'starport-workshop-theme';
  const effects = Object.freeze(['starfield', 'rain-neon', 'aurora', 'embers', 'snowfall']);
  const keys = Object.freeze(['canvas', 'rail', 'card', 'text', 'muted', 'accent', 'code', 'codeText', 'success', 'warning', 'danger']);
  const official = Object.freeze(['sea', 'port', 'deep-space', 'light']);
  const asset = /^[a-f0-9]{64}\.(?:webp|png|mp4|webm)$/;
  const hex = /^#[a-f\d]{6}$/i;
  const shape = (value, allowed) => value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => allowed.includes(key));
  const number = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
  const label = (value, max) => typeof value === 'string' && value.length <= max &&
    !/[<>\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]|(?:https?|file|javascript|data):|(?:^|[\s(])(?:[a-z]:[\\/]|\.\.?[\\/]|\/\/)|url\s*\(/i.test(value);
  function validate(value, ref = (id, type) => typeof id === 'string' && asset.test(id) &&
    (type === 'video' ? /\.(mp4|webm)$/.test(id) : type === 'poster' ? id.endsWith('.webp') : /\.(png|webp)$/.test(id))) {
    const w = value?.wallpaper;
    if (!shape(value, ['format', 'schemaVersion', 'name', 'description', 'base', 'colors', 'radius', 'shade', 'wallpaper']) ||
        value.format !== format || value.schemaVersion !== 1 || !label(value.name, 64) || !value.name.trim() ||
        !label(value.description, 240) || !['dark', 'light'].includes(value.base) ||
        !shape(value.colors, keys) || !keys.every(key => typeof value.colors[key] === 'string' && hex.test(value.colors[key])) ||
        !['soft', 'standard', 'crisp'].includes(value.radius) || !number(value.shade, .6, .98) ||
        !shape(w, ['kind', 'asset', 'poster', 'effect', 'strength', 'x', 'y', 'blur'])) return null;
    if (w.kind === 'none') {
      if (Object.keys(w).length !== 1) return null;
    } else {
      if (!number(w.x, 0, 100) || !number(w.y, 0, 100) || !number(w.blur, 0, 16)) return null;
      const fields = ['kind', 'x', 'y', 'blur'];
      if (w.kind === 'animated') {
        if (!shape(w, [...fields, 'effect', 'strength']) || !effects.includes(w.effect) || !number(w.strength, .1, 1)) return null;
      } else if (w.kind === 'image') {
        if (!shape(w, [...fields, 'asset']) || !ref(w.asset, 'image')) return null;
      } else if (w.kind === 'video') {
        if (!shape(w, [...fields, 'asset', 'poster']) || !ref(w.asset, 'video') || !ref(w.poster, 'poster')) return null;
      } else return null;
    }
    return { ...value, name: value.name.trim(), colors: Object.fromEntries(keys.map(key => [key, value.colors[key].toLowerCase()])), wallpaper: { ...w } };
  }

  const rgb = color => [1, 3, 5].map(i => Number.parseInt(color.slice(i, i + 2), 16));
  function mix(a, b, t) {
    const other = rgb(b);
    return '#' + rgb(a).map((v, i) => Math.round(v + t * (other[i] - v)).toString(16).padStart(2, '0')).join('');
  }
  function luminance(color) {
    return rgb(color).reduce((sum, v, i) => {
      const s = v / 255;
      return sum + [0.2126, 0.7152, 0.0722][i] * (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
    }, 0);
  }
  function contrast(a, b) {
    const x = luminance(a), y = luminance(b);
    return (Math.max(x, y) + .05) / (Math.min(x, y) + .05);
  }
  const white = '#ffffff', black = '#000000';
  function tune(color, surfaces, target, endpoint) {
    if (surfaces.every(bg => contrast(color, bg) >= target)) return color;
    for (let i = 1; i <= 100; i++) {
      const candidate = mix(color, endpoint, i / 100);
      if (surfaces.every(bg => contrast(candidate, bg) >= target)) return candidate;
    }
    return endpoint;
  }
  function resolve(config) {
    const theme = validate(config);
    if (!theme) return null;
    const { colors: c, wallpaper: w } = theme;
    const light = theme.base === 'light';
    const pole = light ? white : black;
    const ink = light ? black : white;
    const canvas = mix(light ? '#f4f3ee' : '#0a101a', c.canvas, .22);
    const rail = mix(light ? '#ecece8' : '#0c1320', c.rail, .24);
    const card = mix(light ? '#f7f6f2' : '#192538', c.card, .24);
    const code = mix(pole, c.code, .27);
    const glass = w.kind !== 'none';
    const baseOpacity = glass ? Math.min(.25, (1 - theme.shade) * .625) : 0;
    const chatOpacity = Math.min(.28, baseOpacity * .7);
    const control = mix(canvas, card, .6);
    const hover = mix(card, ink, .06);
    const screens = [canvas, rail, card, code, control, hover, mix(canvas, ink, baseOpacity)];
    const readable = (color, surfaces = screens) => tune(color, surfaces, 4.5, ink);
    const text = readable(c.text), muted = readable(c.muted);
    const accent = readable(c.accent);
    const fill = mix(accent, ink, .18);
    const fillHover = mix(fill, ink, .14);
    const buttonInk = tune(pole, [fill, fillHover], 4.5, pole);
    const danger = mix(card, c.danger, .12);
    const warning = mix(card, c.warning, .12);
    const success = mix(card, c.success, .12);
    const vars = {};
    function put(value, names) { for (const name of names.split(' ')) vars['--' + name] = value; }
    put(canvas, 'bg paper surface-base surface-main surface-well workbench-wallpaper-base');
    put(rail, 'panel surface-rail');
    put(card, 'surface-elevated surface-popover surface-toolbar surface-menu surface-raised history-surface welcome-card-surface');
    put(control, 'field surface-input surface-control');
    put(hover, 'hover surface-control-hover surface-hover surface-hover-strong surface-chip surface-selected settings-tab-surface segment-active-surface');
    put(text, 'ink ink-heading ink-strong ink-navigation ink-selected ink-secondary settings-tab-ink segment-active-ink');
    put(muted, 'muted faint ink-interactive sidebar-action sidebar-action-icon theme-chevron ink-scrollbar');
    put(accent, 'green accent chat-link-blue ink-link ink-info settings-card-edge');
    put(readable(mix(accent, ink, .3)), 'ink-link-hover chat-link-hover ink-accent-soft');
    put(fill, 'action-primary-fill');
    put(mix(card, accent, .18), 'surface-selection');
    put(readable(c.text, [mix(card, accent, .18)]), 'ink-selection');
    put(fillHover, 'action-primary-hover');
    put(buttonInk, 'action-primary-ink ink-inverse accent-ink status-alert-ink switch-thumb-active');
    put(tune(c.accent, screens, 3, ink), 'border-focus border-interactive focus-edge');
    put(mix(card, ink, .19), 'border-strong border-control line border-dialog-control avatar-border');
    put(mix(card, ink, .1), 'border-hairline divider-subtle divider-content ink-scrollbar-quiet');
    put(card, 'avatar-bg settings-card-selected green-soft runtime-surface');
    put(accent, 'runtime-ink runtime-border');
    put(code, 'code-block-surface code-inline-surface');
    put(readable(c.codeText, [code]), 'code-inline-ink code-pre-ink');
    put(danger, 'surface-danger surface-restart-disabled');
    put(warning, 'surface-busy');
    put(success, 'surface-success');
    put(readable(c.danger, [...screens, danger]), 'ink-danger ink-danger-strong message-error room-danger ink-memory-pending');
    put(readable(c.warning, [...screens, warning]), 'ink-warning message-warning history-warning status-question status-approval mobile-warning');
    put(readable(c.success, [...screens, success]), 'ink-success mobile-success');
    const radius = { crisp: [3, 5, 8, 12], standard: [6, 8, 12, 18], soft: [8, 12, 18, 24] }[theme.radius];
    ['xs', 'sm', 'md', 'lg'].forEach((size, i) => put(radius[i] + 'px', 'radius-' + size));
    put('none', 'workbench-wallpaper workbench-wallpaper-overlay workbench-wallpaper-chat-overlay workbench-welcome-overlay');
    put('0', 'workbench-wallpaper-opacity');
    put(String(chatOpacity), 'workbench-wallpaper-chat-opacity');
    put(String(baseOpacity), 'custom-wallpaper-opacity');
    put(glass ? w.x + '% ' + w.y + '%' : 'center', 'workbench-wallpaper-position');
    put((w.blur || 0) + 'px', 'custom-wallpaper-blur');
    put(theme.base, 'theme-color-scheme');
    return { vars, color: canvas, polarity: light ? 'light' : 'sea' };
  }
  function sample(index = 0) {
    const palettes = [
      ['#091222', '#101728', '#20354a', '#eef8ff', '#a0b9c6', '#78e2c0', '#122135', '#defff4', '#8fe5bb', '#f1cf9b', '#f1a8b2'],
      ['#111022', '#151022', '#2f2948', '#f4eefb', '#bfb2cf', '#cc9cf2', '#1b1226', '#f1daff', '#a3e4c6', '#f0c282', '#f1a0bd'],
      ['#f6f0e7', '#e7e0d8', '#faf7ed', '#282b2b', '#474c4d', '#335b54', '#ece7df', '#243e36', '#2e644b', '#794f1d', '#8c3e3d']
    ];
    return {
      format, schemaVersion: 1, name: ['星夜极光', '雨夜霓虹港', '水墨素笺'][index], description: '',
      base: index === 2 ? 'light' : 'dark', colors: Object.fromEntries(keys.map((key, i) => [key, palettes[index][i]])),
      radius: 'standard', shade: .6, wallpaper: index === 2 ? { kind: 'none' } :
        { kind: 'animated', effect: index === 0 ? 'aurora' : 'rain-neon', strength: .65, x: 50, y: 50, blur: 0 }
    };
  }
  root.StarportThemeEngine = Object.freeze({ format, effects, keys, official, asset, validate, resolve, contrast, luminance, mix, sample });
})(globalThis);
