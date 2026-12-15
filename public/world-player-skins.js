'use strict';
// Shared by the workbench's classic scripts and the Little Planet modules.
globalThis.StarportWorldPlayerSkins ??= (() => {
  const PLAYER_SKIN_STORAGE_KEY = 'starport-world-2d-player';
  const DEFAULT_PLAYER_SKIN_ID = 'navigator-default';
  const FEMALE_PLAYER_SKIN_ID = 'navigator-female';
  const builtins = [
    { id: DEFAULT_PLAYER_SKIN_ID, label: '男领航员', subtitle: '星港默认主角', tier: 2,
      idle: 'protagonist_idle', sit: 'protagonist_sit', avatar: '/world/player-avatars/navigator-male.png', source: 'builtin' },
    { id: FEMALE_PLAYER_SKIN_ID, label: '女领航员', subtitle: '星空披肩长袖版', tier: 2,
      idle: 'protagonist_female_idle', sit: 'protagonist_female_sit', avatar: '/world/player-avatars/navigator-female.png', source: 'builtin' },
  ].map(Object.freeze);
  const builtin = new Map(builtins.map(skin => [skin.id, skin]));
  const PLAYER_SKIN_CATALOG = new Map(builtin);

  function registerPlayerSkin(skin) {
    if (typeof skin?.id !== 'string' || !skin.id.trim() || typeof skin.label !== 'string' || !skin.label.trim() ||
        typeof skin.idle !== 'string' || !skin.idle.trim() ||
        (skin.tier !== undefined && ![1, 2, 3].includes(skin.tier))) throw new TypeError('Invalid player skin');
    const spec = Object.freeze({ ...skin });
    PLAYER_SKIN_CATALOG.set(spec.id, spec);
    return spec;
  }

  function unregisterPlayerSkin(id) {
    if (!PLAYER_SKIN_CATALOG.has(id)) return false;
    if (builtin.has(id)) {
      if (PLAYER_SKIN_CATALOG.get(id) === builtin.get(id)) return false;
      PLAYER_SKIN_CATALOG.set(id, builtin.get(id));
      return true;
    }
    return PLAYER_SKIN_CATALOG.delete(id);
  }
  const getPlayerSkins = () => [...PLAYER_SKIN_CATALOG.values()];
  const resolvePlayerSkin = id => PLAYER_SKIN_CATALOG.get(id) || builtin.get(DEFAULT_PLAYER_SKIN_ID);

  function readPlayerSkinId() {
    try { return resolvePlayerSkin(localStorage.getItem(PLAYER_SKIN_STORAGE_KEY)).id; }
    catch { return DEFAULT_PLAYER_SKIN_ID; }
  }

  function mountPlayerSkinCards(container, { channel, onChange, translate }) {
    let selected = readPlayerSkinId();
    function choose(id) {
      if (!PLAYER_SKIN_CATALOG.has(id) || selected === id) return;
      selected = id;
      for (const button of container.querySelectorAll('button')) {
        button.setAttribute('aria-pressed', String(button.dataset.skinId === id));
      }
      onChange?.(id);
    }
    function render() {
      const focus = container.contains(document.activeElement) && document.activeElement.dataset.skinId;
      container.replaceChildren(...getPlayerSkins().map(skin => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'player-skin-card';
        button.dataset.skinId = skin.id;
        button.setAttribute('aria-pressed', String(selected === skin.id));
        if (skin.avatar) {
          const image = document.createElement('img');
          image.src = skin.avatar;
          image.alt = '';
          button.append(image);
        }
        const label = document.createElement('span');
        label.className = 'player-skin-card-label';
        const name = document.createElement('strong');
        name.textContent = translate(skin.label);
        label.append(name);
        if (skin.subtitle) {
          const subtitle = document.createElement('small');
          subtitle.textContent = translate(skin.subtitle);
          label.append(subtitle);
        }
        button.append(label);
        button.addEventListener('click', () => {
          if (selected === skin.id) return;
          try { localStorage.setItem(PLAYER_SKIN_STORAGE_KEY, skin.id); } catch {}
          choose(skin.id);
          channel?.postMessage({ type: 'player-skin', skinId: skin.id });
        });
        if (focus === skin.id) queueMicrotask(() => button.focus());
        return button;
      }));
    }
    const receive = ({ data }) => { if (data?.type === 'player-skin') choose(data.skinId); };
    const storage = ({ key }) => { if (key === PLAYER_SKIN_STORAGE_KEY || key === null) choose(readPlayerSkinId()); };
    channel?.addEventListener('message', receive);
    window.addEventListener('storage', storage);
    render();
    return { render, dispose() {
      channel?.removeEventListener('message', receive);
      window.removeEventListener('storage', storage);
    } };
  }

  return { PLAYER_SKIN_STORAGE_KEY, DEFAULT_PLAYER_SKIN_ID, FEMALE_PLAYER_SKIN_ID, PLAYER_SKIN_CATALOG,
    registerPlayerSkin, unregisterPlayerSkin, getPlayerSkins, resolvePlayerSkin, readPlayerSkinId, mountPlayerSkinCards };
})();
