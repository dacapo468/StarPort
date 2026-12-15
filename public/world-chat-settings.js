'use strict';

// The two settings surfaces edit the same two fields on the global companion.
globalThis.StarportWorldChatSettings = (() => {
  const keys = ['worldChatProfileId', 'worldChatEffort'];
  const valueOf = row => Object.fromEntries(keys.map(key => [key, row?.[key] || '']));
  const changed = (from, to) => Object.fromEntries(keys.filter(key => from[key] !== to[key]).map(key => [key, to[key]]));
  const catalogues = new Map();
  function modelCatalog(api, provider) {
    if (!catalogues.has(provider)) {
      const pending = api('/providers/' + encodeURIComponent(provider) + '/models').catch(() => {
        catalogues.delete(provider);
        return null;
      });
      catalogues.set(provider, pending);
    }
    return catalogues.get(provider);
  }
  function picker({ companion, api, tr = text => text }) {
    const profile = document.createElement('select');
    const effort = document.createElement('select');
    profile.dataset.worldChatProfile = '';
    effort.dataset.worldChatEffort = '';
    profile.setAttribute('aria-label', tr('轻聊档位'));
    effort.setAttribute('aria-label', tr('轻聊思考强度'));
    let current = companion;
    let baseline = valueOf(companion);
    let revision = 0;
    const value = () => ({ worldChatProfileId: profile.value, worldChatEffort: effort.value });
    const option = (value, text) => new Option(text, value);
    function setChoices(select, options, wanted) {
      if (wanted && !options.some(row => row.value === wanted)) options.push(option(wanted, wanted));
      select.replaceChildren(...options);
      select.value = wanted;
    }
    async function drawEffort(wanted) {
      const id = ++revision;
      const automatic = () => option('', tr('自动 · 最低思考强度'));
      setChoices(effort, [automatic()], wanted);
      const gear = current.gears?.find(row => row.id === profile.value);
      const candidates = gear ? [gear] : current.gears?.length ? current.gears : [current];
      const choices = new Map();
      await Promise.all(candidates.map(async row => {
        const provider = row.provider || current.provider;
        if (!provider) return;
        const catalog = await modelCatalog(api, provider);
        const match = model => model.id === row.model && (model.provider || '') === (row.service || '');
        const model = catalog?.models?.find(match) || catalog?.hiddenModels?.find(match);
        for (const item of (model?.effort || catalog?.effort)?.choices || []) {
          choices.set(item.value, tr(item.label || item.value));
        }
      }));
      if (id !== revision) return;
      setChoices(effort, [automatic(), ...[...choices].map(([value, label]) => option(value, label))], effort.value);
    }
    function draw(config) {
      const options = [option('', tr('自动 · 最快轻量档'))];
      for (const gear of current.gears || []) {
        options.push(option(gear.id, [gear.name, gear.provider || current.provider].filter(Boolean).join(' · ')));
      }
      setChoices(profile, options, config.worldChatProfileId);
      void drawEffort(config.worldChatEffort);
    }
    profile.addEventListener('change', () => void drawEffort(''));
    draw(baseline);
    return { profile, effort, value, changes: () => changed(baseline, value()), sync(next) {
      const config = valueOf(next);
      const pending = changed(baseline, value());
      const gearChanged = JSON.stringify(current.gears) !== JSON.stringify(next.gears);
      if (!gearChanged && !Object.keys(changed(baseline, config)).length) return;
      current = next;
      baseline = config;
      draw({ ...config, ...pending });
    }, saved(next) {
      current = next;
      baseline = valueOf(next);
      draw(baseline);
    } };
  }
  return { picker, valueOf };
})();
