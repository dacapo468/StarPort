// Shared by the browser and Node. Only validated values can reach CSS.
(function (root) {
  'use strict';
  const format = 'starport-workshop-theme';
  const effects = Object.freeze(['starfield', 'rain-neon', 'aurora', 'embers', 'snowfall']);
  const keys = Object.freeze(['canvas', 'rail', 'card', 'text', 'muted', 'accent', 'code', 'codeText', 'success', 'warning', 'danger']);
  const official = Object.freeze(['sea', 'port', 'deep-space', 'light']);
  const asset = /^[a-f0-9]{64}\.(?:webp|png|mp4|webm|svg)$/;
  const hex = /^#[a-f\d]{6}$/i;
  const shape = (value, allowed) => value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => allowed.includes(key));
  const number = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
  const label = (value, max) => typeof value === 'string' && value.length <= max &&
    !/[<>\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]|(?:https?|file|javascript|data):|(?:^|[\s(])(?:[a-z]:[\\/]|\.\.?[\\/]|\/\/)|url\s*\(/i.test(value);
  const video = id => typeof id === 'string' && /\.(mp4|webm)$/.test(id);
  function mediaType(id, type) {
    if (typeof id !== 'string') return false;
    if (type === 'video') return video(id);
    if (type === 'poster') return id.endsWith('.webp');
    return (type === 'art' || type === 'still' ? /\.(png|webp|svg)$/ : /\.(png|webp)$/).test(id);
  }
  const views = ['home', 'chat'];
  const states = ['idle', 'working', 'done', 'error'];
  const surfaces = ['rail', 'card', 'composer'];
  const regions = Object.freeze({
    rail: ['leftRail', 'rightRail', 'topbar'], card: ['homeCard', 'userMessage', 'assistantMessage'],
    composer: ['composer']
  });
  const ranges = Object.freeze(Object.fromEntries(Object.entries({
    position: [0, 100], layerOpacity: [0, 1], layerBlur: [0, 16], surfaceOpacity: [0, 1],
    surfaceBlur: [0, 24], borderWidth: [0, 3], surfaceRadius: [0, 24], shadowBlur: [0, 32],
    shadowOffset: [-12, 12], fontScale: [.88, 1.12], fontWeight: [400, 700], shade: [.6, .98], strength: [.1, 1], mascotX: [-400, 400],
    mascotY: [-40, 40], mascotWidth: [48, 240], mascotRatio: [.1, .4]
  }).map(([key, range]) => [key, Object.freeze(range)])));
  const choices = Object.freeze(Object.fromEntries(Object.entries({
    fit: ['cover', 'contain', 'none'], blend: ['normal', 'screen', 'multiply', 'overlay'],
    align: ['left', 'center', 'right'], radius: ['soft', 'standard', 'crisp'], base: ['dark', 'light']
  }).map(([key, values]) => [key, Object.freeze(values)])));
  const limits = Object.freeze({ layers: 4, name: 64, description: 240, configBytes: 48 * 1024 });
  const fonts = Object.freeze({
    system: 'system-ui, sans-serif', serif: 'Georgia, "Microsoft YaHei", serif',
    mono: 'Consolas, "SFMono-Regular", monospace'
  });
  const fontRoles = ['ui', 'heading'];
  const textRegions = Object.freeze({
    welcomeTitle: 'text', welcomeLinks: 'accent', timestamp: 'muted', composerFooter: 'muted'
  });
  const regionKeys = Object.values(regions).flat();
  const surfaceKeys = Object.freeze([...new Set([...surfaces, ...regionKeys, 'codeBlock'])]);
  const fieldSets = {
    surface: { color: hex, opacity: 'surfaceOpacity', blur: 'surfaceBlur', radius: 'surfaceRadius' },
    border: { color: hex, opacity: 'surfaceOpacity', width: 'borderWidth' },
    shadow: { color: hex, opacity: 'surfaceOpacity', x: 'shadowOffset', y: 'shadowOffset', blur: 'shadowBlur' },
    font: { family: Object.keys(fonts), scale: 'fontScale', weight: 'fontWeight' }
  };
  const allRegions = Object.freeze([...regionKeys, 'codeBlock', 'userCodeBlock', ...Object.keys(textRegions)]);
  const viewRegions = view => allRegions.filter(key => view === 'home'
    ? !['userMessage', 'assistantMessage', 'codeBlock', 'userCodeBlock', 'timestamp'].includes(key)
    : !['homeCard', 'welcomeTitle', 'welcomeLinks'].includes(key));
  const layerId = /^[a-z][a-z0-9-]{0,31}$/;
  const inRange = (key, value) => number(value, ...ranges[key]);
  const span = key => ranges[key].join(' to ');
  const options = key => choices[key].join(', ');
  const describeFields = fields => Object.entries(fields).map(([key, spec]) =>
    key + ' (' + (spec === hex ? '#RRGGBB' : Array.isArray(spec) ? spec.join('/') : span(spec)) + ')').join(', ');
  const describeSchema = () => [
    `Required theme fields: format=${format}; schemaVersion=2 (bare v1 is also accepted); name (1 to ${limits.name} UTF-16 units), description (0 to ${limits.description}), both plain text; base (${options('base')}); colors (all #RRGGBB: ${keys.join(', ')}); radius (${options('radius')}); shade (${span('shade')}, legacy wallpaper dimming); wallpaper.`,
    `wallpaper.kind: none (kind only), image (asset: static PNG/WebP), video (asset: MP4/WebM, poster: static WebP), animated (effect: ${effects.join(', ')}; strength ${span('strength')}). Non-none wallpapers require x, y (${span('position')}%) and blur (${span('layerBlur')} px). /theme v1 accepts none and animated only.`,
    `Optional scene: ${views.join(', ')} each has layers (0 to ${limits.layers}, from back to front). Missing view uses wallpaper; an empty array clears that view. Layer requires id (unique per view, ${layerId.source}), asset (PNG, WebP, sanitized SVG, MP4 or WebM), fit (${options('fit')}), x, y (${span('position')}%), opacity (${span('layerOpacity')}), blur (${span('layerBlur')} px). Optional blend (${options('blend')}, default normal), required poster for video only (static WebP), optional still (static PNG/WebP or non-animated SVG for reduced motion). Optional focus {x,y,width,height}: image percentages 0 to 100, positive size, fully inside the source; shifts only within available fit crop to avoid rail edges.`,
    `Optional surfaces keys: ${surfaceKeys.join(', ')}. Optional surfaceOverrides.{home,chat} use the same keys. Merge fieldwise: global family → global region → view family → view region (leftRail/rightRail/topbar inherit rail; homeCard/messages/codeBlock inherit card). All properties optional.`,
    `Surface fields: ${describeFields(fieldSets.surface)}; border {${describeFields(fieldSets.border)}}; shadow {${describeFields(fieldSets.shadow)}}. Blur, radius, widths and offsets are CSS px.`,
    `Optional typography.{${fontRoles.join(',')}}: ${describeFields(fieldSets.font)}. Size is a multiplier and weight is integral. Built-in font stacks only; controls, approval, errors, dialogs and menus retain their own chrome.`,
    `Optional mascot: anchor=composer, align (${options('align')}), x (${span('mascotX')} px), y (${span('mascotY')} px), size.width (${span('mascotWidth')} px), size.maxRatio (${span('mascotRatio')} of column), states (PNG/WebP/SVG; ${states.slice(0, 2).join(', ')} required; ${states.slice(2).join(', ')} optional), still (optional static PNG/WebP or non-animated SVG for reduced motion).`
  ].join('\n');
  const surfaceFamily = region => region === 'codeBlock' ? 'card' : surfaces.find(key => regions[key].includes(region));
  function hasAdvanced(theme) {
    return theme.schemaVersion === 2 && (Object.hasOwn(theme, 'surfaceOverrides') || Object.hasOwn(theme, 'typography') ||
      Object.entries(theme.surfaces || {}).some(([key, style]) => !surfaces.includes(key) ||
        Object.keys(style).length !== 2 || !Object.hasOwn(style, 'opacity') || !Object.hasOwn(style, 'blur')) ||
      Object.values(theme.scene || {}).some(scene => scene.layers.some(layer => layer.focus)));
  }
  function effectiveSurface(theme, view, region) {
    if (Object.hasOwn(textRegions, region)) return { color: theme.colors.canvas, opacity: 0, blur: 0 };
    if (region === 'userCodeBlock') region = 'codeBlock';
    const family = surfaceFamily(region);
    const inScene = Boolean(sceneForView(theme, view)?.layers.length);
    const out = {
      color: region === 'codeBlock' ? theme.colors.code : surfaceColor(theme, family),
      opacity: region === 'codeBlock' || !inScene ? 1 : .86,
      blur: region === 'codeBlock' || !inScene ? 0 : 8
    };
    for (const group of [theme.surfaces, theme.surfaceOverrides?.[view]]) {
      for (const key of family === region ? [region] : [family, region]) {
        const style = group?.[key];
        if (!style) continue;
        const { border, shadow, ...values } = style;
        Object.assign(out, values);
        if (border) out.border = { ...out.border, ...border };
        if (shadow) out.shadow = { ...out.shadow, ...shadow };
      }
    }
    return out;
  }
  function layerPlacement(layer, width, height, imageWidth, imageHeight, edges = []) {
    const scale = layer.fit === 'none' ? 1 :
      Math[layer.fit === 'contain' ? 'min' : 'max'](width / imageWidth, height / imageHeight);
    const w = imageWidth * scale, h = imageHeight * scale;
    const free = width - w, x = free * layer.x / 100, y = (height - h) * layer.y / 100;
    if (!layer.focus || free >= 0 || !edges.length) return { w, h, x, y, position: layer.x };
    const start = w * layer.focus.x / 100, end = start + w * layer.focus.width / 100;
    const pin = value => Math.max(free, Math.min(0, value));
    const candidates = [x, free, 0, pin(-start), pin(width - end),
      ...edges.flatMap(edge => [pin(edge - start), pin(edge - end)])];
    const cut = value => edges.reduce((total, edge) =>
      total + Math.max(0, Math.min(edge - value - start, value + end - edge)), 0);
    const crop = value => Math.max(0, -value - start) + Math.max(0, value + end - width);
    let best = x;
    for (const candidate of candidates) {
      if (crop(candidate) < crop(best) || crop(candidate) === crop(best) && (
        cut(candidate) < cut(best) || cut(candidate) === cut(best) &&
        Math.abs(candidate - x) < Math.abs(best - x))) best = candidate;
    }
    return { w, h, x: best, y, position: 100 * best / free };
  }
  const surfaceColor = (theme, family) => family === 'composer' ?
    mix(theme.colors.canvas, theme.colors.card, .6) : theme.colors[family];
  function withoutBackdrops(theme) {
    if (!theme || !Object.hasOwn(theme, 'backdrops')) return theme;
    const { backdrops, ...author } = theme;
    return author;
  }
  function validBackdrops(value, advanced) {
    return shape(value, ['version', ...views]) && (advanced ? [1, 2, 3] : [1, 2]).includes(value.version) &&
      views.every(view => shape(value[view], value.version === 3 ? viewRegions(view) : regionKeys) && Object.values(value[view]).every(bounds =>
        Array.isArray(bounds) && bounds.length === (value.version >= 2 ? 12 : 6) &&
        bounds.every(byte => Number.isInteger(byte) && number(byte, 0, 255))));
  }
  function mapMediaRefs(theme, fn) {
    if (!theme) return theme;
    const map = (record, types) => {
      const copy = { ...record };
      for (const [key, type] of Object.entries(types)) {
        if (Object.hasOwn(copy, key)) copy[key] = fn(copy[key], type);
      }
      return copy;
    };
    const output = { ...theme, wallpaper: map(theme.wallpaper,
      { asset: theme.wallpaper?.kind === 'video' ? 'video' : 'image', poster: 'poster' }) };
    if (theme.scene) {
      output.scene = Object.fromEntries(Object.entries(theme.scene).map(([view, scene]) => [view, {
        layers: scene.layers.map(layer => map(layer, {
          asset: video(layer.asset) ? 'video' : 'art', poster: 'poster', still: 'still',
        })),
      }]));
    }
    if (theme.mascot) output.mascot = {
      ...map(theme.mascot, { still: 'still' }),
      states: map(theme.mascot.states, Object.fromEntries(states.map(state => [state, 'art']))),
    };
    return output;
  }
  function mediaRefs(theme) {
    const refs = new Set();
    mapMediaRefs(theme, id => { refs.add(id); return id; });
    return [...refs];
  }
  function validateScene(scene) {
    if (!shape(scene, ['layers']) || !Array.isArray(scene.layers) || scene.layers.length > limits.layers) return false;
    const ids = new Set();
    for (const l of scene.layers) {
      if (!shape(l, ['id', 'asset', 'fit', 'x', 'y', 'opacity', 'blur', 'blend', 'poster', 'still', 'focus']) ||
          typeof l.id !== 'string' || !layerId.test(l.id) || ids.has(l.id) ||
          typeof l.asset !== 'string' || !choices.fit.includes(l.fit) ||
          !inRange('position', l.x) || !inRange('position', l.y) ||
          !inRange('layerOpacity', l.opacity) || !inRange('layerBlur', l.blur) ||
          (l.blend !== undefined && !choices.blend.includes(l.blend)) ||
          video(l.asset) !== Object.hasOwn(l, 'poster') || l.focus !== undefined && !validFocus(l.focus)) return false;
      ids.add(l.id);
    }
    return true;
  }
  function validFocus(focus) {
    const properties = ['x', 'y', 'width', 'height'];
    return shape(focus, properties) && properties.every(key => inRange('position', focus[key])) &&
      focus.width > 0 && focus.height > 0 && focus.x + focus.width <= 100 && focus.y + focus.height <= 100;
  }
  function validFields(value, fields) {
    return Object.entries(value).every(([key, entry]) => {
      const spec = fields[key];
      if (!Object.hasOwn(fields, key)) return false;
      if (spec === hex) return typeof entry === 'string' && hex.test(entry);
      if (Array.isArray(spec)) return spec.includes(entry);
      return inRange(spec, entry) && (spec !== 'fontWeight' || Number.isInteger(entry));
    });
  }
  function validSurfaces(value) {
    return shape(value, surfaceKeys) && Object.values(value).every(style => {
      if (!shape(style, [...Object.keys(fieldSets.surface), 'border', 'shadow'])) return false;
      const { border, shadow, ...fields } = style;
      return validFields(fields, fieldSets.surface) && [ ['border', border], ['shadow', shadow] ].every(([key, part]) =>
        part === undefined || shape(part, Object.keys(fieldSets[key])) && validFields(part, fieldSets[key]));
    });
  }
  function validateV2(value) {
    const { scene, mascot, surfaces: skin, surfaceOverrides, typography } = value;
    return (scene === undefined || shape(scene, views) && Object.values(scene).every(validateScene)) &&
      (skin === undefined || validSurfaces(skin)) &&
      (surfaceOverrides === undefined || shape(surfaceOverrides, views) && Object.values(surfaceOverrides).every(validSurfaces)) &&
      (typography === undefined || shape(typography, fontRoles) && Object.values(typography).every(font =>
        shape(font, Object.keys(fieldSets.font)) && validFields(font, fieldSets.font))) &&
      (mascot === undefined || shape(mascot, ['anchor', 'align', 'x', 'y', 'size', 'states', 'still']) &&
        mascot.anchor === 'composer' && choices.align.includes(mascot.align) &&
        inRange('mascotX', mascot.x) && inRange('mascotY', mascot.y) &&
        shape(mascot.size, ['width', 'maxRatio']) && inRange('mascotWidth', mascot.size.width) &&
        inRange('mascotRatio', mascot.size.maxRatio) && shape(mascot.states, states) &&
        typeof mascot.states.idle === 'string' && typeof mascot.states.working === 'string');
  }
  function validate(value, ref = id => asset.test(id)) {
    const w = value?.wallpaper;
    const v2 = value?.schemaVersion === 2;
    const fields = ['format', 'schemaVersion', 'name', 'description', 'base', 'colors', 'radius', 'shade', 'wallpaper'];
    if (!shape(value, v2 ? [...fields, 'scene', 'mascot', 'surfaces', 'backdrops', 'surfaceOverrides', 'typography'] : fields) ||
        value.format !== format || (!v2 && value.schemaVersion !== 1) || !label(value.name, limits.name) || !value.name.trim() ||
        !label(value.description, limits.description) || !choices.base.includes(value.base) ||
        !shape(value.colors, keys) || !keys.every(key => typeof value.colors[key] === 'string' && hex.test(value.colors[key])) ||
        !choices.radius.includes(value.radius) || !inRange('shade', value.shade) ||
        !shape(w, ['kind', 'asset', 'poster', 'effect', 'strength', 'x', 'y', 'blur'])) return null;
    if (w.kind === 'none') {
      if (Object.keys(w).length !== 1) return null;
    } else {
      if (!inRange('position', w.x) || !inRange('position', w.y) || !inRange('layerBlur', w.blur)) return null;
      const fields = ['kind', 'x', 'y', 'blur'];
      if (w.kind === 'animated') {
        if (!shape(w, [...fields, 'effect', 'strength']) || !effects.includes(w.effect) || !inRange('strength', w.strength)) return null;
      } else if (w.kind === 'image') {
        if (!shape(w, [...fields, 'asset']) || typeof w.asset !== 'string') return null;
      } else if (w.kind === 'video') {
        if (!shape(w, [...fields, 'asset', 'poster']) || typeof w.asset !== 'string' || typeof w.poster !== 'string') return null;
      } else return null;
    }
    if (v2 && (!validateV2(value) || Object.hasOwn(value, 'backdrops') && !validBackdrops(value.backdrops, hasAdvanced(value)))) return null;
    let valid = true;
    const copy = mapMediaRefs(value, (id, type) => {
      valid = valid && mediaType(id, type) && ref(id, type);
      return id;
    });
    return valid ? { ...copy, name: value.name.trim(), colors: Object.fromEntries(keys.map(key => [key, value.colors[key].toLowerCase()])) } : null;
  }
  const scenes = theme => theme?.schemaVersion === 2 ? theme.scene : undefined;
  const sceneForView = (theme, view) => views.includes(view) ? scenes(theme)?.[view] : undefined;
  function hasChatBackground(theme) {
    const scene = sceneForView(theme, 'chat');
    return scene ? scene.layers.length > 0 : theme.wallpaper.kind !== 'none';
  }
  function accountTheme(theme) {
    return { format, schemaVersion: 1, name: 'Account', description: '', base: theme.base, colors: theme.colors,
      radius: theme.radius, shade: theme.shade, wallpaper: { kind: 'none' } };
  }

  const rgb = color => [1, 3, 5].map(i => Number.parseInt(color.slice(i, i + 2), 16));
  function mix(a, b, t) {
    const other = rgb(b);
    return '#' + rgb(a).map((v, i) => Math.round(v + t * (other[i] - v)).toString(16).padStart(2, '0')).join('');
  }
  function luminanceRgb(values) {
    return values.reduce((sum, v, i) => {
      const s = v / 255;
      return sum + [0.2126, 0.7152, 0.0722][i] * (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
    }, 0);
  }
  const luminance = color => luminanceRgb(rgb(color));
  const ratio = (x, y) => (Math.max(x, y) + .05) / (Math.min(x, y) + .05);
  function contrast(a, b) {
    return ratio(luminance(a), luminance(b));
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
  const unknownBackdrop = [0, 0, 0, 255, 255, 255];
  const textTarget = 4.5;
  function protectSurface(theme, view, key, surface, color, ink, pole, { parent, textRole, textOnly, advanced } = {}) {
    const channels = rgb(color);
    const { colors, backdrops } = theme;
    const scene = sceneForView(theme, view);
    const canvas = rgb(colors.canvas);
    const flat = advanced && (scene ? scene.layers.length === 0 : theme.wallpaper.kind === 'none');
    const measured = !advanced || backdrops?.version === 3 ? backdrops?.[view]?.[key] : null;
    const bounds = measured || (flat ? [...canvas, ...canvas] : unknownBackdrop);
    function interval(opacity, offset = 0) {
      const samples = [bounds.slice(offset, offset + 3), bounds.slice(offset + 3, offset + 6), canvas];
      const composite = samples.map(backdrop => channels.map((channel, i) => {
        const bg = parent ? Math.round(backdrop[i] * (1 - parent.opacity) + parent.channels[i] * parent.opacity) : backdrop[i];
        return bg * (1 - opacity) + channel * opacity;
      }));
      // Chromium quantizes the alpha blend to display pixels.
      return [Math.min(...composite.map(color => luminanceRgb(color.map(Math.floor)))),
        Math.max(...composite.map(color => luminanceRgb(color.map(Math.ceil))))];
    }
    function contrastWith(color, [low, high]) {
      const value = luminance(color);
      return ratio(value, Math.max(low, Math.min(high, value)));
    }
    function readableColor(requested, intervals, preferred = textTarget) {
      if (contrastWith(requested, intervals) >= textTarget) return requested;
      const candidates = [ink, pole].filter(endpoint => contrastWith(endpoint, intervals) >= textTarget);
      const target = candidates.some(endpoint => contrastWith(endpoint, intervals) >= preferred) ? preferred : textTarget;
      // The same polarity keeps a muted foreground visually consistent with the body text.
      for (let step = 1; step <= 100; step++) for (const endpoint of candidates) {
        const candidate = mix(requested, endpoint, step / 100);
        if (contrastWith(candidate, intervals) >= target) return candidate;
      }
      return null;
    }
    const requested = { text: colors[textRole || 'text'], muted: colors[textRole || 'muted'], shadow: 'none', opacity: surface.opacity };
    let opacity = surface.opacity;
    let backgrounds = interval(opacity);
    let text = readableColor(requested.text, backgrounds);
    // Preserve a little headroom for small, antialiased glyphs when the
    // requested muted color needs correction. It never drives opacity upward.
    let muted = readableColor(requested.muted, backgrounds, 5.2);
    const needsOpacity = !text || !muted;
    for (let step = 1; !textOnly && opacity < 1 && (!text || !muted); step++) {
      opacity = Math.min(1, Number((surface.opacity + step / 100).toFixed(12)));
      backgrounds = interval(opacity);
      text = readableColor(requested.text, backgrounds);
      muted = readableColor(requested.muted, backgrounds, 5.2);
    }
    if (!text || !muted) {
      const endpoint = contrastWith(ink, backgrounds) >= contrastWith(pole, backgrounds) ? ink : pole;
      text ||= endpoint;
      muted ||= endpoint;
    }
    const tails = interval(opacity, bounds.length === 12 ? 6 : 0);
    const residual = contrastWith(text, tails) < textTarget || contrastWith(muted, tails) < textTarget;
    if (residual && contrastWith(text, tails) > contrastWith(muted, tails)) {
      // Small glyphs are more vulnerable where a highlight happens to land
      // under a short label. Move muted ink toward the body ink without using
      // the rare highlight to raise the panel opacity.
      const candidate = mix(muted, text, 2 / 3);
      if (contrastWith(candidate, backgrounds) >= textTarget) muted = candidate;
    }
    const shadow = needsOpacity || residual ? (luminance(text) > .179 ? black : white) : 'none';
    const actual = { text, muted, shadow, opacity };
    const adjustments = Object.keys(requested).filter(field => requested[field] !== actual[field]).map(field => ({
      view, surface: key, field, requested: requested[field], actual: actual[field],
      reason: field === 'shadow' ? (needsOpacity ? 'mixed-backdrop' : 'residual-backdrop') : 'text-contrast'
    }));
    const contrast = { text: contrastWith(text, backgrounds), muted: contrastWith(muted, backgrounds) };
    const lowestContrast = Math.min(contrast.text, contrast.muted, contrastWith(text, tails), contrastWith(muted, tails));
    if (textOnly && lowestContrast < textTarget) adjustments.push({
      view, surface: key, field: 'contrast', requested: textTarget, actual: lowestContrast,
      reason: 'backdrop-contrast-limited'
    });
    return { actual, adjustments, contrast };
  }
  const rgba = (channels, opacity) => 'rgb(' + channels.join(' ') + ' / ' + opacity + ')';
  function advancedDetails(theme, ink, pole, vars, adjustments, surfaceDetails) {
    for (const view of views) {
      const details = surfaceDetails[view];
      for (const key of viewRegions(view)) {
        const surface = effectiveSurface(theme, view, key);
        const textOnly = Object.hasOwn(textRegions, key);
        const parentKey = key === 'codeBlock' ? 'assistantMessage' : key === 'userCodeBlock' ? 'userMessage' : null;
        const parent = parentKey ? {
          opacity: details[parentKey].opacity,
          channels: rgb(effectiveSurface(theme, view, parentKey).color)
        } : null;
        const result = protectSurface(theme, view, key, surface, surface.color, ink, pole, {
          parent, textOnly, advanced: true, textRole: textRegions[key] || (parentKey ? 'codeText' : undefined)
        });
        const { text, muted, shadow, opacity } = result.actual;
        const border = surface.border && { color: surface.border.color || theme.colors.text,
          opacity: surface.border.opacity ?? 1, width: surface.border.width ?? 1 };
        const drop = surface.shadow && { color: surface.shadow.color || black,
          opacity: surface.shadow.opacity ?? .2, x: surface.shadow.x ?? 0, y: surface.shadow.y ?? 4,
          blur: surface.shadow.blur ?? 12 };
        const decorations = [
          border?.width && 'inset 0 0 0 ' + border.width + 'px ' + rgba(rgb(border.color), border.opacity),
          drop && drop.x + 'px ' + drop.y + 'px ' + drop.blur + 'px ' + rgba(rgb(drop.color), drop.opacity)
        ].filter(Boolean);
        details[key] = { ...result.actual, contrast: result.contrast, vars: {
          '--theme-region-surface': rgba(rgb(surface.color), opacity),
          '--theme-region-blur': surface.blur + 'px',
          '--theme-region-ink': text,
          '--theme-region-muted': muted,
          '--theme-region-shadow': shadow === 'none' ? 'none' : '0 0 2px ' + shadow + ', 0 1px 2px ' + shadow,
          ...(surface.radius !== undefined && { '--theme-region-radius': surface.radius + 'px' }),
          ...(border && { '--theme-region-border': 'transparent' }),
          ...((border || drop) && { '--theme-region-decoration': decorations.join(', ') || 'none' })
        } };
        adjustments.push(...result.adjustments);
      }
    }
    for (const role of fontRoles) {
      const font = theme.typography?.[role];
      if (!font) continue;
      if (font.family) vars['--theme-font-' + role] = fonts[font.family];
      if (font.scale !== undefined) vars['--theme-font-' + role + '-scale'] = font.scale;
      if (font.weight !== undefined) vars['--theme-font-' + role + '-weight'] = font.weight;
    }
  }
  function resolve(config) {
    const theme = validate(config);
    if (!theme) return null;
    const { colors: c, wallpaper: w } = theme;
    const light = theme.base === 'light';
    const pole = light ? white : black;
    const ink = light ? black : white;
    const v2 = theme.schemaVersion === 2;
    const advanced = hasAdvanced(theme);
    const canvas = v2 ? c.canvas : mix(light ? '#f4f3ee' : '#0a101a', c.canvas, .22);
    const rail = v2 ? c.rail : mix(light ? '#ecece8' : '#0c1320', c.rail, .24);
    const card = v2 ? c.card : mix(light ? '#f7f6f2' : '#192538', c.card, .24);
    const code = v2 ? c.code : mix(pole, c.code, .27);
    const glass = w.kind !== 'none' && (!v2 || views.some(view => !sceneForView(theme, view)));
    const baseOpacity = glass ? Math.min(.25, (1 - theme.shade) * .625) : 0;
    const chatOpacity = Math.min(.28, baseOpacity * .7);
    const control = mix(canvas, card, .6);
    const hover = mix(card, ink, .06);
    const screens = [canvas, rail, card, code, control, hover, mix(canvas, ink, baseOpacity)];
    const endpointFor = bg => contrast(ink, bg) >= 4.5 ? ink : pole;
    const readable = (color, surfaces = screens) => {
      const tuned = tune(color, surfaces, 4.5, ink);
      return v2 && contrast(tuned, surfaces[0]) < 4.5 ?
        tune(color, [surfaces[0]], 4.5, endpointFor(surfaces[0])) : tuned;
    };
    const text = readable(c.text), muted = readable(c.muted);
    const accent = readable(c.accent);
    const fill = mix(accent, ink, .18);
    const fillHover = mix(fill, ink, .14);
    const buttonInk = tune(pole, [fill, fillHover], 4.5, pole);
    const danger = mix(card, c.danger, .12);
    const warning = mix(card, c.warning, .12);
    const success = mix(card, c.success, .12);
    const vars = {}, adjustments = [], surfaceDetails = { home: {}, chat: {} };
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
    if (v2) {
      if (advanced || theme.backdrops) {
        put(text, 'theme-control-ink');
        put(muted, 'theme-control-muted');
      }
      for (const view of views) if (sceneForView(theme, view)) {
        put('1', 'theme-scene-' + view + '-opacity');
      }
      const backgrounds = { rail, card, composer: control };
      const visibleScene = views.some(view => sceneForView(theme, view)?.layers.length);
      if (advanced) {
        for (const key of surfaces) put(backgrounds[key], 'theme-surface-' + key);
        advancedDetails(theme, ink, pole, vars, adjustments, surfaceDetails);
        put(tune(c.text, [card], textTarget, endpointFor(card)), 'theme-protected-ink');
        put(tune(c.muted, [card], textTarget, endpointFor(card)), 'theme-protected-muted');
        put(tune(c.text, [hover], textTarget, endpointFor(hover)), 'theme-protected-hover-ink');
        put(tune(c.muted, [hover], textTarget, endpointFor(hover)), 'theme-protected-hover-muted');
        put(tune(c.danger, [danger], textTarget, endpointFor(danger)), 'theme-protected-error-ink');
        put(tune(c.text, [control], textTarget, endpointFor(control)), 'theme-protected-field-ink');
        put(tune(c.muted, [control], textTarget, endpointFor(control)), 'theme-protected-field-muted');
        put(tune(control, [control], textTarget, endpointFor(control)), 'theme-protected-disabled-field-ink');
      }
      for (const key of advanced ? [] : surfaces) {
        const surface = theme.surfaces?.[key] || (visibleScene ? { opacity: .86, blur: 8 } : null);
        if (!surface) continue;
        const bg = backgrounds[key];
        const channels = rgb(bg);
        if (theme.backdrops) {
          // Keep the family flag for legacy selectors. Each visible region gets
          // its own colors and opacity from the current view's result.
          put(bg, 'theme-surface-' + key);
          for (const view of views) for (const region of regions[key]) {
            if (view === 'chat' ? region === 'homeCard' : ['userMessage', 'assistantMessage'].includes(region)) continue;
            const result = protectSurface(theme, view, region, surface, bg, ink, pole);
            const { text, muted, shadow, opacity } = result.actual;
            surfaceDetails[view][region] = { ...result.actual, contrast: result.contrast, vars: {
              '--theme-region-surface': 'rgb(' + channels.join(' ') + ' / ' + opacity + ')',
              '--theme-region-blur': surface.blur + 'px',
              '--theme-region-ink': text,
              '--theme-region-muted': muted,
              '--theme-region-shadow': shadow === 'none' ? 'none' : '0 0 2px ' + shadow + ', 0 1px 2px ' + shadow
            } };
            adjustments.push(...result.adjustments);
          }
          continue;
        }
        const surfaceInk = tune(c.text, [bg], 4.5, endpointFor(bg));
        // Prefer the shared ink whenever it can be used on this surface.
        const foreground = contrast(text, bg) >= 4.5 ? text : surfaceInk;
        const textLuminance = luminance(foreground);
        const readableSurface = opacity => [0, 255].every(endpoint => {
          const composite = channels.map(channel => endpoint + (channel - endpoint) * opacity);
          return ratio(textLuminance, luminanceRgb(composite)) >= 4.5 &&
            ratio(textLuminance, luminanceRgb(composite.map(Math.round))) >= 4.5;
        });
        let opacity = surface.opacity;
        while (opacity < 1 && !readableSurface(opacity)) {
          opacity = Math.min(1, Math.round((opacity + .01) * 1000) / 1000);
        }
        put('rgb(' + channels.join(' ') + ' / ' + opacity + ')', 'theme-surface-' + key);
        put(foreground, 'theme-surface-' + key + '-ink');
        put(opacity.toString(), 'theme-surface-' + key + '-opacity');
        put(surface.blur + 'px', 'theme-surface-' + key + '-blur');
      }
      if (visibleScene) {
        put(card, 'theme-run-status-bg');
        put(tune(c.text, [card], 4.5, endpointFor(card)), 'theme-run-status-ink');
      }
    }
    return { vars, color: canvas, polarity: light ? 'light' : 'sea',
      ...(advanced || theme.backdrops ? { adjustments, surfaceDetails } : {}), ...(advanced && { advanced }) };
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
  root.StarportThemeEngine = Object.freeze({ format, effects, keys, official, asset, validate, resolve, contrast,
    luminance, mix, sample, scenes, sceneForView, hasChatBackground, mediaRefs, mapMediaRefs, accountTheme, video,
    describeSchema, ranges, regions, withoutBackdrops, surfaceFamily, surfaceColor, luminanceRgb, limits, surfaceKeys, viewRegions, hasAdvanced, effectiveSurface, layerPlacement });
})(globalThis);
