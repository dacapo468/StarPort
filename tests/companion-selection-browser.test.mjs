import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PROVIDERS } from '../src/providers.mjs';
import { createHub } from '../src/server.mjs';
import { edge, startEdge, until } from './edge-session.mjs';

test('Edge preserves each conversation’s next companion through navigation and completion',
  { skip: !existsSync(edge), timeout: 100000 }, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'starport-chat-companion-'));
    const gates = new Map();
    const implement = async ({ prompt, emit, setControl }) => {
      const marker = prompt.match(/HOLD_[A-Z]+/)?.[0];
      const gate = gates.get(marker);
      if (gate) {
        setControl({ inputMode: 'queue', stop: gate.resolve });
        await gate.promise;
      }
      emit({ type: 'replace', text: 'Finished' });
    };
    let unavailableProvider;
    const definitions = [PROVIDERS.codex, PROVIDERS.claude, PROVIDERS.deepseek];
    const registry = {
      list: async () => definitions.map(provider => ({ ...provider, installed: true })),
      resolve: () => ({ command: process.execPath, prefixArgs: [] }),
      probe: async id => {
        if (unavailableProvider && id === unavailableProvider) throw Error('Fixture provider offline');
        return { loggedIn: true };
      },
      record() {}
    };
    const hub = createHub({ dataDir: join(dir, 'data'), port: 0, mobilePort: 0, registry,
      implementations: { codex: implement, claude: implement, deepseek: implement } });
    let browser;
    t.after(async () => {
      for (const gate of gates.values()) gate.resolve();
      try { await browser?.close(); }
      finally {
        try { await hub.close(); }
        finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
      }
    });

    const { runner, store, workflows } = hub;
    const project = store.workbench.create({ name: 'Companion persistence', workspace: dir });
    const createChat = title => store.newChat({ project_bound: 1, world_visible: 0, project_id: project.id, workspace: dir, provider: 'codex', title });
    const chats = Object.fromEntries(['A','B','Collab','External','Deleted queue','Bare tool','Cross gear','Reload idle',
      'Saving','Dispatch','Race','Read receipt','Idle navigation','Immediate send','Send past held','Gearless'].map(title => [title, createChat(title)]));
    const makeComp = (name, provider, model, gears = []) => {
      const comp = workflows.createCompanion({ name, provider, gearVersion: 2,
        gears: [{ id: 'main', name: name + ' Gear', provider, model }, ...gears] });
      workflows.addMember(project.id, comp.id);
      return comp;
    };
    const old = makeComp('DeepSeek', 'codex', 'gpt-5');
    const gemini = makeComp('Gemini', 'claude', 'sonnet');
    const other = makeComp('Hunyuan', 'codex', 'gpt-5');
    const cross = makeComp('Cross', 'codex', 'gpt-5', [{ id: 'away', name: 'Cross Away', provider: 'claude', model: 'sonnet' }]);
    const gearless = workflows.createCompanion({ name: 'No gear', provider: 'codex', gearVersion: 2, gears: [] });
    workflows.addMember(project.id, gearless.id);
    const binding = chat => store.setting('world.chatCompanions', {})[chat.id];
    store.setSetting('world.chatCompanions', Object.fromEntries(Object.values(chats).map(chat => [chat.id, old.id])));
    const origin = 'http://127.0.0.1:' + await hub.listen();
    const request = async (path, method, data) => {
      const response = await fetch(origin + '/api' + path, {
        method, headers: { 'Content-Type': 'application/json', 'X-Hub-Token': hub.token },
        body: JSON.stringify(data)
      });
      assert.ok(response.ok, await response.clone().text());
      return response.json();
    };
    const externalBind = (chat, comp) => request('/workbench/chats/' + chat.id + '/companion', 'POST', { companionId: comp.id });
    const start = async (name, chat) => {
      const gate = Promise.withResolvers();
      gates.set(name, gate);
      await runner.start(chat.id, name, [], { disableContextTools: true });
      await until(() => runner.state(chat.id)?.inputMode === 'queue', name + ' did not start');
      return async () => {
        gate.resolve();
        await until(() => !runner.state(chat.id), name + ' did not finish');
      };
    };
    browser = await startEdge(join(dir, 'browser'));
    const { call, evaluate, wait, click } = browser;
    const value = JSON.stringify;
    const selected = chat => 'state.chat?.id === ' + value(chat.id);
    const busy = (chat, flag = 'run') => selected(chat) + ' && state.' + flag + ' != null && !!state.' + flag;
    const key = chat => value('starport-queue-target-' + chat.id);
    const row = comp => '#sidebar-companion-list [data-companion-id="' + comp.id + '"] .room-member-main';
    const open = async chat => {
      await evaluate('openChat(' + value(chat.id) + ')');
      await wait(selected(chat), 'Open ' + chat.title);
    };
    const expectSelection = async (comp, gear = comp.name + ' Gear') => {
      const get = `[document.querySelector(${value(row(comp))})?.getAttribute('aria-pressed'),
        document.querySelector('#composer-provider .composer-provider-name')?.textContent,
        document.querySelector('#composer-provider .composer-provider-gear')?.textContent,
        document.querySelector('.companion-gear-list-trigger')?.title]`;
      let shown;
      try {
        await until(async () => {
          shown = await evaluate(get);
          return shown[0] === 'true' && shown[1] === comp.name && shown[2] === gear && shown[3] === gear;
        }, 'Sidebar, pill and gear should show ' + comp.name + ' / ' + gear, 5000);
      } catch (error) {
        throw new Error(error.message + ' (observed ' + JSON.stringify(shown) + ', target ' +
          JSON.stringify(await evaluate('state.queueTarget')) + ')', { cause: error });
      }
    };
    const loaded = () => wait('document.readyState === "complete" && typeof state !== "undefined" && state.chats.length && StarportWorkflows.status === "ready"');
    const monitor = () => evaluate(`window.selectionWrites = [];
      window.selectionFetch = window.fetch;
      window.fetch = async (url, options) => {
        const result = await selectionFetch(url, options);
        const method = options?.method;
        if (String(url).includes('/chats/') && (method === 'PATCH' || String(url).endsWith('/companion') || result.status === 409))
          selectionWrites.push({ url: String(url), method, status: result.status });
        return result;
      };`);
    const expectNoWrites = async () => assert.deepEqual(await evaluate('selectionWrites'), []);

    await browser.viewport(1440, 950);
    await call('Page.navigate', { url: origin });
    await loaded();
    await monitor();

    await t.test('an in-flight read receipt cannot leave an externally switched companion stale', async () => {
      const chat = chats['Read receipt'];
      await open(chat); await expectSelection(old);
      await evaluate(`window.companionRefreshes = 0;
        window.companionRefreshFinished = false;
        window.receiptApplied = false;
        window.fetchBeforeReceipt = window.fetch;
        window.fetch = async (url, options) => {
          const response = await fetchBeforeReceipt(url, options);
          if (!String(url).endsWith('/chats/' + ${value(chat.id)} + '?paged=1')) return response;
          if (++companionRefreshes === 1) {
            setTimeout(() => {
              const revision = liveSync.revision;
              liveSync.receive({ chatId: state.chat.id, chat: { id: state.chat.id, read_message_id: 'fixture-read-receipt' } });
              receiptApplied = liveSync.revision > revision;
            }, 190);
            await new Promise(resolve => setTimeout(resolve, 310));
          }
          companionRefreshFinished = true;
          return response;
        };`);
      try {
        await externalBind(chat, other);
        await wait('companionRefreshFinished');
        assert.equal(await evaluate('receiptApplied'), true);
        await expectSelection(other);
        await wait('companionRefreshes === 2');
      } finally {
        await evaluate('window.fetch = window.fetchBeforeReceipt');
      }
    });

    await t.test('two active chats, new chat, reload and finishing while away', async () => {
      const { A, B } = chats;
      const endA = await start('HOLD_A', A);
      const endB = await start('HOLD_B', B);
      await open(A); await wait(busy(A)); await click(row(gemini)); await expectSelection(gemini);
      await open(B); await wait(busy(B)); await click(row(other)); await expectSelection(other);
      for (let i = 0; i < 2; i++) {
        await open(A); await expectSelection(gemini);
        await open(B); await expectSelection(other);
      }
      await open(A);
      await evaluate('newChat()');
      await open(A); await expectSelection(gemini);
      assert.equal(binding(A), old.id);
      assert.equal(binding(B), old.id);
      await expectNoWrites();
      await call('Page.reload');
      await loaded(); await wait(busy(A)); await expectSelection(gemini);
      await monitor();
      await open(B); await expectSelection(other);
      await endA();
      assert.equal(binding(A), old.id);
      await open(A); await expectSelection(gemini);
      await until(() => binding(A) === gemini.id && store.chat(A.id).provider === 'claude', 'Idle A did not commit');
      await wait('localStorage.getItem(' + key(A) + ') === null');
      await open(B); await expectSelection(other);
      await open(A); await expectSelection(gemini);
      await endB();
    });

    await t.test('active collaboration restores the selection before rendering', async () => {
      const chat = chats.Collab;
      const gate = Promise.withResolvers();
      gates.set('HOLD_COLLAB', gate);
      const mount = workflows.saveCollabMount(chat.id, { collabId: 'builtin_erwin_levi', assignments: { erwin: old.id, levi: other.id } });
      const { run } = await workflows.runCollab(chat.id, { text: 'HOLD_COLLAB', mountId: mount.id });
      await open(chat); await wait(busy(chat, 'collabRunning'));
      await evaluate('selectionWrites.length = 0');
      await click(row(gemini)); await expectSelection(gemini);
      await open(chats.A); await open(chat); await wait(busy(chat, 'collabRunning')); await expectSelection(gemini);
      await evaluate('newChat()'); await open(chat); await expectSelection(gemini);
      assert.equal(binding(chat), old.id);
      await expectNoWrites();
      await open(chats.A);
      gate.resolve();
      await until(() => !workflows.runs.has(run), 'Collaboration did not finish');
      await open(chat); await expectSelection(gemini);
      await until(() => binding(chat) === gemini.id, 'Collaboration selection did not commit');
      await wait('localStorage.getItem(' + key(chat) + ') === null');
    });

    for (const [comp, outcome] of [[gemini, 'reply'], [other, 'reply'], [gemini, 'launch failure']]) {
      await t.test('collaboration placeholder after queued ' + comp.provider + ' ' + outcome, async () => {
        const chat = await request('/workbench/chats', 'POST', {
          title: 'Placeholder ' + comp.provider + ' ' + outcome, project_id: project.id, provider: 'codex', placeholderProvider: true
        });
        const hold = 'HOLD_PLACEHOLDER' + comp.provider.toUpperCase() + (outcome === 'reply' ? '' : 'FAILURE');
        const gate = Promise.withResolvers();
        gates.set(hold, gate);
        const mount = workflows.saveCollabMount(chat.id, { collabId: 'builtin_council',
          assignments: { panel_1: old.id, panel_2: other.id, host: cross.id } });
        const { run } = await workflows.runCollab(chat.id, { text: hold, mountId: mount.id });
        await open(chat);
        await wait(busy(chat, 'collabRunning'));
        assert.equal(store.chat(chat.id).options.placeholderProvider, true);
        const hiddenControls = 'document.querySelector("#composer-permission").hidden && document.querySelector("#context-indicator").hidden';
        await wait(hiddenControls);

        const choose = async () => {
          await click(row(comp));
          await expectSelection(comp);
          await wait('!document.querySelector("#composer-permission").hidden && !document.querySelector("#context-indicator").hidden');
          assert.equal(store.chat(chat.id).options.placeholderProvider, true);
        };
        await choose();
        await click('#context-indicator');
        await wait('document.querySelector("#context-dialog").open');
        assert.match(await evaluate('document.querySelector("#context-dialog .context-summary").textContent'), new RegExp(PROVIDERS[comp.provider].name));
        await browser.escape();
        await evaluate('forgetQueueTarget(state.chat.id); renderFeatures(); renderRun()');
        await wait(hiddenControls + ' && !document.querySelector("#composer-provider .composer-provider-gear")');
        assert.equal(await evaluate('unselectedComposerTarget()'), true);
        await choose();

        const text = 'First direct reply from ' + comp.provider;
        await evaluate(`$("#prompt").value = ${value(text)}; $("#prompt").dispatchEvent(new Event("input",{bubbles:true}));`);
        await click('#send');
        await wait('state.queueTarget?.dirty === false && state.queue.length === 1');
        if (outcome === 'launch failure') {
          unavailableProvider = comp.provider;
          try {
            gate.resolve();
            await until(() => store.queue.list(chat.id)[0]?.details?.error?.includes('Fixture provider offline'), 'Direct launch did not fail as expected');
            assert.equal(store.chat(chat.id).options.placeholderProvider, true);
            assert.equal(store.chat(chat.id).provider, 'codex');
            assert.equal(binding(chat), undefined);
            assert.equal(store.queue.list(chat.id)[0].state, 'held');
            assert.ok(!store.messages(chat.id).some(message => message.role === 'user' && message.content === text));
            await call('Page.reload');
            await loaded();
            await wait(selected(chat) + ' && unselectedContainer()');
            await evaluate('forgetQueueTarget(state.chat.id); renderFeatures(); renderRun()');
            await wait(hiddenControls + ' && unselectedComposerTarget()');
            await monitor();
          } finally { unavailableProvider = undefined; }
          return;
        }
        gate.resolve();
        try {
          await until(() => !workflows.runs.has(run) && !runner.state(chat.id) &&
            store.messages(chat.id).some(message => message.role === 'user' && message.content === text), 'Queued direct turn did not finish', 5000);
        } catch (error) {
          t.diagnostic(JSON.stringify({ queue: store.queue.list(chat.id).map(row => [row.state, row.details.error]),
            messages: store.messages(chat.id).map(message => [message.role, message.status, message.content]),
            collaboration: workflows.runs.has(run), run: !!runner.state(chat.id) }));
          throw error;
        }
        assert.equal(store.chat(chat.id).options.placeholderProvider, undefined);
        assert.equal(store.chat(chat.id).provider, comp.provider);
        assert.equal(binding(chat), comp.id);
        assert.equal(workflows.chatGearIds(chat.id)[comp.id], 'main');
        assert.equal(store.messages(chat.id).at(-1).content, 'Finished');
        await wait('!unselectedContainer() && !state.queueTarget');
        await call('Page.reload');
        await loaded();
        await wait(selected(chat));
        await expectSelection(comp);
        await wait('!unselectedContainer() && !document.querySelector("#composer-permission").hidden && !document.querySelector("#context-indicator").hidden');
        await evaluate('$("#prompt").value = "Next direct turn"; $("#prompt").dispatchEvent(new Event("input",{bubbles:true}))');
        await click('#prompt-enhance');
        await wait('$("#enhance-dialog").open && $("#enhance-model").textContent.includes(' + value(comp.gears[0].model) + ')');
        await browser.escape();
        await click('#send');
        await until(() => store.messages(chat.id).some(message => message.role === 'user' && message.content === 'Next direct turn') &&
          !runner.state(chat.id), 'The next direct turn did not use its saved target');
        assert.equal(store.messages(chat.id).at(-1).provider, comp.provider);
        await monitor();
      });
    }

    await t.test('external binding or provider changes win, and cached snapshots preserve pending selections', async () => {
      const chat = chats.External;
      const end = await start('HOLD_EXTERNAL', chat);
      await open(chat); await wait(busy(chat)); await click(row(gemini)); await expectSelection(gemini);
      await open(chats.A); await end();
      await externalBind(chat, other);
      await evaluate(`(async () => {
        const snapshot = await api('/chats/' + ${value(chat.id)} + '?paged=1');
        showChat(${value(chat.id)}, snapshot, { cached: true });
        await finishQueueTarget();
      })()`);
      assert.ok(await evaluate('localStorage.getItem(' + key(chat) + ')'));
      assert.equal(binding(chat), other.id);
      await open(chat); await expectSelection(other);
      await wait('localStorage.getItem(' + key(chat) + ') === null');
      assert.equal(binding(chat), other.id);

      const unconfigured = chats.Gearless;
      const endGearless = await start('HOLD_GEARLESS', unconfigured);
      await open(unconfigured); await wait(busy(unconfigured)); await click(row(gearless));
      await wait('document.querySelector("#agent-desk-dialog").open && !state.queueTarget');
      await evaluate('StarportUI.closeDialog()');
      await open(chats.A); await endGearless();
      workflows.updateCompanion(gearless.id, { provider: 'claude' });
      await open(unconfigured);
      await wait('localStorage.getItem(' + key(unconfigured) + ') === null');
      await expectSelection(old);
      assert.equal(binding(unconfigured), old.id);
      assert.equal(store.chat(unconfigured.id).provider, 'codex');
    });

    await t.test('deleting the queued message retains the independently selected companion', async () => {
      const chat = chats['Deleted queue'];
      const end = await start('HOLD_DELETE', chat);
      await open(chat); await wait(busy(chat)); await click(row(gemini));
      await evaluate('sendGuidance("queued then removed")');
      await wait('state.queueTarget?.dirty === false && state.queue.length === 1');
      await click('#message-queue .queue-delete');
      await wait('state.queueTarget?.dirty === true && !state.queue.length');
      await end(); await expectSelection(gemini);
      await until(() => binding(chat) === gemini.id, 'Deleted queue incorrectly discarded the selection');
      await wait('localStorage.getItem(' + key(chat) + ') === null');
    });

    await t.test('idle reload commits and the selector hides bare tools', async () => {
      const chat = chats['Reload idle'];
      const end = await start('HOLD_RELOAD', chat);
      await open(chat); await wait(busy(chat)); await click(row(gemini)); await expectSelection(gemini);
      await open(chats.A); await end();
      await call('Page.reload'); await loaded();
      await open(chat); await expectSelection(gemini);
      await until(() => binding(chat) === gemini.id, 'Reloaded target did not commit');
      await wait('localStorage.getItem(' + key(chat) + ') === null');

      const tool = chats['Bare tool'];
      const endTool = await start('HOLD_TOOL', tool);
      await open(tool); await wait(busy(tool));
      await click('#composer-provider');
      assert.deepEqual(await evaluate('[...document.querySelectorAll("#room-provider-popover > :not(.gear-person)")].map(node => node.className)'), ['gear-add']);
      await click('#composer-provider');
      await endTool();
      await externalBind(tool, {id:null});
      await until(() => binding(tool) === undefined, 'Legacy bare provider binding did not detach');
      await wait('localStorage.getItem(' + key(tool) + ') === null');
    });

    await t.test('valid cross-provider gear stays selected after the pending target is saved', async () => {
      const chat = chats['Cross gear'];
      const end = await start('HOLD_CROSS', chat);
      await open(chat); await wait(busy(chat));
      await click(row(cross));
      await click('.companion-gear-list-trigger');
      await click('.gear-action-row[data-gear-id="away"] .gear-pick');
      await expectSelection(cross, 'Cross Away');
      await end();
      await until(() => binding(chat) === cross.id && store.chat(chat.id).provider === 'claude', 'Cross-provider gear did not commit');
      await wait('localStorage.getItem(' + key(chat) + ') === null');
      await open(chats.A); await open(chat); await expectSelection(cross, 'Cross Away');
    });

    await t.test('switching away during the save retains the record until the write completes', async () => {
      const chat = chats.Saving;
      const end = await start('HOLD_SAVE', chat);
      await open(chat); await wait(busy(chat)); await click(row(gemini)); await expectSelection(gemini);
      await evaluate(`(() => {
        const fetchBeforeSave = window.fetch;
        window.fetch = async (url, options) => {
          if (String(url).endsWith('/chats/' + ${value(chat.id)} + '/companion') && options?.method === 'POST')
            await new Promise(resolve => window.releaseChatSave = resolve);
          return fetchBeforeSave(url, options);
        };
      })()`);
      await end();
      await wait('typeof window.releaseChatSave === "function"');
      await open(chats.A);
      assert.ok(await evaluate('localStorage.getItem(' + key(chat) + ')'));
      assert.equal(store.chat(chat.id).provider, 'codex');
      await evaluate('releaseChatSave()');
      await wait('localStorage.getItem(' + key(chat) + ') === null');
      assert.equal(store.chat(chat.id).provider, 'claude');
      await open(chat); await expectSelection(gemini);
    });

    await t.test('sending immediately after returning to an idle chat saves the selected companion first', async () => {
      const submit = async text => {
        await evaluate(`(() => {
          const input = $('#prompt');
          input.value = ${value(text)};
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.focus();
        })()`);
        for (const type of ['keyDown', 'keyUp']) {
          await call('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        }
      };
      const expectDelivered = async (chat, text) => {
        await until(() => store.messages(chat.id).some(row => row.content === text && row.role === 'user' &&
          row.provider === 'claude' && row.details.companionId === gemini.id), 'Message did not reach the selected companion');
        assert.equal(binding(chat), gemini.id);
        assert.equal(store.chat(chat.id).provider, 'claude');
        await wait('sendResults.length === 1 && !sendingMessage');
        assert.deepEqual(await evaluate('sendResults'), [202]);
      };
      const chat = chats['Immediate send'];
      const end = await start('HOLD_INSTANT', chat);
      await open(chat); await wait(busy(chat)); await click(row(gemini)); await expectSelection(gemini);
      await open(chats.A); await end();
      await evaluate(`(() => {
        const originalFetch = window.fetch;
        const chatId = ${value(chat.id)};
        window.sendResults = [];
        window.fetch = async (url, options) => {
          const path = String(url);
          if (path.includes('/workflows/state') && state.chat?.id === chatId &&
              finishingQueueTargets.has(chatId) && !window.releaseSendPreflight) {
            await new Promise(resolve => window.releaseSendPreflight = resolve);
          }
          const response = await originalFetch(url, options);
          if (path.endsWith('/chats/' + chatId + '/messages') && options?.method === 'POST') sendResults.push(response.status);
          return response;
        };
      })()`);
      await open(chat);
      await wait('typeof window.releaseSendPreflight === "function"');
      const text = 'Send while the companion save is loading';
      await submit(text);
      await wait('sendingMessage');
      assert.equal(store.chat(chat.id).provider, 'codex');
      assert.deepEqual(await evaluate('sendResults'), []);
      await evaluate('releaseSendPreflight()');
      await expectDelivered(chat, text);

      const held = chats['Send past held'];
      const endHeld = await start('HOLD_HELD', held);
      await open(held); await wait(busy(held)); await click(row(gemini)); await expectSelection(gemini);
      await evaluate('sendGuidance("Keep this draft held")');
      await wait('state.queueTarget?.dirty === false && state.queue.length === 1');
      store.queue.hold(held.id, 'Fixture paused the queue', true);
      runner.broadcast('message', runner.packet(held.id));
      await endHeld();
      await wait('!state.run && state.queue[0]?.state === "held"');
      await evaluate(`(() => {
        const originalFetch = window.fetch;
        const chatPath = '/chats/' + ${value(held.id)};
        window.sendResults = [];
        window.failedSendSave = false;
        window.fetch = async (url, options) => {
          const path = String(url);
          if (path.endsWith(chatPath + '/companion') && options?.method === 'POST' && !failedSendSave) {
            failedSendSave = true;
            return new Response(JSON.stringify({ error: 'Fixture save failed' }), { status: 503 });
          }
          const response = await originalFetch(url, options);
          if (path.endsWith(chatPath + '/messages') && options?.method === 'POST') sendResults.push(response.status);
          return response;
        };
      })()`);
      const retryText = 'Send despite the held draft';
      await submit(retryText);
      await wait('failedSendSave && !sendingMessage && queueTargetRetryAt.get(state.chat.id) > Date.now()');
      assert.deepEqual(await evaluate('sendResults'), []);
      assert.equal(await evaluate("$('#prompt').value"), retryText);
      assert.equal(store.chat(held.id).provider, 'codex');
      await submit(retryText);
      await expectDelivered(held, retryText);
      assert.equal(store.queue.list(held.id)[0]?.state, 'held');
    });

    await t.test('queue dispatch refreshes the companion even when the backend omits the workflow event', async () => {
      const chat = chats.Dispatch;
      const broadcast = workflows.broadcast.bind(workflows);
      workflows.broadcast = (reason, id) => {
        if (reason !== 'chat-companion') broadcast(reason, id);
      };
      try {
        const end = await start('HOLD_DISPATCH', chat);
        await open(chat); await wait(busy(chat)); await click(row(other)); await expectSelection(other);
        await evaluate('sendGuidance("queued delivery")');
        await wait('state.queueTarget?.dirty === false && state.queue.length === 1');
        gates.delete('HOLD_DISPATCH');
        await end();
        await wait('localStorage.getItem(' + key(chat) + ') === null');
        assert.equal(binding(chat), other.id);
        await expectSelection(other);
      } finally { workflows.broadcast = broadcast; }
    });

    await t.test('an old workflow response cannot undo an idle selection or hide it in a second window', async () => {
      const chat = chats.Race;
      const watcher = await browser.newWindow();
      await watcher.call('Page.navigate', { url: origin });
      await watcher.wait('typeof state !== "undefined" && state.chats.length && globalThis.StarportWorkflows?.status === "ready"');
      await watcher.evaluate('openChat(' + value(chat.id) + ')');
      await open(chat); await expectSelection(old);
      await evaluate(`window.staleResponse = false;
        window.releaseStale = null;
        window.observedBindings = [];
        StarportWorkflows.subscribe(() => observedBindings.push(StarportAgentsRoom.worldMeta.chatCompanions[${value(chat.id)}]));
        const originalFetch = window.fetch;
        window.fetch = async (url, options) => {
          const result = await originalFetch(url, options);
          if (!staleResponse && String(url).includes('/workflows/state')) {
            staleResponse = true;
            await new Promise(resolve => window.releaseStale = resolve);
          }
          return result;
        };
        StarportWorkflows.load(); true`);
      await wait('staleResponse');
      await click(row(other)); await expectSelection(other);
      await until(() => binding(chat) === other.id, 'Idle binding did not reach backend');
      await watcher.wait('StarportAgentsRoom.activeCompanion()?.id === ' + value(other.id));
      await evaluate('observedBindings.length = 0');
      await evaluate('releaseStale()');
      await wait('StarportWorkflows.load().then(() => true)');
      await expectSelection(other);
      assert.equal(await evaluate('StarportAgentsRoom.worldMeta.chatCompanions[' + value(chat.id) + ']'), other.id);
      assert.deepEqual(await evaluate('[...new Set(observedBindings)]'), [other.id]);
      assert.deepEqual(watcher.errors, []);
    });

    await t.test('an idle click still updates the original provider when navigation beats the binding response', async () => {
      const chat = chats['Idle navigation'];
      await open(chat); await expectSelection(old);
      await evaluate(`(() => {
        const fetchBeforeBinding = window.fetch;
        window.fetch = async (url, options) => {
          if (String(url).endsWith('/chats/' + ${value(chat.id)} + '/companion') && options?.method === 'POST')
            await new Promise(resolve => window.releaseIdleBinding = resolve);
          return fetchBeforeBinding(url, options);
        };
      })()`);
      await click(row(gemini));
      await wait('typeof window.releaseIdleBinding === "function"');
      await open(chats.A);
      await evaluate('releaseIdleBinding()');
      await until(() => binding(chat) === gemini.id && store.chat(chat.id).provider === 'claude', 'Idle selection did not save both updates');
      assert.equal(await evaluate('state.chat.id'), chats.A.id);
      await open(chat); await expectSelection(gemini);
    });

    assert.deepEqual(browser.errors, []);
  });
