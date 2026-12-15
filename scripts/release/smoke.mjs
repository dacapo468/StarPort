import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { connect, waitFor } from '../../tests/fixtures/windows-zoom.mjs';

const [action, version, fixture, workspace] = process.argv.slice(2);
const port = Number(process.env.HARNESS_HUB_PORT);
assert(Number.isInteger(port) && port > 3211 && port < 65535, 'Use an isolated test port above 3211');
const base = `http://127.0.0.1:${port}`;
const request = async (path, init) => fetch(base + path, { signal: AbortSignal.timeout(30000), redirect: 'error', ...init });
const health = await (await request('/health')).json();
assert.equal(health.app, 'harness-hub');
assert.equal(health.version, version);
assert.equal(health.packaged, true);
const html = await (await request('/')).text();
const token = html.match(/name="hub-token" content="([^"]+)"/)?.[1];
assert(token, 'Missing local API token');
const headers = { 'X-Hub-Token': token, 'Content-Type': 'application/json' };
async function api(path, method = 'GET', body) {
  const response = await request('/api' + path, { headers, method, body: body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json();
  assert(response.ok, `${method} ${path}: ${JSON.stringify(result)}`);
  return result;
}
const title = 'StarPort package upgrade fixture';
if (action === 'quiet') {
  assert.equal(process.env.STARPORT_MUTE_ALERTS, '1');
  const status = await api('/notifications');
  // Archived installers predate the environment switch. Disable their alerts in the drill database.
  const quiet = status.native || status.sound
    ? await api('/notifications', 'PUT', { enabled: false, sound: false })
    : status;
  assert.equal(quiet.sound, false);
} else if (action === 'seed') {
  mkdirSync(workspace, { recursive: true });
  const project = await api('/projects', 'POST', { workspace });
  const chat = await api('/chats', 'POST', { provider: 'codex', title, workspace });
  const settings = await api('/context/preferences');
  await api('/context/preferences', 'PATCH', { content: title, revision: settings.revision });
  writeFileSync(fixture, JSON.stringify({ chat: chat.id, project: project.id }));
} else if (action === 'verify') {
  const expected = JSON.parse(readFileSync(fixture, 'utf8'));
  const chat = await api('/chats/' + expected.chat);
  assert.match(JSON.stringify(chat), /StarPort package upgrade fixture/);
  const projects = await api('/projects');
  assert(JSON.stringify(projects).includes(expected.project));
  assert.equal((await api('/context/preferences')).content, title);
} else if (action === 'claude-failure') {
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await request('/api/history/claude', { headers });
    const result = await response.json();
    assert(!response.ok && /Claude Agent SDK setup failed.*retry Claude/i.test(result.error), JSON.stringify(result));
    console.log(`Claude attempt ${attempt + 1}: ${result.error}`);
  }
  assert.equal((await request('/health')).status, 200);
} else if (action === 'capture-native') {
  const debugPort = Number(process.env.STARPORT_DRILL_CDP_PORT);
  assert(debugPort === port + 2);
  const view = await connect(debugPort, base + '/');
  try {
    await waitFor(() => view.js(`Boolean(window.chrome?.webview &&
      document.readyState === 'complete' && document.body.innerText.trim().length > 100)`), 'isolated native workbench');
    const shot = await view.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    writeFileSync(fixture, Buffer.from(shot.data, 'base64'));
  } finally { view.close(); }
} else throw Error('Expected quiet, seed, verify, claude-failure, or capture-native');
console.log(`${action} verified on Starport ${version} (PID ${health.pid})`);
