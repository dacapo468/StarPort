import { memoryStage } from './memory-stage.js';
import { isWorldEnglish } from './world-modal.js';
import { BOND_ACTION_LEVELS, BOND_DISCOVERIES, BOND_LEVELS, BOND_MEMORY_CLUES, MEMORY_PHASES, MEMORY_WEATHER, canCollectMemory, isExclusiveMemory, memoryBase } from '../engine/bond-pack.js';

const node = (tag, text) => Object.assign(document.createElement(tag), { textContent: text ?? '' });
const interpolate = (text, values) =>
  text.replace(/\{(\w+)\}/g, (match, key) => values?.[key] ?? match);
const directions = [
  '摸头、问候、拍背安慰与口袋道具', '完工击掌、分享饭团、踩两拍与专属道具回忆', '同频听歌与多人游戏',
  '贴贴与主动反摸头', '专属动作、邀约、沙发邀坐与深夜早睡提醒',
];
const dodgeNames = {
  gentle: '轻声打趣', chill: '随意一笑', clingy: '委屈抽泣',
  tsundere: '红脸转身', energetic: '笑着追来', cool: '若无其事',
};
const dailySources = [
  ['cowork', '共事'], ['presence', '陪伴'], ['interaction', '互动'], ['minigame', '小游戏'],
];

export function bondTodaySources(bond, t = text => text) {
  const list = node('dl');
  list.className = 'bond-today-sources';
  list.setAttribute('aria-label', t('今日羁绊来源'));
  for (const [key, label] of dailySources) {
    const item = node('div');
    item.append(node('dt', t(label)), node('dd', bond?.todayBuckets?.[key] ?? 0));
    list.append(item);
  }
  return list;
}

function silhouette(found) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', found ? 'm5 12 4 4 10-10' : 'M8 9a4 4 0 1 1 8 0 4 4 0 0 1-8 0Zm-3 11v-1a7 4 0 0 1 14 0v1Z');
  svg.append(path);
  return svg;
}

export function bondRules(t = interpolate, bond) {
  const container = node('div');
  container.className = 'bond-rules';
  container.append(node('p', t('共事、同屏陪伴、日常互动和内置小游戏可累积羁绊。')),
    node('p', t('每日共享 {cap} 点上限，任一途径均可拿满。里程碑奖励另计。', { cap: bond?.dailyCap ?? 70 })));
  if (bond) container.append(bondTodaySources(bond, t));
  const stages = node('ol');
  BOND_LEVELS.forEach(({ level, name, points }, index) => {
    stages.append(node('li', 'Lv.' + level + ' ' + t(name) + ' · ' + points + ' ' + t('点') + ' · ' + t(directions[index])));
  });
  container.append(stages);
  return container;
}

function memoryDate(value) {
  const date = new Date(value ?? NaN);
  return Number.isFinite(date.getTime()) ? date.toLocaleString(
    isWorldEnglish() ? 'en' : 'zh-CN', { dateStyle: 'medium', timeStyle: 'short' }) : '';
}

function memoryDetail({ key, saved, detail, t, stageOptions, close }) {
  const [title, , , condition] = BOND_DISCOVERIES[key];
  const panel = node('section');
  panel.className = 'bond-memory-detail';
  panel.setAttribute('aria-label', t(title));
  const heading = node('header');
  const copy = node('div');
  copy.append(node('h4', t(title)));
  const dodgeName = key === 'dodge' && dodgeNames[saved.split(':')[1]];
  if (dodgeName) copy.append(node('small', t(dodgeName)));
  if (isExclusiveMemory(key)) copy.append(node('small', t('角色专属')));
  const back = node('button', t('返回图鉴'));
  back.className = 'bond-memory-back';
  back.type = 'button';
  back.onclick = close;
  heading.append(copy, back);

  const media = node('div');
  media.className = 'bond-memory-media';
  const date = memoryDate(detail?.discoveredAt);
  const stage = memoryStage(key, { ...stageOptions, detail, saved }, t);
  media.append(stage);

  const facts = node('dl');
  facts.className = 'bond-memory-facts';
  for (const [label, value] of [
    ['首次收录时间', date], ['地点', (detail?.locationName || detail?.roomName) && t(detail.locationName || detail.roomName)],
    ['星球时段', [MEMORY_PHASES[detail?.timePhase] && t(MEMORY_PHASES[detail.timePhase]), detail?.planetTime].filter(Boolean).join(' · ')],
    ['天气', MEMORY_WEATHER[detail?.weather] && t(MEMORY_WEATHER[detail.weather])],
    ['触发条件', t(condition)],
    ['首次收录奖励', detail?.rewardPoints ? t('+{points} 点，不占每日上限', { points: detail.rewardPoints }) : t('未记录')],
  ]) facts.append(node('dt', t(label)), node('dd', value || t('未记录')));
  panel.append(heading, media);
  if (detail?.quote) panel.append(node('blockquote', detail.quote));
  panel.append(facts);
  return { panel, back, stage };
}

function memoryPhotos(bond, t) {
  const photos = node('details');
  photos.className = 'bond-memory-album';
  const list = node('ul');
  const rows = bond?.memoryPhotos ?? (bond?.discoveries ?? []).map(saved =>
    ({ ...bond.discoveryDetails?.[saved], key: memoryBase(saved) }));
  for (const detail of rows) {
    if (typeof detail.snapshot !== 'string' || !/^memory_[0-9a-f-]+\.(?:webp|png)$/.test(detail.snapshot)) continue;
    const row = node('li');
    const photo = node('figure');
    photo.className = 'bond-memory-photo';
    const frame = node('div');
    frame.className = 'bond-memory-photo-frame';
    const image = node('img');
    image.loading = 'lazy';
    image.src = '/api/intimacy/asset?file=' + encodeURIComponent(detail.snapshot);
    const title = t(BOND_DISCOVERIES[detail.key]?.[0] ?? '现场照片');
    image.alt = title;
    image.addEventListener('error', () => frame.replaceChildren(node('span', t('照片暂不可用'))), { once: true });
    frame.append(image);
    const stamp = [title, memoryDate(detail.discoveredAt), (detail.locationName || detail.roomName) && t(detail.locationName || detail.roomName)].filter(Boolean).join(' · ');
    photo.append(frame, node('figcaption', stamp));
    row.append(photo);
    list.append(row);
  }
  photos.hidden = !list.children.length;
  photos.append(node('summary', t('现场照片')), list);
  return photos;
}

export function bondMemories(bond, { t = interpolate, collected, portrait, initialKey, onSelect, stageOptions,
  identity = bond?.identity, personality = bond?.personality } = {}) {
  const container = node('div');
  container.className = 'bond-memories';
  const heading = node('h3', t('回忆图鉴'));
  const list = node('ul');
  list.setAttribute('aria-label', t('回忆图鉴'));
  container.append(heading, list);
  const photos = memoryPhotos(bond, t);
  container.append(photos);
  const hasPhotos = !photos.hidden;
  const collectedByKey = new Map();
  for (const item of bond?.discoveries ?? []) {
    const base = memoryBase(item);
    const previous = collectedByKey.get(base);
    if (!previous || (bond.discoveryDetails?.[item]?.discoveredAt || '') <
        (bond.discoveryDetails?.[previous]?.discoveredAt || '')) collectedByKey.set(base, item);
  }
  let open;
  function closeMemory() {
    if (!open) return false;
    const { panel, trigger, stage } = open;
    stage.dispose?.();
    open = null;
    panel.remove();
    heading.hidden = list.hidden = false;
    photos.hidden = !hasPhotos;
    onSelect?.(null);
    trigger.focus();
    return true;
  }
  container.closeMemory = closeMemory;
  container.addEventListener('keydown', event => {
    if (event.key === 'Escape' && closeMemory()) {
      event.preventDefault();
      event.stopPropagation();
    }
  });
  let found = 0;
  let restore;
  for (const [key, [title, hint, , , points]] of Object.entries(BOND_DISCOVERIES)) {
    if (!canCollectMemory(key, identity, personality)) continue;
    const saved = collectedByKey.get(key);
    const row = node('li');
    row.dataset.found = String(Boolean(saved));
    if (saved) {
      found++;
      const trigger = node('button');
      trigger.type = 'button';
      trigger.className = 'bond-memory-open';
      trigger.append(silhouette(true), node('span', t(title)));
      trigger.onclick = (focus = true) => {
        const { panel, back, stage } = memoryDetail({ key, saved, detail: bond.discoveryDetails?.[saved], stageOptions: { identity, personality, portrait, ...stageOptions }, t, close: closeMemory });
        heading.hidden = list.hidden = photos.hidden = true;
        container.append(panel);
        open = { panel, trigger, stage };
        onSelect?.(key);
        if (focus) back.focus();
      };
      if (initialKey === key) restore = () => trigger.onclick(false);
      row.append(trigger);
    } else {
      const copy = node('span');
      const clue = node('details');
      clue.className = 'bond-memory-clue';
      const summary = node('summary', t('查看线索'));
      const method = node('p', t(BOND_MEMORY_CLUES[key]));
      method.hidden = true;
      clue.append(summary, method);
      clue.addEventListener('toggle', () => { method.hidden = !clue.open; });
      clue.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !clue.open) return;
        event.preventDefault();
        event.stopPropagation();
        clue.open = false;
        summary.focus();
      });
      copy.append(node('span', t(hint)), node('small', 'Lv.' + BOND_ACTION_LEVELS[key] + ' · +' + points), clue);
      row.append(silhouette(false), copy);
    }
    list.append(row);
  }
  if (collected) heading.append(node('small', collected(found, list.children.length)));
  restore?.();
  return container;
}

export function bondGuideDetails(getBond, t = interpolate, stageOptions) {
  const details = node('details');
  details.className = 'bond-guide-details';
  const summary = node('summary');
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('stroke', 'currentColor');
  icon.setAttribute('stroke-width', '1.7');
  icon.setAttribute('fill', 'none');
  icon.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(icon.namespaceURI, 'path');
  path.setAttribute('d', 'M3 12a9 9 0 1 1 18 0 9 9 0 0 1-18 0Zm6.5-3a2.5 2.5 0 1 1 4.5 1.6c-1 1.3-2 1.3-2 2.4m0 3v.2');
  icon.append(path);
  summary.append(icon, t('羁绊说明'));
  const content = node('div');
  details.append(summary, content);
  const refresh = () => {
    if (details.open) {
      const bond = getBond();
      content.replaceChildren(bondRules(t, bond), bondMemories(bond, { t, stageOptions }));
    }
  };
  details.addEventListener('toggle', refresh);
  details.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !details.open) return;
    event.preventDefault();
    event.stopPropagation();
    details.open = false;
    summary.focus();
  });
  return { details, refresh };
}
