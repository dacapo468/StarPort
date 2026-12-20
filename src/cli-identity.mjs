import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join } from 'node:path';

export function realFile(path) {
  try { return realpathSync.native(path); } catch { return path; }
}

export function executableFile(path) {
  try { return statSync(path).isFile(); } catch { return false; }
}

export function fileStamp(path) {
  const target = realFile(path);
  try {
    const stat = statSync(target, { bigint: true });
    return [target, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.birthtimeNs].map(String);
  } catch (error) { return [target, error.code]; }
}

function packageFiles(entry, watchFiles) {
  let directory = dirname(entry);
  let manifest;
  while (directory !== dirname(directory)) {
    const file = join(directory, 'package.json');
    try { manifest = JSON.parse(readFileSync(file, 'utf8')); break; } catch {}
    directory = dirname(directory);
  }
  if (!manifest?.name) return [];
  watchFiles?.add(directory);
  const files = [join(directory, 'package.json')];
  const require = createRequire(entry);
  const platform = process.platform;
  const arch = process.arch;
  for (const name of Object.keys(manifest.optionalDependencies || {})) {
    if (!name.includes(platform) || !name.includes(arch)) continue;
    const native = require.resolve.paths(name)?.map(dir => join(dir, name)).find(dir => executableFile(join(dir, 'package.json')));
    if (!native) continue;
    watchFiles?.add(native);
    files.push(join(native, 'package.json'), ...nativeFiles(native));
  }
  files.push(...nativeFiles(directory));
  return files;
}

function nativeFiles(directory, depth = 0) {
  if (depth > 4) return [];
  try {
    return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
      const file = join(directory, entry.name);
      if (entry.isDirectory() && /^(bin|dist|vendor|resources|[a-z0-9_]+-(?:pc|unknown|apple)-.+)$/i.test(entry.name))
        return [file, ...nativeFiles(file, depth + 1)];
      return /\.(?:exe|node)$/i.test(entry.name) || /^(?:codex|claude|grok|qodercli|qoderclicn|rg)$/.test(entry.name) ? [file] : [];
    });
  } catch { return []; }
}

export function runtimeIdentity(runtime, extra = [], watchFiles) {
  if (!runtime) return 'missing';
  const command = runtime.command ? realFile(runtime.command) : '';
  const files = new Set([runtime.command, ...(runtime.identityFiles || [])].filter(Boolean));
  // A custom ACP launch may pass the actual CLI script after the interpreter.
  const scripts = Array.isArray(runtime.acpArgs)
    ? runtime.acpArgs.filter(entry => typeof entry === 'string' && isAbsolute(entry) && executableFile(entry))
    : [];
  for (const entry of [command, ...(runtime.prefixArgs || []), ...scripts]) {
    if (!isAbsolute(entry)) continue;
    const asar = /^(.+?\.asar)[\\/]/i.exec(entry)?.[1];
    files.add(asar || entry);
    if (!asar && /\.(?:[cm]?js|ts)$/i.test(entry)) {
      const target = realFile(entry);
      for (const file of packageFiles(target, watchFiles)) files.add(file);
    }
  }
  if (watchFiles) for (const path of files) watchFiles.add(path);
  const { command: ignored, identityFiles, externalTools, ...launch } = runtime;
  const identity = [process.platform === 'win32' ? command.toLowerCase() : command, launch, [...files].map(file=>{const [target,...stat]=fileStamp(file);return [process.platform==='win32'?target.toLowerCase():target,...stat];}), extra];
  return 'cli-v2:' + createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}
