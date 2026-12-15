import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
const browser = /\b(?:msedge|microsoft-edge(?:-stable)?|chrome(?:-headless-shell)?|google-chrome(?:-stable)?|chromium(?:-browser)?)(?:\.exe)?\b/i;
const mute = /(?:^|[\s'"`])--mute-audio(?=$|[\s'"`])/;

function unmutedLaunches(source, shell) {
  if (shell) {
    // Shell commands and their continuation lines, including PowerShell's Start-Process.
    return source.replace(/(?:\\|`)\r?\n/g, ' ').split(/\r?\n/).filter(line =>
      !/^\s*(?:#|rem\b|::)/i.test(line)
      && /(?:^\s*|[;&|]\s*|\bStart-Process\s+(?:-FilePath\s+)?|\bstart\s+(?:""\s+)?)(?:"[^"]+[/\\])?(?:msedge|chrome|microsoft-edge|google-chrome|chromium)(?:\.exe|-stable|-browser)?\b/i.test(line)
      && !mute.test(line));
  }
  const aliases = new Set(['edge', 'browser', 'chromium', 'chrome', 'msedge', 'process.env.STARPORT_TEST_BROWSER']);
  for (const [, name, value] of source.matchAll(/\b(?:const|let|var)\s+(\w+)\s*=([^;\n]+)/g)) {
    if (browser.test(value) || value.includes('STARPORT_TEST_BROWSER')) aliases.add(name);
  }
  const launches = [];
  for (const call of source.matchAll(/\b(?:spawn(?:Sync|Process)?|exec(?:File)?(?:Sync)?)\s*\(/g)) {
    const parts = [[], []];
    let argument = 0;
    let depth = 0;
    // Follow the executable and arguments across lines and nested expressions,
    // stopping before spawn options. Only string tokens can supply Chromium flags.
    const tokens = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|[\w$.]+|[()[\]{},]/g;
    const rest = source.slice(call.index + call[0].length);
    for (const [value] of rest.matchAll(tokens)) {
      if (value.startsWith('/')) continue;
      if (!depth && value === ')') break;
      if (!depth && value === ',') {
        if (++argument === parts.length) break;
        continue;
      }
      if (/^[([{]$/.test(value)) depth++;
      if (/^[)\]}]$/.test(value)) depth--;
      if (argument === 0 || /^['"`]/.test(value)) parts[argument].push(value);
    }
    const [command, args] = parts;
    const executable = command.join(' ');
    const flags = args.join(' ');
    const chromiumFlags = /--(?:headless|remote-debugging-(?:pipe|port)|app=)/.test(flags);
    if ((aliases.has(executable) || browser.test(executable) || chromiumFlags) &&
        !mute.test(executable) && !mute.test(flags)) launches.push(call[0] + executable + ', …)');
  }
  return launches;
}

test('test and script Chromium launches always pass --mute-audio', () => {
  const failures = [];
  for (const path of globSync('{tests,scripts}/**/*.{mjs,cjs,js,ps1,sh,cmd,bat}', { cwd: root, exclude: ['**/node_modules/**'] })) {
    if (path.endsWith('browser-audio-guard.test.mjs')) continue;
    const source = readFileSync(join(root, path), 'utf8');
    const shell = /\.(?:ps1|sh|cmd|bat)$/.test(path);
    for (const launch of unmutedLaunches(source, shell)) failures.push(path + ' ' + launch);
  }
  assert.deepEqual(failures, [], 'Add --mute-audio to each Chromium launch used for verification');
});

test('the browser guard catches a missing flag even when a nearby launch passes it', () => {
  const source = `spawn(edge, ['--mute-audio']);
    spawn(edge, [ /* --mute-audio */ '--headless=new' ]);
    execFile('C:/Program Files/Google/Chrome/Application/chrome.exe', flags);
    spawn(join(folder, 'msedge.exe'), []);`;
  assert.equal(unmutedLaunches(source, false).length, 3);
  assert.equal(unmutedLaunches('chrome.exe --headless\nmsedge.exe --mute-audio', true).length, 1);
});
