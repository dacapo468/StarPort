import { execFile } from 'node:child_process';
import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, delimiter, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { inside, toPosix } from './project.mjs';

const run = promisify(execFile);
const TEX_SOURCE = /\.(?:tex|ltx|sty|cls|cfg|def|aux|toc|out|bbl|bst)$/i;
const BRACED_INPUT = /\\(input|include|subfile|InputIfFileExists|IfFileExists|documentclass|LoadClass|usepackage|RequirePackage|bibliography|bibliographystyle|addbibresource|includegraphics|verbatiminput|lstinputlisting)\*?\s*(?:\[[^\]]*\]\s*)*\{([^{}]+)\}/g;
const PRIMITIVE_INPUT = /\\(?:input(?![a-zA-Z@])\s*|openin(?![a-zA-Z@])\s*(?:\\[a-zA-Z@]+|\d+)\s*=?\s*)(?:"([^"]+)"|\{([^{}]+)\}|([^\s{}]+))/g;
const EXTENSION = { input: '.tex', include: '.tex', subfile: '.tex', documentclass: '.cls', LoadClass: '.cls',
  usepackage: '.sty', RequirePackage: '.sty', bibliography: '.bib', bibliographystyle: '.bst' };
const FONT_FILE = /\.(?:ttf|ttc|otf|otc|dfont|pfb|pfa|afm|pfm)$/i;
const GRAPHICS_EXTENSIONS =['.pdf', '.png', '.jpg', '.jpeg', '.eps'];

const resolved = file => realpath(file).catch(error => {
  if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
  throw error;
});

async function existingDirectories(candidates) {
  const dirs = await Promise.all(candidates.map(async path => {
    const dir = await resolved(path);
    return dir && (await stat(dir, { throwIfNoEntry: false }))?.isDirectory() ? dir : null;
  }));
  return dirs.filter(Boolean);
}

function miktexRoots(dir) {
  if (!isAbsolute(dir)) return [];
  const toolsDir = resolve(dir);
  const bin = basename(toolsDir).toLowerCase() === 'bin' ? toolsDir : dirname(toolsDir);
  const miktex = dirname(bin);
  if (basename(bin).toLowerCase() !== 'bin' || basename(miktex).toLowerCase() !== 'miktex') return [];
  const install = dirname(miktex);
  const bases = [process.env.LOCALAPPDATA, process.env.APPDATA, process.env.ProgramData];
  const roots = bases.filter(base => base && isAbsolute(base)).map(base => join(base, 'MiKTeX'));
  if (install !== dirname(install)) roots.unshift(install);
  return roots;
}

async function texTrees(tools, engine) {
  const kpsewhich = join(tools.dir, process.platform === 'win32' ? 'kpsewhich.exe' : 'kpsewhich');
  const query = arg => run(kpsewhich, ['-progname=' + engine, arg], {
    windowsHide: true, timeout: 10000, maxBuffer: 256 * 1024
  }).then(({ stdout }) => stdout.trim(), () => '');
  const [trees, root] = await Promise.all([query('-expand-braces=$TEXMF'), query('-var-value=TEXMFROOT')]);
  const candidates = trees.split(delimiter).map(path => path.replace(/^!!/, '')).filter(isAbsolute);
  let roots = await existingDirectories(candidates);
  // MiKTeX's kpsewhich may not expose Kpathsea's tree variables.
  if (!roots.length) roots = await existingDirectories(miktexRoots(tools.dir));
  const config = isAbsolute(root) ? await resolved(join(root, 'texmf.cnf')) : null;
  return { roots, config };
}

function outsideInput(file, from, line) {
  return Object.assign(new Error('禁止读取 TeX 工程外文件：' + file), { status: 422, file: from, line });
}

// Preflight literal input paths before starting TeX. TeX expands macros and controls its own
// tokenization, so the recorder is checked separately before publishing a build.
export async function texInputPolicy(project, tools, generatedDirs) {
  const projectDir = await realpath(dirname(project.root));
  const heads = await Promise.all(generatedDirs.map(dir => realpath(dir)));
  const { roots, config } = tools.prefix ? { roots: [], config: null } : await texTrees(tools, project.engine);
  const allowedDirs = [...heads, projectDir, ...roots];
  const allowed = file => allowedDirs.some(dir => inside(dir, file)) ||
    (config && relative(config, file) === '');
  // System fonts (C:\Windows\Fonts, fontconfig dirs) are read by XeTeX and luaotfload.
  const recordedAllowed = file => allowed(file) || FONT_FILE.test(file);
  const pending = new Set(), visited = new Set();
  const add = async (name, extensions, from, line) => {
    const literal = name.trim().replace(/^"(.*)"$/, '$1');
    if (!literal || /[\\#{}]/.test(literal)) return;
    const initial = resolve(projectDir, literal);
    // Test the requested location before looking up the file on disk.
    if (!allowed(initial)) throw outsideInput(literal, from, line);
    const candidates = [initial];
    if (extensions && !extname(initial)) candidates.push(...extensions.map(ext => initial + ext));
    for (const path of candidates) {
      const file = await resolved(path);
      if (!file) continue;
      if (!allowed(file)) throw outsideInput(literal, from, line);
      if (inside(projectDir, file) && TEX_SOURCE.test(file)) pending.add(file);
    }
  };
  const scan = async (source, from) => {
    const text = source.replace(/(?<!\\)%[^\r\n]*/g, comment => ' '.repeat(comment.length));
    for (const [pattern, primitive] of [[BRACED_INPUT, false], [PRIMITIVE_INPUT, true]]) {
      for (const match of text.matchAll(pattern)) {
        const names = primitive ? [match[1] ?? match[2] ?? match[3]] : match[2].split(',');
        const command = primitive ? (match[0].startsWith('\\input') ? 'input' : 'openin') : match[1];
        const extensions = command === 'includegraphics' ? GRAPHICS_EXTENSIONS : EXTENSION[command] && [EXTENSION[command]];
        const line = text.slice(0, match.index).split('\n').length;
        for (const name of names) await add(name, extensions, from, line);
      }
    }
  };
  return {
    async preflight(file, source) {
      if (source === undefined) {
        // A host path (backslashes on Windows) is not TeX source; queue the file itself.
        const start = await resolved(resolve(projectDir, file));
        if (start && !allowed(start)) throw outsideInput(file);
        if (start && TEX_SOURCE.test(start)) pending.add(start);
      } else await scan(source, project.rootRel);
      for (const next of pending) {
        if (visited.has(next)) continue;
        visited.add(next);
        const info = await stat(next);
        if (!info.isFile()) continue;
        await scan(await readFile(next, 'utf8'), toPosix(relative(project.workspace, next)));
      }
    },
    async checkRecorded(inputs, { required = false } = {}) {
      if (required && !inputs.size)
        throw Object.assign(new Error('无法验证 TeX 输入文件：编译器未生成有效的文件记录'), { status: 422 });
      for (const input of inputs) {
        if (!recordedAllowed(input) || !recordedAllowed(await resolved(input) || input))
          throw outsideInput(input);
      }
    }
  };
}

export async function readRecorder(file) {
  const text = await readFile(file, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  let cwd = null;
  const inputs = new Set(), outputs = new Set();
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('PWD ')) cwd = line.slice(4);
    else if (cwd && line.startsWith('INPUT ')) inputs.add(resolve(cwd, line.slice(6)));
    else if (cwd && line.startsWith('OUTPUT ')) outputs.add(resolve(cwd, line.slice(7)));
  }
  return { inputs, outputs };
}
