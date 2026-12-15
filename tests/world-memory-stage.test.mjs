import test from 'node:test';
import assert from 'node:assert/strict';
import { BOND_DISCOVERIES } from '../public/world/engine/bond-pack.js';
import { memoryFrame, memoryScripts, memoryStage, prepareMemoryScene } from '../public/world/shell/memory-stage.js';

test('standalone stages reuse the versioned preload and keep rendering when a portrait is unavailable', async t => {
  let version;
  const requests = [];
  const assets = new Map(['living_room_floor_topdown', 'protagonist_idle'].map(id => [id, { id }]));
  t.mock.method(globalThis, 'fetch', async url => {
    requests.push(url);
    if (url.startsWith('/world/assets/manifest.json')) {
      return Response.json({ assets: [...assets.values()], rigs: {} });
    }
    throw new Error('Portrait unavailable');
  });
  globalThis.document = { querySelector: () => ({ content: version }) };
  try {
    for (const [content, expected] of [
      ['__WORLD_MANIFEST_VERSION__', '/world/assets/manifest.json'],
      ['  abc123  ', '/world/assets/manifest.json?v=abc123'],
    ]) {
      version = content;
      requests.length = 0;
      const draw = await prepareMemoryScene('greet', { assets, portrait: '/custom-portrait',
        resident: { companionId: 'custom', name: '星星' } }, new AbortController().signal);
      assert.deepEqual(requests, [expected, '/custom-portrait']);
      assert.equal(typeof draw, 'function');
    }
  } finally {
    delete globalThis.document;
  }
});

test('every collectible has a representative beat and returns to its original marks', () => {
  assert.deepEqual(Object.keys(memoryScripts).sort(), Object.keys(BOND_DISCOVERIES).sort());
  for (const [key, script] of Object.entries(memoryScripts)) {
    const initial = memoryFrame(key, 0);
    const peak = memoryFrame(key, script.peak);
    assert.ok(script.peak > 1 && script.peak < 4, key);
    assert.ok(script.play || script.duet || peak.player.name || peak.partner.name, key);
    for (const role of ['partner', 'player']) {
      assert.ok(Number.isFinite(peak[role].x), key);
      assert.ok(Math.abs(memoryFrame(key, 4.1999)[role].x - initial[role].x) < .001, key);
    }
    assert.deepEqual(memoryFrame(key, 4.2), initial);
  }
});

test('nuzzle replay uses the same paired beats as the living room', () => {
  assert.equal(memoryFrame('tietie', 2).partner.name, 'tietie');
  assert.equal(memoryFrame('tietie', 2).player.name, 'tietie_pair');
  assert.equal(memoryScripts.dodge, undefined);
});

test('a mock DOM without Canvas can open and close a collected memory from either guide', async () => {
  class Element extends EventTarget {
    children = [];
    dataset = {};
    setAttribute() {}
    append(...items) { this.children.push(...items); }
    replaceChildren(...items) { this.children = items; }
    remove() {}
    focus() {}
  }
  globalThis.document = { createElement: () => new Element(), createElementNS: () => new Element() };
  try {
    const { bondMemories, bondGuideDetails } = await import('../public/world/shell/bond-guide.js');
    const bond = { identity:'qwen', discoveries:['pat'] };
    const legacy = bondGuideDetails(() => bond);
    legacy.details.open = true;
    legacy.refresh();
    for (const guide of [bondMemories(bond), legacy.details.children[1].children[1]]) {
      guide.children[1].children[0].children[0].onclick();
      assert.equal(guide.closeMemory(), true);
      assert.equal(guide.closeMemory(), false);
    }
    const stage = memoryStage('pat', {}, x => x).children[0];
    assert.equal(stage.dataset.stageState, 'fallback');
  } finally {
    delete globalThis.document;
  }
});

