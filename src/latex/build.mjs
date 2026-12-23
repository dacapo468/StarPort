// Builds a LaTeX project with the computer's own TeX installation (latexmk), reads the log into
// errors and warnings, and answers SyncTeX questions. Builds run on the host, outside any model's
// sandbox. Keep the installation's restricted shell escape and omit project latexmkrc (Perl).
// Check literal project inputs before launch and the engine's recorder before serving artifacts.
import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, delimiter, dirname, extname, join, relative, resolve } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';
import { startProcess, stopProcess } from '../process.mjs';
import { inside, toPosix } from './project.mjs';
import { readRecorder, texInputPolicy } from './inputs.mjs';

const WIN = process.platform === 'win32';
const exe = name => (WIN ? name + '.exe' : name);
const ENGINE_FLAG = { pdflatex: '-pdf', xelatex: '-xelatex', lualatex: '-lualatex' };

// TeX programs: STARPORT_TEX_BIN, then PATH, then where TeX Live, MiKTeX and MacTeX usually install.
async function texDirs(env) {
  const dirs = [env.STARPORT_TEX_BIN, ...(env.PATH || env.Path || '').split(delimiter)].filter(Boolean);
  const years = async base => {
    try { return (await readdir(base)).filter(name => /^\d{4}$/.test(name)).sort().reverse().map(year => join(base, year)); } catch { return []; }
  };
  if (WIN) {
    for (const root of await years('C:\\texlive')) dirs.push(join(root, 'bin', 'windows'), join(root, 'bin', 'win64'), join(root, 'bin', 'win32'));
    for (const base of [env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs', 'MiKTeX'), env.ProgramFiles && join(env.ProgramFiles, 'MiKTeX')].filter(Boolean))
      dirs.push(join(base, 'miktex', 'bin', 'x64'));
  } else {
    dirs.push('/Library/TeX/texbin');
    for (const root of await years('/usr/local/texlive')) for (const arch of ['x86_64-linux', 'aarch64-linux', 'universal-darwin']) dirs.push(join(root, 'bin', arch));
    dirs.push('/usr/bin', '/usr/local/bin', '/opt/homebrew/bin');
  }
  return [...new Set(dirs)];
}
let found = null;
export async function findTex({ env = process.env, fresh = false } = {}) {
  if (!fresh && found && Date.now() - found.at < 60000) return found.tools;
  let tools = null;
  for (const dir of await texDirs(env)) {
    const latexmk = join(dir, exe('latexmk'));
    try { await access(latexmk, constants.X_OK); } catch { continue; }
    const synctex = join(dir, exe('synctex'));
    tools = { dir, latexmk, synctex: await access(synctex, constants.X_OK).then(() => synctex, () => null) };
    break;
  }
  found = { at: Date.now(), tools };
  return tools;
}

// TeX writes its normal build products next to the main source file.
export function buildFolder(workspace, rootRel) {
  return dirname(resolve(workspace, rootRel));
}

const outputPdf = project => join(project.outDir, basename(project.root, extname(project.root)) + '.pdf');

// Starport's generated hooks and visual previews stay in a per-document cache.
export function cacheFolder(workspace, rootRel) {
  const stem = rootRel.replace(/\.[^./]+$/, '').replace(/[^\w.\u4e00-\u9fff-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'main';
  return join(workspace, '.starport', 'latex', stem + '-' + createHash('sha1').update(rootRel.toLowerCase()).digest('hex').slice(0, 6));
}

// --- the log -------------------------------------------------------------------------------------
const FILE_LINE = /^(.*?\.(?:tex|sty|cls|bbl|aux|toc|ltx|dtx|def|cfg|clo|fd|bib|ins)):(\d+): (.*)$/i;
const OPENED = /^\(((?:[A-Za-z]:)?[^\s()"{}]*[\\/][^\s()"{}]*\.[A-Za-z0-9]{1,8})(?=[\s()]|$)/;
// TeX prints "(file" when it opens a file and ")" when it closes it; the open file at a warning
// is where the warning came from. Parentheses that are not file names still pair up.
function trackFiles(line, stack) {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '(') {
      const match = OPENED.exec(line.slice(i));
      stack.push(match ? match[1] : null);
      if (match) i += match[1].length;
    } else if (line[i] === ')' && stack.length) stack.pop();
  }
}
export function parseLog(log, { rootDir = null, workspace = null } = {}) {
  const lines = String(log || '').split(/\r?\n/), errors = [], warnings = [], stack = [], seen = new Set();
  let badboxes = 0;
  const where = file => {
    if (!file) return null;
    const full = rootDir ? resolve(rootDir, file) : file;
    return workspace && inside(workspace, full) ? toPosix(relative(workspace, full)) : null;
  };
  const current = () => stack.findLast(Boolean) || null;
  const add = (list, item) => {
    const key = [list === errors, item.file, item.line, item.message].join('\0');
    if (seen.has(key) || list.length >= 60) return;
    seen.add(key); list.push(item);
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let match = FILE_LINE.exec(line);
    if (match) {
      const path = where(match[1]);
      add(errors, { file: path, external: !path, name: basename(match[1]), line: Number(match[2]), message: match[3].trim() });
      continue;
    }
    if (line.startsWith('! ')) {
      let at = null;
      for (let j = i + 1; j < Math.min(lines.length, i + 12); j++) { const l = /^l\.(\d+)/.exec(lines[j]); if (l) { at = Number(l[1]); break; } }
      const path = where(current());
      add(errors, { file: path, external: !path && !!current(), name: current() ? basename(current()) : null, line: at, message: line.slice(2).trim() });
      continue;
    }
    match = /^(?:LaTeX|Package ([\w@.-]+)|Class ([\w@.-]+)|LaTeX Font) Warning: (.*)$/.exec(line);
    if (match) {
      let text = match[3];
      while (i + 1 < lines.length && /^\([\w@.-]+\)\s+\S/.test(lines[i + 1])) text += ' ' + lines[++i].replace(/^\([\w@.-]+\)\s+/, '');
      const at = / on input line (\d+)\.?\s*$/.exec(text), path = where(current());
      add(warnings, { file: path, external: !path && !!current(), name: current() ? basename(current()) : null, line: at ? Number(at[1]) : null, source: match[1] || match[2] || 'LaTeX', message: text.replace(/\s+/g, ' ').trim() });
      trackFiles(line, stack);
      continue;
    }
    if (/^(?:Overfull|Underfull) \\[hv]box/.test(line)) badboxes++;
    trackFiles(line, stack);
  }
  return { errors, warnings, badboxes };
}

const GENERATED_INPUT = /\.(?:aux|bbl|blg|bcf|brf|fls|fdb_latexmk|log|out|toc|lof|lot|nav|snm|vrb|idx|ilg|ind|glo|gls|glg|acn|acr|alg|run\.xml|synctex(?:\.gz)?|xdv|dvi)$/i;
const pathKey = file => WIN ? file.toLowerCase() : file;

// The recorder lists generated files as inputs too, e.g. .aux on each pass and .bbl after BibTeX.
function recordedInputs(recorder, { workspace, root, outDir }, pdfFile, hooksDir) {
  const inputs = new Map([...recorder.inputs].map(file => [pathKey(file), file]));
  const outputs = new Set([pathKey(pdfFile), ...[...recorder.outputs].map(pathKey)]);
  const separateOutput = !inside(outDir, root), internal = join(workspace, '.starport');
  return [...inputs].filter(([key, file]) => inside(workspace, file) && !outputs.has(key)
    && !inside(internal, file) && !inside(hooksDir, file)
    && !(separateOutput && inside(outDir, file)) && !GENERATED_INPUT.test(file))
    .slice(0, 400).map(([, file]) => file);
}

// --- builds ----------------------------------------------------------------------------------
// LuaLaTeX's font loader opens TeX's own files by absolute path, so it cannot run under the rule that
// keeps TeX below the main file's folder. A source file, which a model may have written, must not lift
// that rule by naming LuaLaTeX: it runs only for a main file the user has allowed in the editor.
export const needsLuaConsent = project => project.engine === 'lualatex' && !project.luaAllowed;
export const texEnvironment = project => ({
  openin_any: project.engine === 'lualatex' && project.luaAllowed ? 'r' : 'p',
  max_print_line: '1000', error_line: '254', half_error_line: '238'
});
const NO_EXTERNALIZE = '\\AddToHook{begindocument/end}{\\ifdefined\\tikzexternaldisable\\tikzexternaldisable\\fi}';
// Every numbered formula's real number, for the visual mode: around each environment the build notes
// which numbers it used, as a comment in the .aux file. Nothing is typeset, and a LaTeX too old for
// these hooks just skips them.
const HOOKS_FILE = 'starport-hooks', LOAD_HOOKS = `\\InputIfFileExists{${HOOKS_FILE}}{}{}`;
// Preserve the user's search order and any empty entries that expand to TeX's defaults.
function withTexInputs(existing, hooksDir) {
  const extra = toPosix(hooksDir);
  if (!existing) return ['.', extra, ''].join(delimiter);
  if (existing.endsWith(delimiter)) return [existing.slice(0, -1), extra, ''].join(delimiter);
  return existing + delimiter + extra;
}

export const EQUATION_HOOKS = String.raw`\makeatletter
\ifdefined\AddToHook\ifdefined\CurrentFile
\def\starport@eqbefore{\@ifundefined{c@equation}{}{\xdef\starport@eqfrom{\the\c@equation}}}
\def\starport@eqafter{\@ifundefined{c@equation}{}{\if@filesw\ifnum\c@equation>\starport@eqfrom\relax
  \begingroup
    \edef\starport@to{\the\c@equation}\count@=\starport@eqfrom\relax\let\starport@list\@empty
    \loop\ifnum\count@<\starport@to\relax
      \advance\count@\@ne\c@equation=\count@
      \protected@edef\starport@list{\starport@list;\theequation}%
    \repeat
    \immediate\write\@auxout{\@percentchar starport-eq|\CurrentFilePath|\CurrentFile|\the\inputlineno|\detokenize\expandafter{\starport@list}}%
  \endgroup
\fi\fi}}
\def\starport@tmp#1{\AddToHook{env/#1/before}{\starport@eqbefore}\AddToHook{env/#1/after}{\starport@eqafter}}
\starport@tmp{equation}\starport@tmp{align}\starport@tmp{gather}\starport@tmp{flalign}\starport@tmp{alignat}\starport@tmp{multline}\starport@tmp{eqnarray}
\fi\fi
\makeatother
`;
// One build at a time per main file; asking again while it runs builds once more right after.
export class LatexBuilds {
  constructor({ timeoutMs = 180000, tools = findTex } = {}) {
    this.timeoutMs = timeoutMs; this.tools = tools; this.entries = new Map(); this.closed = false;
    this.session = randomBytes(8).toString('hex'); this.sequence = 0;
  }
  key(project) { return WIN ? project.root.toLowerCase() : project.root; }
  entry(project) {
    const key = this.key(project);
    if (!this.entries.has(key)) this.entries.set(key, {
      id: 0, running: null, again: false, nextForce: false, result: null,
      pdf: null, pdfId: 0, syncTex: null, previousSyncTex: null, inputs: [], startedAt: 0
    });
    return this.entries.get(key);
  }
  status(project) {
    const entry = this.entries.get(this.key(project)), needsLua = needsLuaConsent(project);
    if (!entry) return { id: 0, state: 'idle', pdf: false, ...(needsLua ? { needsLua } : {}) };
    return { id: entry.id, state: entry.running ? (entry.again ? 'queued' : 'running') : 'idle', pdf: !!entry.pdf, pdfId: entry.pdfId, ...entry.result, ...(needsLua ? { needsLua } : {}) };
  }
  pdf(project) { return this.entries.get(this.key(project))?.pdf || null; }
  async syncTex(project, pdfId) {
    const entry = this.entries.get(this.key(project));
    if (pdfId && String(entry?.pdfId) !== String(pdfId)) {
      // An open editor may still be displaying the prior revision while it fetches the new PDF.
      const previous = entry?.previousSyncTex;
      return previous && String(previous.id) === String(pdfId) ? { snapshot: previous.snapshot } : { reason: 'pdf_changed' };
    }
    if (entry?.pdf || entry?.running) return entry.syncTex ? { snapshot: entry.syncTex } : { reason: 'unavailable' };
    // Older clients can query already-built files after a server restart.
    const pdf = outputPdf(project), before = await artifactStamp(pdf);
    const snapshot = before && await readSyncTex(pdf);
    if (snapshot && before === await artifactStamp(pdf) && !this.entries.get(this.key(project))?.id) return { snapshot };
    return { reason: 'unavailable' };
  }
  request(project, { force = false, after } = {}) {
    if (this.closed) throw Object.assign(new Error('星港正在关闭'), { status: 503 });
    if (needsLuaConsent(project)) return this.status(project);
    const entry = this.entry(project);
    // Opening and polling observe the current build. A newer build already covers their request.
    if (after !== undefined && (entry.running || entry.id !== after)) return this.status(project);
    if (entry.running) {
      entry.again = true; entry.next = project; entry.nextForce ||= force;
      return this.status(project);
    }
    entry.running = this.loop(entry, project, force).finally(() => { entry.running = null; });
    return this.status(project);
  }
  // The project's files read by the last build, any of them changed since it started.
  async changedSince(project) {
    const entry = this.entries.get(this.key(project));
    if (!entry?.startedAt || entry.running || !entry.inputs.length) return false;
    for (const file of entry.inputs) {
      // Compare at the same precision as the build marker.
      try { if (Math.floor((await stat(file)).mtimeMs) > entry.startedAt) return true; } catch { return true; }
    }
    return false;
  }
  async loop(entry, project, force) {
    do {
      entry.again = false; entry.nextForce = false;
      await this.run(entry, project, force);
      project = entry.next;
      force = entry.nextForce;
      entry.next = null;
    } while (entry.again && !this.closed);
  }
  async run(entry, project, force) {
    const id = entry.id = this.session + '-' + ++this.sequence, started = Date.now();
    entry.startedAt = started;
    try {
      await this.build(entry, project, force, id, started);
    } catch (error) {
      entry.result = {
        buildId: id, at: started, ms: Date.now() - started, ok: false, engine: project.engine,
        errors: [], warnings: [], badboxes: 0, tail: error.message
      };
    }
  }
  async build(entry, project, force, id, started) {
    const tools = await this.tools();
    if (!tools) { entry.result = { at: started, ok: false, missing: true, engine: project.engine, errors: [], warnings: [], badboxes: 0, ms: 0, buildId: id }; return; }
    const rootDir = dirname(project.root), base = basename(project.root, extname(project.root)), outDir = project.outDir;
    await mkdir(outDir, { recursive: true });
    const pdfFile = outputPdf(project);
    const hooksDir = resolve(project.cacheDir || cacheFolder(project.workspace, project.rootRel));
    await mkdir(hooksDir, { recursive: true });
    const hooks = join(hooksDir, HOOKS_FILE + '.tex');
    if ((await readFile(hooks, 'utf8').catch(() => '')) !== EQUATION_HOOKS) await writeFile(hooks, EQUATION_HOOKS);
    const policy = await texInputPolicy(project, tools, [hooksDir, outDir]);
    const rejectInput = error => {
      entry.result = {
        buildId: id, at: started, ms: Date.now() - started, ok: false, timedOut: false, engine: project.engine,
        code: null, errors: [{ file: error.file || project.rootRel, line: error.line || null, message: error.message }],
        warnings: [], badboxes: 0, tail: '', log: null
      };
    };
    try {
      await policy.preflight(project.root);
      for (const ext of ['.aux', '.bbl', '.toc', '.out']) await policy.preflight(join(outDir, base + ext));
    } catch (error) {
      if (error.status !== 422) throw error;
      rejectInput(error); return;
    }
    // TeX would name the job after the first file it reads, which is now the hooks.
    const args = [ENGINE_FLAG[project.engine] || '-pdf', '-recorder', '-synctex=1', '-interaction=nonstopmode', '-file-line-error', '-f', '-norc', '-jobname=' + base, '-usepretex=' + (project.externalize ? NO_EXTERNALIZE : '') + LOAD_HOOKS];
    if (force) args.push('-g');
    if (relative(rootDir, outDir)) args.push('-outdir=' + outDir);
    args.push(basename(project.root));
    let output = '', code = null, timedOut = false;
    // Compare source mtimes to a marker from the same filesystem clock. On Windows a file
    // written before the build can have an mtime later than the value returned by Date.now().
    const marker = join(hooksDir, 'build-start');
    await writeFile(marker, String(started));
    entry.startedAt = Math.floor((await stat(marker)).mtimeMs);
    // Long log lines stay whole, so file names and line numbers can be read back from them.
    const TEXINPUTS = withTexInputs(process.env.TEXINPUTS, hooksDir);
    const [previousPdf, previousSync] = await Promise.all([artifactStamp(pdfFile), syncTexFile(pdfFile)]);
    const child = startProcess(tools.latexmk, [...(tools.prefix || []), ...args], { cwd: rootDir, env: { ...texEnvironment(project), TEXINPUTS } });
    entry.child = child;
    child.stdin.end();
    const take = chunk => { output = (output + chunk.toString('utf8')).slice(-20000); };
    child.stdout.on('data', take); child.stderr.on('data', take);
    const timer = setTimeout(() => { timedOut = true; stopProcess(child).catch(() => {}); }, this.timeoutMs);
    code = await new Promise(done => { child.once('error', error => { output += '\n' + error.message; done(-1); }); child.once('close', value => done(value)); });
    clearTimeout(timer); entry.child = null;
    const recorder = await readRecorder(join(outDir, base + '.fls'));
    try { await policy.checkRecorded(recorder.inputs, { required: code === 0 && !tools.prefix }); }
    catch (error) {
      if (error.status !== 422) throw error;
      rejectInput(error); return;
    }
    let log = '';
    try { log = await readFile(join(outDir, base + '.log'), 'utf8'); } catch {}
    const parsed = parseLog(log, { rootDir, workspace: project.workspace });
    let pdfError = null;
    try {
      const pdfStamp = await artifactStamp(pdfFile);
      const bytes = await readBuildPdf(pdfFile);
      if (!bytes.length) throw new Error('PDF 文件为空');
      let snapshot = await readSyncTex(pdfFile, previousPdf !== pdfStamp ? previousSync : null);
      if (pdfStamp !== await artifactStamp(pdfFile)) throw new Error('读取时 PDF 已更新');
      const samePdf = entry.pdf?.equals(bytes);
      if (samePdf && !snapshot) snapshot = entry.syncTex;
      // A failed build can still produce a usable pair under nonstopmode. Keep the previous
      // preview if the failed build only produced a PDF and lost its matching SyncTeX data.
      const keepPreview = (code !== 0 || parsed.errors.length) && entry.syncTex && !snapshot;
      const sameSync = snapshot?.ext === entry.syncTex?.ext && (!snapshot || snapshot.bytes.equals(entry.syncTex.bytes));
      if (!keepPreview && (!samePdf || !sameSync)) {
        entry.previousSyncTex = entry.syncTex ? { id: entry.pdfId, snapshot: entry.syncTex } : null;
        entry.pdf = bytes; entry.pdfId = id; entry.syncTex = snapshot;
      }
    } catch (error) { pdfError = error; }
    entry.inputs = recordedInputs(recorder, project, pdfFile, hooksDir);
    const ok = code === 0 && !pdfError && !parsed.errors.length;
    const tail = output.split(/\r?\n/).filter(line => line.trim()).slice(-25).join('\n');
    entry.result = {
      buildId: id, at: started, ms: Date.now() - started, ok, timedOut, engine: project.engine, code, ...parsed,
      log: toPosix(relative(project.workspace, join(outDir, base + '.log'))),
      tail: code === 0 && pdfError ? '无法读取编译生成的 PDF：' + pdfError.message : ok || parsed.errors.length ? '' : tail
    };
  }
  async close() {
    this.closed = true;
    await Promise.all([...this.entries.values()].map(entry => (entry.child ? stopProcess(entry.child).catch(() => {}) : null)));
  }
}

async function readBuildPdf(file) {
  for (const wait of [50, 100, 200]) {
    try { return await readFile(file); }
    catch (error) {
      if (!['EBUSY', 'EACCES', 'EPERM'].includes(error.code)) throw error;
      await delay(wait);
    }
  }
  return readFile(file);
}

// --- SyncTeX ---------------------------------------------------------------------------------
const unzip = promisify(gunzip);
const fileStamp = info => `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
const artifactStamp = file => stat(file, { bigint: true }).then(fileStamp, () => null);
const pdfStem = pdf => pdf.slice(0, -extname(pdf).length);
async function syncTexFile(pdf) {
  const stem = pdfStem(pdf);
  const files = await Promise.all(['.synctex.gz', '.synctex'].map(async ext => {
    const file = stem + ext, info = await stat(file, { bigint: true }).catch(() => null);
    return info?.isFile() ? { file, ext, stamp: fileStamp(info), mtime: info.mtimeNs } : null;
  }));
  const [gz, plain] = files;
  return !plain || (gz && gz.mtime >= plain.mtime) ? gz : plain;
}
async function readSyncTex(pdf, previous = null) {
  try {
    const sidecar = await syncTexFile(pdf);
    if (!sidecar || (sidecar.file === previous?.file && sidecar.stamp === previous.stamp)) return null;
    const bytes = await readBuildPdf(sidecar.file);
    if (sidecar.stamp !== await artifactStamp(sidecar.file) || await artifactStamp(pdfStem(pdf) + '.synctex(busy)')) return null;
    const data = sidecar.ext.endsWith('.gz') ? await unzip(bytes, { maxOutputLength: 128 * 1024 * 1024 }) : bytes;
    if (!data.subarray(0, 32).includes('SyncTeX Version:') || !data.includes('\nPostamble:')) return null;
    return { bytes, ext: sidecar.ext };
  } catch { return null; }
}

// Keep the sidecar in memory with the served PDF. Each CLI query gets its own copy because
// SyncTeX may delete other sidecars while searching and latexmk can rewrite its own at any time.
export async function querySyncTex(snapshot, query) {
  const dir = await mkdtemp(join(tmpdir(), 'starport-synctex-'));
  try {
    const stem = join(dir, 'preview'), pdf = stem + '.pdf';
    await Promise.all([writeFile(pdf, ''), writeFile(stem + snapshot.ext, snapshot.bytes)]);
    return await query(pdf);
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {}); }
}

const run = (file, args, cwd) => new Promise((ok, fail) => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^SYNCTEX_(?:EDITOR|VIEWER)$/i.test(key)));
  execFile(file, args, { cwd, env, timeout: 15000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (error, stdout, stderr) => {
    if (error || /SyncTeX ERROR:/i.test(stderr)) fail(error || new Error(stderr.trim()));
    else ok(stdout);
  });
});
// The CLI usually repeats "Output:" for each record. Some variants start at Input or Page.
export function synctexRecords(stdout) {
  const out = [];
  let record = null;
  for (const raw of String(stdout).split(/\r?\n/)) {
    if (/^SyncTeX result (begin|end)$/.test(raw.trim())) { record = null; continue; }
    const match = /^(Output|Input|Page|Line|Column|x|y|h|v|W|H):(.*)$/.exec(raw.trim());
    if (!match) continue;
    const [, key, value] = match;
    if (key === 'Output' || (!record && (key === 'Input' || key === 'Page'))
      || (key === 'Input' && record?.Input) || (key === 'Page' && record?.Page)) {
      out.push(record = {});
    }
    if (key !== 'Output' && record) record[key] = value.trim();
  }
  return out;
}
// Where a source line ends up in the PDF: boxes in PDF points, measured from each page's top left.
export async function synctexView({ synctex, pdf, file, line, column = 0, sourceDir = dirname(pdf) }) {
  const stdout = await run(synctex, ['view', '-i', `${line}:${column}:${file}`, '-o', pdf], sourceDir);
  // One line gives a record per box it set, often the same box several times.
  const seen = new Set();
  return synctexRecords(stdout).filter(r => r.Page).map(r => {
    const height = Math.max(Number(r.H) || 0, 8);
    return { page: Number(r.Page), left: Number(r.h) || 0, top: Math.max(0, (Number(r.v) || 0) - height), width: Math.max(Number(r.W) || 0, 8), height };
  }).filter(box => { const key = [box.page, box.left, box.top, box.width, box.height].map(v => Math.round(v)).join(); return !seen.has(key) && seen.add(key); }).slice(0, 20);
}
// Which source line made a point on a PDF page.
export async function synctexHits({ synctex, pdf, page, x, y, sourceDir = dirname(pdf) }) {
  const stdout = await run(synctex, ['edit', '-o', `${page}:${x}:${y}:${pdf}`], sourceDir);
  return synctexRecords(stdout).filter(r => r.Input && Number.isSafeInteger(Number(r.Line)) && Number(r.Line) > 0)
    .map(r => ({ file: resolve(sourceDir, r.Input), line: Number(r.Line) }));
}
export async function synctexEdit(options) {
  return (await synctexHits(options))[0] || null;
}
