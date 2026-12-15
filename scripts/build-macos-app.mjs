import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { findMacApp } from './macos-app.mjs';
import { dataDirectory } from '../src/install-layout.mjs';

const root = resolve(import.meta.dirname, '..'), options = {};
const accepted = new Set(['output', 'node', 'proxy-audit', 'python', 'port', 'collaboration-url', 'package', 'arch', 'version']);
for (let index = 2; index < process.argv.length; index++) {
  const key = process.argv[index].replace(/^--/, '');
  if (!accepted.has(key) || !process.argv[index + 1] || process.argv[index + 1].startsWith('--')) {
    throw Error('Usage: node scripts/build-macos-app.mjs [--output app-path] [--node node-path] [--proxy-audit script] [--python python-path] [--port port] [--collaboration-url HTTPS-URL]');
  }
  options[key] = process.argv[++index];
}
if (process.platform !== 'darwin') throw Error('Build the native desktop app on macOS.');
const packaged = !!options.package;
const output = resolve(options.package || options.output || findMacApp(root) || join(homedir(), 'Applications', 'StarPort.app'));
if (!output.endsWith('.app')) throw Error('Output must be an .app bundle.');
let previous = {};
try { previous = JSON.parse(readFileSync(join(output, 'Contents/Resources/starport-config.json'), 'utf8')); } catch {}
const port = Number(options.port || previous.port || process.env.HARNESS_HUB_PORT || 3210);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid server port.');
const environment = { ...previous.environment, HARNESS_HUB_PORT: String(port) };
for (const key of ['HARNESS_HUB_DATA', 'STARPORT_COLLAB_URL', 'STARPORT_COLLAB_PORT']) {
  if (process.env[key]) environment[key] = process.env[key];
}
if (options['collaboration-url']) environment.STARPORT_COLLAB_URL = options['collaboration-url'];
const config = { root, node: resolve(options.node || previous.node || process.execPath), port,
  python: options.python || previous.python || '/usr/bin/python3',
  proxyAudit: options['proxy-audit'] || previous.proxyAudit || null, environment };
if (!existsSync(config.node)) throw Error('Node runtime not found.');
if (config.proxyAudit && !existsSync(config.proxyAudit)) throw Error('Configured proxy audit script not found.');
let identifier = 'app.starport.desktop';
if (!packaged && existsSync(output)) {
  identifier = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', join(output, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();
  if (identifier !== 'app.starport.desktop') throw Error('Refusing to replace an unrelated application.');
}
const temporary = mkdtempSync(join(tmpdir(), 'starport-macos-build-'));
const staged = packaged ? output : join(temporary, 'StarPort.app'), contents = join(staged, 'Contents');
const resources = join(contents, 'Resources'), binaries = join(contents, 'MacOS');
mkdirSync(resources, { recursive: true }); mkdirSync(binaries);
const icons = join(temporary, 'StarPort.iconset'); mkdirSync(icons);
for (const size of [16, 32, 128, 256, 512]) for (const scale of [1, 2]) {
  const name = `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`;
  execFileSync('sips', ['-z', String(size * scale), String(size * scale),
    join(root, 'public/mobile/icon-512.png'), '--out', join(icons, name)], { stdio: 'ignore' });
}
execFileSync('iconutil', ['-c', 'icns', icons, '-o', join(resources, 'StarPort.icns')]);
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const values = { CFBundleIdentifier: identifier, CFBundleName: 'Starport', CFBundleDisplayName: 'Starport',
  CFBundleExecutable: 'StarPort', CFBundleIconFile: 'StarPort.icns', CFBundlePackageType: 'APPL',
  CFBundleShortVersionString: options.version?.split('-')[0] || '2.2', CFBundleVersion: options.version?.split('-')[0] || '4', LSMinimumSystemVersion: '14.0',
  NSDocumentsFolderUsageDescription: 'Starport needs access to your Documents folder for local projects, chat data, and startup checks.' };
const plist = `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>${Object.entries(values).map(([key, value]) => `<key>${key}</key><string>${escape(value)}</string>`).join('')}<key>NSHighResolutionCapable</key><true/><key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict></dict></plist>`;
writeFileSync(join(contents, 'Info.plist'), plist);
const bundleConfig = { root: 'app', node: 'app/runtime/node', port: 3210, python: '/usr/bin/python3', environment: {}, packaged: true };
writeFileSync(join(resources, 'starport-config.json'), JSON.stringify(packaged ? bundleConfig : config, null, 2) + '\n');
execFileSync('xcrun', ['swiftc', '-O', '-target', `${(options.arch || process.arch) === 'arm64' ? 'arm64' : 'x86_64'}-apple-macos14.0`,
  join(root, 'scripts/macos/StarPort.swift'), '-o', join(binaries, 'StarPort')], { stdio: 'inherit' });
if (packaged) {
  const runtime = join(resources, 'app/runtime/node');
  const nativeModules = join(resources, 'app/node_modules/@img');
  chmodSync(runtime, 0o755);
  const binaries = readdirSync(nativeModules, { recursive: true }).filter(file => /\.(dylib|node)$/.test(file));
  for (const file of [runtime, ...binaries.map(file => join(nativeModules, file))]) {
    execFileSync('codesign', ['--force', '--sign', '-', file], { stdio: 'inherit' });
  }
}
execFileSync('codesign', ['--force', '--sign', '-', staged], { stdio: 'inherit' });
execFileSync('codesign', ['--verify', '--deep', '--strict', staged]);
if (packaged) {
  rmSync(temporary, { recursive: true, force: true });
  process.exit(0);
}
const backup = join(dataDirectory(root), 'source-backups', 'macos-app-' + new Date().toISOString().replaceAll(':', '-'));
mkdirSync(dirname(output), { recursive: true });
if (existsSync(output)) {
  mkdirSync(backup, { recursive: true }); cpSync(output, join(backup, 'StarPort.app'), { recursive: true });
  rmSync(output, { recursive: true });
}
try { cpSync(staged, output, { recursive: true }); }
catch (error) {
  if (existsSync(output)) rmSync(output, { recursive: true });
  if (existsSync(join(backup, 'StarPort.app'))) cpSync(join(backup, 'StarPort.app'), output, { recursive: true });
  throw error;
}
const register = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
if (existsSync(register)) execFileSync(register, ['-f', output]);
rmSync(temporary, { recursive: true });
console.log(JSON.stringify({ app: output, previousAppBackup: existsSync(backup) ? backup : null, proxyAudit: !!config.proxyAudit }));
