import { BOND_LEVELS, localizeCallUser } from '../engine/bond-pack.js';
import { bondRules, bondMemories, bondTodaySources } from './bond-guide.js';
import { modalText as t, modalElement as node, localizeModal, partnerPortrait, setupWorldModal } from './world-modal.js';

export function bondProgress(bond) {
  const stage = BOND_LEVELS.find(row => row.level === bond?.level) ?? BOND_LEVELS[0];
  const points = bond?.points ?? 0;
  const next = bond?.nextLevelPoints ?? BOND_LEVELS[stage.level]?.points;
  const ratio = next ? Math.max(0, Math.min(1, (points - stage.points) / (next - stage.points))) : 1;
  return { level: stage.level, name: bond?.stageName ?? stage.name, points, next, ratio };
}

function meter(value, label, max = 1) {
  const progress = node('progress');
  progress.max = max || 1;
  progress.value = value;
  progress.setAttribute('aria-label', label);
  return progress;
}
const stageText = progress => 'Lv.' + progress.level + ' ' + t(progress.name);
const pointText = points => points + ' ' + t('点');

function profile(partner) {
  const bond = partner.bond ?? {};
  const progress = bondProgress(bond);
  const title = node('h3', partner.name);
  title.id = 'journal-partner-title';
  const identity = node('div', null, 'journal-identity');
  identity.append(title, node('p', stageText(progress), 'journal-level'));
  if (bond.callUser && bond.callUser !== '你') {
    const callUser = localizeCallUser(bond.callUser, { custom: partner.customCallUser, translate: t });
    identity.append(node('p', t('称呼你「{name}」', { name: callUser }), 'world-modal-muted'));
  }

  const today = bond.todayPoints ?? 0;
  const cap = bond.dailyCap ?? 70;
  const metrics = node('div', null, 'journal-metrics');
  const totals = node('div', null, 'journal-metric');
  const todayRow = node('div', null, 'journal-metric');
  totals.append(node('span', t('累计羁绊')), node('strong', progress.next
    ? progress.points + ' / ' + pointText(progress.next) : pointText(progress.points) + ' · ' + t('已满绊')),
    meter(progress.ratio, t('累计羁绊')));
  todayRow.append(node('span', t('今日成长')), node('strong', today + ' / ' + pointText(cap)),
    meter(today, t('今日成长'), cap));
  metrics.append(totals, todayRow);
  const stats = node('dl', null, 'journal-stats');
  for (const [label, value] of [['共事', bond.coWorkCount], ['互动', bond.interactionCount],
    ['陪伴（分钟）', bond.presenceMinutes], ['游玩', bond.minigameCount]]) {
    const item = node('div');
    item.append(node('dt', t(label)), node('dd', value ?? 0));
    stats.append(item);
  }
  const header = node('div', null, 'journal-overview');
  const content = node('div');
  content.append(identity, metrics, bondTodaySources(bond, t), stats);
  header.append(partnerPortrait(partner), content);
  return header;
}

export function createBondJournal({ dialog, room, roster, stageOptions, changed, fallbackFocus }) {
  const find = selector => dialog.querySelector(selector);
  const list = find('[data-journal-roster]');
  const page = find('.journal-page');
  const overviewPage = find('[data-journal-overview]');
  const profilePage = find('[data-journal-profile]');
  const memories = find('[data-memories]');
  const rules = find('[data-rules]');
  const summary = rules.querySelector('summary');
  const close = find('[data-close]');
  let openingRoom, selected, rosterKey, profileKey, memoryKey;
  const show = setupWorldModal(dialog, { changed, fallbackFocus, beforeEscape() {
    if (memories.firstElementChild?.closeMemory?.()) return true;
    if (!rules.open) return false;
    rules.open = false;
    summary.focus();
    return true;
  } });

  function refresh(opening = false) {
    if (!dialog.open && !opening) return;
    if (openingRoom !== room()) { dialog.close(); return; }
    const rows = roster();
    const partner = rows.find(row => row.id === selected);
    if (!partner && selected) rules.open = false;
    selected = partner?.id;
    find('[data-journal-empty]').hidden = rows.length > 0;
    find('[data-journal-layout]').hidden = rows.length === 0;
    overviewPage.hidden = !!partner;
    profilePage.hidden = memories.hidden = !partner;
    page.setAttribute('aria-labelledby', partner ? 'journal-partner-title' : 'journal-overview-title');
    const nextRosterKey = JSON.stringify(rows.map(({ id, name, portrait, bond }) => [id, name, portrait, bondProgress(bond)]));
    if (nextRosterKey !== rosterKey) {
      rosterKey = nextRosterKey;
      const focused = list.contains(document.activeElement) && document.activeElement.dataset.partner;
      list.replaceChildren(...rows.map(row => {
        const button = node('button', null, 'world-partner');
        button.type = 'button';
        button.dataset.partner = row.id;
        const progress = bondProgress(row.bond);
        const copy = node('span', null, 'world-partner-copy');
        copy.append(node('strong', row.name), node('small', stageText(progress)),
          meter(progress.ratio, t('累计羁绊')), node('small', pointText(progress.points)));
        button.append(partnerPortrait(row), copy);
        button.onclick = () => {
          if (selected === row.id) return;
          selected = row.id;
          memoryKey = null;
          rules.open = false;
          refresh();
          page.scrollTop = 0;
        };
        return button;
      }));
      if (focused) ([...list.children].find(button => button.dataset.partner === focused) ||
        list.firstElementChild || close).focus({ preventScroll: true });
    }
    for (const button of list.children) button.setAttribute('aria-pressed', String(button.dataset.partner === selected));
    if (!partner) {
      find('[data-journal-count]').textContent = rows.length;
      find('[data-journal-today]').textContent = pointText(rows.reduce((sum, row) => sum + (row.bond?.todayPoints ?? 0), 0));
      return;
    }
    const nextProfileKey = JSON.stringify(partner);
    if (nextProfileKey !== profileKey) {
      profileKey = nextProfileKey;
      profilePage.replaceChildren(profile(partner));
      const focused = memories.contains(document.activeElement);
      memories.replaceChildren(bondMemories(partner.bond, {
        t, stageOptions: stageOptions?.(partner), initialKey: memoryKey, onSelect: key => { memoryKey = key; },
        portrait: partner.portrait, identity: partner.identity ?? partner.bond?.identity,
        personality: partner.personality ?? partner.bond?.personality,
        collected: (count, total) => t('已收录 {count} / {total}', { count, total }),
      }));
      if (focused) (memories.querySelector('.bond-memory-back') || memories.querySelector('.bond-memory-open') || close)
        .focus({ preventScroll: true });
    }
  }
  list.onkeydown = event => {
    const buttons = [...list.children];
    const index = buttons.indexOf(event.target);
    if (index < 0 || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
      (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next].focus();
    buttons[next].click();
  };
  return {
    refresh,
    localize() {
      localizeModal(dialog);
      rules.querySelector('.bond-rules')?.remove();
      rules.append(bondRules(t));
      rosterKey = profileKey = undefined;
      refresh();
    },
    open(trigger, { partnerId, overview = false } = {}) {
      if (dialog.open) return;
      openingRoom = room();
      memoryKey = null;
      selected = partnerId ?? (overview ? undefined : roster()[0]?.id);
      rules.open = false;
      refresh(true);
      const button = [...list.children].find(item => item.dataset.partner === selected);
      show(trigger, button || list.firstElementChild || close);
      page.scrollTop = page.parentElement.scrollTop = 0;
    },
  };
}
