import { stableCompanionIdentity } from '../catalog.js';
import '../../world-chat-settings.js';
import { companionPortrait } from '../catalog.js';
import { companionBusy, faceTarget } from '../engine/intimacy-actions.js';
import { resolvePersonality } from '../engine/bond-pack.js';
import { lightChatAction, startLightChatShow } from '../engine/light-chat-show.js';
import { localLightChat } from '../engine/light-chat-fallback.js';
import { requestLifetime, untilAbort } from './request-lifetime.js';

export function isChatComposition(event) {
  return event.isComposing || event.keyCode === 229 || event.key === 'Process';
}

function shortLine(value, length) {
  const line = String(value ?? '').split(/```|~~~|\r?\n/, 1)[0].trim();
  return [...line].slice(0, length).join('');
}

export function mountLightChat({ form, scene, api, isActive, focusRoom, clearKeys, tr, language }) {
  const field = form.elements.text;
  const config = form.querySelector('[data-chat-config]');
  const toggle = form.querySelector('[data-chat-toggle]');
  const partner = form.querySelector('[data-chat-partner]');
  const partners = form.querySelector('[data-chat-partners]');
  const portrait = form.querySelector('img');
  const initial = form.querySelector('[data-chat-initial]');
  const name = form.querySelector('[data-chat-name]');
  let visible;
  let request;
  let picker;
  let composing = false;
  let composedAt = -Infinity;
  const recentReplies = new Map();
  const clientSessionId=crypto.randomUUID();

  const valid = entry => entry && isActive() && scene.state?.roomId === entry.roomId && scene.companions.includes(entry.actor);
  function renderAvatar(actor, image, fallback) {
    const { resident } = actor;
    const avatar = companionPortrait({ ...resident, portrait: '' }, {}, scene.state?.portraitCatalog);
    const label = resident.name || actor.label;
    const initialText = resident.avatar && resident.avatar !== '·' ? resident.avatar : label;
    fallback.textContent = [...initialText][0] || '·';
    image.hidden = !avatar;
    fallback.hidden = !!avatar;
    image.onerror = () => {
      image.hidden = true;
      fallback.hidden = false;
    };
    if (avatar) image.src = avatar;
    else image.removeAttribute('src');
  }
  const updateFocus = () => {
    scene.lightChatFocus = visible?.actor || request?.actor || null;
    if (scene.lightChatFocus && !companionBusy(scene, scene.lightChatFocus)) {
      faceTarget(scene.lightChatFocus, scene.player);
    }
  };
  function closePartners() {
    partners.hidden = true;
    partners.replaceChildren();
    partner.setAttribute('aria-expanded', 'false');
  }
  function close({ focus = false } = {}) {
    if (!visible) return;
    visible = null;
    form.hidden = config.hidden = true;
    config.replaceChildren();
    config.onchange = null;
    closePartners();
    toggle.setAttribute('aria-expanded', 'false');
    field.value = '';
    composing = false;
    composedAt = -Infinity;
    picker = null;
    updateFocus();
    if (focus) focusRoom();
  }
  function sync() {
    if (visible && !valid(visible)) close();
    if (request && !valid(request)) {
      request.controller.abort();
      request = null;
      updateFocus();
    }
    if (visible && picker) picker.sync(visible.actor.resident);
  }
  function open() {
    if (!isActive() || scene.lightChatLocksPlayer()) return;
    const actor = scene.lightChatTarget();
    if (!actor?.resident || !scene.companions.includes(actor)) return;
    close();
    clearKeys();
    scene.roomBond?.exitPlayerListening();
    scene.interruptEmbrace?.();
    scene.player.route = [];
    scene.player.walkGoal = null;
    visible = { actor, roomId: scene.state.roomId };
    updatePartner();
  }
  function updatePartner() {
    const { actor } = visible;
    const resident = actor.resident;
    name.textContent = resident.name || actor.label;
    renderAvatar(actor, portrait, initial);
    field.placeholder = tr('说句话…');
    field.setAttribute('aria-label', tr('小星球轻聊'));
    partner.title = tr('切换轻聊伙伴');
    partner.setAttribute('aria-label', partner.title + ' · ' + name.textContent);
    toggle.title = tr('轻聊档位');
    toggle.setAttribute('aria-label', toggle.title);
    toggle.hidden = !resident.companionId;
    form.hidden = false;
    updateFocus();
    field.focus({ preventScroll: true });
  }
  partner.addEventListener('click', () => {
    if (!valid(visible)) return;
    if (!partners.hidden) {
      closePartners();
      return;
    }
    config.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    partners.hidden = false;
    partner.setAttribute('aria-expanded', 'true');
    for (const actor of scene.companions) {
      const button = document.createElement('button');
      button.type = 'button';
      const image = document.createElement('img');
      image.alt = '';
      const fallback = document.createElement('b');
      fallback.dataset.chatInitial = '';
      fallback.setAttribute('aria-hidden', 'true');
      renderAvatar(actor, image, fallback);
      button.append(image, fallback, actor.resident.name || actor.label);
      button.setAttribute('aria-pressed', String(actor === visible.actor));
      button.addEventListener('click', () => {
        if (!valid(visible) || !scene.companions.includes(actor)) return;
        visible = { actor, roomId: visible.roomId };
        picker = null;
        config.replaceChildren();
        config.onchange = null;
        closePartners();
        updatePartner();
      });
      partners.append(button);
    }
    partners.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
  });
  function fallback(actor, text, recent, busy) {
    return localLightChat({ text, recent, busy, personality: resolvePersonality(actor.resident.bondPack, stableCompanionIdentity(actor.resident)), language: language() });
  }
  async function send() {
    const entry = visible;
    const text = field.value.trim();
    if (!valid(entry) || !text || composing) return;
    const { actor, roomId } = entry;
    scene.noteBondInteraction?.(actor);
    request?.controller.abort();
    const controller = new AbortController();
    const lifetime = requestLifetime(6500, controller.signal);
    request = { ...entry, controller };
    const current = request;
    scene.player.lightChatBubble = { text: shortLine(text, 52), until: scene.time + 1.8 };
    close({ focus: true });
    scene.tryClaudeTea?.(actor);
    const thread = actor.resident.companionId || actor.resident.id || actor.id;
    const cutoff = performance.now() - 20 * 60_000;
    const recent = (recentReplies.get(thread) || []).filter(turn => turn.at >= cutoff);
    let answer;
    try {
      if (actor.resident.companionId) {
        const data = await untilAbort(lifetime.signal, () => api('/world/light-chat', 'POST',
          { clientSessionId, roleId: actor.resident.companionId, text: [...text].slice(0, 160).join(''),
            weather: scene.environment?.weather, timeOfDay: scene.environment?.phase, language: language(), clientEventId: crypto.randomUUID() },
          false, { signal: lifetime.signal }));
        const reply = shortLine(data?.text, 72);
        if (reply && (data.source === 'local' || !companionBusy(scene, actor))) {
          answer = { text: reply, action: lightChatAction(data.action) };
        }
      }
    } catch {
      // A lost or late response leaves the local line in place.
    } finally {
      lifetime.dispose();
    }
    if (request !== current) return;
    request = null;
    updateFocus();
    if (!valid(current)) return;
    const busy = companionBusy(scene, actor);
    if (!answer || (busy && answer.action !== 'nod_react')) {
      answer = fallback(actor, text, recent.map(turn => turn.text), busy);
    }
    recentReplies.delete(thread);
    recentReplies.set(thread, [...recent, { text: answer.text, at: performance.now() }].slice(-4));
    if (recentReplies.size > 128) recentReplies.delete(recentReplies.keys().next().value);
    actor.lightChatBubble = { text: answer.text, until: scene.time + 3.2 };
    startLightChatShow(scene, actor, visible ? 'nod_react' : answer.action);
  }
  function configField(select) {
    const label = document.createElement('label');
    label.append(select.getAttribute('aria-label'), select);
    return label;
  }
  toggle.addEventListener('click', () => {
    if (!valid(visible)) return;
    closePartners();
    config.hidden = !config.hidden;
    toggle.setAttribute('aria-expanded', String(!config.hidden));
    if (config.hidden) return;
    if (!picker) {
      const entry = visible;
      const control = picker = globalThis.StarportWorldChatSettings.picker({ companion: entry.actor.resident, api, tr });
      config.replaceChildren(configField(control.profile), configField(control.effort));
      config.onchange = async () => {
        const roleId = entry.actor.resident.companionId;
        const changes = control.changes();
        if (!Object.keys(changes).length) return;
        control.profile.disabled = control.effort.disabled = true;
        try {
          const saved = await api('/companions/' + encodeURIComponent(roleId), 'PATCH', changes);
          if (valid(entry)) {
            Object.assign(entry.actor.resident, globalThis.StarportWorldChatSettings.valueOf(saved));
            control.saved(saved);
          }
        } catch {
          control.saved(entry.actor.resident);
        } finally {
          control.profile.disabled = control.effort.disabled = false;
        }
      };
    }
    picker.profile.focus({ preventScroll: true });
  });
  portrait.addEventListener('error', () => { portrait.hidden = true; initial.hidden = false; });
  field.addEventListener('compositionstart', () => { composing = true; });
  field.addEventListener('compositionend', event => { composing = false; composedAt = event.timeStamp; });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (event.timeStamp - composedAt > 35) void send();
  });
  function handleKey(event) {
    if (!visible) return false;
    if (composing || isChatComposition(event)) return true;
    if (event.code === 'Escape') {
      event.preventDefault();
      if (!partners.hidden) {
        closePartners();
        partner.focus({ preventScroll: true });
      } else close({ focus: true });
    } else if (event.code === 'Tab') {
      event.preventDefault();
      const items = [partner, ...(!partners.hidden ? [...partners.querySelectorAll('button')] : []),
        field, ...(!toggle.hidden ? [toggle] : []),
        ...(!config.hidden ? [...config.querySelectorAll('select:enabled')] : [])];
      const current = items.indexOf(document.activeElement);
      items[(current + (event.shiftKey ? -1 : 1) + items.length) % items.length]?.focus();
    } else if (['Enter', 'Space'].includes(event.code) &&
        (event.target === toggle || event.target === partner || partners.contains(event.target))) {
      event.preventDefault();
      if (!event.repeat) event.target.click();
    } else if (event.code === 'Enter' && event.target === field) {
      event.preventDefault();
      if (!event.repeat && event.timeStamp - composedAt > 35) void send();
    }
    return true;
  }
  function localize() {
    if (!visible) return;
    field.placeholder = tr('说句话…');
    field.setAttribute('aria-label', tr('小星球轻聊'));
    partner.title = tr('切换轻聊伙伴');
    partner.setAttribute('aria-label', partner.title + ' · ' + name.textContent);
    toggle.title = tr('轻聊档位');
    toggle.setAttribute('aria-label', toggle.title);
  }
  return { open, close, sync, localize, handleKey, get opened() { return !!visible; } };
}
