import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { dataDirectory, installedRelease, needsVersionRestart } from '../src/install-layout.mjs';
import { choosePort } from '../scripts/package-ports.mjs';
import { beforeSchemaChange, markSchema, replaceData } from '../scripts/package-data.mjs';
import { loadClaudeSdk } from '../src/claude-sdk.mjs';
import { maxInstallDirLength, renderWizard } from '../scripts/release/windows-art.mjs';
import sharp from 'sharp';

test('Inno directory limit accounts for the longest payload file and parent directory', () => {
  assert.equal(maxInstallDirLength(['app.exe', 'x'.repeat(161)]), 97);
  assert.equal(maxInstallDirLength(['x'.repeat(140) + '\\a']), 106);
  assert.throws(() => maxInstallDirLength(['x'.repeat(256)]), /too long/);
});

test('the Windows language picker and both installer languages share a Chinese-capable font', () => {
  const script = readFileSync(new URL('../scripts/release/StarPort.iss', import.meta.url), 'utf8');
  const fonts = script.split(/\r?\n/).filter(line => /^(?:\w+\.)?(?:Dialog|Welcome)FontName=/i.test(line));
  assert.deepEqual(fonts.sort(), ['DialogFontName=Microsoft YaHei UI', 'WelcomeFontName=Microsoft YaHei UI']);
});

test('Windows finish messages cover both operations and the selected shortcut in each language', () => {
  const script = readFileSync(new URL('../scripts/release/StarPort.iss', import.meta.url), 'utf8');
  const messages = new Map([...script.matchAll(/^((?:zh|en)\.\w+)=(.+)$/gm)].map(([, key, text]) => [key, text]));
  for (const [operation, zh, en] of [
    ['Installed', '安装已完成', 'Installation is complete.'],
    ['Updated', '更新已完成', 'StarPort has been updated.'],
  ]) {
    for (const desktop of [false, true]) {
      const key = operation + (desktop ? 'WithDesktop' : 'StartMenu');
      assert.equal(messages.get('zh.' + key), zh + '，之后可随时从' + (desktop ? '桌面或' : '') + '开始菜单打开。');
      assert.equal(messages.get('en.' + key), en + ' You can open StarPort anytime from ' +
        (desktop ? 'your desktop or ' : '') + 'the Start menu.');
    }
  }
  assert.match(script, /if CurPageID = wpFinished then\s+begin\s+SetFinishedMessage\(\)/);
  const finish = script.slice(script.indexOf('procedure SetFinishedMessage'), script.indexOf('procedure CurPageChanged'));
  assert.match(finish, /if PreviousAppDir <> '' then Key := 'Updated' else Key := 'Installed'/);
  assert.match(finish, /if WizardIsTaskSelected\('desktop'\) then Key := Key \+ 'WithDesktop'\s+else Key := Key \+ 'StartMenu'/);
});

test('an upgrade checks the previous Edge fallback before migration, without overriding a refused stop', () => {
  const script = readFileSync(new URL('../scripts/release/StarPort.iss', import.meta.url), 'utf8');
  const prepare = script.slice(script.indexOf('function PrepareToInstall'), script.indexOf('function InitializeUninstall'));
  assert.match(prepare, /else if not CloseStarPort\(PreviousAppDir\) then Result := CustomMessage\('WaitForStarPort'\)\s+else if/);
  assert.match(prepare, /if not ClosePriorBrowser\(\) then\s+begin\s+Result := CustomMessage\('WaitForStarPort'\);\s+Exit;\s+end;[\s\S]*CarryOver\(PreviousAppDir, 'prepare'\)/);
  const cleanup = script.slice(script.indexOf('function ClosePriorBrowser'), script.indexOf('function CarryOver'));
  assert.match(cleanup, /ExtractTemporaryFile\('StarPortUpgrade\.exe'\)/);
  assert.match(cleanup, /ExtractTemporaryFile\('starport-release\.json'\)/);
  assert.match(cleanup, /Exec\(AppFile, '--close-windows', ExpandConstant\('\{tmp\}'\)/);
  assert.doesNotMatch(cleanup, /taskkill|Stop-Process|TerminateProcess/i);
  assert.doesNotMatch(script.slice(script.indexOf('function InitializeUninstall')), /ClosePriorBrowser/);
});

test('both Windows installer themes keep the label area readable', async t => {
  const stage = fixture(t, 'installer');
  await renderWizard(stage);
  for (const dark of [true, false]) {
    const art = sharp(join(stage, dark ? 'deep-space.png' : 'clear-sky.png'));
    const { width, height } = await art.metadata();
    const left = await art.extract({ left: 0, top: 0, width: Math.floor(width / 3), height })
      .greyscale().raw().toBuffer();
    assert.ok(left.every(value => dark ? value < 100 : value > 200));
  }
});

function fixture(t, name) {
  const path = mkdtempSync(join(tmpdir(), 'starport-' + name + '-'));
  t.after(() => rmSync(path, { force: true, recursive: true }));
  return path;
}
const release = { app: 'StarPort', version: '0.3.0-rc.2', schema: 1, claudeSdk: '0.3.282' };

test('installed data paths follow each OS and preserve overrides and checkout behavior', t => {
  const root = fixture(t, 'layout');
  const home = join(root, 'home');
  const local = join(root, 'local');
  assert.equal(installedRelease(root), null);
  assert.equal(dataDirectory(root, { env: {} }), join(root, '.data'));
  writeFileSync(join(root, 'starport-release.json'), JSON.stringify(release));
  assert.deepEqual(installedRelease(root), release);
  assert.equal(dataDirectory(root, { env: { LOCALAPPDATA: local }, home, platform: 'win32' }), join(local, 'StarPort'));
  assert.equal(dataDirectory(root, { env: {}, home, platform: 'darwin' }), join(home, 'Library', 'Application Support', 'StarPort'));
  assert.equal(dataDirectory(root, { env: {}, home, platform: 'linux' }), join(home, '.local', 'share', 'starport'));
  assert.equal(dataDirectory(root, { env: { XDG_DATA_HOME: local }, home, platform: 'linux' }), join(local, 'starport'));
  assert.equal(dataDirectory(root, { env: { HARNESS_HUB_DATA: 'fixture' }, home, platform: 'win32' }), resolve('fixture'));
});

test('package versions support prereleases and reject downgrade against a newer running service', () => {
  assert.equal(needsVersionRestart('0.3.0-rc.1', release), true);
  assert.equal(needsVersionRestart('0.3.0-rc.2', release), false);
  assert.throws(() => needsVersionRestart('0.3.0', release), /newer/i);
  assert.throws(() => needsVersionRestart('invalid', release), /invalid version/i);
  assert.equal(needsVersionRestart('invalid', null), false);
});

test('an occupied mobile port prevents selecting that port pair', async t => {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '0.0.0.0', resolve));
  t.after(() => server.close());
  const port = server.address().port;
  const getHealth = async () => null;
  await assert.rejects(choosePort({ preferred: port - 1, explicit: true, getHealth }), /occupied/);
  assert((await choosePort({ preferred: port - 1, getHealth })) > port);
  assert.equal(await choosePort({ preferred: port, getHealth: async () => ({ pid: 123 }) }), port);
});

test('data import, pre-migration backup and restore keep the old directory recoverable', t => {
  const root = fixture(t, 'recovery');
  const source = join(root, 'old'), data = join(root, 'new');
  mkdirSync(source);
  writeFileSync(join(source, 'hub.sqlite'), 'legacy data');
  writeFileSync(join(source, 'server.json'), '{}');
  replaceData(data, source);
  assert.equal(existsSync(join(data, 'server.json')), false);
  assert.throws(() => replaceData(data, source), /empty destination/);
  const backup = beforeSchemaChange(data, 1);
  assert(backup);
  markSchema(data, 1);
  assert.equal(beforeSchemaChange(data, 1), undefined);
  writeFileSync(join(data, 'hub.sqlite'), 'new data');
  mkdirSync(join(data, 'webview2-window'));
  writeFileSync(join(data, 'webview2-window', 'profile-state'), 'recent');
  const previous = replaceData(data, backup, { restore: true });
  assert.equal(readFileSync(join(data, 'hub.sqlite'), 'utf8'), 'legacy data');
  assert.equal(readFileSync(join(previous, 'hub.sqlite'), 'utf8'), 'new data');
  assert.equal(readFileSync(join(data, 'webview2-window', 'profile-state'), 'utf8'), 'recent');
});

test('Claude setup is lazy, retries failures, shares concurrent installs, and uses the pinned version', async t => {
  const root = fixture(t, 'sdk-readonly');
  const data = fixture(t, 'sdk-user');
  const marker = join(root, 'starport-release.json');
  writeFileSync(marker, JSON.stringify(release));
  const progress = [];
  let calls = 0;
  const run = async (_, args) => {
    calls++;
    assert.equal(args[0], join(root, 'runtime/npm/bin/npm-cli.js'));
    assert.equal(args.at(-1), '@anthropic-ai/claude-agent-sdk@0.3.282');
    if (calls === 1) throw Object.assign(Error('registry unreachable'), { code: 'ECONNREFUSED' });
    const directory = join(args[args.indexOf('--prefix') + 1], 'node_modules', '@anthropic-ai', 'claude-agent-sdk');
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'package.json'), '{"version":"0.3.282"}');
    writeFileSync(join(directory, 'sdk.mjs'), 'export const query = () => "ready";');
  };
  const options = { root, data, run, progress: text => progress.push(text) };
  await assert.rejects(loadClaudeSdk({ ...options, install: false }), { code: 'CLAUDE_SDK_REQUIRED' });
  assert.equal(calls, 0);
  await assert.rejects(loadClaudeSdk(options), /retry Claude/i);
  const [first, second] = await Promise.all([loadClaudeSdk(options), loadClaudeSdk(options)]);
  assert.equal(first, second);
  assert.equal(first.query(), 'ready');
  assert.equal((await loadClaudeSdk(options)).query(), 'ready');
  assert.equal(calls, 2);
  assert(progress.some(text => text.includes('Installing')));
  assert(progress.some(text => text.includes('ready')));
  assert.equal(existsSync(join(root, 'node_modules')), false);
});
