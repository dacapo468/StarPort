import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { registerHooks } from 'node:module';
import { EditorState } from '../public/vendor/codemirror.mjs';
import { parseVisual } from '../public/latex/visual-parse.js';
import { assignNumbers, collectMacros, documentMacros, mathSource, numberedRows, renderMath } from '../public/latex/visual-math.js';
import { LatexFigures, figureSource, findGraphic, graphicPaths, parseAux, readLabels } from '../src/latex/figures.mjs';
import { LatexBuilds, buildFolder, cacheFolder, findTex, synctexEdit } from '../src/latex/build.mjs';
import { execFile } from 'node:child_process';
import { createHub } from '../src/server.mjs';

const context = {};
context.globalThis = context;
runInNewContext(readFileSync(new URL('../public/vendor/katex.min.js', import.meta.url), 'utf8'), context);
const katex = context.katex;
const browserImports = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '/vendor/codemirror.mjs' && context.parentURL?.endsWith('/latex/visual.js')) {
      return next(new URL('../public/vendor/codemirror.mjs', import.meta.url).href, context);
    }
    return next(specifier, context);
  }
});
const { createVisual, refreshVisual } = await import('../public/latex/visual.js').finally(() => browserImports.deregister());
const kinds = text => parseVisual(text).map(item => item.kind);
const slice = (text, item) => text.slice(item.from, item.to);

test('visual editing maps existing widgets and parses once on pause, movement, refresh or blur', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const doc = 'Start\n$$ab$$\nMiddle\n$z$\n' + '$x$\n'.repeat(2000);
  const visual = createVisual({ t: text => text });
  const [field, plugin] = visual.extension;
  const view = { state: EditorState.create({ doc, extensions: visual.extension }), hasFocus: true };
  const deferred = plugin.create(view);
  t.after(() => deferred.destroy());
  view.dispatch = (spec = {}, focusChanged = false) => {
    const startState = view.state, tr = startState.update(spec);
    view.state = tr.state;
    deferred.update({ startState, state: view.state, view, docChanged: tr.docChanged, selectionSet: !!tr.selection, focusChanged, transactions: [tr] });
  };
  const math = position => {
    const widgets = [];
    view.state.field(field).decorations.between(position, position, (from, to, value) => {
      if (value.spec.widget?.item) widgets.push({ from, to, widget: value.spec.widget });
    });
    return widgets[0];
  };
  const textType = Object.getPrototypeOf(view.state.doc);
  const stringify = t.mock.method(textType, 'toString');
  const originalZ = math(doc.indexOf('$z$'));
  const edit = (from, insert) => view.dispatch({ changes: { from, insert }, selection: { anchor: from + insert.length } });

  edit(9, '1'); // Editing a closed display formula reveals its whole replacement.
  assert.equal(math(8), undefined);
  const keptZ = math(originalZ.from + 1);
  assert.equal(keptZ.from, originalZ.from + 1);
  assert.equal(keptZ.widget, originalZ.widget, 'an unrelated widget keeps its identity');
  t.mock.timers.tick(90);
  edit(10, '2');
  t.mock.timers.tick(90);
  edit(11, '3');
  assert.equal(stringify.mock.callCount(), 0);
  t.mock.timers.tick(119);
  assert.equal(stringify.mock.callCount(), 0);
  t.mock.timers.tick(1);
  assert.equal(stringify.mock.callCount(), 1);
  const preview = math(view.state.doc.line(2).to);
  assert.equal(preview.widget.item.tex, 'a123b');
  assert.equal(preview.from, preview.to, 'the display preview leaves the source visible');

  edit(12, '4');
  assert.equal(math(view.state.doc.line(2).to).widget, preview.widget, 'typing keeps the last completed preview');
  view.dispatch({ selection: { anchor: 0 } });
  await Promise.resolve();
  assert.equal(stringify.mock.callCount(), 2);
  assert.equal(math(8).widget.item.tex, 'a1234b');
  assert.ok(math(8).to > math(8).from);
  view.dispatch({ selection: { anchor: 9 } });
  assert.equal(math(8), undefined, 'entering a formula reveals source synchronously');
  assert.equal(stringify.mock.callCount(), 2);

  edit(9, '5');
  view.dispatch({ effects: refreshVisual.of(null) });
  assert.equal(stringify.mock.callCount(), 3);
  edit(9, '6');
  view.hasFocus = false;
  view.dispatch({}, true);
  await Promise.resolve();
  assert.equal(stringify.mock.callCount(), 4);
  assert.equal(math(view.state.doc.line(2).to).widget.item.tex, 'a651234b');
  t.mock.timers.tick(120);
  assert.equal(stringify.mock.callCount(), 4, 'an immediate refresh cancels the pending timer');
});

test('formulas are found in every form, and escapes, comments and verbatim text are not formulas', () => {
  const text = String.raw`\begin{document}
Cost \$5 and $a+b$, \(c\), $$d$$ and \[e\].
% $not math$
\verb|$no$| and \begin{verbatim}$no$\end{verbatim}
\begin{align}
  x &= 1 \label{eq:x} \\
  y &= 2
\end{align}
\end{document}`;
  const items = parseVisual(text);
  assert.deepEqual(items.map(i => [i.kind, i.display]).slice(0, 5), [['math', false], ['math', false], ['math', true], ['math', true], ['math', true]]);
  assert.deepEqual(items.slice(0, 4).map(i => i.tex), ['a+b', 'c', 'd', 'e']);
  assert.equal(items[4].env, 'align');
  assert.equal(items.length, 5, 'a \\label inside a formula belongs to the formula');
});

test('a stray dollar cannot swallow the next paragraph, and the preamble is not drawn', () => {
  assert.deepEqual(kinds('\\begin{document}\nFive $ dollars.\n\nNext $x$ here.\n\\end{document}').length, 1);
  assert.equal(parseVisual('\\begin{document}\nFive $ dollars.\n\nNext $x$ here.')[0].tex, 'x');
  assert.deepEqual(kinds('\\documentclass{a}\n\\newcommand{\\x}{$y$}\n\\begin{document}\nz\n\\end{document}'), []);
  assert.deepEqual(kinds('An included file with $x$.'), ['math'], 'a file without \\begin{document} is all body');
  assert.deepEqual(kinds('\\begin{equation} unclosed'), []);
});

test('pictures are whole, nested ones included, and Feynman diagrams end at their semicolon', () => {
  const text = String.raw`\begin{tikzpicture}
  \node {\begin{tikzpicture}\draw (0,0) -- (1,1);\end{tikzpicture}};
  \node {$x$};
\end{tikzpicture}
\feynmandiagram [horizontal=a to b] { a -- [photon] b };
\tikz \draw (0,0) -- (1,0);
after`;
  const items = parseVisual(text);
  assert.deepEqual(items.map(i => i.kind), ['picture', 'picture', 'picture']);
  assert.ok(items[0].code.endsWith('\\end{tikzpicture}') && items[0].code.includes('$x$'));
  assert.equal(items[1].code, '\\feynmandiagram [horizontal=a to b] { a -- [photon] b };');
  assert.equal(items[2].code, '\\tikz \\draw (0,0) -- (1,0);');
});

test('headings, styles, references, citations, labels and graphics carry their parts', () => {
  const text = String.raw`\section*{Intro to $x$}\label{sec:a}
\textbf{bold \emph{both}} see \eqref{eq:z}, \cite[p.~2]{knuth, dirac}.
\includegraphics[width=.5\linewidth]{figs/plot}`;
  const items = parseVisual(text);
  assert.deepEqual(items.map(i => i.kind), ['heading', 'math', 'label', 'style', 'style', 'ref', 'cite', 'graphic']);
  assert.equal(items[0].level, 2);
  assert.equal(text.slice(items[0].innerFrom, items[0].innerTo), 'Intro to $x$');
  assert.equal(items[3].style, 'bold'); assert.equal(items[4].style, 'italic');
  assert.equal(text.slice(items[4].innerFrom, items[4].innerTo), 'both');
  assert.deepEqual(items[5].keys, ['eq:z']); assert.equal(items[5].command, 'eqref');
  assert.deepEqual(items[6].keys, ['knuth', 'dirac']);
  assert.equal(items[7].file, 'figs/plot');
  assert.equal(slice(text, items[7]), '\\includegraphics[width=.5\\linewidth]{figs/plot}');
});

test('the document\'s own macros are read, with arguments, operators and paired delimiters', () => {
  const macros = collectMacros(String.raw`\newcommand{\Hil}{\mathcal{H}}
\newcommand*\pair[2]{\langle #1, #2\rangle}
\renewcommand{\vec}[1]{\mathbf{#1}}
\newcommand{\unused}[2]{#2}
\newcommand{\opt}[2][a]{#1#2}
\def\R{\mathbb{R}}
\def\twice#1{#1#1}
\DeclareMathOperator{\sgn}{sgn}
\DeclareMathOperator*{\argmax}{arg\,max}
\DeclarePairedDelimiter{\abs}{\lvert}{\rvert}
% \newcommand{\gone}{x}`);
  assert.equal(macros['\\Hil'], '\\mathcal{H}');
  assert.equal(macros['\\sgn'], '\\operatorname{sgn}');
  assert.equal(macros['\\argmax'], '\\operatorname*{arg\\,max}');
  assert.equal(macros['\\gone'], undefined);
  assert.equal(macros['\\opt'], undefined, 'an optional argument KaTeX cannot take');
  const draw = tex => renderMath(katex, { tex, display: false, env: null }, { macros });
  for (const tex of ['\\Hil', '\\pair{a}{b}', '\\vec{v}', '\\R', '\\twice{x}', '\\sgn x', '\\argmax_x f', '\\abs{x}']) assert.ok(draw(tex), tex);
  assert.ok(draw('\\unused{hidden}{shown}').includes('shown'.at(0)));
  assert.ok(!draw('\\unused{Q}{P}').includes('>Q<'), 'an unused argument is consumed, not drawn');
});

test('physics notation draws when the package is loaded', () => {
  const macros = documentMacros('\\usepackage{physics}\n\\usepackage{slashed}');
  for (const tex of ['\\abs{x}', '\\norm{v}', '\\dv{f}{x}', '\\dv{x}', '\\dv[2]{f}{x}', '\\pdv{f}{x}', '\\expval{A}', '\\expval{A}{\\psi}', '\\mel{a}{H}{b}', '\\braket{a}{b}', '\\braket{a}',
    '\\comm{A}{B}', '\\acomm{A}{B}', '\\qty(\\frac{a}{b})', '\\qty[x]', '\\qty{x}', '\\qty|x|', '\\dd{x}', '\\tr A', '\\vb{r}', '\\grad f', '\\order{x^2}', '\\slashed{p}', '\\bm{x}'])
    assert.ok(renderMath(katex, { tex, display: true, env: null }, { macros }), tex);
  assert.equal(documentMacros('\\usepackage{amsmath}')['\\dv'], undefined, 'not defined for documents without it');
  assert.equal(documentMacros('\\usepackage{physics}\n\\newcommand{\\dv}{mine}')['\\dv'], 'mine', 'the document\'s own definition wins');
});

test('environments become KaTeX\'s, and a label becomes the real equation number', () => {
  assert.equal(mathSource({ tex: 'a\\label{x}', env: 'equation' }, { x: '3' }).tagged, 'a\\tag{3}');
  assert.equal(mathSource({ tex: 'a\\label{x}', env: 'equation' }, {}).tagged, 'a', 'not built yet: no number');
  assert.equal(mathSource({ tex: 'a\\label{x}', env: 'equation*' }, { x: '3' }).tagged, 'a');
  assert.equal(mathSource({ tex: 'a&=b\\nonumber', env: 'align' }).plain, '\\begin{align*}a&=b\\end{align*}');
  for (const env of ['equation', 'equation*', 'align', 'align*', 'flalign', 'gather', 'gather*', 'multline', 'multline*', 'eqnarray', 'displaymath'])
    assert.ok(renderMath(katex, { tex: env === 'eqnarray' ? 'a&=&b\\\\c&=&d' : env.startsWith('equation') || env === 'displaymath' ? 'a=b' : 'a&=b\\\\c&=d'.replaceAll(env.startsWith('gather') || env.startsWith('multline') ? '&' : '\0', ''), display: true, env }), env);
  assert.ok(renderMath(katex, { tex: '{2}a&=b&c&=d', display: true, env: 'alignat' }));
  const row = renderMath(katex, { tex: 'a&=b\\label{p}\\\\c&=d\\label{q}', display: true, env: 'align' }, { labels: { p: '4', q: '5' } });
  assert.ok(row.includes('4') && row.includes('5'), 'each row keeps its own number');
  assert.ok(renderMath(katex, { tex: '\\begin{split}a\\label{s}\\\\b\\end{split}', display: true, env: 'equation' }, { labels: { s: '6' } }), 'a number that cannot sit there is dropped, the formula stays');
  assert.equal(renderMath(katex, { tex: '\\notacommand{x}', display: false, env: null }), null);
  assert.doesNotMatch(renderMath(katex, { tex: '\\href{javascript:x}{y}', display: false, env: null }) ?? '', /<a\s/, 'links in formulas are not trusted');
});

const FAKE_TEX = fileURLToPath(new URL('./fixtures/fake-tex.mjs', import.meta.url));
function project(files, prefix = 'starport-visual-') {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  for (const [file, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), text); }
  return dir;
}

test('the last build\'s numbers are read for labels and citations', () => {
  const { labels, cites } = parseAux(String.raw`\newlabel{eq:z}{{1}{1}{Intro}{equation.1.1}{}}
\newlabel{eq:z@cref}{{[equation][1][]1}{[1][1][]1}}
\newlabel{sec:a}{{2.1}{3}}
\newlabel{app}{{\relax A}{9}}
\bibcite{knuth}{1}
\bibcite{dirac}{{2}{1930}{{Dirac}}{{}}}`);
  assert.deepEqual(labels, { 'eq:z': '1', 'sec:a': '2.1', app: 'A' });
  assert.deepEqual(cites, { knuth: '1', dirac: '2' });
});

test('graphics are found as TeX would, and only below the main file\'s folder', async () => {
  const dir = project({ 'paper/main.tex': '', 'paper/figs/plot.png': 'x', 'paper/a.pdf': 'x', 'paper/note.txt': 'x', 'secret.png': 'x' });
  const root = join(dir, 'paper'), preamble = '\\graphicspath{{figs/}{other/}}\n% \\graphicspath{{no/}}\n';
  assert.deepEqual(graphicPaths(preamble), ['figs/', 'other/']);
  assert.equal((await findGraphic(root, 'plot', preamble)).type, 'image/png');
  assert.equal((await findGraphic(root, 'a', '')).type, 'application/pdf');
  for (const bad of ['../secret.png', '../secret', join(dir, 'secret.png')]) await assert.rejects(findGraphic(root, bad, ''), error => error.status === 400 || error.status === 404, bad);
  await assert.rejects(findGraphic(root, 'note.txt', ''), { status: 404 });
});

test('a picture compiles alone with the real preamble, once, under the same limits as a build', { timeout: 20000 }, async () => {
  const dir = project({ 'paper/main.tex': '', 'paper/figures/user.pdf': 'user PDF' }), root = join(dir, 'paper', 'main.tex');
  const figures = new LatexFigures({ tools: async () => ({ engine: process.execPath, prefix: [FAKE_TEX] }) });
  const base = { workspace: dir, root, rootRel: 'paper/main.tex', engine: 'pdflatex', outDir: dirname(root), cacheDir: cacheFolder(dir, 'paper/main.tex') };
  const options = { rawPreamble: '\\documentclass{article}\n', fullPreamble: '\\documentclass{article}\n' };
  const code = '\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}', runs = () => readFileSync(join(base.cacheDir, 'figures', 'runs.txt'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  try {
    const [first, second] = await Promise.all([figures.render(base, code, options), figures.render(base, code, options)]);
    assert.match(first.toString(), /^%PDF/); assert.equal(second.toString(), first.toString());
    assert.equal(runs().length, 1, 'asked twice at once: one run');
    assert.equal(runs()[0].openin, 'p'); assert.equal(runs()[0].preview, true);
    assert.equal(realpathSync.native(runs()[0].cwd), join(dir, 'paper'), 'relative \\input lines still work');
    await figures.render(base, code, options);
    assert.equal(runs().length, 1, 'kept for next time');
    await figures.render(base, code, { ...options, fullPreamble: options.fullPreamble + '% an edited macro file' });
    assert.equal(runs().length, 2, 'a changed macro file draws it again');
    await assert.rejects(figures.render(base, '\\begin{tikzpicture}BROKEN\\end{tikzpicture}', options), error => error.status === 422 && /Undefined control sequence/.test(error.message));
    await assert.rejects(figures.render(base, '\\input{other}', options), { status: 400 }, 'only pictures');
    await assert.rejects(figures.render({ ...base, engine: 'lualatex' }, code, options), error => error.status === 409 && error.data.needsLua);
    await figures.render({ ...base, engine: 'lualatex', luaAllowed: true }, code, options);
    assert.equal(runs().at(-1).openin, 'r');
    assert.deepEqual(readdirSync(join(base.outDir, 'figures')), ['user.pdf']);
    assert.equal(readFileSync(join(base.outDir, 'figures', 'user.pdf'), 'utf8'), 'user PDF');
    await assert.rejects(figures.render(base, code + ' ', { rawPreamble: null, fullPreamble: '' }), { status: 400 });
    assert.ok(figureSource('\\documentclass{a}', 'X').includes('\\usepackage[active,tightpage]{preview}'));
  } finally { await figures.close(); }
});

test('HTTP: the visual mode gets macros, numbers, pictures\' refusals and graphics through the token', { timeout: 20000 }, async t => {
  const registry = { resolve: () => ({ command: process.execPath, prefixArgs: [] }), probe: async () => ({}), list: async () => [], record: () => {} };
  const hub = createHub({ port: 0, dataDir: mkdtempSync(join(tmpdir(), 'starport-visual-hub-')), registry });
  const port = await hub.listen(); t.after(() => hub.close());
  const base = 'http://127.0.0.1:' + port + '/api/latex/', headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };
  const dir = project({ 'main.tex': '\\documentclass{article}\n\\input{defs}\n\\begin{document}\nx\n\\end{document}\n', 'defs.tex': '\\newcommand{\\Hil}{\\mathcal{H}}\n', 'plot.png': 'PNGDATA', });
  const chat = hub.store.newChat({ workspace: dir });
  const post = (path, data) => fetch(base + path, { method: 'POST', headers, body: JSON.stringify({ chatId: chat.id, ...data }) });
  assert.equal((await post('link', { root: 'main.tex' })).status, 200);
  assert.equal((await fetch(base + 'context?chatId=' + chat.id)).status, 401);
  const context = await (await fetch(base + 'context?chatId=' + chat.id, { headers })).json();
  assert.match(context.preamble, /\\newcommand\{\\Hil\}/, 'a macro kept in another file');
  assert.deepEqual(context.labels, {});
  const image = await fetch(base + 'graphic?name=plot&chatId=' + chat.id, { headers });
  assert.equal(image.headers.get('content-type'), 'image/png'); assert.equal(await image.text(), 'PNGDATA');
  assert.equal((await fetch(base + 'graphic?name=../x&chatId=' + chat.id, { headers })).status, 404);
  assert.equal((await post('figure', { code: 'not a picture' })).status, 400);
});

test('the editor page loads the visual mode and offers its switch', () => {
  const page = readFileSync(new URL('../public/latex/index.html', import.meta.url), 'utf8');
  assert.match(page, /id="visual-mode"/);
  assert.match(page, /src="\/vendor\/katex\.min\.js"/);
  const visualImport = name => readFileSync(new URL('../public/latex/' + name, import.meta.url), 'utf8')
    .match(/from '(\.\/visual\.js\?v=[^']+)'/)?.[1];
  assert.ok(visualImport('main.js'));
  assert.equal(visualImport('source.js'), visualImport('main.js'), 'both callers must share refreshVisual');
  const english = readFileSync(new URL('../public/i18n.js', import.meta.url), 'utf8');
  for (const text of ['可视', '正在渲染图…', '允许这个主文件用 LuaLaTeX']) assert.ok(english.includes(`"${text}":`), text);
});

test('the wrapping source pane bounds wide visual widgets without disabling inline math breaks', () => {
  const readEditor = file => readFileSync(new URL('../public/latex/' + file, import.meta.url), 'utf8');
  const source = readEditor('source.js'), css = readEditor('editor.css');
  assert.match(source, /EditorView\.lineWrapping/);
  assert.match(source, /'\.cm-content':\s*\{[^}]*\bminWidth:\s*0/);
  assert.match(css, /\.vis-math:is\(\.block, \.display\)\s*\{[^}]*max-width:\s*100%[^}]*overflow-x:\s*auto/);
  assert.match(css, /\.vis-math\s*\{[^}]*position:\s*relative/);
  assert.match(css, /\.vis-math:not\(\.block, \.display\) \.katex-html > \.base\.vis-overflow\s*\{[^}]*max-width:\s*100%[^}]*overflow-x:\s*auto/);
  assert.doesNotMatch(css, /\.vis-math:not\(\.block, \.display\) \.katex-html > \.base\s*\{/);
  for (const selector of [/\.vis-picture\s*\{/, /span\.vis-picture\s*\{/, /\.vis-picture img\s*\{/]) {
    assert.match(css, new RegExp(selector.source + '[^}]*max-width:\\s*100%'));
  }
  assert.match(css, /\.vis-chip\s*\{[^}]*white-space:\s*normal[^}]*overflow-wrap:\s*anywhere/);
});

test('only an oversized inline math group scrolls, and widening the line restores its baseline', async t => {
  const { extension } = createVisual({});
  const [, , plugin] = extension;
  const line = { clientWidth: 320 };
  const base = initialWidth => {
    const classes = new Set();
    return {
      scrollWidth: initialWidth,
      classList: {
        contains: name => classes.has(name),
        toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name)
      },
      closest: () => line,
      getBoundingClientRect() { return { width: classes.has('vis-overflow') ? line.clientWidth - 22 : this.scrollWidth }; }
    };
  };
  const ordinary = base(30), wide = base(540), atEdge = base(298.5);
  let pending, remeasurements = 0;
  const fonts = new EventTarget();
  const view = {
    contentDOM: { querySelectorAll: () => [ordinary, wide, atEdge] },
    dom: { ownerDocument: { fonts } },
    win: { getComputedStyle: () => ({ paddingLeft: '8px', paddingRight: '14px' }) },
    viewState: {},
    requestMeasure(request) {
      if (request) pending = request;
      else {
        assert.equal(this.viewState.mustMeasureContent, true);
        this.viewState.mustMeasureContent = false;
        remeasurements++;
      }
    }
  };
  const instance = plugin.create(view);
  t.after(() => instance.destroy());
  const scrolling = widget => widget.classList.contains('vis-overflow');
  const measure = async () => {
    assert.ok(pending);
    const request = pending;
    pending = null;
    const beforeWrite = remeasurements;
    request.write(request.read());
    assert.equal(remeasurements, beforeWrite, 'layout is scheduled after the write phase');
    await Promise.resolve();
  };
  await measure();
  assert.deepEqual([ordinary, wide, atEdge].map(scrolling), [false, true, false]);
  assert.equal(remeasurements, 1);
  line.clientWidth = 400;
  instance.update({ geometryChanged: true });
  await measure();
  assert.equal(scrolling(wide), true, 'the narrowed box fits, but its scrollable contents still exceed the line');
  assert.equal(remeasurements, 1, 'a no-op does not reschedule measurement');
  line.clientWidth = 600;
  instance.update({ geometryChanged: true });
  await measure();
  assert.equal(scrolling(wide), false);
  line.clientWidth = 320;
  instance.update({ geometryChanged: true });
  await measure();
  assert.equal(scrolling(wide), true);
  ordinary.scrollWidth = 540;
  wide.scrollWidth = 30;
  instance.update({ geometryChanged: true });
  await measure();
  assert.deepEqual([ordinary, wide, atEdge].map(scrolling), [true, false, false]);
  assert.equal(remeasurements, 4, 'a balanced swap still forces per-line measurement');
  fonts.dispatchEvent(new Event('loadingdone'));
  await measure();
  assert.equal(remeasurements, 5);
});

test('formulas without a label take the number the build gave them, row by row', () => {
  const text = String.raw`\begin{document}
\begin{equation}
  a = 1
\end{equation}
\begin{align}
  b &= \begin{cases} 1 \\ 2 \end{cases} \\
  c &= 3 \nonumber \\
  d &= 4 \label{eq:d}
\end{align}
\begin{equation*} e \end{equation*}
\begin{gather}
  f \tag{*} \\
  g \\
\end{gather}
\begin{multline}
  h \\ i
\end{multline}
\end{document}`;
  const items = parseVisual(text), lineOf = position => text.slice(0, position).split('\n').length;
  assert.deepEqual(items.map(numberedRows), [1, 2, 0, 1, 1], 'inner cases, \\nonumber, \\tag and a trailing \\\\ take no number');
  const records = [{ line: 4, numbers: ['1.1'] }, { line: 9, numbers: ['1.2', '1.3'] }, { line: 14, numbers: ['1.4'] }, { line: 17, numbers: ['1.5'] }];
  assignNumbers(items, records, lineOf);
  assert.deepEqual(items.map(item => item.numbers), [['1.1'], ['1.2', '1.3'], undefined, ['1.4'], ['1.5']]);
  const align = renderMath(katex, items[1]);
  assert.ok(align.includes('1.2') && align.includes('1.3'));
  assert.equal(mathSource(items[1]).tagged.match(/\\tag\{/g).length, 2);
  assert.match(mathSource(items[1]).tagged, /\\end\{cases\} \\tag\{1\.2\}/, 'the number goes on its own row');
  assert.match(mathSource(items[1]).tagged, /c &= 3\s*\\\\\s*d &= 4\s*\\tag\{1\.3\}/, 'the \\nonumber row gets none');
  assert.match(mathSource(items[3]).tagged, /f \\tag\{\*\}\s*\\\\\s*g\s*\\tag\{1\.4\}/, 'the document\'s own \\tag stays');
  assert.ok(renderMath(katex, items[4]).includes('1.5'));
  const eqn = { tex: 'l &=& 13 \\\\ m &=& 14', env: 'eqnarray', display: true, numbers: ['3.4', '3.5'] };
  assert.match(mathSource(eqn).tagged, /^\\begin\{align\*\}l &= 13 \\tag\{3\.4\}\\\\ m &= 14\\tag\{3\.5\}\\end\{align\*\}$/);
  assert.ok(renderMath(katex, eqn).includes('3.5'));

  const shifted = parseVisual('line above\n' + text);
  assignNumbers(shifted, records, position => ('line above\n' + text).slice(0, position).split('\n').length);
  assert.deepEqual(shifted[1].numbers, ['1.2', '1.3'], 'typing above the formulas keeps their numbers');
  const added = parseVisual(text.replace('\\end{document}', '\\begin{equation} new \\end{equation}\n\\end{document}'));
  assignNumbers(added, records, position => text.slice(0, position).split('\n').length);
  assert.equal(added.at(-1).numbers, undefined, 'a formula the build has not seen shows no number yet');
  const stale = parseVisual(text);
  assignNumbers(stale, [{ line: 4, numbers: ['1.1'] }, { line: 9, numbers: ['1.2'] }], lineOf);
  assert.deepEqual(stale[0].numbers, ['1.1']);
  assert.equal(stale[1].numbers, undefined, 'a row count that disagrees gets no number rather than a wrong one');
  const labelled = { tex: 'a\\label{x}', env: 'equation', display: true };
  assert.equal(mathSource(labelled, { x: '7' }).tagged, 'a\\tag{7}', 'before the first build with numbers, a label still works');
});

test('each main file reads only its own aux and referenced files, once per file', async () => {
  const dir = project({
    'paper/main.tex': '', 'paper/b.tex': '',
    'paper/main.aux': '\\relax\n%starport-eq||main.tex|8|;1.1\n%starport-eq|parts|two.tex|4|;2.1;2.2\n\\newlabel{a}{{1.1}{1}}\n\\@input{parts/ch.aux}\n\\@input{./parts/ch.aux}\n\\@input{../outside.aux}\n',
    'paper/parts/ch.aux': '%starport-eq|parts/|ch.tex|2|;3.1\n%starport-eq|../..|up.tex|1|;9\n\\@input{main.aux}\n\\@input{parts/grandchild.aux}\n',
    'paper/parts/grandchild.aux': '\\newlabel{included}{{4}{1}}\n',
    'paper/b.aux': '\\newlabel{a}{{9}{1}}\n%starport-eq||b.tex|8|;9\n',
    'paper/node_modules/x.aux': '\\newlabel{unrelated}{{1}{1}}\n',
    'paper/.git/x.aux': '\\newlabel{unrelated}{{1}{1}}\n',
    'paper/figures/x.aux': '\\newlabel{unrelated}{{1}{1}}\n',
    'paper/__pycache__/x.aux': '\\newlabel{unrelated}{{1}{1}}\n',
    'outside.aux': '\\newlabel{unrelated}{{1}{1}}\n'
  });
  const out = join(dir, 'paper'), options = { rootDir: out, workspace: dir };
  const { equations, labels } = await readLabels(out, { ...options, root: join(out, 'main.tex') });
  assert.deepEqual(labels, { a: '1.1', included: '4' });
  assert.deepEqual(equations['paper/main.tex'], [{ line: 8, numbers: ['1.1'] }]);
  assert.deepEqual(equations['paper/parts/two.tex'], [{ line: 4, numbers: ['2.1', '2.2'] }]);
  assert.deepEqual(equations['paper/parts/ch.tex'], [{ line: 2, numbers: ['3.1'] }]);
  assert.equal(Object.keys(equations).length, 3);
  assert.deepEqual(await readLabels(out, { ...options, root: join(out, 'b.tex') }), {
    labels: { a: '9' }, cites: {}, equations: { 'paper/b.tex': [{ line: 8, numbers: ['9'] }] }
  });
  assert.deepEqual(await readLabels(out, { ...options, mainAux: 'missing.aux' }), { labels: {}, cites: {}, equations: {} });
  assert.equal((await readLabels(out, options)).labels.unrelated, undefined, 'legacy scan skips unrelated directories');
});

const texTools = await findTex().catch(() => null);
const texRuns = texTools && await new Promise(done => execFile(texTools.latexmk, ['-v'], { timeout: 20000, windowsHide: true }, error => done(!error)));
test('real builds record equation numbers with all three engines and Unicode paths', { skip: texRuns ? false : 'TeX (latexmk) is not runnable here', timeout: 170000 }, async t => {
  const source = String.raw`\documentclass{article}
\usepackage{amsmath}
\numberwithin{equation}{section}
\begin{document}
\section{One}
\begin{equation}
  a = 1
\end{equation}
\begin{subequations}
\begin{align}
  f &= 6 \\
  g &= 7
\end{align}
\end{subequations}
\include{parts/two}
\end{document}
`;
  const previous = { TEXMFCACHE: process.env.TEXMFCACHE, TEXMFVAR: process.env.TEXMFVAR };
  process.env.TEXMFCACHE = process.env.TEXMFVAR = project({}).replaceAll('\\', '/');
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const name = 'my paper 论文.tex', folder = '工程 with spaces', rootRel = `${folder}/${name}`;
  for (const engine of ['pdflatex', 'xelatex', 'lualatex']) await t.test(engine, async () => {
    const dir = project({ [rootRel]: source, [`${folder}/parts/two.tex`]: '\\section{Two}\n\\begin{equation}\n  z = 0\n\\end{equation}\n' }, 'starport-visual 工程 ');
    const builds = new LatexBuilds({ tools: async () => texTools });
    const proj = { workspace: dir, root: join(dir, rootRel), rootRel, engine, luaAllowed: engine === 'lualatex', outDir: buildFolder(dir, rootRel) };
    try {
      builds.request(proj);
      const end = Date.now() + 80000;
      while (builds.status(proj).state !== 'idle' && Date.now() < end) await new Promise(r => setTimeout(r, 100));
      const status = builds.status(proj);
      assert.equal(status.ok, true, name + JSON.stringify(status.errors) + status.tail);
      assert.equal(existsSync(join(proj.outDir, 'starport-hooks.tex')), false);
      const { equations } = await readLabels(proj.outDir, { rootDir: proj.outDir, workspace: dir, root: proj.root });
      assert.deepEqual(equations[rootRel]?.map(r => r.numbers), [['1.1'], ['1.2a', '1.2b']], name);
      assert.deepEqual(equations[`${folder}/parts/two.tex`]?.map(r => r.numbers), [['2.1']], name);
      const pdf = join(proj.outDir, name.replace(/\.tex$/, '') + '.pdf');
      const back = await synctexEdit({ synctex: texTools.synctex, pdf, page: 1, x: 300, y: 165 });
      assert.ok(back?.file.endsWith('.tex'), 'SyncTeX still answers');
    } finally { await builds.close(); }
  });
});

test('reading a long paper stays quick', () => {
  const block = String.raw`\section{S} Text with $a^2+b^2$ and \textbf{bold} and \cite{k}.
\begin{equation}\int_0^1 x\,dx\label{e}\end{equation}
\begin{tikzpicture}\draw (0,0) -- (1,1);\end{tikzpicture}
`;
  const text = block.repeat(3000), start = performance.now(), items = parseVisual(text);
  assert.equal(items.length, 3000 * 6);
  assert.ok(performance.now() - start < 400, `${Math.round(performance.now() - start)} ms for ${text.length} characters`);
});
