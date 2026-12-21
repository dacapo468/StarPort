'use strict';

let mentionPickerSequence = 0;

function createMentionPicker(input, { initialRefs = [], container = input.form, placement = 'auto', draft = false } = {}) {
  const W = globalThis.StarportWorkflows;
  const { el, avatar } = globalThis.StarportUI;
  const id = draft ? 'mention-picker' : 'edit-mention-picker-' + ++mentionPickerSequence;
  const list = el('div', { id, ...(draft ? {} : { class: 'mention-picker' }), role: 'listbox' });
  let rows = [], start = 0, end = 0, active = 0;
  let signature = '', enterHeld = false, currentKey = '', lastText = input.value;
  let spans = initialRefs.map(ref => ({ ...ref })), edit = null, composingInput = false;
  const revisions = [];
  const storageKey = draft => 'starport-mention-refs-' + draft;
  const key = () => storageKey(draftKey());
  // This marker avoids keeping a second copy of the user's draft.
  function marker(value) {
    let h = 2166136261;
    for (let i = 0; i < value.length; i++) h = Math.imul(h ^ value.charCodeAt(i), 16777619);
    return value.length + ':' + h;
  }
  function save() {
    if (!draft) return;
    try {
      if (spans.length) localStorage.setItem(currentKey, JSON.stringify({ marker:marker(lastText), spans }));
      else localStorage.removeItem(currentKey);
    } catch {}
  }

  // Keep identities on untouched text. Replacing any part of a mention removes its binding.
  function sync() {
    const value = input.value;
    if (draft && currentKey !== key()) {
      currentKey = key();
      revisions.length = 0;
      lastText = value;
      spans = [];
      edit = null;
      try {
        const saved = JSON.parse(localStorage.getItem(currentKey));
        if (saved?.marker === marker(value) && Array.isArray(saved.spans)) spans = saved.spans;
      } catch {}
    }
    if (value === lastText) return;
    let left = 0, oldEnd = lastText.length, newEnd = value.length;
    // Anchor the difference to the user's selection (two adjacent equal tokens can otherwise
    // make a newly pasted mention look like an unchanged one).
    const lowerLimit = edit?.start ?? oldEnd, upperLimit = edit?.end ?? 0;
    while (left < lowerLimit && left < newEnd && lastText[left] === value[left]) left++;
    while (oldEnd > Math.max(left, upperLimit) && newEnd > left && lastText[oldEnd-1] === value[newEnd-1]) {
      oldEnd--; newEnd--;
    }
    const delta = newEnd - oldEnd;
    spans = spans.flatMap(ref => ref.end <= left ? [ref] : ref.start >= oldEnd ?
      [{ ...ref, start:ref.start + delta, end:ref.end + delta }] : []);
    lastText = value;
    edit = null;
    save();
  }

  function bind(person, from) {
    sync();
    spans = spans.filter(ref => ref.start !== from);
    spans.push({start:from, end:from + person.name.length + 1, companionId:person.id});
    save();
  }
  // A whole-draft replacement can move a mention and rewrite text on both
  // sides of it. Native undo only knows the text, not which namesake was
  // picked. Keep a bounded set of identities for these exact transitions.
  function bindRevision(previous, before, after) {
    sync();
    if (!before.length) return;
    revisions.push({ from: marker(previous), to: marker(lastText), before, after });
    if (revisions.length > 16) revisions.shift();
    spans = after.slice();
    save();
  }
  input.addEventListener('input', event => {
    if (!revisions.length || currentKey !== key()) return;
    const undo = event.inputType === 'historyUndo';
    if (!undo && event.inputType !== 'historyRedo') return;
    const from = marker(undo ? input.value : lastText), to = marker(undo ? lastText : input.value);
    const entry = revisions.findLast(r => r.from === from && r.to === to &&
      JSON.stringify(undo ? r.after : r.before) === JSON.stringify(spans));
    if (!entry) return;
    spans = (undo ? entry.before : entry.after).slice();
    lastText = input.value;
    edit = null;
    save();
  }, true);
  const composing = () => draft ? globalThis.StarportComposer?.isComposing?.() : composingInput;
  input.addEventListener('beforeinput', event => {
    if (event.isComposing || composing()) return;
    sync();
    edit = {start:input.selectionStart, end:input.selectionEnd};
  });
  input.setAttribute('aria-autocomplete', 'list');

  function close() {
    signature = '';
    list.remove();
    input.removeAttribute('aria-controls');
    input.removeAttribute('aria-activedescendant');
    rows = [];
  }

  function select(index, scroll = false) {
    active = index;
    Array.from(list.children).forEach((row, i) => row.setAttribute('aria-selected', String(i === active)));
    const option = list.children[active];
    input.setAttribute('aria-activedescendant', option.id);
    if (scroll) option.scrollIntoView({ block: 'nearest' });
  }

  function collect() {
    if (composing() || document.activeElement !== input || W.status !== 'ready' ||
        input.selectionStart !== input.selectionEnd) return [];
    end = input.selectionStart;
    const before = input.value.slice(0, end);
    start = Math.max(before.lastIndexOf('@'), before.lastIndexOf('＠'));
    if (start < 0 || !W.mentionStart(input.value, start)) return [];
    const query = before.slice(start + 1).toLowerCase();
    if (/\s$|[\r\n]/.test(query)) return [];
    const members = globalThis.StarportAgentsRoom?.mentionMembers() || [];
    if (!members.length) return [];
    const current = globalThis.StarportAgentsRoom?.activeCompanion?.();
    return members.filter(c => c.name.toLowerCase().includes(query))
      .map(c => c.id === current?.id ? { ...c, main: true } : c);
  }

  function choose(id) {
    const person = collect().find(c => c.id === id);
    close();
    if (!person) return;
    sync();
    edit = {start,end};
    input.setRangeText('@' + person.name + ' ', start, end, 'end');
    bind(person, start);
    edit = null;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function render() {
    const previous = rows[active]?.id;
    rows = collect();
    if (!rows.length) return close();
    const t = StarportI18n.t;
    const statuses = rows.map(person => {
      const work = W.companionWork(person.id);
      if (rows.some(c => c.id !== person.id && c.name === person.name)) {
        return [person.provider, person.id.slice(-6)].filter(Boolean).join(' · ');
      }
      return t(person.main ? '当前对话的伙伴' : work?.queued ? '排队中' : work ? '运行中' : '空闲');
    });
    // An SSE repaint must preserve an option under the pointer between pointerdown and click.
    const next = JSON.stringify(rows.map((c, i) => [c.id, c.name, c.avatar, c.avatarImage, statuses[i]]));
    if (next === signature) {
      positionList();
      return;
    }
    signature = next;
    list.setAttribute('aria-label', t('点名伙伴'));
    list.replaceChildren(...rows.map((person, i) => {
      const row = el('div', { role: 'option', id: (draft ? 'mention-option-' : id + '-option-') + i }, [
        avatar(person), el('span', { class: 'mention-name', text: person.name }), el('small', { text: statuses[i] })
      ]);
      row.addEventListener('pointerdown', event => event.preventDefault());
      row.addEventListener('click', () => choose(person.id));
      return row;
    }));
    if (!list.isConnected) container.append(list);
    positionList();
    input.setAttribute('aria-controls', list.id);
    select(Math.max(0, rows.findIndex(c => c.id === previous)));
  }

  function positionList() {
    if (draft) return;
    const bounds = container.getBoundingClientRect();
    const scroll = input.closest('.conversation')?.getBoundingClientRect();
    const above = bounds.top - Math.max(0, scroll?.top ?? 0) - 8;
    const below = Math.min(innerHeight, scroll?.bottom ?? innerHeight) - bounds.bottom - 8;
    const desired = Math.min(list.scrollHeight + 2, 264, innerHeight * 0.34);
    const down = placement === 'below' || (placement === 'auto' && above < desired && below > above);
    list.classList.toggle('opens-below', down);
    list.style.setProperty('--mention-available-height', Math.max(0, down ? below : above) + 'px');
  }

  input.addEventListener('input', event => {
    if (event.isComposing || composing()) return;
    if (edit && input.value === lastText) {
      spans = spans.filter(ref => ref.end <= edit.start || ref.start >= edit.end);
      save();
    }
    sync(); edit = null; render();
  });
  input.addEventListener('click', render);
  input.addEventListener('blur', () => { enterHeld = false; close(); });
  input.addEventListener('compositionstart', () => { composingInput = true; close(); });
  if (!draft) input.addEventListener('compositionend', () => { composingInput = false; sync(); render(); });
  input.addEventListener('keyup', event => {
    if (event.key === 'Enter') enterHeld = false;
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) render();
  });

  return {
    bind, bindRevision,
    refs(value = draft ? undefined : input.value) { if (value !== input.value || composing()) return []; sync(); return spans.map(ref => ({...ref})); },
    clearSent(draft, previous, rest) {
      const k = storageKey(draft);
      try {
        const saved = JSON.parse(localStorage.getItem(k));
        if (rest && saved?.marker === marker(previous) && Array.isArray(saved.spans)) {
          const cut = previous.length - rest.length;
          const remaining = saved.spans.filter(ref => ref.start >= cut)
            .map(ref => ({ ...ref, start:ref.start - cut, end:ref.end - cut }));
          if (remaining.length) localStorage.setItem(k, JSON.stringify({marker:marker(rest), spans:remaining}));
          else localStorage.removeItem(k);
        } else localStorage.removeItem(k);
      } catch {}
      if (k === currentKey) currentKey = '';
    },
    forget(draft) {
      const k = storageKey(draft);
      try { localStorage.removeItem(k); } catch {}
      if (k === currentKey) currentKey = '';
    },
    moveDraft(from, to) {
      try {
        const saved = localStorage.getItem(storageKey(from));
        if (saved) localStorage.setItem(storageKey(to), saved);
        localStorage.removeItem(storageKey(from));
      } catch {}
      currentKey = '';
    },
    refresh() { if (list.isConnected) render(); },
    keydown(event) {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.key === 'Process' || composing()) return false;
      if (event.key === 'Enter' && enterHeld) {
        event.preventDefault(); event.stopPropagation(); return true;
      }
      if (!list.isConnected) return false;
      if (!['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(event.key)) return false;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') close();
      else if (event.key === 'Enter' || event.key === 'Tab') {
        enterHeld = event.key === 'Enter';
        choose(rows[active].id);
      }
      else select((active + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length, true);
      return true;
    }
  };
}

globalThis.StarportMentionPicker = {
  ...createMentionPicker(document.getElementById('prompt'), { draft: true }),
  attach(input, options) { return createMentionPicker(input, options); }
};
