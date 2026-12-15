// The source pane: CodeMirror 6 with LaTeX highlighting, wrapped lines, search, undo, error marks,
// and changes made elsewhere (a model, another editor) merged in place with the lines they touched lit.
import {
  EditorState, EditorView, ViewPlugin, Compartment, StateEffect, StateField, Transaction, Annotation, Prec, Decoration, keymap,
  lineNumbers, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, drawSelection, dropCursor,
  rectangularSelection, crosshairCursor, defaultKeymap, history, historyKeymap, indentWithTab,
  searchKeymap, openSearchPanel, highlightSelectionMatches, closeBrackets, closeBracketsKeymap, setDiagnostics, lintGutter, lintKeymap,
  StreamLanguage, syntaxHighlighting, HighlightStyle, bracketMatching, indentOnInput, tags, stex
} from '/vendor/codemirror.mjs';
import { changedLines, textChanges } from './diff.js';
import { refreshVisual } from './visual.js?v=0.2.4';
import { createVerticalScrollbar } from './scrollbar.js?v=1';

const external = Annotation.define();
// CodeMirror's resize observer may skip a resize delivered just after a document update.
// Pane widths can change independently of the window, including while dragging the splitter.
const measurePaneWidth = ViewPlugin.fromClass(class {
  constructor(view) {
    const Observer = view.win.ResizeObserver;
    if (!Observer) return;
    let width;
    this.observer = new Observer(([{ contentRect }]) => {
      if (width === contentRect.width) return;
      width = contentRect.width;
      view.requestMeasure();
    });
    this.observer.observe(view.scrollDOM);
  }
  destroy() { this.observer?.disconnect(); }
});
// Colours come from the page's theme variables (editor.css), so the editor follows Starport's theme.
const theme = EditorView.theme({
  '&': { height: '100%', minWidth: 0, backgroundColor: 'var(--paper)', color: 'var(--ink)', fontSize: '13.5px' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--tex-mono)', fontVariantLigatures: 'none', lineHeight: '1.6' },
  '.cm-content': { minWidth: 0, caretColor: 'var(--accent)', padding: '10px 0 40vh' },
  '.cm-line': { padding: '0 14px 0 8px' },
  '.cm-gutters': { backgroundColor: 'var(--panel)', color: 'var(--muted)', borderRight: '1px solid var(--line)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--hover)', color: 'var(--ink)' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--hover) 55%, transparent)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: 'var(--tex-source-selection, var(--surface-selection))' },
  '.cm-selectionMatch': { backgroundColor: 'color-mix(in srgb, var(--accent) 16%, transparent)' },
  '&.cm-focused .cm-matchingBracket, &.cm-focused .cm-nonmatchingBracket': { backgroundColor: 'color-mix(in srgb, var(--accent) 22%, transparent)', outline: 'none' },
  '.cm-searchMatch': { backgroundColor: 'color-mix(in srgb, var(--ink-warning) 30%, transparent)', outline: 'none' },
  '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'color-mix(in srgb, var(--ink-warning) 55%, transparent)' },
  '.cm-panels': { backgroundColor: 'var(--panel)', color: 'var(--ink)' },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--line)' },
  '.cm-panels.cm-panels-bottom': { borderTop: '1px solid var(--line)' },
  '.cm-textfield, .cm-button': { backgroundColor: 'var(--field)', backgroundImage: 'none', border: '1px solid var(--line)', borderRadius: '4px', color: 'var(--ink)' },
  '.cm-tooltip': { backgroundColor: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--ink)' },
  '.cm-lintRange-error': { backgroundImage: 'none', textDecoration: 'underline wavy var(--ink-danger-strong)', textUnderlineOffset: '3px' },
  '.cm-lintRange-warning': { backgroundImage: 'none', textDecoration: 'underline dotted var(--ink-warning)', textUnderlineOffset: '3px' },
  '.cm-diagnostic-error': { borderLeftColor: 'var(--ink-danger-strong)' },
  '.cm-diagnostic-warning': { borderLeftColor: 'var(--ink-warning)' }
}, { dark: true });
const style = HighlightStyle.define([
  { tag: tags.tagName, color: 'var(--accent)' },
  { tag: tags.keyword, color: 'var(--ink-warning)' },
  { tag: tags.atom, color: 'var(--ink-success)' },
  { tag: tags.comment, color: 'var(--muted)', fontStyle: 'italic' },
  { tag: tags.bracket, color: 'var(--faint)' },
  { tag: tags.number, color: 'var(--ink-success)' },
  { tag: [tags.string, tags.special(tags.variableName)], color: 'var(--ink-warning)' },
  { tag: tags.invalid, color: 'var(--ink-danger-strong)' }
]);

// drawSelection paints behind the text, so use a mark for the selected foreground.
const selectedInk = Decoration.mark({ class: 'tex-selected-ink' });
const selectionInk = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = this.measure(view); }
  update({ view, docChanged, selectionSet, viewportChanged }) {
    if (docChanged || selectionSet || viewportChanged) this.decorations = this.measure(view);
  }
  measure(view) {
    const marks = [];
    for (const range of view.state.selection.ranges) {
      if (range.empty) continue;
      for (const visible of view.visibleRanges) {
        const from = Math.max(range.from, visible.from), to = Math.min(range.to, visible.to);
        if (from < to) marks.push(selectedInk.range(from, to));
      }
    }
    return Decoration.set(marks);
  }
}, { decorations: plugin => plugin.decorations });

// Lines lit for a moment: changes from outside, or the line a jump landed on.
const mark = StateEffect.define();
const marks = StateField.define({
  create: () => Decoration.none,
  update(value, tr) {
    value = value.map(tr.changes);
    for (const effect of tr.effects) if (effect.is(mark)) {
      const { lines, kind, hit } = effect.value, doc = tr.state.doc;
      const ranges = kind ? lines.filter(n => n >= 1 && n <= doc.lines).slice(0, 400)
        .map(n => Decoration.line({ class: kind }).range(doc.line(n).from)) : [];
      if (hit) ranges.push(Decoration.mark({ class: 'flash-hit' }).range(hit.from, hit.to));
      value = Decoration.set(ranges, true);
    }
    return value;
  },
  provide: field => EditorView.decorations.from(field)
});

const HEADING = /\\(part|chapter|section|subsection|subsubsection)\*?\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g;
const LEVEL = { part: 0, chapter: 1, section: 2, subsection: 3, subsubsection: 4 };

// What is selected, or null. A selection ending at the very start of a line does not count that line.
function selectionOf(state) {
  const { main } = state.selection, { doc } = state;
  if (main.empty) return null;
  const last = doc.lineAt(main.to);
  return { fromLine: doc.lineAt(main.from).number, toLine: last.from === main.to ? last.number - 1 : last.number, text: doc.sliceString(main.from, main.to) };
}

export function createSource(parent, { onChange, onSelection, onCursor, onSave, onWorldSwitchTalk = null, scrollbarLabel = 'LaTeX' }) {
  let version = 0, clearMarks = null, visualLayer = [];
  const visualSlot = new Compartment();
  const extensions = [
    lineNumbers(), highlightActiveLineGutter(), highlightSpecialChars(), history(), drawSelection(), selectionInk, dropCursor(),
    EditorState.allowMultipleSelections.of(true), indentOnInput(), syntaxHighlighting(style), bracketMatching(),
    closeBrackets(), EditorState.languageData.of(() => [{ closeBrackets: { brackets: ['(', '[', '{'] } }]),
    rectangularSelection(), crosshairCursor(), highlightActiveLine(), highlightSelectionMatches(),
    ...(typeof onWorldSwitchTalk === 'function'
      ? [Prec.highest(keymap.of([
          { key: 'Shift-Tab', preventDefault: true, run: () => (onWorldSwitchTalk(), true) }
        ]))]
      : []),
    Prec.high(keymap.of([
      { key: 'Mod-s', preventDefault: true, run: () => (onSave(), true) }
    ])),
    keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...lintKeymap, indentWithTab]),
    StreamLanguage.define(stex), EditorView.lineWrapping, lintGutter(), marks, theme, measurePaneWidth,
    EditorView.contentAttributes.of({ spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off', 'aria-label': 'LaTeX' }),
    EditorView.updateListener.of(update => {
      if (update.docChanged) {
        version++;
        if (!update.transactions.some(tr => tr.annotation(external))) onChange();
      }
      if (update.selectionSet || update.docChanged) {
        const { main } = update.state.selection;
        onCursor(update.state.doc.lineAt(main.head).number);
        onSelection(selectionOf(update.state));
      }
    })
  ];
  const stateFor = doc => EditorState.create({ doc, extensions: [...extensions, visualSlot.of(visualLayer)] });
  const view = new EditorView({ parent, state: stateFor('') });
  view.scrollDOM.id = 'latex-source-scroll';
  const scrollbar = createVerticalScrollbar({
    host: parent, scroller: view.scrollDOM, content: view.contentDOM, label: scrollbarLabel
  });

  const light = (lines, kind, ms, hit) => {
    clearTimeout(clearMarks);
    view.dispatch({ effects: mark.of({ lines, kind, hit }) });
    clearMarks = setTimeout(() => view.dispatch({ effects: mark.of({ lines: [], kind: null }) }), ms);
  };
  const lineRange = line => view.state.doc.line(Math.min(Math.max(1, line), view.state.doc.lines));

  return {
    view,
    focus: () => view.focus(),
    openSearch() {
      openSearchPanel(view);
      const field = view.dom.querySelector('.cm-search [main-field], .cm-search input[name="search"]');
      if (field) {
        field.focus({ preventScroll: true });
        field.select();
      }
    },
    isSourceFocused(target) {
      const inside = node => node?.nodeType === 1 && view.contentDOM.contains(node) && !node.closest('.cm-panels, .cm-tooltip');
      return view.hasFocus && inside(view.root.activeElement) && inside(target);
    },
    text: () => view.state.doc.toString(),
    version: () => version,
    // A newly opened file starts its own undo history.
    load(text) { view.setState(stateFor(text)); version++; scrollbar.sync(); },
    setVisual(layer) {
      visualLayer = layer;
      view.dispatch({ effects: visualSlot.reconfigure(layer) });
      scrollbar.sync();
    },
    syncScrollbar: scrollbar.sync,
    redrawVisual() { view.dispatch({ effects: refreshVisual.of(null) }); },
    // Text changed on disk: only the changed lines are replaced, each on its own, so the caret, scroll,
    // undo and anything typed between them stay put.
    merge(text) {
      text = text.replace(/\r\n?/g, '\n');
      const old = view.state.doc.toString();
      if (old === text) return null;
      view.dispatch({ changes: textChanges(old, text), annotations: [external.of(true), Transaction.addToHistory.of(false)] });
      const lines = changedLines(old, text);
      light(lines, 'changed', 6000);
      return { from: lines[0], to: lines.at(-1) };
    },
    selection: () => selectionOf(view.state),
    reveal(line, { column = 0, length = 0, flash = true, focus = true, keepSelection = false } = {}) {
      if (view.compositionStarted) return;
      const target = lineRange(line);
      const anchor = target.from + Math.min(target.length, Math.max(0, column));
      const end = Math.min(target.to, anchor + Math.max(0, length));
      view.dispatch({ ...(keepSelection ? {} : { selection: { anchor } }), effects: EditorView.scrollIntoView(anchor, { y: 'center' }) });
      if (flash) light(end > anchor ? [] : [target.number], 'flash', 1600, end > anchor ? { from: anchor, to: end } : null);
      if (focus) view.focus();
    },
    cursor() {
      const head = view.state.selection.main.head, line = view.state.doc.lineAt(head);
      return { line: line.number, column: head - line.from };
    },
    // The headings above the caret, innermost last: "\section{Intro} › \subsection{Setup}".
    outline() {
      const upto = view.state.doc.sliceString(0, view.state.doc.lineAt(view.state.selection.main.head).to);
      const open = [];
      for (const match of upto.matchAll(HEADING)) {
        const level = LEVEL[match[1]];
        while (open.length && open.at(-1).level >= level) open.pop();
        open.push({ level, text: `\\${match[1]}{${match[2].trim().slice(0, 60)}}` });
      }
      return open.map(item => item.text).join(' › ');
    },
    diagnose(problems) {
      const doc = view.state.doc;
      const list = problems.filter(p => p.line).map(p => {
        const line = doc.line(Math.min(Math.max(1, p.line), doc.lines));
        return { from: line.from, to: line.to, severity: p.kind === 'error' ? 'error' : 'warning', message: p.message };
      });
      view.dispatch(setDiagnostics(view.state, list));
    }
  };
}
