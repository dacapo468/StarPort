import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, cpSync, existsSync, mkdirSync, mkdtempSync,
  readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve, basename } from 'node:path';
import { pipeline } from 'node:stream/promises';
import semver from 'semver';
import { buildWindowsApp } from './build-windows-app.mjs';
import { writeDependencyNotices } from './release/dependency-notices.mjs';
import { isOptionalFile } from './workshop/official-plugins.mjs';
import { isArtFile } from './workshop/official-art.mjs';
import { releasePluginIds, stageFirstView } from './workshop/first-view.mjs';
import { assertCatalogEngine, readSeed } from '../src/workshop/catalog-version.mjs';

const root = resolve(import.meta.dirname, '..');
const work = resolve(process.env.STARPORT_RELEASE_DIR || join(root, 'output', 'release'));
const downloads = resolve(process.env.STARPORT_RELEASE_DOWNLOADS || join(work, 'downloads'));
const dist = join(work, 'dist');
const nodeVersion = '24.24.0';
const targets = {
  'win-x64': ['zip', '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc', 'win32-x64'],
  'darwin-arm64': ['tar.gz', 'a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14', 'darwin-arm64'],
  'darwin-x64': ['tar.gz', '584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272', 'darwin-x64'],
  'linux-x64': ['tar.xz', 'e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17', 'linux-x64'],
};
const scripts = [
  'account-config.mjs', 'build-windows-app.mjs', 'claude-network-firewall.ps1', 'context-mcp.mjs',
  'context-tool.mjs', 'deepseek-cli-metadata.mjs', 'deepseek-desktop-metadata.cjs', 'deepseek-text-inference.cjs',
  'external-application-daemon.mjs', 'git-askpass.cs', 'launch.mjs', 'local-services.mjs', 'macos-app.mjs',
  'notifier.ps1', 'package-control.mjs', 'package-data.mjs', 'package-ports.mjs', 'preview-server.mjs',
  'read-cached-git-credential.ps1', 'restart-when-idle.mjs', 'run-external-application.ps1',
  'windows-clipboard.ps1', 'windows-file-action.ps1',
];
const readJson = file => JSON.parse(readFileSync(file, 'utf8'));
const manifest = readJson(join(root, 'package.json'));
const lock = readJson(join(root, 'package-lock.json')).packages;
const claudeName = '@anthropic-ai/claude-agent-sdk';
const args = process.argv.slice(2);
const options = {};
for (let index = 0; index < args.length; index++) {
  const flag = args[index];
  if (flag === '--payload-only') options.payloadOnly = true;
  else if (['--platform', '--version'].includes(flag) && args[index + 1] && !args[index + 1].startsWith('--')) {
    options[flag.slice(2)] = args[++index];
  } else throw Error('Usage: npm run package -- --platform <win-x64|darwin-arm64|darwin-x64|linux-x64> [--version X] [--payload-only]');
}
const platform = options.platform || ({ win32: 'win', darwin: 'darwin', linux: 'linux' }[process.platform] + '-' + process.arch);
const version = options.version || manifest.version;
if (!Object.hasOwn(targets, platform) || !semver.valid(version) || /[+]/.test(version)) throw Error('Unsupported platform or version.');
const [extension, nodeHash, sharpPlatform] = targets[platform];
const windows = platform.startsWith('win-');
const mac = platform.startsWith('darwin-');
const nativeMac = mac && process.platform === 'darwin' && !options.payloadOnly;
const product = `StarPort-${version}-${platform}`;
const command = (file, args, opts) => execFileSync(file, args, { windowsHide: true, stdio: 'inherit', ...opts });

async function digest(file, algorithm, encoding) {
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest(encoding);
}

async function input(file, url, algorithm, expected, encoding) {
  const actual = async name => await digest(name, algorithm, encoding) === expected;
  if (!existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true });
    const response = await fetch(url, { signal: AbortSignal.timeout(180000) });
    if (!response.ok) throw Error(`Download failed for ${basename(file)} (HTTP ${response.status})`);
    const pending = file + '.' + process.pid;
    try {
      await pipeline(response.body, createWriteStream(pending));
      if (!await actual(pending)) throw Error(`Checksum mismatch: ${basename(file)}`);
      renameSync(pending, file);
    } finally { rmSync(pending, { force: true }); }
  }
  if (!await actual(file)) throw Error(`Checksum mismatch: ${file}`);
  return file;
}

const copy = (from, to) => {
  mkdirSync(dirname(to), { recursive: true });
  cpSync(from, to, { recursive: true, dereference: true });
};

const keys = readJson(join(root, 'src/workshop/keys.json'));
const seed = readSeed(root, version, keys);
assertCatalogEngine(seed.document, version, releasePluginIds(seed.document, version));
const themeFiles = ['public/theme-engine.js', 'public/theme-command.js', 'public/theme-studio.js', 'public/theme-studio.css', 'public/theme-wallpaper.js',
  'src/themes/engine.mjs', 'src/themes/images.mjs', 'src/themes/pack.mjs', 'src/themes/store.mjs',
  'src/themes/turn.mjs', 'src/themes/video.mjs', 'src/workshop/catalog-version.mjs', 'src/net-proxy.mjs',
  'src/voice/archives.mjs', 'public/download-status.js'];

function runtimeFiles(app) {
  const files = execFileSync('git', ['ls-files', '-z', '--', 'src', 'public'], { cwd: root, encoding: 'utf8' })
    .split('\0').filter(Boolean);
  const bundled = [...new Set([...files, ...themeFiles, 'src/workshop/' + seed.name])].filter(file => !isOptionalFile(file) && !isArtFile(file) &&
    !(windows && file === 'src/workshop/legacy.json'));
  const core = new Set(['music', 'music-toolbar', 'world', 'prompt-snippets']);
  for (const file of bundled) {
    if (file.startsWith('src/plugins/') && !core.has(basename(file, '.mjs'))) throw Error('Unexpected plug-in in the core: ' + file);
  }
  for (const required of [...themeFiles, 'src/workshop/catalog.json', 'src/workshop/keys.json', 'public/workshop.js',
    'public/voice-input.js', 'public/voice-input.css', 'public/voice-settings.js', 'public/voice-capture.js',
    'public/voice-mix.js', 'public/voice-pcm.js', 'src/voice/service.mjs', 'src/voice/cloud.mjs', 'src/voice/text.mjs',
    'public/prompt-enhance.js', 'public/prompt-enhance.css', 'src/prompt-enhance.mjs',
    'public/world/companion-portraits/gallery.json', 'public/world/assets/manifest.json',
    'public/world/CHARACTER-ART-LICENSE.md', ...[...core].map(id => 'src/plugins/' + id + '.mjs')]) {
    if (!bundled.includes(required) || !existsSync(join(root, required))) throw Error('Missing core file: ' + required);
  }
  const includes = new Set([...bundled, 'src/install-layout.mjs', 'src/claude-sdk.mjs',
    ...windows ? [] : ['scripts/workshop-migrate.mjs'],
    ...scripts.map(file => 'scripts/' + file), 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'docs/install.md', 'docs/zh-CN/install.md',
    'docs/plugins.md', 'docs/zh-CN/plugins.md', 'docs/voice-input.md', 'docs/zh-CN/voice-input.md']);
  for (const file of includes) {
    copy(join(root, file), join(app, file));
  }
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: manifest.name, private: true, type: 'module', version }));
  writeFileSync(join(app, 'starport-release.json'), JSON.stringify({
    app: 'StarPort', version, platform, schema: 1, workshop: 1, claudeSdk: manifest.dependencies[claudeName],
  }));
}

function dependencies(app) {
  // npm ci establishes the lockfile tree. Use only its production packages and explicitly fill in target sharp.
  // tslib belongs to the optional WebAssembly fallback. These builds ship native sharp.
  const selected = new Set(['node_modules/@types/trusted-types']);
  for (const [name, entry] of Object.entries(lock)) {
    if (name && !entry.dev && !entry.optional && !name.startsWith('node_modules/@anthropic-ai/')) selected.add(name);
  }
  for (const name of selected) {
    const source = join(root, name);
    if (readJson(join(source, 'package.json')).version !== lock[name].version) {
      throw Error(`Unexpected installed dependency version for ${name}; run npm ci.`);
    }
    mkdirSync(dirname(join(app, name)), { recursive: true });
    // Copilot's examples include a sample Windows profile path. Keep the runtime and license.
    const omit = name === 'node_modules/zod' ? join(source, 'src')
      : name === 'node_modules/@microsoft/copilot-sdk' ? join(source, 'docs') : null;
    cpSync(source, join(app, name), {
      recursive: true, dereference: true, filter: file =>
        file === source || (file !== omit && !/(^|[\\/])node_modules([\\/]|$)/.test(file.slice(source.length + 1))),
    });
  }
}

async function targetSharp(app) {
  const names = ['sharp-' + sharpPlatform, ...windows ? [] : ['sharp-libvips-' + sharpPlatform]];
  for (const name of names) {
    const entry = lock['node_modules/@img/' + name];
    const archive = await input(join(downloads, 'npm', `img-${name}-${entry.version}.tgz`),
      entry.resolved, 'sha512', entry.integrity.replace(/^sha512-/, ''), 'base64');
    const destination = join(app, 'node_modules', '@img', name);
    mkdirSync(destination, { recursive: true });
    command('tar', ['-xf', archive, '--strip-components', '1', '-C', destination]);
  }
}

async function nodeRuntime(stage, app) {
  const archiveName = `node-v${nodeVersion}-${platform}.${extension}`;
  const archive = await input(join(downloads, 'node', archiveName),
    `https://nodejs.org/dist/v${nodeVersion}/${archiveName}`, 'sha256', nodeHash, 'hex');
  const extracted = join(stage, 'node');
  mkdirSync(extracted);
  const excludes = windows ? [] : ['corepack', 'npm', 'npx'].flatMap(name => [
    '--exclude', `node-v${nodeVersion}-${platform}/bin/${name}`,
  ]);
  command('tar', ['-xf', archive, ...excludes, '--strip-components', '1', '-C', extracted]);
  const runtime = join(app, 'runtime');
  copy(join(extracted, windows ? 'node.exe' : 'bin/node'), join(runtime, windows ? 'node.exe' : 'node'));
  copy(join(extracted, windows ? 'node_modules/npm' : 'lib/node_modules/npm'), join(runtime, 'npm'));
  // npm's HTML help and examples are not needed for the on-demand SDK installation.
  rmSync(join(runtime, 'npm', 'docs'), { recursive: true, force: true });
  copy(join(extracted, 'LICENSE'), join(runtime, 'LICENSE'));
  return createRequire(join(runtime, 'npm', 'package.json'))('tar');
}

const executables = new Set(['runtime/node', 'install.sh', 'uninstall.sh', 'starport', 'app/runtime/node',
  'StarPort.app/Contents/Resources/app/runtime/node']);
async function tarball(tar, directory, output, entries) {
  const executable = name => executables.has(name.replace(/^\.\//, ''));
  await tar.create({ cwd: directory, file: output, gzip: true, portable: true,
    filter(name, stat) {
      if (executable(name)) stat.mode = (stat.mode & ~0o777) | 0o755;
      return true;
    } }, entries);
  const modes = new Map();
  await tar.list({ file: output, onReadEntry(entry) { if (executable(entry.path)) modes.set(entry.path, entry.mode & 0o777); } });
  if (!modes.size || [...modes.values()].some(mode => mode !== 0o755) ||
    platform === 'linux-x64' && modes.size !== 4) throw Error('Archive entry is missing its executable mode.');
}

async function windowsInstaller(app, output) {
  const candidates = [process.env.STARPORT_ISCC, join(work, 'tools', 'InnoSetup6', 'ISCC.exe'),
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs', 'Inno Setup 6', 'ISCC.exe'),
    process.env['ProgramFiles(x86)'] && join(process.env['ProgramFiles(x86)'], 'Inno Setup 6', 'ISCC.exe')];
  const compiler = candidates.find(path => path && existsSync(path));
  if (!compiler) throw Error('Inno Setup 6.7.3 is required. Set STARPORT_ISCC or use --payload-only for the Windows ZIP.');
  const chinese = await input(join(downloads, 'innosetup', 'ChineseSimplified.isl'),
    'https://raw.githubusercontent.com/jrsoftware/issrc/is-6_7_3/Files/Languages/Unofficial/ChineseSimplified.isl',
    'sha256', '7d544b9bb1d142cfa11f2e5d3cc8abe2e55f8e066c5124e3772675aa236e1278', 'hex');
  const { renderWizard, maxInstallDirLength } = await import('./release/windows-art.mjs');
  await renderWizard(dirname(output));
  const dirLimit = maxInstallDirLength(readdirSync(app, { recursive: true }));
  command(compiler, [`/DAppVersion=${version}`, `/DPayload=${app}`, `/DMaxDirLength=${dirLimit}`,
    `/DChineseMessages=${chinese}`, `/DArtwork=${dirname(output)}`, `/O${dirname(output)}`,
    `/F${basename(output, '.exe')}`, join(root, 'scripts', 'release', 'StarPort.iss')]);
}

mkdirSync(dist, { recursive: true });
if (windows && (process.platform !== 'win32' || process.arch !== 'x64')) throw Error('Build Windows x64 on Windows x64.');
const stage = mkdtempSync(join(work, 'stage-'));
const bundle = join(stage, 'StarPort.app');
const app = mac ? join(bundle, 'Contents', 'Resources', 'app') : join(stage, 'app');
const suffix = windows ? options.payloadOnly ? '-portable.zip' : '-setup.exe'
  : nativeMac ? '.zip' : mac ? '-payload.tar.gz' : '.tar.gz';
const output = join(dist, product + suffix);
const temporaryOutput = join(stage, product + suffix);
try {
  runtimeFiles(app);
  dependencies(app);
  console.log('Offline workshop content:', await stageFirstView(app));
  const tar = await nodeRuntime(stage, app);
  await targetSharp(app);
  writeDependencyNotices(app);
  if (windows) {
    copy(buildWindowsApp(root, join(work, 'tools', 'windows-app')), join(app, 'StarPort.exe'));
    if (options.payloadOnly) command('tar', ['-a', '-cf', temporaryOutput, '-C', app, ...readdirSync(app)]);
    else await windowsInstaller(app, temporaryOutput);
  } else if (nativeMac) {
    command(process.execPath, [join(root, 'scripts', 'build-macos-app.mjs'), '--package', bundle, '--arch', sharpPlatform.split('-')[1], '--version', version]);
    command('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', bundle, temporaryOutput]);
  } else if (mac) {
    await tarball(tar, stage, temporaryOutput, ['StarPort.app']);
  } else {
    for (const file of ['starport', 'install.sh', 'uninstall.sh']) copy(join(root, 'scripts', 'release', 'linux', file), join(stage, file));
    await tarball(tar, stage, temporaryOutput, ['app', 'starport', 'install.sh', 'uninstall.sh']);
  }
  if (existsSync(temporaryOutput)) renameSync(temporaryOutput, output);
  const sha256 = await digest(output, 'sha256', 'hex');
  writeFileSync(output + '.sha256', sha256 + '  ' + basename(output) + '\n');
  console.log(output);
} finally { rmSync(stage, { recursive: true, force: true }); }
