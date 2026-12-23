import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess, { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, statSync, symlinkSync, unlinkSync, utimesSync } from 'node:fs';
import { delimiter, join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { gzipSync } from 'node:zlib';
import { Store } from '../src/storage.mjs';
import { Runner } from '../src/runner.mjs';
import { createHub } from '../src/server.mjs';
import { detectEngine, expandedSource, readText, usesExternalize, writeText, resolveInside, listFiles, mainCandidates, toPosix } from '../src/latex/project.mjs';
import { LatexBuilds, parseLog, synctexRecords, findTex, buildFolder, cacheFolder, synctexView, synctexEdit } from '../src/latex/build.mjs';
import { texInputPolicy } from '../src/latex/inputs.mjs';
import { LatexEditor } from '../src/plugins/latex.mjs';

const FAKE = fileURLToPath(new URL('./fixtures/fake-latexmk.mjs', import.meta.url));
const read = file => readFileSync(new URL('../public/' + file, import.meta.url), 'utf8');
function project(files) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'starport-latex-')));
  for (const [file, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), text); }
  return dir;
}
const PAPER = {
  'paper/main.tex': '\\documentclass{article}\n\\begin{document}\n\\section{Intro}\nHello.\n\\input{sections/a}\n\\end{document}\n',
  'paper/sections/a.tex': '\\subsection{Part A}\nSome text.\n',
  'paper/refs.bib': '@book{k, title={T}}\n',
  'notes/draft.tex': 'no class here\n',
  'other.tex': '% \\documentclass{article} only in a comment\n'
};
const until = async (check, ms = 8000) => { const end = Date.now() + ms; while (!(await check())) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 25)); } };

test('a TeX window move flushes pending edits and returns the exact file and caret', async () => {
  const main = read('latex/main.js');
  const start = main.indexOf('async function saveForMove(');
  const end = main.indexOf('let movingEditor', start);
  const state = { path: 'sections/part.tex', dirty: true, conflict: null };
  const notices = [];
  let finishFirstSave;
  let saves = 0;
  state.saving = new Promise(resolve => { finishFirstSave = () => { state.saving = null; resolve(); }; });
  const move = runInNewContext(main.slice(start, end) + '\nsaveForMove;', {
    state, editorReady: Promise.resolve(),
    source: { cursor: () => ({ line: 2, column: 7 }) },
    save: async () => { saves++; state.dirty = !!state.conflict; },
    toast: message => notices.push(message),
    t: text => text,
  });
  const result = move();
  assert.equal(saves, 0);
  await Promise.resolve();
  finishFirstSave();
  assert.deepEqual({ ...await result }, { path: 'sections/part.tex', line: 2, column: 7 });
  assert.equal(saves, 1);
  state.conflict = {};
  state.dirty = true;
  assert.equal(await move(), null);
  assert.equal(notices.length, 1);
});

test('the engine follows a magic comment, then the packages, then defaults to pdfLaTeX', () => {
  assert.deepEqual(detectEngine('% !TEX program = xelatex\n\\documentclass{article}'), { engine: 'xelatex', reason: 'magic' });
  assert.equal(detectEngine('%!TeX TS-program = LuaLaTeX\n').engine, 'lualatex');
  assert.equal(detectEngine('\\documentclass[UTF8]{ctexart}\n').engine, 'xelatex');
  assert.equal(detectEngine('\\documentclass{article}\n\\usepackage[a4paper]{geometry,fontspec}\n').engine, 'xelatex');
  assert.equal(detectEngine('\\documentclass{article}\n\\usepackage{luatexja}\n').engine, 'lualatex');
  assert.equal(detectEngine('\\documentclass{revtex4-2}\n% \\usepackage{fontspec}\n\\begin{document}\\usepackage{xeCJK}').engine, 'pdflatex', 'comments and the body do not count');
});

test('Feynman diagrams with automatic layout ask for LuaLaTeX; a preamble in another file counts', async () => {
  const feyn = '\\documentclass{article}\n\\usepackage{tikz-feynman}\n\\begin{document}\n';
  assert.deepEqual(detectEngine(feyn + '\\feynmandiagram [horizontal=a to b] { a -- b };\n'), { engine: 'lualatex', reason: 'feynman' });
  assert.equal(detectEngine(feyn + '\\diagram [horizontal=a to b] { a -- b };\n').engine, 'lualatex');
  assert.equal(detectEngine(feyn + '\\diagram* { (a) -- (b) };\n').engine, 'pdflatex', 'placed by hand, no layout to run');
  assert.equal(detectEngine(feyn + '% \\feynmandiagram {};\n').engine, 'pdflatex');
  assert.equal(detectEngine('\\documentclass{article}\n\\usepackage{tikz}\n\\begin{document}\n\\feynmandiagram\n').engine, 'pdflatex');
  assert.equal(usesExternalize('\\tikzexternalize\n'), true);
  assert.equal(usesExternalize('% \\tikzexternalize\n'), false);
  const dir = project({
    'paper/main.tex': '\\documentclass{article}\n\\input{setup/preamble}\n% \\input{unused}\n\\input{../outside}\n\\begin{document}\n\\input{body}\n\\end{document}\n',
    'paper/setup/preamble.tex': '\\usepackage{tikz,mymacros}\n',
    'paper/mymacros.sty': '\\RequirePackage{tikz-feynman}\n',
    'paper/body.tex': '\\feynmandiagram {};\n',
    'paper/unused.tex': 'UNUSEDTEXT\n',
    'outside.tex': 'OUTSIDETEXT\n'
  });
  const text = await expandedSource(join(dir, 'paper', 'main.tex'));
  assert.match(text, /\\RequirePackage\{tikz-feynman\}/);
  assert.doesNotMatch(text, /UNUSEDTEXT|OUTSIDETEXT/, 'comments and files above the main file are not followed');
  assert.equal(detectEngine(text).engine, 'lualatex');
});

test('LuaLaTeX runs only after the user allows it, and \\tikzexternalize is switched off for the build', { timeout: 20000 }, async () => {
  const dir = project(PAPER), root = join(dir, 'paper', 'main.tex');
  const builds = new LatexBuilds({ tools: async () => ({ latexmk: process.execPath, prefix: [FAKE], synctex: null }) });
  const base = { workspace: dir, root, rootRel: 'paper/main.tex', outDir: buildFolder(dir, 'paper/main.tex') };
  const calls = () => readFileSync(join(base.outDir, 'calls.txt'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const idle = () => builds.status(base).state === 'idle';
  try {
    process.env.STARPORT_FAKE_LATEX = 'ok';
    const waiting = builds.request({ ...base, engine: 'lualatex' });
    assert.equal(waiting.needsLua, true); assert.equal(waiting.state, 'idle');
    assert.throws(() => readFileSync(join(base.outDir, 'calls.txt')), 'nothing was started');
    builds.request({ ...base, engine: 'lualatex', luaAllowed: true }); await until(idle);
    assert.equal(calls()[0].args[0], '-lualatex');
    assert.equal(calls()[0].openin, 'r');
    builds.request({ ...base, engine: 'pdflatex', luaAllowed: true, externalize: true }); await until(idle);
    assert.equal(calls()[1].openin, 'p', 'the permission lifts the read rule for LuaLaTeX only');
    assert.ok(calls()[1].args.some(arg => arg.startsWith('-usepretex=') && arg.includes('tikzexternaldisable')));
  } finally { delete process.env.STARPORT_FAKE_LATEX; await builds.close(); }
  const store = new Store(':memory:'), quiet = new LatexBuilds({ tools: async () => null });
  const editor = new LatexEditor(store, { builds: quiet, tools: async () => null });
  try {
    const work = project({ 'main.tex': '% !TEX program = lualatex\n\\documentclass{article}\n' }), chat = store.newChat({ workspace: work });
    await editor.handle('/api/latex/link', 'POST', async () => ({ chatId: chat.id, root: 'main.tex' }));
    const url = new URL('http://x/?chatId=' + chat.id);
    assert.equal((await editor.handle('/api/latex/project', 'GET', null, { url })).data.build.needsLua, true);
    assert.equal((await editor.handle('/api/latex/lua', 'POST', async () => ({ chatId: chat.id, allowed: 'yes' }))).status, 400);
    assert.equal((await editor.handle('/api/latex/lua', 'POST', async () => ({ chatId: chat.id, allowed: true }))).data.allowed, true);
    assert.equal((await editor.handle('/api/latex/project', 'GET', null, { url })).data.luaAllowed, true);
    assert.equal((await editor.handle('/api/latex/lua', 'POST', async () => ({ chatId: chat.id, allowed: false }))).data.build.needsLua, true);
  } finally { await quiet.close(); store.close(); }
});

test('files are found under the working folder, and nothing outside it can be opened', async () => {
  const dir = project(PAPER), outside = project({ 'secret.tex': 'x' });
  assert.deepEqual(await mainCandidates(dir), ['paper/main.tex']);
  // The whole working folder is listed (a main file in a dated subfolder must not hide its siblings),
  // the main file's folder first, so the file limit never cuts the project itself off.
  assert.deepEqual(await listFiles(dir, join(dir, 'paper')), ['paper/main.tex', 'paper/refs.bib', 'paper/sections/a.tex', 'other.tex', 'notes/draft.tex']);
  assert.deepEqual(await listFiles(dir), ['other.tex', 'notes/draft.tex', 'paper/main.tex', 'paper/refs.bib', 'paper/sections/a.tex']);
  for (const bad of ['../x.tex', join(outside, 'secret.tex'), '', 'a\0b'])
    await assert.rejects(resolveInside(dir, bad), error => error.status === 400 || error.status === 403, bad);
  await assert.rejects(resolveInside(dir, 'paper/missing.tex'), { status: 404 });
  let linked = true;
  try { symlinkSync(outside, join(dir, 'link'), 'junction'); } catch { linked = false; }
  if (linked) await assert.rejects(resolveInside(dir, 'link/secret.tex'), { status: 403 }, 'a link out of the folder is refused');
});

test('text is read strictly as UTF-8, keeps CRLF, and saves only over the version last seen', async () => {
  const dir = project({ 'a.tex': 'one\r\ntwo\r\n', 'b.tex': '', 'c.png': 'x' });
  writeFileSync(join(dir, 'b.tex'), Buffer.from([0xd6, 0xd0, 0xce, 0xc4]));
  const first = await readText(dir, 'a.tex');
  assert.equal(first.eol, 'crlf');
  await assert.rejects(readText(dir, 'b.tex'), { status: 415 }, 'GBK text is refused, not mangled on save');
  await assert.rejects(readText(dir, 'c.png'), { status: 400 });
  const saved = await writeText(dir, 'a.tex', 'one\r\ntwo\r\nthree\r\n', first.hash);
  assert.notEqual(saved.hash, first.hash);
  await assert.rejects(writeText(dir, 'a.tex', 'stale', first.hash), error => error.status === 409 && error.data.hash === saved.hash);
  assert.equal(readFileSync(join(dir, 'a.tex'), 'utf8'), 'one\r\ntwo\r\nthree\r\n');
  await writeText(dir, 'a.tex', 'mine', first.hash, { force: true });
  assert.equal(readFileSync(join(dir, 'a.tex'), 'utf8'), 'mine');
});

test('the log gives errors with their file and line, warnings with the file they came from', () => {
  const workspace = join(tmpdir(), 'w'), rootDir = join(workspace, 'paper'), sty = join(tmpdir(), 'texlive', 'amsmath.sty').split('\\').join('/');
  const log = [
    '(./main.tex (c:/texlive/2025/texmf-dist/tex/latex/base/article.cls (c:/texlive/2025/texmf-dist/tex/latex/base/size10.clo))',
    '(./sections/a.tex',
    './sections/a.tex:3: Undefined control sequence.',
    'l.3 \\undefinedmacro',
    'LaTeX Warning: Reference `eq:x\' on page 1 undefined on input line 2.',
    'Overfull \\hbox (3.0pt too wide) in paragraph at lines 4--5',
    ')',
    'Package hyperref Warning: Token not allowed in a PDF string (Unicode):',
    '(hyperref)                removing `math shift\' on input line 7.',
    '! Missing $ inserted.',
    '<inserted text>',
    'l.9 x^',
    sty + ':12: LaTeX Error: Something.',
    './sections/a.tex:3: Undefined control sequence.'
  ].join('\n');
  const { errors, warnings, badboxes } = parseLog(log, { rootDir, workspace });
  assert.deepEqual(errors.map(e => [e.file, e.line, e.message]), [
    ['paper/sections/a.tex', 3, 'Undefined control sequence.'],
    ['paper/main.tex', 9, 'Missing $ inserted.'],
    [null, 12, 'LaTeX Error: Something.']
  ], 'repeats are dropped; a "!" error takes the open file and its l. line');
  assert.equal(errors[2].external, true);
  assert.deepEqual(warnings.map(w => [w.file, w.line, w.source]), [['paper/sections/a.tex', 2, 'LaTeX'], ['paper/main.tex', 7, 'hyperref']]);
  assert.match(warnings[1].message, /removing `math shift' on input line 7/);
  assert.equal(badboxes, 1);
});

test('the file tree nests folders under the main file\'s folder, at any depth', async () => {
  const { buildTree, ancestors } = await import('../public/latex/tree.js');
  const tree = buildTree(['paper/main.tex', 'paper/refs.bib', 'paper/sections/b.tex', 'paper/sections/a.tex', 'paper/sections/part2/deep/x.tex', 'paper/appendix/c10.tex', 'paper/appendix/c9.tex', 'notes/elsewhere.tex'], 'paper');
  assert.equal(tree.name, 'paper');
  assert.deepEqual(tree.files.map(f => f.name), ['main.tex', 'refs.bib', 'notes/elsewhere.tex'], 'a file outside the folder keeps its full path at the top');
  assert.deepEqual([...tree.dirs.keys()], ['sections', 'appendix']);
  const sections = tree.dirs.get('sections');
  assert.deepEqual(sections.files.map(f => f.path), ['paper/sections/b.tex', 'paper/sections/a.tex']);
  assert.equal(sections.dirs.get('part2').dirs.get('deep').files[0].path, 'paper/sections/part2/deep/x.tex');
  assert.equal(sections.dirs.get('part2').dirs.get('deep').path, 'paper/sections/part2/deep');
  assert.deepEqual(ancestors('paper/sections/part2/deep/x.tex'), ['paper', 'paper/sections', 'paper/sections/part2', 'paper/sections/part2/deep']);
  assert.deepEqual(buildTree(['main.tex', 'ch/1.tex'], '').dirs.get('ch').files[0].path, 'ch/1.tex', 'a main file at the top of the working folder');
  const dir = project({ ...PAPER, 'paper/a/b/c/d/e/f/g/deep.tex': '', 'paper/figures/plot.png': '' });
  const files = await listFiles(dir, join(dir, 'paper'));
  assert.ok(files.includes('paper/a/b/c/d/e/f/g/deep.tex'), 'folders nested eight deep are listed');
  assert.ok(!files.some(f => f.startsWith('paper/figures')), 'a folder with nothing the editor opens is left out');
  const page = readFileSync(new URL('../public/latex/index.html', import.meta.url), 'utf8');
  assert.match(page, /id="tree-toggle"[^>]*aria-controls="tree-pane"/);
  assert.doesNotMatch(page, /<select id="file-select"/, 'no flat list of every file any more');
});

test('lines changed on disk are found line by line, so edits far apart light only themselves', async () => {
  const { changedLines } = await import('../public/latex/diff.js');
  assert.deepEqual(changedLines('a\nb\nc\nd', 'a\nB\nc\nd\ne'), [2, 5]);
  assert.deepEqual(changedLines('a\nb\nc', 'a\nc'), [2], 'a deletion marks where it was');
  assert.deepEqual(changedLines('a\nb', 'x\na\nb'), [1]);
});

test('links in the PDF can be clicked: the vendored pdf.js styles keep the rule that sizes them', () => {
  // pdf.js puts an <a> in each link box; without this rule it is 0×0 and a click on "Figure 1" does nothing.
  assert.match(read('vendor/pdfjs/pdf_viewer.min.css'), /\.annotationLayer :is\(\.linkAnnotation,[^)]*\)>a\{position:absolute;[^}]*width:100%;height:100%\}/);
  const script = readFileSync(new URL('../scripts/vendor/build-latex-vendor.mjs', import.meta.url), 'utf8');
  const editor = new RegExp(/const editor = \/(.+)\/i;/.exec(script)[1], 'i');
  assert.ok(editor.test('.inkEditor') && !editor.test('.annotationLayer .linkAnnotation > a'), 'the subset drops the ink editor, not links');
});

// Small random texts over few distinct lines, so diffs have matches, ties and edits at both ends.
const randomText = (rand, alphabet = 'abcde') => Array.from({ length: Math.floor(rand() * 9) }, () => alphabet[Math.floor(rand() * alphabet.length)]).join('\n') + (rand() < 0.5 ? '\n' : '');
const seeded = seed => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const applyChanges = (text, changes) => {
  for (let k = 1; k < changes.length; k++) assert.ok(changes[k].from > changes[k - 1].to, 'changes are apart and in order');
  return [...changes].reverse().reduce((out, c) => out.slice(0, c.from) + c.insert + out.slice(c.to), text);
};

test('a change on disk is applied as separate line changes that rebuild the new text exactly', async () => {
  const { textChanges } = await import('../public/latex/diff.js');
  const before = 'one\ntwo\nthree\nfour\nfive\n', after = 'one\nTWO\nthree\nfour\nFIVE\n';
  assert.deepEqual(textChanges(before, after), [{ from: 4, to: 7, insert: 'TWO' }, { from: 19, to: 23, insert: 'FIVE' }], 'the line between them is left alone');
  const rand = seeded(7);
  for (let round = 0; round < 3000; round++) {
    const a = randomText(rand), b = randomText(rand);
    assert.equal(applyChanges(a, textChanges(a, b)), b, JSON.stringify([a, b]));
  }
});

test('unsaved edits and a change on disk are joined when they are on different lines, never when they meet', async () => {
  const { mergeLines } = await import('../public/latex/diff.js');
  const base = '\\section{A}\nalpha\n\nbeta\n\ngamma\n';
  assert.equal(mergeLines(base, base.replace('alpha', 'alpha, typed here'), base.replace('gamma', 'gamma by the model')), '\\section{A}\nalpha, typed here\n\nbeta\n\ngamma by the model\n');
  assert.equal(mergeLines(base, base.replace('beta', 'mine'), base.replace('beta', 'theirs')), null, 'the same line');
  assert.equal(mergeLines(base, base.replace('alpha', 'ALPHA'), base.replace('alpha\n', 'alpha\ntheirs\n')), null, 'touching lines');
  assert.equal(mergeLines(base, base.replace('alpha\n', 'alpha\nmine\n'), base.replace('\nbeta', '\ntheirs')), '\\section{A}\nalpha\nmine\n\ntheirs\n\ngamma\n', 'an unchanged line between is enough');
  assert.equal(mergeLines(base, base.replace('beta', 'same'), base.replace('beta', 'same')), base.replace('beta', 'same'), 'the same edit on both sides');
  assert.equal(mergeLines(base, base, base.replace('beta', 'x')), base.replace('beta', 'x'));
  assert.equal(mergeLines(base, base.replace('beta', 'x'), base), base.replace('beta', 'x'));
  // Whatever is joined keeps every line each side wrote, in base's order.
  const rand = seeded(11);
  for (let round = 0; round < 3000; round++) {
    const rows = Array.from({ length: 2 + Math.floor(rand() * 8) }, (_, i) => 'l' + i);
    const edit = tag => rows.flatMap(row => { const r = rand(); return r < 0.12 ? [] : r < 0.24 ? [tag + row] : r < 0.3 ? [row, tag + 'new'] : [row]; }).join('\n');
    const mine = edit('m'), theirs = edit('t'), base2 = rows.join('\n'), merged = mergeLines(base2, mine, theirs);
    if (merged === null) continue;
    for (const line of mine.split('\n').filter(l => l.startsWith('m'))) assert.ok(merged.split('\n').includes(line), JSON.stringify({ mine, theirs, merged }));
    for (const line of theirs.split('\n').filter(l => l.startsWith('t'))) assert.ok(merged.split('\n').includes(line), JSON.stringify({ mine, theirs, merged }));
    assert.equal(mergeLines(base2, mine, base2), mine);
  }
});

test('SyncTeX answers are read with their case: h is across, H is a height', () => {
  const out = 'This is SyncTeX command line utility, version 1.5\nSyncTeX result begin\nOutput:C:\\p\\main.pdf\nPage:1\nx:160.3\ny:202.8\nh:133.7\nv:204.8\nW:343.7\nH:8.7\nbefore:\noffset:-1\nOutput:C:\\p\\main.pdf\nPage:2\nx:1\ny:2\nh:3\nv:40\nW:5\nH:6\nSyncTeX result end\n';
  assert.deepEqual(synctexRecords(out).map(r => [r.Page, r.h, r.H]), [['1', '133.7', '8.7'], ['2', '3', '6']]);
  const edit = 'SyncTeX result begin\nOutput:C:\\p\\main.pdf\nInput:D:/w/paper/./sections/a.tex\nLine:2\nColumn:-1\nSyncTeX result end\n';
  assert.equal(synctexRecords(edit)[0].Input, 'D:/w/paper/./sections/a.tex');
});

test('SyncTeX filters ordered hits and keeps the displayed PDF mapping during and after a failed rebuild', async t => {
  const workspace = project({
    ...PAPER, 'paper/sections/章节.tex': 'some text', '.starport/hooks.tex': 'internal',
    'paper/main.aux': 'generated', 'paper/folder/inside.tex': 'local', 'paper/bad.tex': Buffer.from([0xff])
  });
  const outside = project({ 'outside.tex': 'outside' });
  const tryJunction = (target, name) => {
    try {
      symlinkSync(target, join(workspace, 'paper', name), 'junction');
      return true;
    } catch (error) {
      if (!['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP'].includes(error.code)) throw error;
      t.diagnostic(`Skipping ${name} junction checks: ${error.code}`);
      return false;
    }
  };
  const outsideLinked = tryJunction(outside, 'outside');
  const internalLinked = tryJunction(join(workspace, '.starport'), 'alias');
  const tools = async () => ({ latexmk: process.execPath, prefix: ['-e', '', '--'], synctex: 'test-synctex' });
  const builds = new LatexBuilds({ tools }), store = new Store(':memory:'), editor = new LatexEditor(store, { builds, tools });
  t.after(async () => { await builds.close(); store.close(); });
  const chat = store.newChat({ workspace });
  await editor.handle('/api/latex/link', 'POST', async () => ({ chatId: chat.id, root: 'paper/main.tex' }));
  const proj = await editor.linked(chat), diskPdf = join(proj.outDir, 'main.pdf'), sidecar = join(proj.outDir, 'main.synctex.gz');
  const original = gzipSync('SyncTeX Version:1\nContent:\nPostamble:\nCount:1\nPost scriptum:\n');
  writeFileSync(diskPdf, '%PDF-1.4 first');
  writeFileSync(sidecar, original);
  const reverse = { page: 1, x: 100, y: 100 };
  const run = input => editor.synctex(chat, { ...reverse, ...input });
  const record = file => `Input:${file}\r\nLine:2\r\n`;
  const absoluteOutside = join(outside, 'outside.tex');
  let response = [
    absoluteOutside, ...(outsideLinked ? ['./outside/outside.tex'] : []), '../.starport/hooks.tex',
    ...(internalLinked ? ['./alias/hooks.tex'] : []), './main.aux', './bad.tex', './sections/./章节.tex'
  ].map(record).join('Output:preview.pdf\r\n');
  let failed = false;
  const realExec = childProcess.execFile;
  const mock = t.mock.method(childProcess, 'execFile', (file, args, options, callback) => {
    if (file !== 'test-synctex') return realExec(file, args, options, callback);
    assert.equal(options.cwd, proj.outDir);
    const output = args.at(-1).replace(/^\d+:\d+\.\d+:\d+\.\d+:/, '');
    assert.ok(existsSync(output));
    assert.deepEqual(readFileSync(output.replace(/\.pdf$/, '.synctex.gz')), original);
    const error = failed ? Object.assign(new Error('No SyncTeX available'), { code: -1 }) : null;
    const stdout = 'This is SyncTeX command line utility, version 1.5\r\n' +
      (args[0] === 'view' ? 'Output:preview.pdf\nPage:1\nh:30\nv:50\nW:20\nH:10\n' : response);
    callback(error, stdout, failed ? 'SyncTeX ERROR: No SyncTeX available' : '');
  });
  syncBuiltinESMExports();
  try {
    const hit = { source: { path: 'paper/sections/章节.tex', line: 2 } };
    assert.deepEqual(await run(), hit, 'restart with existing disk artifacts');
    builds.request(proj);
    await until(() => builds.status(proj).state === 'idle');
    const pdfId = builds.status(proj).pdfId;
    assert.deepEqual(await run({ pdfId }), hit);

    const brokenBuilds = builds.tools;
    builds.tools = async () => ({
      latexmk: process.execPath,
      prefix: ['-e', 'setTimeout(() => { require("fs").writeFileSync("main.pdf", "%PDF-1.4 broken"); process.exit(12) }, 500)', '--']
    });
    builds.request(proj);
    unlinkSync(sidecar);
    writeFileSync(join(proj.outDir, 'main.synctex(busy)'), 'incomplete');
    assert.equal(builds.status(proj).state, 'running');
    assert.deepEqual(await run({ pdfId }), hit);
    writeFileSync(sidecar, 'truncated gzip');
    unlinkSync(join(proj.outDir, 'main.synctex(busy)'));
    await until(() => builds.status(proj).state === 'idle');
    builds.tools = brokenBuilds;
    assert.equal(builds.status(proj).ok, false);
    assert.equal(builds.status(proj).pdfId, pdfId);
    assert.deepEqual(await run({ pdfId }), hit);
    assert.equal((await run({ pdfId, to: 'pdf', path: 'paper/sections/章节.tex', line: 2 })).boxes[0].page, 1);
    assert.deepEqual(await run({ pdfId: 'old' }), { source: null, reason: 'pdf_changed' });

    response = record(absoluteOutside);
    assert.deepEqual(await run({ pdfId }), { source: null, reason: 'outside_workspace' });
    if (outsideLinked) {
      response = record('./outside/outside.tex');
      assert.deepEqual(await run({ pdfId }), { source: null, reason: 'outside_workspace' });
    }
    if (internalLinked) {
      response = record('./alias/hooks.tex');
      assert.deepEqual(await run({ pdfId }), { source: null, reason: 'not_editable' });
    }
    response = record('./main.aux');
    assert.deepEqual(await run({ pdfId }), { source: null, reason: 'not_editable' });
    response = '';
    assert.deepEqual(await run({ pdfId }), { source: null, reason: 'no_match' });
    failed = true;
    response = record('./sections/章节.tex');
    assert.deepEqual(await run({ pdfId }), { source: null, reason: 'query_failed' });
    const restarted = new LatexEditor(store, { tools });
    assert.deepEqual(await restarted.synctex(chat, reverse), { source: null, reason: 'unavailable' });
    const { gunzipSync } = await import('node:zlib');
    unlinkSync(sidecar);
    writeFileSync(join(proj.outDir, 'main.synctex'), gunzipSync(original));
    failed = false;
    builds.request(proj);
    await until(() => builds.status(proj).state === 'idle');
    assert.notEqual(builds.status(proj).pdfId, pdfId);
    assert.deepEqual(await run({ pdfId }), hit, 'a window can still click the previous preview while loading the next one');
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});

test('a build runs latexmk narrowly, keeps the PDF, queues one more run and notices edited inputs', { timeout: 30000 }, async t => {
  const dir = project({ ...PAPER, 'paper/figures/plot.pdf': 'an input graphic' }), root = join(dir, 'paper', 'main.tex');
  const builds = new LatexBuilds({ tools: async () => ({ latexmk: process.execPath, prefix: [FAKE], synctex: null }) });
  const proj = { workspace: dir, root, rootRel: 'paper/main.tex', engine: 'xelatex', outDir: buildFolder(dir, 'paper/main.tex') };
  const idle = () => builds.status(proj).state === 'idle';
  const calls = () => readFileSync(join(proj.outDir, 'calls.txt'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const previousTexinputs = process.env.TEXINPUTS;
  const inheritedTexinputs = `extra${delimiter}${delimiter}another`;
  try {
    process.env.TEXINPUTS = inheritedTexinputs;
    process.env.STARPORT_FAKE_LATEX = 'ok';
    // Simulate Windows reporting source mtimes ahead of the JavaScript wall clock.
    const now = Date.now;
    const clock = t.mock.method(Date, 'now', () => now() - 1000);
    try { assert.equal(builds.request(proj).state, 'running'); } finally { clock.mock.restore(); }
    await until(idle);
    let status = builds.status(proj);
    assert.equal(status.ok, true); assert.equal(status.pdf, true); assert.equal(status.pdfId, status.buildId);
    assert.match(builds.pdf(proj).toString(), /^%PDF/);
    const call = calls()[0];
    assert.deepEqual(call.args, ['-xelatex', '-recorder', '-synctex=1', '-interaction=nonstopmode', '-file-line-error', '-f', '-norc', '-jobname=main', '-usepretex=\\InputIfFileExists{starport-hooks}{}{}', 'main.tex']);
    assert.equal(realpathSync.native(call.cwd), join(dir, 'paper'));
    const cache = cacheFolder(dir, proj.rootRel);
    assert.equal(call.texinputs, inheritedTexinputs + delimiter + toPosix(cache));
    assert.ok(existsSync(join(cache, 'starport-hooks.tex')));
    assert.equal(existsSync(join(dir, 'paper', 'starport-hooks.tex')), false);
    for (const ext of ['pdf', 'log', 'aux', 'bbl', 'synctex.gz']) assert.ok(existsSync(join(dir, 'paper', `main.${ext}`)), ext);
    assert.equal(call.openin, 'p', 'TeX may read only below the main file');
    assert.equal(call.width, '1000');
    assert.equal(await builds.changedSince(proj), false);
    const graphic = join(dir, 'paper', 'figures', 'plot.pdf');
    const old = new Date(Date.now() - 5000), future = new Date(Date.now() + 5000);
    utimesSync(graphic, old, future);
    assert.equal(await builds.changedSince(proj), true, 'an included PDF is a source');
    utimesSync(graphic, old, old);
    utimesSync(join(dir, 'paper', 'sections', 'a.tex'), new Date(), new Date(Date.now() + 5000));
    assert.equal(await builds.changedSince(proj), true, 'an included file edited after the build');

    delete process.env.TEXINPUTS;
    process.env.STARPORT_FAKE_LATEX = 'slow';
    builds.request(proj);
    assert.equal(builds.request(proj, { force: true }).state, 'queued');
    assert.equal(builds.request(proj).state, 'queued');
    await until(idle);
    assert.equal(calls().length, 3, 'asked twice while running: one more run');
    assert.equal(calls()[1].args.includes('-g'), false);
    assert.equal(calls()[2].args.includes('-g'), true, 'a later automatic request does not cancel the queued force');
    assert.equal(calls().at(-1).texinputs, ['.', toPosix(cache), ''].join(delimiter));

    process.env.TEXINPUTS = 'extra' + delimiter;
    process.env.STARPORT_FAKE_LATEX = 'error';
    builds.request(proj); await until(idle);
    status = builds.status(proj);
    assert.equal(status.ok, false); assert.equal(status.code, 12);
    assert.deepEqual(status.errors.map(e => [e.file, e.line]), [['paper/sections/a.tex', 3]]);
    assert.equal(status.warnings.length, 2); assert.equal(status.badboxes, 1);
    assert.equal(status.log, 'paper/main.log');
    assert.equal(calls().at(-1).texinputs, ['extra', toPosix(cache), ''].join(delimiter));

    const kept = status.pdfId;
    process.env.STARPORT_FAKE_LATEX = 'fatal';
    builds.request(proj); await until(idle);
    status = builds.status(proj);
    assert.equal(status.ok, false); assert.equal(status.pdfId, kept, 'without a new PDF the last one stays on show');

    process.env.STARPORT_FAKE_LATEX = 'ok';
    const separate = { ...proj, outDir: join(dir, 'build') };
    builds.request(separate); await until(idle);
    assert.ok(JSON.parse(readFileSync(join(separate.outDir, 'calls.txt'), 'utf8')).args.includes('-outdir=' + separate.outDir));
    assert.equal(builds.status(separate).log, 'build/main.log');
  } finally {
    if (previousTexinputs === undefined) delete process.env.TEXINPUTS;
    else process.env.TEXINPUTS = previousTexinputs;
    delete process.env.STARPORT_FAKE_LATEX;
    await builds.close();
  }
});

test('PDF freshness survives resets, identical timestamps and Windows read failures', async t => {
  const workspace = project({ 'main.tex': '' }), root = join(workspace, 'main.tex');
  const proj = { workspace, root, rootRel: 'main.tex', outDir: workspace, engine: 'pdflatex' };
  const pdf = join(workspace, 'main.pdf'), originalRead = fsPromises.readFile;
  const tools = async () => ({ latexmk: process.execPath, prefix: ['-e', '', '--'] });
  const builds = new LatexBuilds({ tools }), restarted = new LatexBuilds({ tools });
  t.after(async () => { await builds.close(); await restarted.close(); });
  const run = async instance => {
    instance.request(proj);
    await until(() => instance.status(proj).state === 'idle');
    return instance.status(proj);
  };
  const stamp = 1700000000;
  const put = text => {
    writeFileSync(pdf, text);
    utimesSync(pdf, stamp, stamp);
  };
  put('%PDF-1.4 A');
  const first = await run(builds);
  assert.equal(first.ok, true);
  const other = await run(restarted);
  assert.equal(other.ok, true);
  assert.notEqual(other.pdfId, first.pdfId);

  put('%PDF-1.4 B');
  let attempts = 0, locked = false;
  const mock = t.mock.method(fsPromises, 'readFile', async (file, ...args) => {
    if (file === pdf && (++attempts <= 2 || locked)) throw Object.assign(new Error('PDF locked'), { code: 'EPERM' });
    return originalRead(file, ...args);
  });
  syncBuiltinESMExports();
  try {
    const updated = await run(builds);
    assert.equal(attempts, 3);
    assert.equal(updated.ok, true);
    assert.equal(updated.pdfId, updated.buildId);
    assert.equal(builds.pdf(proj).toString(), '%PDF-1.4 B');
    locked = true;
    const failed = await run(builds);
    assert.equal(failed.ok, false);
    assert.match(failed.tail, /PDF locked/);
    assert.equal(failed.pdfId, updated.pdfId);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  await fsPromises.unlink(pdf);
  const missing = await run(builds);
  assert.equal(missing.ok, false);
  assert.match(missing.tail, /ENOENT/);
  assert.equal(builds.pdf(proj).toString(), '%PDF-1.4 B');
});

test('an unexpected build error updates the result and lets the queued build run', async t => {
  const workspace = project({ 'main.tex': '' }), root = join(workspace, 'main.tex');
  const proj = { workspace, root, rootRel: 'main.tex', outDir: workspace, engine: 'pdflatex' };
  writeFileSync(join(workspace, 'main.pdf'), '%PDF-1.4 A');
  let count = 0, release;
  const paused = new Promise(resolve => { release = resolve; });
  const runnable = { latexmk: process.execPath, prefix: ['-e', '', '--'] };
  const builds = new LatexBuilds({ tools: async () => {
    if (++count === 2) throw new Error('marker failure');
    if (count === 3) await paused;
    return runnable;
  } });
  t.after(() => builds.close());
  const idle = () => builds.status(proj).state === 'idle';
  builds.request(proj); await until(idle);
  const first = builds.status(proj);
  builds.request(proj); builds.request(proj);
  await until(() => count === 3);
  const failed = builds.status(proj);
  assert.equal(failed.ok, false);
  assert.match(failed.tail, /marker failure/);
  assert.notEqual(failed.buildId, first.buildId);
  assert.equal(failed.pdfId, first.pdfId);
  release(); await until(idle);
  assert.equal(builds.status(proj).ok, true);
});

test('a recorded input within the build start millisecond does not trigger a rebuild', async t => {
  const root = join(project({ 'main.tex': '' }), 'main.tex');
  const seconds = 1700000000.0005;
  utimesSync(root, seconds, seconds);
  const { mtimeMs } = statSync(root);
  if (Number.isInteger(mtimeMs)) return t.skip('The test filesystem does not preserve submillisecond mtimes');

  const builds = new LatexBuilds(), proj = { root };
  Object.assign(builds.entry(proj), { startedAt: Math.floor(mtimeMs), inputs: [root] });
  assert.equal(await builds.changedSince(proj), false);
  utimesSync(root, seconds + 1, seconds + 1);
  assert.equal(await builds.changedSince(proj), true);
});

test('with no TeX on the computer a build says so instead of failing obscurely', async () => {
  const dir = project(PAPER), builds = new LatexBuilds({ tools: async () => null });
  const proj = { workspace: dir, root: join(dir, 'paper', 'main.tex'), rootRel: 'paper/main.tex', engine: 'pdflatex', outDir: buildFolder(dir, 'paper/main.tex') };
  builds.request(proj);
  await until(() => builds.status(proj).state === 'idle');
  assert.equal(builds.status(proj).missing, true);
});

test('the model hears where the user is and how the build went, again only when it changes', async () => {
  const store = new Store(':memory:');
  const builds = { status: () => ({ at: Date.now(), ok: false, errors: [{ file: 'paper/sections/a.tex', line: 3, message: 'Undefined control sequence.' }], warnings: [], log: 'paper/main.log' }), close() {} };
  const editor = new LatexEditor(store, { builds, tools: async () => ({ latexmk: 'x', synctex: 'y' }) });
  try {
    const dir = project(PAPER), chat = store.newChat({ workspace: dir });
    assert.equal(await editor.prompt({ chat, resumed: false }), '', 'nothing while no editor is open');
    await editor.handle('/api/latex/link', 'POST', async () => ({ chatId: chat.id, root: 'paper/main.tex' }));
    assert.equal(store.setting('latex.links')[chat.id].root, 'paper/main.tex');
    await editor.handle('/api/latex/presence', 'POST', async () => ({ chatId: chat.id, path: 'paper/sections/a.tex', line: 2, outline: '\\section{Intro} › \\subsection{Part A}' }));
    const first = await editor.prompt({ chat, resumed: true });
    assert.match(first, /主文件：paper\/main\.tex（pdflatex）/);
    assert.match(first, /用户正在看：paper\/sections\/a\.tex 第 2 行（\\section\{Intro\} › \\subsection\{Part A\}）/);
    assert.match(first, /失败，1 个错误：paper\/sections\/a\.tex:3 Undefined control sequence\./);
    assert.match(first, /完整日志：paper\/main\.log/);
    assert.equal(await editor.prompt({ chat, resumed: true }), '', 'a resumed session already has it');
    assert.equal(await editor.prompt({ chat, resumed: false }), first, 'a fresh session hears it again');
    assert.equal(await editor.prompt({ chat, resumed: false, desk: true }), '', 'companion desks are left out');
    await editor.handle('/api/latex/presence', 'POST', async () => ({ chatId: chat.id, open: false }));
    assert.equal(await editor.prompt({ chat, resumed: false }), '', 'a closed editor says nothing');
    const desk = store.newChat({ workspace: dir, options: { codex: {}, desk: { parentChatId: chat.id } } });
    assert.equal((await editor.handle('/api/latex/project', 'GET', null, { url: new URL('http://x/?chatId=' + desk.id) })).status, 400);
  } finally { store.close(); }
});

test('the runner adds plugin context to a turn and tells the part whether the session resumes', { timeout: 15000 }, async () => {
  const store = new Store(':memory:'), calls = [], seen = [];
  const registry = { resolve: () => ({ command: process.execPath, prefixArgs: [] }), probe: async () => ({}), record() {} };
  const runner = new Runner(store, registry, () => {}, { codex: async args => { calls.push(args); args.emit({ type: 'session', id: 'native-1' }); args.emit({ type: 'replace', text: 'ok' }); args.emit({ type: 'final-answer', text: 'ok' }); } });
  runner.prompts.add(async info => { seen.push(info.resumed); return info.resumed ? '' : '插件上下文：主文件 main.tex\n'; });
  runner.prompts.add(() => { throw new Error('a broken part is left out'); });
  try {
    const chat = store.newChat({ workspace: project({}), options:{codex:{model:'fixture-model'}} });
    const turn = async text => { await runner.start(chat.id, text); await runner.active.get(chat.id)?.done; return calls.at(-1); };
    assert.match((await turn('one')).prompt, /插件上下文：主文件 main\.tex/);
    assert.doesNotMatch((await turn('two')).prompt, /插件上下文/);
    assert.deepEqual(seen, [false, true]);
  } finally { await runner.close(); store.close(); }
});

test('HTTP: the editor page carries the token and may be framed by Starport only; its libraries are served', { timeout: 20000 }, async t => {
  const registry = { resolve: () => ({ command: process.execPath, prefixArgs: [] }), probe: async () => ({}), list: async () => [], record: () => {} };
  const hub = createHub({ port: 0, dataDir: mkdtempSync(join(tmpdir(), 'starport-latex-hub-')), registry });
  const port = await hub.listen(); t.after(() => hub.close());
  const base = 'http://127.0.0.1:' + port, headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };
  const page = await fetch(base + '/latex/?chat=x');
  assert.equal(page.status, 200);
  assert.match(await page.text(), new RegExp(`name="hub-token" content="${hub.token}"`));
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'self'/);
  assert.match((await fetch(base + '/')).headers.get('content-security-policy'), /frame-ancestors 'none'/, 'Starport itself still cannot be framed');
  for (const path of ['/vendor/codemirror.mjs', '/vendor/pdfjs/pdf.min.mjs', '/vendor/pdfjs/pdf.worker.min.mjs', '/vendor/pdfjs/pdf_viewer.min.mjs', '/latex/main.js']) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path); assert.match(res.headers.get('content-type'), /javascript/, path);
  }
  assert.equal((await fetch(base + '/vendor/pdfjs/..%2F..%2Fserver.mjs')).status, 404);

  const dir = project(PAPER), chat = hub.store.newChat({ workspace: dir, title: 'LaTeX 论文' });
  const get = (path, query = '') => fetch(base + '/api/latex/' + path + '?chatId=' + chat.id + query, { headers });
  const send = (path, method, data) => fetch(base + '/api/latex/' + path, { method, headers, body: JSON.stringify({ chatId: chat.id, ...data }) });
  assert.equal((await fetch(base + '/api/latex/project?chatId=' + chat.id)).status, 401, 'the API still needs the token');
  let data = await (await get('project')).json();
  assert.equal(data.chatTitle, 'LaTeX 论文');
  assert.equal(data.root, null); assert.deepEqual(data.candidates, ['paper/main.tex']);
  data = await (await send('link', 'POST', { root: 'paper/main.tex' })).json();
  assert.equal(data.chatTitle, 'LaTeX 论文');
  assert.equal(data.root, 'paper/main.tex'); assert.ok(data.files.includes('paper/sections/a.tex'));
  assert.equal((await send('link', 'POST', { root: 'paper/refs.bib' })).status, 400);
  const file = await (await get('file', '&path=paper/sections/a.tex')).json();
  const saved = await send('file', 'PUT', { path: 'paper/sections/a.tex', text: file.text + 'More.\n', baseHash: file.hash });
  assert.equal(saved.status, 200);
  const conflict = await send('file', 'PUT', { path: 'paper/sections/a.tex', text: 'x', baseHash: file.hash });
  assert.equal(conflict.status, 409); assert.equal((await conflict.json()).conflict, true);
  assert.equal((await get('file', '&path=../outside.tex')).status, 403);
  assert.equal((await get('pdf')).status, 404);
  hub.store.updateChat(chat.id, { title: '改名后的论文' });
  const watch = await (await get('watch', '&path=paper/sections/a.tex')).json();
  assert.equal(watch.chatTitle, '改名后的论文');
  assert.equal(watch.root, 'paper/main.tex');
  assert.equal(watch.file.path, 'paper/sections/a.tex'); assert.equal(watch.build.state, 'idle');
  assert.equal((await send('compile', 'POST', { root: 'other.tex', force: true })).status, 409);
  assert.equal((await send('presence', 'POST', { path: 'paper/main.tex', line: 4 })).status, 200);
  assert.match(await hub.runner.prompts.text({ chat, resumed: false }), /星港 LaTeX 编辑器/);
  const toggle = enabled => fetch(base + '/api/plugins/latex', { method: 'PATCH', headers, body: JSON.stringify({ enabled }) });
  const disabled = await (await toggle(false)).json();
  assert.equal(disabled.plugin.active, false);
  assert.equal(disabled.manifest.plugins.some(plugin => plugin.id === 'latex'), false);
  assert.equal((await get('project')).status, 404);
  assert.equal((await send('presence', 'POST', { path: 'paper/main.tex' })).status, 404);
  assert.doesNotMatch(await hub.runner.prompts.text({ chat, resumed: false }), /星港 LaTeX 编辑器/);
  for (const path of ['/latex', '/latex/', '/latex/index.html']) {
    const html = await (await fetch(base + path)).text();
    assert.match(html, /<body class="plugin-disabled">/);
    assert.match(html, /LaTeX 编辑器已停用/);
  }
  const enabled = await (await toggle(true)).json();
  assert.equal(enabled.plugin.active, true);
  assert.ok(enabled.manifest.plugins.some(plugin => plugin.id === 'latex'));
  assert.equal((await (await get('project')).json()).root, 'paper/main.tex');
  assert.doesNotMatch(await hub.runner.prompts.text({ chat, resumed: false }), /星港 LaTeX 编辑器/, 'old presence was discarded');
  assert.equal((await send('presence', 'POST', { path: 'paper/main.tex' })).status, 200);
  assert.match(await hub.runner.prompts.text({ chat, resumed: false }), /星港 LaTeX 编辑器/);
});

test('Starport docks the editor beside the conversation and quotes a selection in front of the message', () => {
  const html = read('index.html');
  assert.match(html, /<div id="workarea" class="workarea">\s*<main id="main" class="main">[\s\S]*<\/main>\s*<aside id="latex-dock"[^>]*hidden>[\s\S]*<iframe id="latex-frame"[\s\S]*<\/aside>\s*<\/div>/);
  assert.match(html, /id="latex-toggle"[^>]*hidden/);
  assert.ok(html.indexOf('id="composer-quote"') < html.indexOf('id="composer-attachments"'));
  assert.match(html, /<script defer src="\/latex-dock\.js"><\/script>/);
  const listeners = [], posted = [];
  const context = {
    BroadcastChannel: class { addEventListener(type, fn) { listeners.push(fn); } postMessage(message) { posted.push(message); } },
    StarportPluginSlots: { onChange(fn) { fn({ plugins: [{ id: 'latex' }] }); } },
    renderComposerAction() {},
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document: { addEventListener() {} },
    state: { chat: { id: 'c1' } }, $: () => null, el: () => ({}), toast() {}, openChat: async () => {},
    t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, k) => values[k])
  };
  context.globalThis = context;
  runInNewContext(read('latex-dock.js'), context);
  const dock = context.StarportLatexDock;
  assert.equal(dock.withQuote('c1', 'hi'), 'hi');
  listeners[0]({ data: { type: 'selection', chatId: 'c1', path: 'paper/sections/a.tex', fromLine: 3, toLine: 5, text: 'a ``` b\n\n' } });
  assert.equal(dock.has('c1'), true); assert.equal(dock.has('c2'), false);
  assert.equal(dock.withQuote('c1', '这里为什么报错？'), '> 引用 `paper/sections/a.tex` 第 3–5 行\n\n````latex\na ``` b\n````\n\n这里为什么报错？');
  assert.match(dock.withQuote('c1', '  '), /````\n\n请看这段源码。$/, 'a quote can go out on its own');
  dock.sent('c1');
  assert.equal(dock.has('c1'), false);
  listeners[0]({ data: { type: 'selection', chatId: 'c1', path: 'a.tex', fromLine: 7, toLine: 7, text: 'x' } });
  assert.match(dock.withQuote('c1', 'q'), /^> 引用 `a\.tex` 第 7 行\n\n```latex\nx\n```\n\nq$/);
});

test('a full world view unloads the text dock, and normal popups are found before opening with noopener', async () => {
  const events = new Map(), messages = [], posted = [], timers = [], opened = [];
  const dock = {}, frame = { dataset: {} }, area = { classList: { toggle() {} } };
  const elements = { '#latex-dock': dock, '#workarea': area, '#latex-frame': frame };
  const values = new Map();
  const context = {
    BroadcastChannel: class {
      addEventListener(_, handler) { messages.push(handler); }
      postMessage(message) { posted.push(message); }
    },
    StarportWorldDock: { coversMainView: false },
    StarportPluginSlots: { onChange(fn) { fn({ plugins: [{ id: 'latex' }] }); } },
    renderComposerAction() {},
    localStorage: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) },
    document: { addEventListener: (name, handler) => events.set(name, handler) },
    window: { open: (...args) => opened.push(args) },
    state: { chat: { id: 'c1' } }, $: key => elements[key],
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout() {}
  };
  runInNewContext(read('latex-dock.js'), context);
  const send = data => messages.slice().forEach(handler => handler({ data: { chatId: 'c1', ...data } }));
  context.StarportLatexDock.toggle();
  assert.match(frame.src, /chat=c1&embed=1/);
  context.StarportWorldDock.coversMainView = true;
  events.get('starport-world-coverage')();
  assert.equal(dock.hidden, true);
  assert.equal(frame.src, 'about:blank');
  context.StarportWorldDock.coversMainView = false;
  events.get('starport-world-coverage')();
  assert.equal(dock.hidden, false);
  assert.match(frame.src, /chat=c1&embed=1/);

  send({ type: 'opened', place: 'window' });
  context.StarportLatexDock.toggle();
  assert.equal(posted.at(-1).type, 'where');
  send({ type: 'here', place: 'right' });
  await Promise.resolve();
  assert.equal(posted.at(-1).type, 'where');
  send({ type: 'here', place: 'window' });
  await Promise.resolve();
  assert.equal(posted.at(-1).type, 'focus-window');
  assert.equal(opened.length, 0);
  context.StarportLatexDock.toggle();
  assert.equal(timers.at(-1).ms, 100);
  timers.at(-1).fn();
  await Promise.resolve();
  assert.deepEqual(opened, [['/latex/?chat=c1', '_blank', 'popup=yes,noopener,width=1280,height=860']]);
});

async function loadTexEditor(embed) {
  const listeners = new Set(), windowEvents = new Map(), nodes = new Map(), posted = [], actions = [], timers = new Map();
  let nextTimer = 0, nextId = 0;
  const node = () => ({
    events: new Map(), dataset: {}, hidden: false, style: {},
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    addEventListener(name, handler) { this.events.set(name, handler); },
    setAttribute() {}, removeAttribute() {}, append() {}, replaceChildren() {}, querySelector: () => ({})
  });
  const getNode = key => { if (!nodes.has(key)) nodes.set(key, node()); return nodes.get(key); };
  const window = {
    BroadcastChannel: class {
      addEventListener(_, handler) { listeners.add(handler); }
      removeEventListener(_, handler) { listeners.delete(handler); }
      postMessage(message) { posted.push(JSON.parse(JSON.stringify(message))); }
    },
    focus: () => actions.push('window-focus'), close: () => actions.push('close'),
    addEventListener: (name, handler) => windowEvents.set(name, handler)
  };
  window.parent = embed ? {} : window;
  const context = {
    window, BroadcastChannel: window.BroadcastChannel, addEventListener: window.addEventListener,
    document: { documentElement: node(), body: node(), hidden: false, createElement: node, querySelector: getNode, querySelectorAll: () => [], addEventListener() {} },
    location: { origin: 'http://localhost', pathname: '/latex/', search: '?chat=c1' + (embed ? '&embed=1' : '') + (embed !== 'text' ? '&world=1' : ''), hash: '', replace: url => actions.push(url) },
    history: { replaceState: (_, __, url) => actions.push(url) },
    localStorage: { getItem: () => null, setItem() {} }, crypto: { randomUUID: () => `id-${++nextId}` },
    URL, URLSearchParams, AbortSignal, createVisual: () => ({}), ResizeObserver: class { observe() {} }, requestAnimationFrame() {}, setInterval() {},
    setTimeout: (fn, ms) => { const id = ++nextTimer; timers.set(id, { fn: () => { timers.delete(id); fn(); }, ms }); return id; }, clearTimeout: id => timers.delete(id),
    fetch: async (_, { method }) => ({ ok: true, json: async () => method === 'PUT' ? { hash: 'saved' } : {} })
  };
  const script = read('latex/main.js');
  assert.doesNotMatch(script, /\bwindow\s*\.\s*opener\b/);
  const windows = read('latex/windows.js').replace(/^export /gm, '');
  const booted = windows + script.replace(/^import .*;\r?\n/gm, '').replace(/if \(pluginEnabled\) void boot\(\);\s*$/, `boot().then(() => {
    state.path = 'paper.tex'; state.file = {}; state.auto = false;
    source = {
      cursor: () => ({ line: 3, column: 5 }), version: () => 1, text: () => 'text',
      reveal: (line, { column, focus }) => actions.push([line, column, focus]), focus: () => actions.push('source-focus')
    };
    return state;
  });`);
  const env = { ...context, actions, createLatexWindows: undefined };
  const state = await runInNewContext(read('latex-keybinds.js') + '\n' + booted, env);
  const send = async data => {
    for (const listener of [...listeners]) listener({ data });
    await new Promise(resolve => setImmediate(resolve));
  };
  return { send, posted, actions, timers, listeners, windowEvents, state, getNode, document: context.document };
}

test('standalone and embedded editors expose their own toolbar controls and keep chat identity', async () => {
  const css = read('latex/editor.css');
  assert.match(css, /html:not\(\.embedded\) :is\(\.dock-only, #close-editor\), html\.in-world \.dock-only \{ display: none; \}/);
  assert.match(css, /html\.embedded #dock-editor-btn \{ display: none; \}/);
  const { send, posted, actions, getNode } = await loadTexEditor();
  assert.equal(getNode('#close-editor').hidden, true);
  assert.equal(getNode('#dock-editor-btn').hidden, false);
  assert.equal(getNode('#world-tex-mode-btn').hidden, true);
  assert.deepEqual(posted[0], { chatId: 'c1', type: 'opened', place: 'window', windowId: 'id-1' });
  await send({ type: 'where', chatId: 'c2' });
  assert.equal(posted.length, 1);
  await send({ type: 'where', chatId: 'c1', requestId: 'probe' });
  assert.deepEqual(posted.at(-1), { chatId: 'c1', type: 'here', place: 'window', windowId: 'id-1', requestId: 'probe' });
  await send({ type: 'world-tex-navigate', chatId: 'c2', url: '/latex/?chat=c2' });
  assert.ok(!actions.includes('/latex/?chat=c2'));
  await send({ type: 'reveal', chatId: 'c1', path: 'paper.tex', line: 8, column: 4, focus: true });
  assert.deepEqual(JSON.parse(JSON.stringify(actions.slice(-2))), ['window-focus', [8, 4, true]]);
  for (const embed of ['text', 'world']) {
    const { getNode, posted } = await loadTexEditor(embed);
    assert.equal(getNode('#close-editor').hidden, false);
    assert.equal(getNode('#dock-editor-btn').hidden, true);
    assert.equal(getNode('#world-tex-mode-btn').hidden, embed === 'text');
    assert.equal(posted.some(message => message.type === 'opened'), false);
  }
});

test('guarded citation reveals ignore a same-named file in another editor workspace', async () => {
  const { send, actions, state } = await loadTexEditor();
  state.project = { root: 'paper.tex', workspace: '/current' };
  const request = { type: 'reveal', chatId: 'c1', path: 'paper.tex', line: 8, column: 4, focus: true };
  const before = actions.length;
  await send({ ...request, workspace: '/historical' });
  assert.equal(actions.length, before);
  await send({ ...request, workspace: '/current' });
  assert.deepEqual(JSON.parse(JSON.stringify(actions.slice(before))), ['window-focus', [8, 4, true]]);
});

test('dock commits target one host and the editor closes only on a matching clean acknowledgement', async () => {
  const { send, posted, actions, timers, state, getNode } = await loadTexEditor();
  const click = getNode('#dock-editor-btn').events.get('click');
  const begin = async () => {
    const pending = { done: click() };
    await send({});
    const probe = posted.at(-1);
    assert.equal(probe.type, 'dock-probe');
    const { requestId, chatId } = probe;
    for (const [hostId, hostKind, visible, activeChat] of [
      ['hidden', 'text', false, true], ['text', 'text', true, true],
      ['other-world', 'world', true, false], ['world', 'world', true, true],
    ]) {
      await send({ type: 'dock-offer', requestId, chatId, hostId, hostKind, visible, activeChat, inRoom: true });
    }
    [...timers.values()].find(timer => timer.ms === 120).fn();
    await send({});
    assert.deepEqual(posted.at(-1), { type: 'dock-commit', chatId, requestId, targetHostId: 'world',
      place: 'right', cursor: { path: 'paper.tex', line: 3, column: 5 } });
    return { ...pending, ack: { type: 'docked', chatId, requestId, hostId: 'world', ok: true } };
  };

  let request = await begin();
  await send({ ...request.ack, hostId: 'text' });
  await send({ ...request.ack, requestId: 'old' });
  assert.ok(!actions.includes('close'));
  state.dirty = true;
  await send(request.ack);
  await request.done;
  assert.ok(!actions.includes('close'));
  assert.match(getNode('.toast').textContent, /编辑器会留在此窗口/);

  request = await begin();
  await send(request.ack);
  await request.done;
  assert.equal(state.dirty, false);
  assert.equal(actions.at(-1), 'close');
});

test('world-requested docking rejects conflicts and acknowledges the saved cursor for this chat', async () => {
  const { send, posted, actions, timers, state, windowEvents } = await loadTexEditor();
  const req = { type: 'dock-save-and-close', chatId: 'c1', windowId: 'id-1', hostId: 'world', requestId: 'return' };
  await send({ ...req, chatId: 'c2' });
  assert.equal(posted.at(-1).type, 'opened');
  state.conflict = {};
  await send(req);
  assert.equal(posted.at(-1).ok, false);
  state.conflict = null;
  await send(req);
  const reply = { chatId: 'c1', type: 'dock-save-result', requestId: 'return', hostId: 'world',
    windowId: 'id-1', ok: true, cursor: { path: 'paper.tex', line: 3, column: 5 } };
  assert.deepEqual(posted.at(-1), reply);
  [...timers.values()].find(timer => timer.ms === 4000).fn();
  const ack = { ...req, type: 'docked', ok: true };
  await send(ack);
  assert.ok(!actions.includes('close'));
  await send(req);
  await send(ack);
  assert.equal(actions.at(-1), 'close');
  windowEvents.get('pagehide')();
  assert.deepEqual(posted.at(-1), { chatId: 'c1', type: 'closed', place: 'window', windowId: 'id-1' });
});

test('the text host rejects docking when covered, including coverage changing after an offer', async () => {
  const messages = [], posted = [];
  const frame = { dataset: {} }, dock = {}, area = { classList: { toggle() {} } };
  const coverage = { coversMainView: true };
  const state = { chat: { id: 'c1' } };
  const context = {
    BroadcastChannel: class { addEventListener(_, handler) { messages.push(handler); } postMessage(data) { posted.push(data); } },
    StarportPluginSlots: { onChange(fn) { fn({ plugins: [{ id: 'latex' }] }); } },
    renderComposerAction() {},
    localStorage: { getItem: () => null, setItem() {} },
    StarportWorldDock: coverage, document: { addEventListener() {}, hidden: false },
    state, URLSearchParams, $: key => ({ '#latex-frame': frame, '#latex-dock': dock, '#workarea': area })[key],
    openChat: async id => { state.chat.id = id; }, toast() {}
  };
  runInNewContext(read('latex-dock.js'), context);
  const send = async data => {
    messages[0]({ data: { chatId: 'c2', ...data } });
    await new Promise(resolve => setImmediate(resolve));
  };
  const probe = { type: 'dock-probe', requestId: 'p' };
  await send(probe);
  await send({ type: 'dock', place: 'left' });
  assert.equal(posted.length, 0);
  assert.equal(state.chat.id, 'c1');
  coverage.coversMainView = false;
  await send(probe);
  const { hostId } = posted.at(-1);
  assert.equal(posted.at(-1).type, 'dock-offer');
  const commit = { type: 'dock-commit', requestId: 'p', targetHostId: hostId, place: 'left',
    cursor: { path: 'chapters/a.tex', line: 8, column: 9 } };
  coverage.coversMainView = true;
  await send(commit);
  assert.equal(posted.at(-1).ok, false);
  assert.equal(state.chat.id, 'c1');
  coverage.coversMainView = false;
  await send({ ...commit, targetHostId: 'another-host' });
  assert.equal(state.chat.id, 'c1');
  await send(commit);
  assert.equal(posted.at(-1).ok, true);
  assert.equal(state.chat.id, 'c2');
  assert.equal(frame.src, '/latex/?chat=c2&embed=1&place=left#path=chapters%2Fa.tex&line=8&column=9');
});

test('a quote follows the selection unless it is kept; kept ones gather, survive a reload and go out together', () => {
  const stored = new Map(), keys = [], toasts = [];
  let onManifest;
  const setEnabled = enabled => onManifest({ plugins: enabled ? [{ id: 'latex' }] : [] });
  const load = () => {
    const listeners = [];
    const context = {
      BroadcastChannel: class { addEventListener(type, fn) { listeners.push(fn); } postMessage() {} },
      StarportPluginSlots: { onChange(fn) { onManifest = fn; setEnabled(true); } },
      renderComposerAction() {},
      localStorage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) },
      document: { addEventListener: (type, fn) => { if (type === 'keydown') keys.push(fn); } },
      state: { chat: { id: 'c1' } }, $: () => null, el: () => ({}), toast: text => toasts.push(text), openChat: async () => {},
      t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, k) => values[k])
    };
    context.globalThis = context;
    runInNewContext(read('latex-dock.js'), context);
    return { dock: context.StarportLatexDock, send: data => listeners[0]({ data: { chatId: 'c1', ...data } }) };
  };
  const a = { path: 'a.tex', fromLine: 1, toLine: 2, text: 'alpha' }, b = { path: 'b.tex', fromLine: 5, toLine: 5, text: 'beta' }, c = { path: 'a.tex', fromLine: 9, toLine: 9, text: 'gamma' };
  const press = () => { const event = { key: 'l', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } }; keys.at(-1)(event); return event.defaultPrevented; };
  let { dock, send } = load();
  send({ type: 'selection', ...a });
  assert.equal(dock.has('c1'), true);
  send({ type: 'selection-clear' });
  assert.equal(dock.has('c1'), false, 'no longer selected, no longer quoted');
  assert.equal(dock.withQuote('c1', 'q'), 'q');
  assert.equal(press(), false, 'with nothing selected Ctrl L is left alone');

  send({ type: 'selection', ...a });
  send({ type: 'selection', ...b });
  assert.doesNotMatch(dock.withQuote('c1', 'q'), /alpha/, 'a new selection replaces a live quote');
  assert.equal(press(), true, 'Ctrl L from the input box keeps what is selected');
  send({ type: 'selection-clear' });
  assert.match(dock.withQuote('c1', 'q'), /beta/, 'a kept quote stays when the selection goes');
  send({ type: 'keep', ...a });
  send({ type: 'keep', ...a });
  send({ type: 'selection', ...a });
  assert.equal(dock.withQuote('c1', 'q').match(/alpha/g).length, 1, 'the same passage is never quoted twice');
  send({ type: 'selection', ...c });
  const text = dock.withQuote('c1', '比较这三段');
  assert.ok(text.indexOf('beta') < text.indexOf('alpha') && text.indexOf('alpha') < text.indexOf('gamma') && text.endsWith('比较这三段'), 'kept ones first, then the selection, then the words');

  ({ dock, send } = load());
  assert.match(dock.withQuote('c1', 'q'), /beta[\s\S]*alpha/, 'kept quotes survive a reload');
  assert.doesNotMatch(dock.withQuote('c1', 'q'), /gamma/, 'a selection does not');
  setEnabled(false);
  assert.equal(dock.withQuote('c1', 'q'), 'q');
  dock.sent('c1');
  setEnabled(true);
  assert.match(dock.withQuote('c1', 'q'), /beta[\s\S]*alpha/, 'plain sends while disabled preserve kept quotes');
  dock.sent('c1');
  assert.equal(dock.has('c1'), false);
  assert.equal(stored.has('starport-latex-kept:c1'), false, 'sending clears them');
  for (let i = 0; i < 14; i++) send({ type: 'keep', path: 'n.tex', fromLine: i + 1, toLine: i + 1, text: 'x' + i });
  assert.equal(dock.withQuote('c1', 'q').match(/n\.tex/g).length, 12);
  assert.ok(toasts.some(text => text.includes('最多保留')));
});

test('the senders put the quote in front of the text they send and clear it after', () => {
  const send = read('app-send.js'), flows = read('workflows.js');
  assert.match(send, /const sentText = metadata\.replyTo \? text : globalThis\.StarportLatexDock\?\.withQuote\(chatId, text\) \?\? text/);
  assert.equal(send.match(/text: sentText,/g).length, 2);
  assert.match(send, /text: replyTo \? text : globalThis\.StarportLatexDock\?\.withQuote\(chatId, text\) \?\? text/);
  assert.equal(send.match(/if \(!metadata\.replyTo\) globalThis\.StarportLatexDock\?\.sent\(chatId\)/g).length, 2);
  assert.match(flows, /const texQuote = globalThis\.StarportLatexDock\?\.quoteParts\(chat\.id\)/);
  assert.match(read('app-layout.js'), /globalThis\.StarportLatexDock\?\.sync\(\);/);
});

test('MiKTeX input checks use existing install and data trees when kpsewhich fails', async t => {
  const workspace = project({
    'paper/main.tex': '',
    'install/miktex/bin/x64/placeholder': '',
    'install/tex/latex/base/article.cls': '',
    'local/MiKTeX/tex/latex/local.sty': '',
    'roaming/MiKTeX/tex/latex/roaming.sty': '',
    'shared/MiKTeX/tex/latex/shared.sty': '',
    'shared/outside.tex': '',
  });
  const bases = { LOCALAPPDATA: 'local', APPDATA: 'roaming', ProgramData: 'shared' };
  for (const [key, subdir] of Object.entries(bases)) {
    const previous = process.env[key];
    process.env[key] = join(workspace, subdir);
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }

  const root = join(workspace, 'paper', 'main.tex');
  const tools = { dir: join(workspace, 'install', 'miktex', 'bin', 'x64') };
  const policy = await texInputPolicy({ workspace, root, rootRel: 'paper/main.tex', engine: 'pdflatex' }, tools, []);
  const inputs = ['install/tex/latex/base/article.cls', 'local/MiKTeX/tex/latex/local.sty',
    'roaming/MiKTeX/tex/latex/roaming.sty', 'shared/MiKTeX/tex/latex/shared.sty'].map(file => join(workspace, file));
  await policy.preflight(root, inputs.map(file => '\\input{' + toPosix(file) + '}').join('\n'));
  await policy.checkRecorded(new Set(inputs), { required: true });
  const outside = join(workspace, 'shared', 'outside.tex');
  const forbidden = { status: 422, message: /禁止读取 TeX 工程外文件/ };
  await assert.rejects(policy.preflight(root, '\\input{' + toPosix(outside) + '}'), forbidden);
  await assert.rejects(policy.checkRecorded(new Set([outside])), forbidden);
});

// With TeX installed and runnable, build a real project with bibliography, an included file,
// SyncTeX in both directions, and an error located in its file.
const runnable = await new Promise(async done => {
  const tools = await findTex().catch(() => null);
  if (!tools?.synctex) return done(null);
  execFile(tools.latexmk, ['-v'], { timeout: 20000, windowsHide: true }, error => done(error ? null : tools));
});
test('forced real latexmk refreshes an equal-length edit within the same timestamp second', {
  skip: runnable ? false : 'TeX (latexmk) is not runnable here', timeout: 120000
}, async t => {
  const rootRel = 'main.tex', tex = digit => '\\documentclass{article}\n\\pdfcompresslevel=0\n\\begin{document}\n\\pdfliteral direct {0.' + digit + ' w} Revision\n\\end{document}\n';
  const workspace = project({ [rootRel]: tex(1) }), root = join(workspace, rootRel);
  const sec = Math.floor(Date.now() / 1000) - 10;
  utimesSync(root, sec + 0.1, sec + 0.1);
  const builds = new LatexBuilds({ tools: async () => runnable });
  t.after(() => builds.close());
  const proj = { workspace, root, rootRel, outDir: workspace, engine: 'pdflatex' };
  const run = async (force = false) => {
    builds.request(proj, { force });
    await until(() => builds.status(proj).state === 'idle', 55000);
    const status = builds.status(proj);
    assert.equal(status.ok, true, JSON.stringify(status.errors) + status.tail);
    return status;
  };
  await run();
  const original = builds.pdf(proj);
  assert.match(original.toString('latin1'), /\b0\.1 w\b/);
  assert.ok(existsSync(join(workspace, 'main.fdb_latexmk')));
  writeFileSync(root, tex(2));
  utimesSync(root, sec + 0.2, sec + 0.2);
  await run();
  t.diagnostic('Incremental latexmk ' + (builds.pdf(proj).equals(original) ? 'reused the old PDF' : 'detected the edit'));
  const incremental = builds.pdf(proj);
  const forced = await run(true);
  assert.ok(!builds.pdf(proj).equals(original));
  assert.match(builds.pdf(proj).toString('latin1'), /\b0\.2 w\b/);
  if (incremental.equals(original)) assert.equal(forced.pdfId, forced.buildId);
  assert.ok(existsSync(join(workspace, 'main.pdf')));
});

test('opening after a cold start refreshes existing output and reuses concurrent work', {
  skip: runnable?.synctex ? false : 'TeX (latexmk and synctex) is not runnable here', timeout: 90000
}, async t => {
  const workspace = project({
    'paper/main.tex': '\\documentclass{article}\n\\begin{document}\nFresh preview marker.\n\n\\end{document}\n'
  });
  const rootRel = 'paper/main.tex', outDir = join(workspace, 'paper');
  await new Promise((resolve, reject) => execFile(runnable.latexmk, ['-pdf', '-norc', '-interaction=nonstopmode', '-synctex=0', 'main.tex'],
    { cwd: outDir, timeout: 40000, windowsHide: true }, error => error ? reject(error) : resolve()));
  assert.ok(existsSync(join(outDir, 'main.pdf')));
  assert.ok(!existsSync(join(outDir, 'main.synctex.gz')));

  const builds = new LatexBuilds({ tools: async () => runnable });
  const store = new Store(':memory:'), editor = new LatexEditor(store, { builds, tools: async () => runnable });
  t.after(async () => { await builds.close(); store.close(); });
  const chat = store.newChat({ workspace });
  const post = (route, body) => editor.handle('/api/latex/' + route, 'POST', async () => ({ chatId: chat.id, ...body }));
  const initial = await post('link', { root: rootRel });
  assert.equal(initial.data.build.id, 0);
  const open = () => post('compile', { root: rootRel, force: true, after: initial.data.build.id });
  const [{ data: first }, { data: concurrent }] = await Promise.all([open(), open()]);
  assert.equal(first.state, 'running');
  assert.equal(concurrent.state, 'running');
  assert.equal(concurrent.id, first.id);
  const proj = await editor.linked(chat);
  await until(() => builds.status(proj).state === 'idle', 45000);
  const done = builds.status(proj);
  assert.equal(done.buildId, first.id);
  assert.equal(done.ok, true, done.tail);
  assert.deepEqual((await open()).data, done, 'an open based on the old snapshot reuses the completed build');
  assert.ok(existsSync(join(outDir, 'main.synctex.gz')));
  const pdf = await editor.handle('/api/latex/pdf', 'GET', null, { url: new URL('http://localhost/?' +
    new URLSearchParams({ chatId: chat.id, b: done.pdfId })) });
  assert.ok(pdf.body.equals(readFileSync(join(outDir, 'main.pdf'))));
  const { boxes } = await editor.synctex(chat, { to: 'pdf', path: rootRel, line: 3, pdfId: done.pdfId });
  assert.ok(boxes.length);
  const { page, left, top, height } = boxes[0];
  assert.deepEqual(await editor.synctex(chat, { page, x: left + 20, y: top + height / 2, pdfId: done.pdfId }),
    { source: { path: rootRel, line: 3 } });
});

test('a real TeX build: bibliography, SyncTeX both ways, and located errors', { skip: runnable ? false : 'TeX (latexmk) is not runnable here', timeout: 180000 }, async t => {
  const rootRel = '论文 文件/我的 论文.tex';
  const dir = project({
    'secret.tex': 'TOPSECRET\n',
    [rootRel]: '\\documentclass{article}\n\\begin{document}\n\\section{Intro}\nAs shown by \\cite{knuth}.\n\\input{sections/a}\n\\bibliographystyle{plain}\n\\bibliography{refs}\n\\end{document}\n',
    '论文 文件/sections/a.tex': '\\subsection{Part A}\nSome text in part A that is long enough to find.\n',
    '论文 文件/refs.bib': '@book{knuth, author={Donald Knuth}, title={The TeXbook}, year={1984}, publisher={Addison-Wesley}}\n'
  });
  const builds = new LatexBuilds({ tools: async () => runnable });
  const store = new Store(':memory:'), editor = new LatexEditor(store, { builds, tools: async () => runnable });
  t.after(() => store.close());
  const chat = store.newChat({ workspace: dir });
  await editor.handle('/api/latex/link', 'POST', async () => ({ chatId: chat.id, root: rootRel }));
  const proj = await editor.linked(chat);
  const section = join(proj.outDir, 'sections', 'a.tex');
  const output = ext => join(proj.outDir, `我的 论文.${ext}`);
  const build = async () => { builds.request(proj); await until(() => builds.status(proj).state === 'idle', 170000); return builds.status(proj); };
  try {
    let status = await build();
    assert.equal(status.ok, true, JSON.stringify(status.errors) + status.tail);
    assert.deepEqual(status.warnings.filter(w => /Citation/.test(w.message)), [], 'the bibliography was run');
    for (const ext of ['pdf', 'aux', 'log', 'synctex.gz', 'fls', 'fdb_latexmk', 'bbl', 'blg']) assert.ok(existsSync(output(ext)), ext);
    assert.match(readFileSync(output('bbl'), 'utf8'), /\\bibitem\{knuth\}/);
    assert.equal(status.log, '论文 文件/我的 论文.log');
    assert.equal(await builds.changedSince(proj), false, 'fresh auxiliary files do not trigger another build');
    const overview = await editor.overview(chat);
    assert.ok(!overview.files.some(file => file.endsWith('starport-hooks.tex')));
    const url = new URL(`http://localhost/?chatId=${chat.id}`);
    const context = await editor.handle('/api/latex/context', 'GET', null, { url });
    assert.equal(context.data.cites.knuth, '1');
    const pdf = output('pdf');
    const boxes = await synctexView({ synctex: runnable.synctex, pdf, file: section, line: 2 });
    assert.ok(boxes.length && boxes[0].page === 1);
    const back = await synctexEdit({ synctex: runnable.synctex, pdf, page: 1, x: boxes[0].left + 20, y: boxes[0].top + boxes[0].height / 2 });
    assert.equal(back.file, section); assert.equal(back.line, 2);
    const gzip = output('synctex.gz'), saved = readFileSync(gzip);
    try {
      unlinkSync(gzip);
      const pdfId = status.pdfId;
      const forward = await editor.synctex(chat, { to: 'pdf', path: '论文 文件/sections/a.tex', line: 2, pdfId });
      assert.deepEqual(forward.boxes, boxes);
      const point = { pdfId, page: 1, x: boxes[0].left + 20, y: boxes[0].top + boxes[0].height / 2 };
      assert.deepEqual(await editor.synctex(chat, point), { source: { path: '论文 文件/sections/a.tex', line: 2 } });
      assert.deepEqual(await editor.synctex(chat, { ...point, page: 999 }), { source: null, reason: 'no_match' });
    } finally { writeFileSync(gzip, saved); }

    writeFileSync(section, '\\subsection{Part A}\nSome text.\n\\undefinedmacro\n');
    assert.equal(await builds.changedSince(proj), true, 'editing an included file triggers a rebuild');
    status = await build();
    assert.equal(status.ok, false);
    assert.deepEqual(status.errors.map(e => [e.file, e.line]).slice(0, 1), [['论文 文件/sections/a.tex', 3]]);
    assert.equal(status.pdf, true, 'nonstop builds still make a PDF');

    await t.test('TeX refuses files outside the main file folder before launch', async () => {
      const previousLog = readFileSync(output('log'));
      const absolute = toPosix(join(dir, 'secret.tex'));
      for (const source of ['\\input{../secret}', '\\input{"' + absolute + '"}', '\\openin0=../secret.tex']) {
        writeFileSync(section, source + '\n');
        status = await build();
        assert.equal(status.ok, false, source);
        assert.match(status.errors[0]?.message, /禁止读取 TeX 工程外文件/, source);
        assert.deepEqual(readFileSync(output('log')), previousLog, 'TeX did not run');
      }
    });
  } finally { await editor.close(); }
});
test('real builds: an allowed Feynman diagram under LuaLaTeX, and a document using \\tikzexternalize', { skip: runnable ? false : 'TeX (latexmk) is not runnable here', timeout: 180000 }, async t => {
  const previous = { TEXMFCACHE: process.env.TEXMFCACHE, TEXMFVAR: process.env.TEXMFVAR };
  // Kpathsea expects forward slashes, including on Windows.
  process.env.TEXMFCACHE = process.env.TEXMFVAR = project({}).replaceAll('\\', '/');
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const builds = new LatexBuilds({ tools: async () => runnable });
  const build = async proj => { builds.request(proj); await until(() => builds.status(proj).state === 'idle', 170000); return builds.status(proj); };
  try {
    const feynman = '\\documentclass{article}\n\\usepackage[compat=1.1.0]{tikz-feynman}\n\\begin{document}\n\\feynmandiagram [horizontal=a to b] {\n  i1 -- [fermion] a -- [fermion] i2,\n  a -- [photon] b,\n  f1 -- [fermion] b -- [fermion] f2,\n};\n\\end{document}\n';
    let dir = project({ 'main.tex': feynman });
    const lua = { workspace: dir, root: join(dir, 'main.tex'), rootRel: 'main.tex', engine: detectEngine(feynman).engine, luaAllowed: true, outDir: buildFolder(dir, 'main.tex') };
    assert.equal(lua.engine, 'lualatex');
    let status = await build(lua);
    const luaLog = readFileSync(join(lua.outDir, 'main.log'), 'utf8');
    assert.equal(status.ok, true, status.errors.map(error => error.message).join('\n') + '\n' + luaLog.slice(0, 3000));
    assert.doesNotMatch(luaLog, /LuaTeX is required/);
    const external = '\\documentclass{article}\n\\usepackage{tikz}\n\\usetikzlibrary{external}\n\\tikzexternalize\n\\begin{document}\n\\begin{tikzpicture}\\draw (0,0) circle (1);\\end{tikzpicture}\n\\end{document}\n';
    dir = project({ 'main.tex': external });
    const ext = { workspace: dir, root: join(dir, 'main.tex'), rootRel: 'main.tex', engine: 'pdflatex', externalize: usesExternalize(external), outDir: buildFolder(dir, 'main.tex') };
    status = await build(ext);
    assert.equal(status.ok, true, JSON.stringify(status.errors) + status.tail);
  } finally { await builds.close(); }
});
