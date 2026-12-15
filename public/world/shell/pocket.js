import { POCKET_ITEMS } from '../engine/pocket-items.js';
import { pocketTarget, usePocketItem } from '../engine/play-shows.js';

const items = [{
  id: 'onigiri',
  name: '饭团',
  icon: 'M3 17Q2 15 5 10l4-6q3-4 6 0l5 8q4 8-3 8H7q-3 0-4-3Z M9 20v-6h6v6',
  use: scene => scene.shareRiceBall(),
}, ...Object.entries(POCKET_ITEMS).map(([id, item]) => ({ id, ...item }))];
const storageKey = 'starport-world-pocket-item';

export function mountPocket({root, scene, app, tr, available, cancelInput, focusViewport}) {
  const tray = root.querySelector('#pocket-tray');
  const use = root.querySelector('#use-item');
  const toggle = root.querySelector('#toggle-pocket');
  let selected = items[0];
  let target;
  function syncTarget() {
    if (root.hidden || !selected.useLabel) return;
    if (!scene.playShow) target = pocketTarget(scene, target);
    const label = target ? tr(selected.useLabel, { name: target.label }) : tr(selected.name);
    if (use.title !== label) {
      use.title = label;
      use.querySelector('span').textContent = label;
      use.setAttribute('aria-label', label);
    }
  }
  try { selected = items.find(item=>item.id===localStorage.getItem(storageKey)) ?? selected; } catch {}
  function close() {
    if (tray.hidden) return false;
    tray.hidden = true;
    toggle.setAttribute('aria-expanded','false');
    if (root.contains(document.activeElement)) focusViewport();
    return true;
  }
  function sync() {
    root.hidden = !items.length || !available();
    if (root.hidden) close();
    toggle.setAttribute('aria-label',tr('随身口袋'));
    tray.setAttribute('aria-label',tr('随身口袋'));
    use.querySelector('path').setAttribute('d',selected.icon);
    use.title = '';
    use.querySelector('span').textContent = tr(selected.name);
    use.setAttribute('aria-label',tr('使用道具')+' · '+tr(selected.name));
    syncTarget();
    for (const [index,item] of items.entries()) {
      const label=tray.children[index].querySelector('span');
      if (label.textContent!==tr(item.name)) label.textContent=tr(item.name);
      tray.children[index].setAttribute('aria-pressed', String(item === selected));
    }
    for (const [button,action] of [[use,'useItem'],[toggle,'pocket']]) {
      button.querySelector('kbd').textContent = '['+globalThis.StarportWorldKeybinds.formatKeyCodeLabel(app.keybinds[action])+']';
    }
  }
  function act(action) {
    if (!available() || scene.lightChatLocksPlayer()) return;
    if (action==='useItem') {
      close();
      if (selected.use) selected.use(scene);
      else usePocketItem(scene, selected.id, target);
      focusViewport();
      return;
    }
    if (close() || scene.playShow || scene.player.dash || scene.lightChatShow) return;
    cancelInput();
    scene.context?.effectSound?.('pocketOpen',{source:'user'});
    tray.hidden=false;
    toggle.setAttribute('aria-expanded','true');
    tray.children[items.indexOf(selected)].focus();
  }
  items.forEach(item=>{
    const button=document.createElement('button');
    button.type='button';
    const icon=use.querySelector('svg').cloneNode(true);
    icon.querySelector('path').setAttribute('d',item.icon);
    const label=document.createElement('span');
    label.textContent=tr(item.name);
    button.append(icon,label);
    button.onclick=()=>{scene.context?.effectSound?.('pocketSelect',{source:'user'});selected=item;try {localStorage.setItem(storageKey,item.id);} catch {} close();sync();};
    tray.append(button);
  });
  use.onclick=()=>act('useItem');
  toggle.onclick=()=>act('pocket');
  function navigate(event) {
    if (tray.hidden || !event.code.startsWith('Arrow') && event.code!=='Enter') return false;
    const index=Math.max(0,Array.from(tray.children).indexOf(document.activeElement));
    if (event.code==='Enter') tray.children[index].click();
    else tray.children[(index+items.length+(['ArrowLeft','ArrowUp'].includes(event.code)?-1:1))%items.length].focus();
    return true;
  }
  return {close,sync,syncTarget,act,navigate};
}
