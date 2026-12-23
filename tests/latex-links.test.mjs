import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { officialPlugins } from '../scripts/workshop/official-plugins.mjs';
import { createHub } from '../src/server.mjs';
import { FileActions } from '../src/files.mjs';
import { edge, startEdge, until } from './edge-session.mjs';
import { confirmation, publisher } from './fixtures/workshop.mjs';

function signedLatexFixture() {
  const p = publisher();
  const { files, ...plugin } = officialPlugins(fileURLToPath(new URL('../', import.meta.url))).find(entry => entry.id === 'latex');
  const item = p.release({ ...plugin, source: 'official' }, files);
  const options = { managed: true, autoRefresh: false, initialCatalog: p.catalog([item]),
    publicKeys: p.keys, mirror: 'http://127.0.0.1:39020/', fetcher: async url => {
      const bytes = p.packets.get(url.pathname);
      if (!bytes) throw Error('Unexpected Workshop download in the test');
      return new Response(bytes);
    } };
  return { item, options };
}

async function fixture(t, workshopOptions, title) {
  const temp = await mkdtemp(join(tmpdir(), 'starport-tex-links-'));
  const paths = {
    main: join(temp, 'chat', 'paper', 'main.tex'),
    section: join(temp, 'chat', 'paper', 'parts', '小 节.TEX'),
    other: join(temp, 'another', 'main.tex'),
    ordinary: join(temp, 'chat', 'report.md'),
    internal: join(temp, 'chat', 'paper', '.starport', 'internal.tex'),
  };
  const source = '\\documentclass{article}\nsecond line\nthird line\nfourth line\n';
  for (const [name, path] of Object.entries(paths)) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, name === 'ordinary' ? 'ordinary\n' : source);
    paths[name] = await realpath(path);
  }
  const launches = [];
  const hub = createHub({ port: 0, dataDir: join(temp, 'data'), workshopOptions, registry: { list: async () => [], resolve: () => ({}), record() {} },
    fileActions: new FileActions({ launch: async (action, path) => { launches.push({ action, path }); return { ok: true }; } }) });
  const workspace = dirname(dirname(paths.main));
  const chat = hub.store.newChat({ workspace, project_bound: 1, world_visible: 0, title });
  const base = 'http://127.0.0.1:' + await hub.listen();
  let browser;
  t.after(async () => {
    try { await browser?.close(); await hub.close(); }
    finally { await rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); }
  });
  const headers = { Origin: base, 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };
  const send = (path, body, custom = {}) => fetch(base + '/api/' + path, {
    method: 'POST', headers, body: JSON.stringify({ chatId: chat.id, ...body }), ...custom
  });
  const get = async (route, id = chat.id) => (await fetch(base + '/api/latex/' + route + '?chatId=' + id, { headers })).json();
  const link = root => send('latex/link', { root });
  return { hub, temp, paths, workspace, source, launches, chat, base, headers, send, get, link,
    async browser() { return browser = await startEdge(join(temp, 'browser')); } };
}

test('TeX reference API preserves editor bindings and resolves paths under local authorization', { timeout: 40000 }, async t => {
  const { hub, paths, workspace, launches, chat, headers, send, get, link } = await fixture(t);
  const route = 'latex/open-reference';
  const inspect = async reference => {
    const response = await send(route, { reference, mode: 'inspect' });
    assert.equal(response.status, 200);
    return response.json();
  };
  const commit = (mode, plan) => send(route, { mode, expected: plan.expected, target: plan.path, reference: encodeURIComponent(plan.path) });
  const initial = await inspect(pathToFileURL(paths.main).href + '#L3');
  assert.equal(initial.choice, false);
  assert.equal((await get('project')).root, null);
  assert.equal((await send(route, { mode: 'inspect', reference: paths.main }, { headers: { ...headers, Origin: 'http://example.invalid' } })).status, 403);
  const { Origin, ...noOrigin } = headers;
  assert.equal((await send(route, { mode: 'inspect', reference: paths.main }, { headers: noOrigin })).status, 403);
  const opened = await (await commit('current', initial)).json();
  assert.equal(opened.project.workspace, dirname(paths.main));
  assert.equal(opened.project.root, 'main.tex');
  assert.equal(opened.file.path, 'main.tex');

  const sub = await inspect('paper/parts/' + encodeURIComponent('小 节.TEX') + ':3:2');
  assert.equal(sub.choice, false);
  const selected = await (await commit('current', sub)).json();
  assert.equal(selected.file.path, 'parts/小 节.TEX');
  assert.equal(selected.project.root, 'main.tex');
  const external = await inspect(paths.other);
  assert.equal(external.choice, true);
  assert.equal((await commit('current', external)).status, 409);
  const { editorId } = await (await commit('new', external)).json();
  assert.equal((await get('project', editorId)).workspace, dirname(paths.other));
  assert.equal((await get('project')).workspace, dirname(paths.main));
  assert.equal((await commit('switch', external)).status, 200);
  assert.equal((await commit('switch', external)).status, 409);
  assert.equal((await get('project')).workspace, dirname(paths.other));
  assert.equal(hub.store.chat(chat.id).workspace, workspace);
  assert.equal((await send('latex/file', { path: 'main.tex', workspace: dirname(paths.main), text: 'stale', force: true }, { method: 'PUT' })).status, 409);
  assert.equal((await send('latex/lua', { allowed: true, workspace: dirname(paths.main), root: 'main.tex' })).status, 409);
  assert.doesNotMatch(await readFile(paths.other, 'utf8'), /stale/);

  const internal = await inspect(paths.internal);
  assert.equal((await commit('switch', internal)).status, 403);
  assert.equal((await get('project')).workspace, dirname(paths.other));
  assert.equal((await send(route, { mode: 'inspect', reference: 'file://host/share/main.tex' })).ok, false);
  const alias = join(workspace, 'paper', 'alias');
  await symlink(dirname(paths.other), alias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal((await inspect(join(alias, 'main.tex'))).path, paths.other);
  await mkdir(join(workspace, 'second'));
  await writeFile(join(workspace, 'second', 'main.tex'), 'second match\n');
  const ambiguous = await inspect('main.tex');
  assert.equal(ambiguous.ambiguous, true);
  assert.equal(ambiguous.candidates.length, 2);
  assert.equal((await get('project')).workspace, dirname(paths.other));
  await link('main.tex');
  assert.equal((await send('files/open-tex-default', { reference: paths.ordinary })).ok, false);
  await send('files/open-tex-default', { reference: paths.section });
  await send('files/open', { reference: paths.section });
  assert.deepEqual(launches, [{ action: 'open', path: paths.section }, { action: 'open-with', path: paths.section }]);
});


test('a TeX fallback hints once only after a successful local open and takes the reader to its Workshop listing', {
  skip: !existsSync(edge), timeout: 55000,
}, async t => {
  const { item, options } = signedLatexFixture();
  const f = await fixture(t, options, 'Open a TeX reference');
  await mkdir(join(f.workspace, 'copy'));
  await writeFile(join(f.workspace, 'copy', 'main.tex'), f.source);
  await mkdir(join(f.workspace, 'folder.tex'));
  f.hub.store.message(f.chat.id, 'assistant', 'codex', [
    '[section](paper/main.tex#L2)', '[folder](folder.tex)', '[missing](no-such.tex)'
  ].join(' · '));
  // A separate reply: next to paper/main.tex the same name would not be ambiguous.
  f.hub.store.message(f.chat.id, 'assistant', 'codex', '[ambiguous](main.tex)');
  const browser = await f.browser();
  const { call, evaluate, wait, viewport, screenshot } = browser;
  await viewport(1180, 800);
  await call('Page.addScriptToEvaluateOnNewDocument', { source: 'localStorage.setItem("starport-language","en")' });
  await call('Page.navigate', { url: f.base });
  await wait('typeof state !== "undefined" && state.loaded && !document.querySelector("dialog[open]")');
  await evaluate('openChat(' + JSON.stringify(f.chat.id) + ')');
  const link = name => '[...document.querySelectorAll("#messages .local-file-link")].find(a => a.textContent === ' + JSON.stringify(name) + ')';
  const click = async name => {
    const { x, y, hit } = await evaluate(`(() => {
      const node = ${link(name)};
      node.scrollIntoView({ block: 'center' });
      const { x, y, width, height } = node.getBoundingClientRect();
      const center = { x: x + width / 2, y: y + height / 2 };
      return { ...center, hit: document.elementFromPoint(center.x, center.y)?.textContent };
    })()`);
    assert.equal(hit, name);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    }
  };
  const flag = 'localStorage.getItem("starport-latex-workshop-hint-v1")';
  await wait('!!' + link('section') + ' && !state.openingChat');
  const resolution = await (await f.send('files/resolve', { reference: 'main.tex' })).json();
  assert.equal(resolution.ambiguous, true);
  await click('ambiguous');
  await wait('!!document.querySelector(".file-choice-dialog[open]")');
  await browser.escape();
  await wait('!document.querySelector("dialog[open]")');
  assert.equal(await evaluate(flag), null);
  assert.equal(f.launches.length, 0);
  await click('folder');
  await until(() => f.launches.length === 1, 'TeX-named directory opened');
  assert.equal(f.launches[0].action, 'open-folder');
  assert.equal(await evaluate(flag), null);
  await click('missing');
  await wait('document.querySelector(".file-choice-dialog[open] h2")?.textContent === "File not found"');
  await browser.escape();
  await wait('!document.querySelector("dialog[open]")');
  assert.equal(await evaluate(flag), null);
  await click('section');
  await wait('!!document.querySelector(".file-latex-hint") && ' + flag + ' === "1"');
  const output = process.env.STARPORT_ROUND2_SCREENSHOTS;
  if (output) {
    await wait('$("#toast").hidden');
    await screenshot(join(output, '12-tex-workshop-hint-en.png'));
  }
  await evaluate('document.querySelector(".file-latex-hint button").click(); true');
  await wait('document.querySelector("#workshop-item-name")?.textContent.includes("LaTeX")');
  await evaluate('document.querySelector("#settings-dialog").close(); true');
  await click('section');
  await until(() => f.launches.length === 3, 'Repeated system open');
  assert.equal(await evaluate('!!document.querySelector(".file-latex-hint")'), false);
  await f.hub.workshop.install('latex', confirmation(item));
  await f.hub.plugins.setEnabled('latex', false);
  await evaluate('localStorage.removeItem("starport-latex-workshop-hint-v1"); location.reload();');
  await wait('typeof state !== "undefined" && state.loaded');
  await evaluate('openChat(' + JSON.stringify(f.chat.id) + ')');
  await click('section');
  await until(() => f.launches.length === 4, 'Disabled plugin falls through');
  assert.equal(await evaluate(flag), null);
});

test('isolated Edge opens TeX message links, protects edits, and reuses the detached editor', {
  skip: !existsSync(edge), timeout: 100000,
}, async t => {
  const { item, options } = signedLatexFixture();
  const f = await fixture(t, options);
  const { paths, source, launches, chat, base, link, hub, workspace } = f;
  const folder = join(workspace, 'folder.tex');
  await mkdir(folder);
  assert.equal((await link('paper/main.tex')).status, 404);
  await hub.workshop.install('latex', confirmation(item));
  assert.equal((await link('paper/main.tex')).status, 200);
  hub.store.message(chat.id, 'assistant', 'codex', [
    `[section](${pathToFileURL(paths.section).href}#L3:3)`,
    `[external](${encodeURIComponent(paths.other)}:4:2)`,
    '[ordinary](report.md)',
    '[folder](folder.tex)'
  ].join(' · '));
  const browser = await f.browser();
  await browser.call('Page.addScriptToEvaluateOnNewDocument', { source: `
    if (window === top) {
      localStorage.setItem('starport-language', 'en');
      localStorage.setItem('starport-latex-visual', '0');
      localStorage.setItem('starport-latex-auto', '0');
    }
  ` });
  await browser.call('Page.navigate', { url: base });
  await browser.wait('typeof state !== "undefined" && state.loaded && globalThis.StarportLatexDock?.canOpenReference && !document.querySelector("dialog[open]")');
  await browser.evaluate(`(async () => {
    const id = ${JSON.stringify(chat.id)};
    await openChat(id);
    window.texPopups = [];
    const open = window.open.bind(window);
    window.open = (...args) => { const popup = open(...args); if (popup) texPopups.push(popup); return popup; };
  })()`);
  const click = name => browser.evaluate(`Array.from(document.querySelectorAll('#messages .message-body a')).find(a => a.textContent === ${JSON.stringify(name)}).click(); true`);
  const button = async text => {
    const { x, y } = await browser.evaluate(`(() => {
      const box = Array.from(document.querySelectorAll('dialog[open] button')).find(b => b.textContent === ${JSON.stringify(text)}).getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await browser.call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  };
  const frame = 'document.querySelector("#latex-frame").contentWindow';
  const file = window => `${window}?.document.querySelector('#file-label')?.textContent`;
  const content = window => `${window}.document.querySelector('.cm-content')`;

  await click('section');
  await browser.wait(`${file(frame)}?.includes('小 节.TEX')`);
  assert.equal(hub.store.setting('latex.links')[chat.id].root, 'paper/main.tex');
  assert.equal(await browser.evaluate(`${frame}.getSelection().anchorNode.textContent`), 'third line');
  assert.equal(await browser.evaluate(`${frame}.getSelection().anchorOffset`), 2);
  await click('ordinary');
  await until(() => launches.length === 1, 'ordinary file did not open');
  assert.deepEqual(launches[0], { action: 'open', path: paths.ordinary });
  await browser.evaluate(`document.querySelector('#messages .message-body a').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`);
  const menuLabels = await browser.evaluate(`[...document.querySelectorAll('#file-actions-menu button')].map(b => b.textContent)`);
  assert.deepEqual(menuLabels.slice(0, 3), ['Open in Starport TeX Editor', 'Open with system default', 'Show in folder']);
  await browser.evaluate(`document.querySelectorAll('#file-actions-menu button')[1].click(); true`);
  await until(() => launches.length === 2, 'system default action did not run');
  assert.deepEqual(launches.at(-1), { action: 'open', path: paths.section });
  await browser.evaluate(`document.querySelector('#messages .message-body a').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); document.querySelectorAll('#file-actions-menu button')[2].click(); true`);
  await until(() => launches.length === 3, 'reveal action did not run');
  assert.deepEqual(launches.at(-1), { action: 'reveal', path: paths.section });

  await click('external');
  await browser.wait(`document.querySelector('#tex-reference-heading')?.textContent === 'This file is in another TeX project folder'`);
  await browser.escape();
  assert.equal(await browser.evaluate(`!!document.querySelector('dialog[open]')`), false);
  assert.equal((await f.get('project')).root, 'paper/main.tex');
  await click('external');
  await browser.wait(`!!document.querySelector('#tex-reference-heading')`);
  await button('Open another editor');
  try { await browser.wait(`${file('texPopups[0]')}?.includes('main.tex')`); }
  catch (error) {
    t.diagnostic(JSON.stringify(await browser.evaluate(`({ popups: texPopups.map(w => ({ url: w.location.href, setup: w.document.querySelector('#setup')?.textContent })), toast: document.querySelector('#toast')?.textContent })`)));
    throw error;
  }
  assert.match(await browser.evaluate('texPopups[0].location.search'), /standalone=1/);
  assert.equal(await browser.evaluate('texPopups[0].getSelection().anchorOffset'), 1);
  assert.equal((await f.get('project')).root, 'paper/main.tex');
  assert.equal(await browser.evaluate(`${file(frame)}.includes('小 节.TEX')`), true);
  await browser.evaluate('texPopups[0].close(); true');

  await browser.evaluate(`${content(frame)}.focus(); true`);
  await browser.call('Input.insertText', { text: 'my draft' });
  // Force a same-line disk edit before autosave, then request a project switch.
  await writeFile(paths.section, source.replace('third line', 'disk edit'));
  await click('external');
  await browser.wait(`!!document.querySelector('#tex-reference-heading')`);
  await button('Switch to this folder');
  await browser.wait(`${frame}.document.querySelector('#banner').dataset.kind === 'conflict'`);
  assert.equal((await f.get('project')).root, 'paper/main.tex');
  assert.match(await browser.evaluate(`${content(frame)}.textContent`), /my draft/);
  await browser.evaluate(`${frame}.document.querySelector('#banner button').click(); true`);
  await browser.wait(`${frame}.document.querySelector('#banner').hidden`);
  await browser.evaluate(`${content(frame)}.focus(); true`);
  await browser.call('Input.insertText', { text: 'save before switching' });
  await click('external');
  await browser.wait(`!!document.querySelector('#tex-reference-heading')`);
  await button('Switch to this folder');
  await browser.wait(`${file(frame)} === 'main.tex'`);
  assert.match(await readFile(paths.section, 'utf8'), /save before switching/);
  assert.equal((await f.get('project')).workspace, dirname(paths.other));

  const detached = await browser.newWindow();
  const detachedUrl = `${base}/latex/?chat=${chat.id}`;
  await detached.call('Page.navigate', { url: detachedUrl });
  await detached.wait(`document.querySelector('#file-label')?.textContent === 'main.tex'`);
  await browser.wait(`document.querySelector('#latex-dock').hidden`);
  await click('section');
  await browser.wait(`!!document.querySelector('#tex-reference-heading')`);
  await button('Switch to this folder');
  await detached.wait(`document.querySelector('#file-label')?.textContent === '小 节.TEX'`);
  const { targetInfos } = await browser.call('Target.getTargets');
  assert.equal(targetInfos.filter(target => target.type === 'page' && target.url === detachedUrl).length, 1);
  assert.equal((await f.get('project')).workspace, dirname(paths.section));
  assert.equal(await browser.evaluate('document.querySelector("#latex-dock").hidden'), true);

  await click('folder');
  await until(() => launches.length === 4, 'TeX-named folder did not open as a folder');
  assert.deepEqual(launches.at(-1), { action: 'open-folder', path: await realpath(folder) });

  await browser.evaluate(`(async () => {
    const reply = await api('/plugins/latex', 'PATCH', { enabled: false });
    StarportPluginSlots.receive(reply.manifest);
  })()`);
  await browser.wait(`!globalThis.StarportLatexDock?.canOpenReference?.(${JSON.stringify(chat.id)})`);
  await click('section');
  await until(() => launches.length === 5, 'disabled plugin did not fall back');
  assert.deepEqual(launches.at(-1), { action: 'open', path: paths.section });
  await browser.evaluate(`document.querySelector('#messages .message-body a').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); document.querySelectorAll('#file-actions-menu button')[1].click(); true`);
  await until(() => launches.length === 6, 'disabled plugin did not retain the open-with action');
  assert.deepEqual(launches.at(-1), { action: 'open-with', path: paths.section });
});
