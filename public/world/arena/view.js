import { rigTransform } from '../engine/rig.js';
import { ARENA_W, ARENA_H, COLUMNS } from './physics.js';
import { modalText as t } from '../shell/world-modal.js';

const svgNS = 'http://www.w3.org/2000/svg';
const paths = {
  up: 'm5 15 7-7 7 7', down: 'm5 9 7 7 7-7', left: 'm15 5-7 7 7 7', right: 'm9 5 7 7-7 7',
  jump: 'M4 19h16M12 15V4m-4 4 4-4 4 4', dash: 'm5 6 6 6-6 6m7-12 6 6-6 6',
  attack: 'm5 19 7-7m-4 8-4-4m5-3 9-9 3-1-1 3-9 9',
  skill: 'm12 3 3 6 6 3-6 3-3 6-3-6-6-3 6-3Z', ultimate: 'M3 17 17 3M7 21 21 7M3 10l7-7',
  dodge: 'M19 6a8 8 0 1 0 1 10M19 3v5h-5',
};
const labels = { up: '上', down: '下', left: '左', right: '右', jump: '跳', dash: '冲刺',
  attack: '普攻', skill: '小招', ultimate: '大招', dodge: '闪避' };
const styleColors = { water: '#63cfe9', fire: '#ff946b', page: '#e9c475', star: '#bcb0ff' };
const isImage = image => !!image?.naturalWidth;

function node(doc, tag, classes, text) {
  const element = doc.createElement(tag);
  if (classes) element.className = classes;
  if (text) element.textContent = text;
  return element;
}

function icon(doc, action) {
  const svg = doc.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.65');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const path = doc.createElementNS(svgNS, 'path');
  path.setAttribute('d', paths[action]);
  svg.append(path);
  return svg;
}

export function loadArenaArt(art = {}, signal, onReady, ImageClass = globalThis.Image) {
  const refs = { image: art.image, rig: art.rig, rigAssets: art.rigAssets, nativeFacing: art.nativeFacing, faces: {} };
  function load(src, apply) {
    if (!src || !ImageClass) return;
    const image = new ImageClass();
    const cleanup = () => {
      image.onload = image.onerror = null;
      signal?.removeEventListener('abort', abort);
    };
    const abort = () => { cleanup(); image.removeAttribute('src'); };
    image.onload = () => {
      cleanup();
      if (!signal?.aborted) { apply(image); onReady?.(); }
    };
    image.onerror = cleanup;
    signal?.addEventListener('abort', abort, { once: true });
    image.src = src;
  }
  if (!isImage(refs.image)) load(art.idleSrc, image => { refs.image = image; });
  load(art.portrait, image => { refs.portrait = image; });
  load(art.happySrc, image => { refs.faces.happy = image; });
  for (const [slot, src] of Object.entries(art.expressions ?? {})) {
    if (slot !== 'happy') load(src, image => { refs.faces[slot] = image; });
  }
  return refs;
}

export function createArenaView(scope, companion, profile, mapping, handlers) {
  const doc = scope.mount.ownerDocument;
  const root = node(doc, 'div', 'arena-view');
  const hud = node(doc, 'div', 'arena-hud');
  const controls = node(doc, 'div', 'arena-controls');
  const dialogue = node(doc, 'p', 'arena-dialogue');
  dialogue.setAttribute('aria-live', 'polite');
  const sheet = node(doc, 'div', 'arena-sheet');
  const card = node(doc, 'section', 'arena-card sp-card');
  const portrait = node(doc, 'img');
  portrait.alt = '';
  portrait.hidden = true;
  const placeholder = icon(doc, 'skill');
  placeholder.style.width = placeholder.style.height = '64px';
  const art = node(doc, 'div');
  art.append(portrait, placeholder);
  const details = node(doc, 'div');
  const title = node(doc, 'h2'), meta = node(doc, 'p', 'arena-meta');
  const line = node(doc, 'p'), preview = node(doc, 'p', 'arena-detail');
  const receipt = node(doc, 'p', 'arena-detail');
  receipt.setAttribute('role', 'status');
  const modes = node(doc, 'div', 'arena-modes');
  const fighterBar = name => {
    const group = node(doc, 'div', 'arena-fighter');
    const health = node(doc, 'progress');
    health.setAttribute('aria-label', t('{name}体力', { name }));
    const status = node(doc, 'small');
    group.append(node(doc, 'strong', '', name), health, status);
    return { group, health, status };
  };
  const player = fighterBar(t('你')), rival = fighterBar(companion.name), timer = node(doc, 'output');
  hud.append(player.group, timer, rival.group);
  const button = (text, fn, classes) => {
    const el = node(doc, 'button', 'sp-btn' + (classes ? ' ' + classes : ''), text);
    el.type = 'button';
    el.addEventListener('click', fn, { signal: scope.signal });
    return el;
  };
  const modeButtons = ['轻松切磋', '认真过招'].map((name, index) =>
    button(t(name), () => handlers.mode(!!index)));
  modes.append(...modeButtons);
  const start = button(t('开始切磋'), handlers.start, 'arena-primary primary-button');
  const practice = button(t('继续陪练（不计羁绊）'), handlers.practice);
  const leave = button(t('返回客厅'), handlers.leave);
  const actions = node(doc, 'div', 'arena-actions');
  actions.append(start, practice, leave);
  function help(short = false) {
    const box = node(doc, 'div', 'arena-help');
    const preferred = action => t(mapping.labels[action][0]);
    const list = short ? [
      [t('移动'), ['up', 'left', 'down', 'right'].map(preferred).join(' ')],
      ...['jump', 'dash', 'attack', 'skill', 'ultimate', 'dodge'].map(key => [t(labels[key]), preferred(key)]),
    ] : Object.entries(mapping.labels).map(([key, values]) => [t(labels[key]), values.map(v => t(v)).join('/') +
      (key === 'attack' ? '/' + t('左键') : key === 'dodge' ? '/' + t('右键') : '')]);
    for (const [label, keys] of list) {
      const item = node(doc, 'span', '', label + ' ');
      item.append(node(doc, 'kbd', '', keys));
      box.append(item);
    }
    return box;
  }
  const touch = node(doc, 'div', 'arena-touch');
  const held = new Map();
  for (const actions of [['up', 'left', 'down', 'right'], ['jump', 'dash', 'dodge', 'attack', 'skill', 'ultimate']]) {
    const group = node(doc, 'div', 'arena-touch-group');
    for (const action of actions) {
      const control = button('', event => { if (!event.detail && !event.pointerType) handlers.press(action); });
      control.dataset.action = action;
      control.setAttribute('aria-label', t(labels[action]));
      control.append(icon(doc, action));
      control.addEventListener('pointerdown', event => {
        if (event.button !== 0 || !handlers.press(action)) return;
        event.preventDefault();
        held.set(event.pointerId, control);
        control.toggleAttribute('data-held', true);
        control.setPointerCapture?.(event.pointerId);
      }, { signal: scope.signal });
      for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
        control.addEventListener(name, event => {
          if (held.delete(event.pointerId)) control.removeAttribute('data-held');
        }, { signal: scope.signal });
      }
      group.append(control);
    }
    touch.append(group);
  }
  controls.append(help(), touch);
  const keys = help(true);
  details.append(title, meta, line, preview, modes, keys, receipt, actions);
  card.append(art, details);
  sheet.append(card);
  root.append(hud, controls, dialogue, sheet);
  scope.mount.append(root);
  const set = (el, text) => { if (el.textContent !== text) el.textContent = text; };
  return {
    root, receipt, start,
    mode(spirited) { modeButtons.forEach((el, i) => el.setAttribute('aria-pressed', String(!!i === spirited))); },
    portrait(image) {
      portrait.hidden = !isImage(image);
      placeholder.toggleAttribute('hidden', !portrait.hidden);
      if (image?.src && portrait.src !== image.src) portrait.src = image.src;
    },
    say(text) { set(line, text); set(dialogue, companion.name + ' · ' + text); },
    show(phase, { heading = companion.name, detail = '', action = '', blocked = false } = {}) {
      root.dataset.phase = phase;
      sheet.hidden = phase === 'playing';
      hud.hidden = phase === 'invite';
      dialogue.hidden = phase !== 'playing';
      controls.hidden = phase !== 'playing';
      modes.hidden = keys.hidden = preview.hidden = phase !== 'invite';
      meta.hidden = phase !== 'invite' && phase !== 'result';
      receipt.hidden = phase !== 'result';
      start.hidden = !action;
      start.disabled = blocked;
      practice.hidden = phase !== 'unavailable';
      practice.disabled = blocked;
      leave.hidden = !['unavailable', 'paused', 'result'].includes(phase);
      set(start, action);
      set(title, heading);
      set(meta, t('羁绊 Lv.{level}', { level: companion.level }));
      set(preview, phase === 'invite' ? t(profile.skill) + ' / ' + t(profile.ultimate) : detail);
      if (detail) preview.hidden = false;
    },
    hud(combat) {
      const seconds = Math.floor(combat.activePlayMs / 1000);
      set(timer, Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0'));
      for (const [bar, actor] of [[player, combat.player], [rival, combat.rival]]) {
        if (bar.health.max !== actor.maxHp) bar.health.max = actor.maxHp;
        if (bar.health.value !== actor.hp) bar.health.value = actor.hp;
        set(bar.status, bar === player ? (actor.energy >= 100 ? t('星轨就绪') : t('星能 {count}', { count: actor.energy })) +
          (actor.skillCooldown > 0 ? ' · ' + t('小招 {seconds}', { seconds: Math.ceil(actor.skillCooldown) }) : '') : actor.shield > 0 ? t('书页护盾') : '');
      }
    },
    touchMove() { return new Set([...held.values()].map(el => el.dataset.action)); },
    releasePointers() {
      for (const [id, el] of held) {
        el.removeAttribute('data-held');
        if (el.hasPointerCapture?.(id)) el.releasePointerCapture(id);
      }
      held.clear();
    },
  };
}

export function arenaCamera(width, height, touch) {
  const top = touch ? 80 : 51, bottom = touch ? 108 : 74;
  const scale = Math.max(.001, Math.min((width - 12) / ARENA_W, (height - top - bottom) / ARENA_H));
  const x = (width - ARENA_W * scale) / 2, y = top + (height - top - bottom - ARENA_H * scale) / 2;
  return { x, y, scale, toWorld(point) { return { x: (point.x - x) / scale, y: (point.y - y) / scale }; } };
}

function ellipse(ctx, x, y, rx, ry) {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
}
function line(ctx, x, y, dx, dy) {
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + dx, y + dy); ctx.stroke();
}
function diamond(ctx, x, y, size) {
  ctx.beginPath();
  ctx.moveTo(x - size, y); ctx.lineTo(x, y - size); ctx.lineTo(x + size, y);
  ctx.lineTo(x, y + size); ctx.closePath();
}
function stage(ctx, theme, evening) {
  const grad = ctx.createLinearGradient(0, 0, ARENA_W, ARENA_H);
  grad.addColorStop(0, theme.paper); grad.addColorStop(1, theme.panel);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, ARENA_W, ARENA_H);
  ctx.fillStyle = theme.ink;
  ctx.globalAlpha = evening ? .15 : .02;
  ctx.fillRect(0, 0, ARENA_W, ARENA_H);
  ctx.globalAlpha = .28;
  ctx.strokeStyle = theme.line;
  ctx.lineWidth = 2;
  for (let x = 32; x < ARENA_W; x += 64) line(ctx, x, 0, 0, ARENA_H);
  for (let y = 32; y < ARENA_H; y += 64) line(ctx, 0, y, ARENA_W, 0);
  ctx.strokeStyle = theme.accent;
  ctx.beginPath();
  for (const [i, point] of [[84, 36], [ARENA_W - 84, 36], [ARENA_W - 36, 84],
    [ARENA_W - 36, ARENA_H - 84], [ARENA_W - 84, ARENA_H - 36], [84, ARENA_H - 36],
    [36, ARENA_H - 84], [36, 84]].entries()) {
    if (!i) ctx.moveTo(...point);
    else ctx.lineTo(...point);
  }
  ctx.closePath(); ctx.stroke();
  ellipse(ctx, ARENA_W / 2, ARENA_H / 2, 298, 173); ctx.stroke();
  ellipse(ctx, ARENA_W / 2, ARENA_H / 2, 311, 186); ctx.stroke();
  diamond(ctx, ARENA_W / 2, ARENA_H / 2, 22); ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = theme.line;
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, ARENA_W - 4, ARENA_H - 4);
}
function pillar(ctx, box, theme) {
  const { x, y, w, h } = box;
  ctx.fillStyle = theme.ink; ctx.globalAlpha = .15;
  ellipse(ctx, x + w / 2 + 9, y + h, w * .85, 22); ctx.fill();
  ctx.globalAlpha = 1;
  ctx.fillStyle = theme.line;
  ctx.fillRect(x, y - 35, w, h + 35);
  ctx.fillStyle = theme.panel; ctx.strokeStyle = theme.ink; ctx.lineWidth = 2;
  ctx.fillRect(x + 4, y - 35, w - 8, h); ctx.strokeRect(x + 4, y - 35, w - 8, h);
  ctx.strokeStyle = theme.line;
  ctx.strokeRect(x + 12, y - 23, w - 24, h - 24);
  diamond(ctx, x + w / 2, y + 16, 12); ctx.stroke();
  ctx.strokeStyle = theme.accent;
  line(ctx, x + 13, y + h - 13, w - 26, 0);
}
function effect(ctx, area, color, motion) {
  ctx.save();
  ctx.translate(area.x, area.y);
  ctx.rotate(Math.atan2(area.dy, area.dx));
  ctx.strokeStyle = ctx.fillStyle = color;
  const warning = area.phase === 'warn';
  ctx.globalAlpha = warning ? .80 : .9;
  ctx.lineWidth = warning ? 3 : 5;
  if (warning) ctx.setLineDash([12, 9]);
  const { radius, type } = area;
  if (warning && area.length || type === 'beam') {
    const length = area.length;
    ctx.globalAlpha = warning ? .20 : motion ? .65 : .45;
    ctx.fillRect(0, -radius, length, radius * 2);
    ctx.globalAlpha = .92;
    ctx.strokeRect(0, -radius, length, radius * 2);
    if (!warning) line(ctx, 0, 0, length, 0);
  } else if (type === 'charge' && !warning) {
    ctx.beginPath();
    ctx.moveTo(-154, -24); ctx.quadraticCurveTo(-66, -58, 14, -24);
    ctx.quadraticCurveTo(64, 0, 14, 24); ctx.quadraticCurveTo(-66, 58, -154, 24);
    ctx.quadraticCurveTo(-55, 5, -154, -24);
    ctx.globalAlpha = motion ? .48 : .32;
    ctx.fill(); ctx.globalAlpha = .94; ctx.stroke();
    line(ctx, -170, 0, 114, 0);
  } else if (type === 'slash' || type === 'arc' || type === 'wave') {
    ctx.beginPath();
    if (type === 'wave') {
      for (const offset of [0, -25, -52]) {
        ctx.moveTo(offset, -radius);
        ctx.ellipse(offset, 0, 46, radius, 0, -1.55, 1.55);
      }
    } else ctx.arc(0, 0, radius, -1.22, 1.22);
    ctx.stroke();
    if (!warning) {
      ctx.globalAlpha *= .29;
      ctx.lineWidth = 14;
      ctx.stroke();
    }
  } else {
    ellipse(ctx, 0, 0, radius, radius); ctx.stroke();
    ctx.globalAlpha = .36;
    ellipse(ctx, 0, 0, radius * .72, radius * .72); ctx.stroke();
    for (let i = 0; i < 4; i++) {
      ctx.rotate(Math.PI / 2);
      diamond(ctx, radius, 0, 10); ctx.stroke();
    }
  }
  ctx.restore();
}
function drawActor(ctx, actor, art, theme, motion, tick, face) {
  const z = actor.jump ? Math.sin((1 - actor.jump / .42) * Math.PI) * 53 : 0;
  ctx.fillStyle = theme.ink;
  ctx.globalAlpha = .16;
  ellipse(ctx, actor.x, actor.y, 29, 10); ctx.fill();
  ctx.globalAlpha = 1;
  const mood = art.faces?.[face];
  const visual = { ...actor, z, breathPhase: tick / 35, arcade: true,
    landSquash: actor.stun && motion ? .055 : 0 };
  const rig = !isImage(mood) && art.rig && rigTransform(art.rig, art.rigAssets, visual, motion);
  if (rig) {
    for (const layer of rig.layers) {
      ctx.save();
      ctx.transform(...layer.matrix);
      ctx.drawImage(layer.asset.image, 0, 0, layer.asset.width, layer.asset.height);
      ctx.restore();
    }
  } else {
    const image = isImage(mood) ? mood : isImage(art.image) ? art.image : art.portrait;
    ctx.save();
    const bob = motion && actor.moveBlend ? Math.sin(actor.walkPhase) * 3 : 0;
    ctx.translate(actor.x, actor.y - z - bob);
    if (isImage(image)) {
      const height = 141;
      const width = Math.min(135, height * image.naturalWidth / image.naturalHeight);
      const resolvedHeight = width * image.naturalHeight / image.naturalWidth;
      ctx.scale(actor.facing * (art.nativeFacing ?? 1), 1);
      const standee = !art.rig && image === art.portrait;
      if (standee) {
        ctx.beginPath();
        ctx.roundRect(-width / 2, -resolvedHeight, width, resolvedHeight, 10);
        ctx.clip();
      }
      ctx.drawImage(image, -width / 2, -resolvedHeight, width, resolvedHeight);
      if (standee) {
        ctx.strokeStyle = theme.accent;
        ctx.lineWidth = 4;
        ctx.stroke();
      }
    } else {
      ctx.fillStyle = theme.panel; ctx.strokeStyle = theme.accent; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.roundRect(-29, -111, 58, 109, 26); ctx.fill(); ctx.stroke();
      diamond(ctx, 0, -69, 15); ctx.stroke();
      line(ctx, -12, -42, 24, 0);
    }
    ctx.restore();
  }
  if (actor.alert || actor.glow || actor.slip || face) {
    ctx.strokeStyle = actor.slip ? styleColors.star : theme.accent;
    ctx.lineWidth = actor.alert ? 4 : 3;
    const y = actor.y - z - 120;
    if (face === 'happy' || face === 'proud') {
      ctx.beginPath(); ctx.arc(actor.x, y - 4, 10, .15, Math.PI - .15); ctx.stroke();
      line(ctx, actor.x - 5, y - 6, 0, 2); line(ctx, actor.x + 5, y - 6, 0, 2);
    } else if (face === 'surprise' && !actor.alert) {
      line(ctx, actor.x, y - 13, 0, 13); ellipse(ctx, actor.x, y + 6, 1.8, 1.8); ctx.stroke();
    } else if (face === 'pout' && !actor.alert) {
      line(ctx, actor.x - 8, y - 5, 4, 3); line(ctx, actor.x + 8, y - 5, -4, 3);
      line(ctx, actor.x - 3, y + 6, 6, 0);
    } else { diamond(ctx, actor.x, y, actor.alert ? 9 : 6); ctx.stroke(); }
  }
  if (actor.shield) {
    ctx.strokeStyle = styleColors.page;
    ctx.lineWidth = 3;
    for (let i = 0; i < 3; i++) {
      const angle = (motion ? tick * .052 : 0) + i * Math.PI * 2 / 3;
      const x = actor.x + Math.cos(angle) * 57, y = actor.y - 50 + Math.sin(angle) * 30;
      ctx.save(); ctx.translate(x, y); ctx.rotate(angle);
      ctx.strokeRect(-10, -15, 20, 30); line(ctx, -5, -5, 10, 0); line(ctx, -5, 1, 10, 0); ctx.restore();
    }
  }
}

export function renderArena(ctx, viewport, camera, combat, art, theme, profile, motion, evening, face) {
  const { width, height, dpr } = viewport;
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = evening ? theme.panel : theme.paper;
  ctx.fillRect(0, 0, width, height);
  ctx.translate(camera.x, camera.y);
  ctx.scale(camera.scale, camera.scale);
  ctx.beginPath(); ctx.rect(0, 0, ARENA_W, ARENA_H); ctx.clip();
  const shake = motion ? combat.shake : 0;
  stage(ctx, theme, evening);
  ctx.translate(Math.sin(combat.ticks * 3) * shake, Math.cos(combat.ticks * 4) * shake * .6);
  const colorFor = item => styleColors[item.style] || (item.owner === combat.rival ? profile.color : null) || theme.accent;
  for (const item of combat.pools.zones.items) if (item.active) effect(ctx, item, colorFor(item), motion);
  for (const item of combat.pools.trails.items) {
    if (!item.active) continue;
    ctx.fillStyle = theme.accent; ctx.globalAlpha = item.life * .95;
    ellipse(ctx, item.x, item.y - 12, 17, 26); ctx.fill();
  }
  ctx.globalAlpha = 1;
  const actors = [combat.player, combat.rival].map((actor, i) => ({ y: actor.y, actor, art: art[i] }));
  for (const item of [...actors, ...COLUMNS.map(box => ({ y: box.y + box.h, box }))].sort((a, b) => a.y - b.y)) {
    if (item.box) pillar(ctx, item.box, theme);
    else drawActor(ctx, item.actor, item.art, theme, motion, combat.ticks, item.actor === combat.rival ? face : '');
  }
  for (const item of combat.pools.shots.items) {
    if (!item.active) continue;
    ctx.strokeStyle = colorFor(item); ctx.lineWidth = 3;
    if (item.style === 'star') diamond(ctx, item.x, item.y - 29, item.radius);
    else ellipse(ctx, item.x, item.y - 29, item.radius, item.radius);
    ctx.fillStyle = theme.paper; ctx.fill(); ctx.stroke();
  }
  for (const item of combat.pools.particles.items) {
    if (!item.active) continue;
    ctx.strokeStyle = colorFor(item); ctx.globalAlpha = Math.min(.84, item.life * 2);
    diamond(ctx, item.x, item.y, 4); ctx.stroke();
  }
  ctx.textAlign = 'center'; ctx.font = 'bold 29px system-ui, sans-serif'; ctx.lineWidth = 5;
  for (const item of combat.pools.text.items) {
    if (!item.active) continue;
    ctx.globalAlpha = Math.min(1, item.life * 3);
    ctx.fillStyle = theme.ink; ctx.strokeStyle = theme.paper;
    ctx.strokeText(item.text, item.x, item.y); ctx.fillText(item.text, item.x, item.y);
  }
  ctx.restore();
}
