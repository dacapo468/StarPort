// The visual mode: the source stays exactly as it is, and what the parser finds in it is drawn over it.
// Formulas, pictures and graphics appear finished, headings and styles take their look with their
// commands hidden, and references show their numbers. Wherever the caret goes, the source comes back.
import { Decoration, EditorView, StateEffect, StateField, ViewPlugin, WidgetType } from '/vendor/codemirror.mjs';
import { parseVisual } from './visual-parse.js';
import { assignNumbers, documentMacros, renderMath } from './visual-math.js';

const setHeld = StateEffect.define();
export const refreshVisual = StateEffect.define();
const installVisual = StateEffect.define();
const REPARSE_DELAY = 120;
const PT_TO_PX = 96 / 72;

const touches = (ranges, from, to) => ranges.some(range => range.from <= to && range.to >= from);
function wholeLines(doc, from, to) {
  const first = doc.lineAt(from), last = doc.lineAt(to);
  if (doc.sliceString(first.from, from).trim() || doc.sliceString(to, last.to).trim()) return null;
  return { from: first.from, to: last.to };
}
function measureLayout(view) {
  // CodeMirror's requestMeasure alone can skip line heights when changes cancel out
  // in the total content height. Mark the visible content dirty before scheduling.
  view.viewState.mustMeasureContent = true;
  view.requestMeasure();
}
function pictureDOM(block, classes) {
  const box = document.createElement(block ? 'div' : 'span');
  box.className = classes;
  if (!block) return { root: box, box };
  const root = document.createElement('div');
  root.className = 'vis-picture-block';
  root.append(box);
  return { root, box };
}
function showImage(box, image, view) {
  // Keep an already centered caret stationary as a placeholder above it grows.
  // Read the live viewport so a user who scrolled elsewhere keeps that position.
  let caret, before;
  if (box.isConnected && box.classList.contains('loading') && view.state.selection.main.empty) {
    const { node, offset } = view.domAtPos(view.state.selection.main.head);
    if (node.nodeType === 3 && (box.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) {
      caret = box.ownerDocument.createRange();
      caret.setStart(node, offset);
      caret.collapse(true);
      const line = caret.getBoundingClientRect(), port = view.scrollDOM.getBoundingClientRect();
      if (Math.abs((line.top + line.bottom - port.top - port.bottom) / 2) <= view.defaultLineHeight) before = line.top;
    }
  }
  const width = Math.round(image.width * PT_TO_PX);
  let img = box.querySelector('img');
  if (!img) {
    img = document.createElement('img');
    img.draggable = false;
    img.alt = '';
    const resized = () => { if (img.isConnected) measureLayout(view); };
    img.addEventListener('load', resized);
    img.addEventListener('error', resized);
    box.replaceChildren(img);
  }
  if (image.width > 0 && image.height > 0) {
    img.width = Math.max(1, width);
    img.height = Math.max(1, Math.round(image.height * PT_TO_PX));
  }
  img.style.width = width + 'px';
  if (img.getAttribute('src') !== image.src) img.src = image.src;
  box.classList.remove('loading', 'failed', 'stale');
  if (before !== undefined) view.scrollDOM.scrollTop += caret.getBoundingClientRect().top - before;
  if (box.isConnected) measureLayout(view);
}
function note(box, text, kind, view) {
  box.classList.remove('loading', 'failed', 'stale');
  box.classList.add(kind);
  box.textContent = text;
  if (box.isConnected) measureLayout(view);
}

class MathWidget extends WidgetType {
  constructor(host, item, block) { super(); this.host = host; this.item = item; this.block = block; this.key = `${host.version}|${item.display}|${item.env}|${item.tex}|${block}|${item.numbers || ""}`; }
  eq(other) { return other.key === this.key; }
  get estimatedHeight() { return this.block ? 56 : -1; }
  toDOM() {
    const node = document.createElement(this.block ? 'div' : 'span'), html = this.host.math(this.item);
    node.className = 'vis-math' + (this.block ? ' block' : '') + (this.item.display && !this.block ? ' display' : '');
    if (html) node.innerHTML = html;
    else { node.classList.add('raw'); node.textContent = this.item.tex.trim(); node.title = this.host.t('这个公式画不出来，点开可以看源码'); }
    return node;
  }
  ignoreEvent() { return false; }
}

class PictureWidget extends WidgetType {
  constructor(host, code, line, block, preview) { super(); this.host = host; this.code = code; this.line = line; this.block = block; this.preview = preview; this.version = host.figureVersion; }
  eq(other) { return other.code === this.code && other.block === this.block && other.preview === this.preview && other.version === this.version; }
  get estimatedHeight() { const hit = this.host.images.get(this.code); return hit ? Math.round(hit.height * PT_TO_PX) + 18 : 170; }
  draw(box, view) {
    const hit = this.host.images.get(this.code), code = this.code;
    box.dataset.code = code;
    if (hit) { showImage(box, hit, view); return; }
    if (box.querySelector('img')) box.classList.add('stale'); else note(box, this.host.t('正在渲染图…'), 'loading', view);
    this.host.figure(code, this.line).then(image => {
      if (box.dataset.code !== code) return;
      showImage(box, image, view);
    }).catch(error => {
      if (box.dataset.code !== code) return;
      if (this.preview && box.querySelector('img')) { box.classList.add('stale'); box.title = error.message; return; }
      note(box, error.needsLua ? this.host.t('允许使用 LuaLaTeX 后才能显示这张图') : this.host.t('这张图没能渲染：{error}', { error: error.message }), 'failed', view);
    });
  }
  toDOM(view) {
    const { root, box } = pictureDOM(this.block || this.preview, 'vis-picture' + (this.preview ? ' preview' : ''));
    this.draw(box, view);
    return root;
  }
  // While the picture is edited its preview stays on show and redraws once typing pauses.
  updateDOM(root, view) {
    const box = root.firstElementChild;
    if (!this.preview || !box?.classList.contains('preview')) return false;
    clearTimeout(box.redraw);
    box.dataset.code = this.code;
    if (this.host.images.has(this.code)) { showImage(box, this.host.images.get(this.code), view); return true; }
    if (box.querySelector('img')) box.classList.add('stale');
    box.redraw = setTimeout(() => { if (box.dataset.code === this.code) this.draw(box, view); }, 900);
    return true;
  }
  ignoreEvent() { return false; }
}

class GraphicWidget extends WidgetType {
  constructor(host, file, block) { super(); this.host = host; this.file = file; this.block = block; this.stamp = host.buildStamp; }
  eq(other) { return other.file === this.file && other.block === this.block && other.stamp === this.stamp; }
  get estimatedHeight() { const hit = this.host.lastGraphic.get(this.file); return this.block ? (hit ? Math.round(hit.height * PT_TO_PX) + 18 : 170) : -1; }
  toDOM(view) {
    const { root, box } = pictureDOM(this.block, 'vis-picture graphic'), last = this.host.lastGraphic.get(this.file);
    box.title = this.file;
    if (last) showImage(box, last, view); else note(box, this.host.t('正在读取图片…'), 'loading', view);
    this.host.graphic(this.file).then(image => showImage(box, image, view))
      .catch(() => {
        if (last) return;
        note(box, this.file, 'failed', view);
      });
    return root;
  }
  ignoreEvent() { return false; }
}

class ChipWidget extends WidgetType {
  constructor(text, title, kind) { super(); this.text = text; this.title = title; this.kind = kind; }
  eq(other) { return other.text === this.text && other.title === this.title && other.kind === this.kind; }
  toDOM() {
    const node = document.createElement('span');
    node.className = 'vis-chip ' + this.kind;
    node.textContent = this.text;
    node.title = this.title;
    return node;
  }
  ignoreEvent() { return false; }
}

function refText(host, item) {
  const values = item.keys.map(key => host.labels[key] ?? null), known = values.every(value => value !== null);
  const text = values.map((value, i) => value ?? item.keys[i] + '?').join(', ');
  return { text: item.command === 'eqref' ? `(${text})` : text, known };
}
function citeText(host, item) {
  const values = item.keys.map(key => host.cites[key] ?? null), known = values.every(value => value !== null);
  return { text: '[' + values.map((value, i) => value ?? item.keys[i]).join(', ') + ']', known };
}

function draw(doc, items, active, host) {
  const out = [];
  for (const [owner, start] of items) {
    const item = { ...owner.item, from: start + owner.item.from, to: start + owner.item.to };
    const near = active.has(owner);
    const conceal = (from, to) => { if (from < to) out.push(Decoration.replace({ owner }).range(from, to)); };
    const replaceWith = (from, to, widget, block = false) => out.push(Decoration.replace({ owner, widget, block }).range(from, to));
    const preview = widget => out.push(Decoration.widget({ owner, widget, preview: true, block: true, side: 1 }).range(doc.lineAt(item.to).to));
    if (item.kind === 'math') {
      const lines = item.display ? wholeLines(doc, item.from, item.to) : null;
      if (!near) replaceWith(lines?.from ?? item.from, lines?.to ?? item.to, new MathWidget(host, item, !!lines), !!lines);
      else if (item.display) preview(new MathWidget(host, item, true));
    } else if (item.kind === 'picture') {
      const lines = wholeLines(doc, item.from, item.to), line = doc.lineAt(item.from).number;
      if (!near) replaceWith(lines?.from ?? item.from, lines?.to ?? item.to, new PictureWidget(host, item.code, line, !!lines, false), !!lines);
      else preview(new PictureWidget(host, item.code, line, true, true));
    } else if (item.kind === 'graphic') {
      const lines = wholeLines(doc, item.from, item.to);
      if (!near) replaceWith(lines?.from ?? item.from, lines?.to ?? item.to, new GraphicWidget(host, item.file, !!lines), !!lines);
    } else if (item.kind === 'heading') {
      const first = doc.lineAt(item.from), last = doc.lineAt(item.to);
      for (let n = first.number; n <= last.number; n++) out.push(Decoration.line({ owner, class: `vis-heading vis-h${item.level}` }).range(doc.line(n).from));
      if (!near) { conceal(item.from, start + item.innerFrom); conceal(start + item.innerTo, item.to); }
    } else if (item.kind === 'style') {
      const innerFrom = start + item.innerFrom, innerTo = start + item.innerTo;
      if (innerFrom < innerTo) out.push(Decoration.mark({ owner, class: 'vis-' + item.style }).range(innerFrom, innerTo));
      if (!near) { conceal(item.from, innerFrom); conceal(innerTo, item.to); }
    } else if (!near) {
      if (item.kind === 'label') replaceWith(item.from, item.to, new ChipWidget(item.key, '\\label{' + item.key + '}', 'label'));
      else {
        const { text, known } = item.kind === 'ref' ? refText(host, item) : citeText(host, item);
        replaceWith(item.from, item.to, new ChipWidget(text, item.keys.join(', '), item.kind + (known ? '' : ' unknown')));
      }
    }
  }
  return out;
}

// Store item positions in CodeMirror's range set, with offsets relative to each range.
// Block widgets depend on surrounding whitespace, so their indexed extent includes the whole line.
function indexItem(doc, item) {
  const heading = item.kind === 'heading';
  const block = heading || item.display || item.kind === 'picture' || item.kind === 'graphic';
  const from = block ? doc.lineAt(item.from).from : item.from;
  const to = block ? doc.lineAt(item.to).to : item.to;
  const relative = { ...item, from: item.from - from, to: item.to - from };
  if (item.innerFrom !== undefined) {
    relative.innerFrom -= from;
    relative.innerTo -= from;
  }
  const owner = { item: relative, length: to - from, nearFrom: heading ? 0 : relative.from, nearTo: heading ? to - from : relative.to };
  return Decoration.mark({ owner }).range(from, to);
}

function nearby(index, ranges) {
  const active = new Map();
  for (const { from, to } of ranges) index.between(from, to, (start, _, { spec: { owner } }) => {
    if (start + owner.nearFrom <= to && start + owner.nearTo >= from) active.set(owner, start);
  });
  return active;
}

function removeItems(set, items, keepPreviews) {
  if (!items.size) return set;
  let filterFrom = Infinity, filterTo = 0;
  for (const [owner, from] of items) {
    filterFrom = Math.min(filterFrom, from);
    filterTo = Math.max(filterTo, from + owner.length);
  }
  return set.update({ filterFrom, filterTo, filter: (_, __, { spec: { owner, preview } }) =>
    !items.has(owner) || (preview && keepPreviews?.has(owner)) });
}

function joinRanges(ranges) {
  const joined = [];
  for (const range of ranges.sort((a, b) => a.from - b.from)) {
    const last = joined.at(-1);
    if (last && range.from <= last.to) last.to = Math.max(last.to, range.to);
    else joined.push(range);
  }
  return joined;
}

export function createVisual({ t, figure, graphic }) {
  const host = {
    t, version: 0, figureVersion: 0, buildStamp: 0, preamble: null, labelsKey: '', macros: {}, labels: {}, cites: {}, equations: {}, path: null,
    formulas: new Map(), images: new Map(), pending: new Map(), lastGraphic: new Map(), graphics: new Map(),
    math(item) {
      const key = `${item.display}|${item.env}|${item.tex}|${item.numbers || ''}`;
      if (!host.formulas.has(key)) {
        if (host.formulas.size > 4000) host.formulas.clear();
        host.formulas.set(key, globalThis.katex ? renderMath(globalThis.katex, item, { macros: host.macros, labels: host.labels }) : null);
      }
      return host.formulas.get(key);
    },
    figure(code, line) {
      if (host.images.has(code)) return Promise.resolve(host.images.get(code));
      if (!host.pending.has(code)) {
        const version = host.figureVersion;
        host.pending.set(code, figure(code, line).then(image => {
          if (version === host.figureVersion) { if (host.images.size > 200) host.images.delete(host.images.keys().next().value); host.images.set(code, image); }
          return image;
        }).finally(() => host.pending.delete(code)));
      }
      return host.pending.get(code);
    },
    graphic(file) {
      const key = host.buildStamp + '|' + file;
      if (!host.graphics.has(key)) {
        if (host.graphics.size > 300) host.graphics.clear();
        const work = graphic(file).then(image => { host.lastGraphic.set(file, image); return image; });
        work.catch(() => host.graphics.delete(key));
        host.graphics.set(key, work);
      }
      return host.graphics.get(key);
    }
  };
  const rebuild = (doc, shown, held) => {
    const items = parseVisual(doc.toString());
    assignNumbers(items, host.equations[host.path] || [], position => doc.lineAt(position).number);
    const indexed = items.map(item => indexItem(doc, item));
    const index = Decoration.set(indexed, true), active = nearby(index, shown);
    const decorations = Decoration.set(draw(doc, indexed.map(({ from, value }) => [value.spec.owner, from]), active, host), true);
    return { index, shown, held, active, decorations, dirty: [] };
  };
  const field = StateField.define({
    create: state => rebuild(state.doc, state.selection.ranges, false),
    update(value, tr) {
      let { held } = value, refreshed = false;
      for (const effect of tr.effects) {
        if (effect.is(installVisual)) return effect.value;
        if (effect.is(setHeld)) held = effect.value;
        if (effect.is(refreshVisual)) refreshed = true;
      }
      if (!tr.docChanged && !tr.selection && !refreshed && held === value.held) return value;
      // While the mouse is down the drawing holds still, so a selection is not chased by moving text.
      const shown = held && !tr.docChanged ? value.shown : tr.newSelection.ranges;
      const doc = tr.newDoc;
      if (!tr.docChanged) {
        if (refreshed) return rebuild(doc, shown, held);
        const active = nearby(value.index, shown), changed = new Map();
        for (const [owner, from] of active) if (!value.active.has(owner)) changed.set(owner, from);
        for (const [owner, from] of value.active) if (!active.has(owner)) changed.set(owner, from);
        const decorations = removeItems(value.decorations, changed).update({ add: draw(doc, changed, active, host), sort: true });
        return { ...value, shown, held, active, decorations };
      }

      const { changes } = tr;
      const mapRange = (from, to) => ({ from: changes.mapPos(from, -1), to: changes.mapPos(to, 1) });
      const dirty = value.dirty.map(({ from, to }) => mapRange(from, to));
      const invalid = new Map(), keepPreviews = new Set();
      changes.iterChangedRanges((from, to, newFrom, newTo) => {
        dirty.push({ from: doc.lineAt(newFrom).from, to: doc.lineAt(newTo).to });
        value.index.between(from, to, (start, end, { spec: { owner } }) => {
          const range = mapRange(start, end);
          if (!invalid.has(owner) && value.active.has(owner) && touches(shown, range.from, range.to)) keepPreviews.add(owner);
          if (from <= start + owner.item.from || to >= start + owner.item.to) keepPreviews.delete(owner);
          invalid.set(owner, start);
          dirty.push(range);
        });
      });
      let index = removeItems(value.index, invalid).map(changes);
      let decorations = removeItems(value.decorations, invalid, keepPreviews).map(changes);
      const active = nearby(index, shown), shifted = new Map();
      for (const [owner, from] of active) if (!value.active.has(owner)) shifted.set(owner, from);
      for (const [owner, from] of value.active) {
        if (!invalid.has(owner) && !active.has(owner)) shifted.set(owner, changes.mapPos(from));
      }
      // A change can also move the selection into a different widget. Reveal it without rendering
      // new previews until the parser has caught up.
      for (const [owner, from] of shifted) {
        active.delete(owner);
        dirty.push({ from, to: from + owner.length });
      }
      index = removeItems(index, shifted);
      decorations = removeItems(decorations, shifted);
      return { index, shown, held, active, decorations, dirty: joinRanges(dirty) };
    },
    provide: self => EditorView.decorations.from(self, value => value.decorations)
  });
  const deferred = ViewPlugin.fromClass(class {
    constructor(view) { this.view = view; this.timer = null; this.queued = false; this.destroyed = false; }
    flush() {
      if (this.destroyed) return;
      const { state } = this.view, { dirty, shown, held } = state.field(field);
      if (!dirty.length || held) return;
      this.view.dispatch({ effects: installVisual.of(rebuild(state.doc, shown, held)) });
    }
    update(update) {
      const { dirty, held, shown } = update.state.field(field);
      const previous = update.startState.field(field);
      if (!dirty.length || held || update.docChanged || previous.held) clearTimeout(this.timer);
      if (!dirty.length || held) return;
      const leftDirty = (update.selectionSet || previous.held) && dirty.some(({ from, to }) =>
        !update.docChanged && touches(previous.shown, from, to) && !touches(shown, from, to));
      const urgent = leftDirty || (update.focusChanged && !update.view.hasFocus) ||
        update.transactions.some(tr => tr.effects.some(effect => effect.is(refreshVisual)));
      if (urgent) {
        clearTimeout(this.timer);
        if (this.queued) return;
        this.queued = true;
        // The view cannot dispatch during its own update. Refresh before the next paint.
        queueMicrotask(() => { this.queued = false; this.flush(); });
      } else if (update.docChanged || previous.held) this.timer = setTimeout(() => this.flush(), REPARSE_DELAY);
    }
    destroy() { this.destroyed = true; clearTimeout(this.timer); }
  });
  const inlineMath = ViewPlugin.fromClass(class {
    constructor(view) {
      this.fonts = view.dom.ownerDocument.fonts;
      this.destroyed = false;
      const measure = {
        read: () => {
          const changes = [], widths = new Map();
          if (this.destroyed) return changes;
          for (const base of view.contentDOM.querySelectorAll('.vis-math:not(.block, .display) .katex-html > .base')) {
            const line = base.closest('.cm-line');
            if (!widths.has(line)) {
              const { paddingLeft, paddingRight } = view.win.getComputedStyle(line);
              widths.set(line, line.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight));
            }
            const available = widths.get(line);
            if (available <= 0) continue;
            const scrolling = base.classList.contains('vis-overflow');
            // A scrolling base's visible box has already shrunk. Use the width inside it.
            const width = scrolling ? base.scrollWidth : base.getBoundingClientRect().width;
            const overflow = width > available + 1;
            if (overflow !== scrolling) changes.push([base, overflow]);
          }
          return changes;
        },
        write: changes => {
          if (this.destroyed || !changes.length) return;
          for (const [base, overflow] of changes) base.classList.toggle('vis-overflow', overflow);
          // A bare request during a measure write can be absorbed by that same pass.
          queueMicrotask(() => { if (!this.destroyed) measureLayout(view); });
        }
      };
      this.measure = () => view.requestMeasure(measure);
      this.fontsLoaded = () => { measureLayout(view); this.measure(); };
      this.fonts?.addEventListener('loadingdone', this.fontsLoaded);
      this.measure();
    }
    update(update) {
      if (update.docChanged || update.viewportChanged || update.geometryChanged || update.selectionSet ||
          update.state.field(field).decorations !== update.startState.field(field).decorations) this.measure();
    }
    destroy() {
      this.destroyed = true;
      this.fonts?.removeEventListener('loadingdone', this.fontsLoaded);
    }
  });
  const pointer = EditorView.domEventHandlers({
    mousedown(event, view) {
      if (event.button !== 0) return false;
      view.dispatch({ effects: setHeld.of(true) });
      const release = () => {
        removeEventListener('mouseup', release, true);
        setTimeout(() => view.dispatch({ effects: setHeld.of(false) }), 0);
      };
      addEventListener('mouseup', release, true);
      return false;
    }
  });
  return {
    extension: [field, deferred, inlineMath, pointer],
    // True when formulas or pictures have to be drawn again.
    setContext({ preamble = '', labels = {}, cites = {}, equations = {} }) {
      const labelsKey = JSON.stringify([labels, cites, equations]), newPreamble = preamble !== host.preamble;
      if (!newPreamble && labelsKey === host.labelsKey) return false;
      if (newPreamble) { host.preamble = preamble; host.macros = documentMacros(preamble); host.images.clear(); host.figureVersion++; }
      host.labelsKey = labelsKey; host.labels = labels; host.cites = cites; host.equations = equations;
      host.formulas.clear(); host.version++;
      return true;
    },
    // Which file is open: the build's equation numbers are per file.
    setFile(path) { host.path = path; },
    clearFigures() { host.images.clear(); host.figureVersion++; },
    // A build may have regenerated the graphics a document includes.
    built() { host.buildStamp++; }
  };
}
