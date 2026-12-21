import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { dataDirectory, installedRelease } from '../src/install-layout.mjs';
import { runInNewContext } from 'node:vm';

const project = resolve(import.meta.dirname, '..');
const sourceFiles = ['scripts/windows/StarPort.cs', 'scripts/windows/chrome.js', 'public/assets/starport-desktop-azure.ico',
  'scripts/windows/DesktopSession.cs', 'scripts/windows/TaskbarPin.cs', 'scripts/windows/VoiceInput.cs', 'public/i18n.js'];
const platforms = { x64: 'x64', ia32: 'x86', arm64: 'anycpu' };

function buildPaths(root, output) {
  const inputs = sourceFiles.map(file => join(root, file));
  const hash = createHash('sha256').update(process.arch).update(readFileSync(import.meta.filename));
  for (const input of inputs.slice(0, -1)) hash.update(readFileSync(input));
  const messages = trayMessages(inputs.at(-1));
  hash.update(messages);
  const app = join(output, hash.digest('hex').slice(0, 20), 'StarPort.exe');
  return { inputs, output, app, messages };
}

function trayMessages(i18nFile) {
  const context = {};
  runInNewContext(readFileSync(i18nFile, 'utf8'), context, { timeout: 1000 });
  const { english } = context.StarportI18n;
  return JSON.stringify(Object.fromEntries(Object.entries(english).filter(([key]) => key.startsWith('托盘｜') ||
    ['重启星港', '空闲后重启', '强制重启', '强制重启星港？', '运行中', '等待空闲后自动重启', '正在重启…',
      '星港重启失败，请重试。', '星港将立即重启。任何正在运行的工作都会中断，未完成的进度会丢失。'].includes(key))));
}

export function findWindowsApp(root = project, { fileExists = existsSync } = {}) {
  try {
    const { app } = installedRelease(root)
      ? { app: join(root, 'StarPort.exe') }
      : buildPaths(root, join(dataDirectory(root), 'windows-app'));
    return fileExists(app) ? app : null;
  } catch {
    return null;
  }
}

// Keep the installed shortcut executable free for servicing while the session uses a versioned copy.
export function stageInstalledWindowsApp(root = project) {
  const bytes = readFileSync(join(root, 'StarPort.exe'));
  const version = createHash('sha256').update(bytes).digest('hex').slice(0, 20);
  const output = join(dataDirectory(root), 'windows-app');
  const app = join(output, version, 'StarPort.exe');
  if (existsSync(app)) return app;
  mkdirSync(dirname(app), { recursive: true });
  const temporary = mkdtempSync(join(output, 'install-'));
  try {
    const candidate = join(temporary, 'StarPort.exe');
    writeFileSync(candidate, bytes);
    publishExecutable(candidate, app);
    return app;
  } finally { rmSync(temporary, { recursive: true, force: true }); }
}

function publishExecutable(candidate, app) {
  try { renameSync(candidate, app); }
  catch (error) { if (!existsSync(app)) throw error; }
}

export function buildWindowsApp(root = project, outputDirectory = join(dataDirectory(root), 'windows-app')) {
  if (process.platform !== 'win32' || !platforms[process.arch]) throw Error('Build the Starport desktop app on Windows.');
  const { inputs: [source, chrome, icon, session, taskbar, voice], output, app, messages } = buildPaths(root, outputDirectory);
  if (existsSync(app)) return app;
  const framework = join(process.env.WINDIR || 'C:/Windows', 'Microsoft.NET');
  const compiler = ['Framework64', 'Framework'].map(folder => join(framework, folder, 'v4.0.30319', 'csc.exe')).find(path => existsSync(path));
  if (!compiler) throw Error('The Windows .NET Framework C# compiler is unavailable.');

  mkdirSync(output, { recursive: true });
  const temporary = mkdtempSync(join(output, 'build-'));
  try {
    const executable = join(temporary, 'StarPort.exe');
    const translations = join(temporary, 'tray.json');
    writeFileSync(translations, messages);
    execFileSync(compiler, [
      '/nologo', '/target:winexe', '/optimize+', '/codepage:65001', '/platform:' + platforms[process.arch],
      '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll', '/reference:System.Web.Extensions.dll',
      '/reference:System.Runtime.WindowsRuntime.dll', '/reference:System.Management.dll',
      ...['UIAutomationClient', 'UIAutomationTypes', 'WindowsBase'].map(name =>
        '/reference:' + join(dirname(compiler), 'WPF', name + '.dll')),
      '/win32icon:' + icon, '/resource:' + icon + ',StarPort.Icon.ico',
      '/resource:' + translations + ',StarPort.Tray.json', '/resource:' + chrome + ',StarPort.Chrome.js',
      '/out:' + executable, source, session, taskbar, voice
    ], { windowsHide: true, timeout: 30000 });
    mkdirSync(dirname(app), { recursive: true });
    publishExecutable(executable, app);
    return app;
  } catch (error) {
    const diagnostic = [error.stdout, error.stderr].map(output => output?.toString().trim()).filter(Boolean).join('\n');
    throw Error(diagnostic || error.message, { cause: error });
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  console.log(installedRelease(project) ? stageInstalledWindowsApp(project) : buildWindowsApp());
}
