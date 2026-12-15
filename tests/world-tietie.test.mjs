import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { readRigPng } from './fixtures/world-rig-png.mjs';
import { listTietiePairs, registerCompanionSpriteSet, registerPlayerSkin, registerTietiePair,
  resolveCompanionSpriteSet, resolvePlayerSkin, resolveTietiePair, unregisterCompanionSpriteSet,
  unregisterPlayerSkin, unregisterTietiePair } from '../public/world/catalog.js';
import { defaultPersonalityFor } from '../public/world/engine/bond-pack.js';
import { tietieFrame } from '../public/world/engine/tietie.js';

const root = new URL('../public/world/assets/', import.meta.url);
const { assets } = JSON.parse(readFileSync(new URL('manifest.json', root)));
const pairs = new Map(assets.filter(row => row.id.includes('_tietie_')).map(row => [row.id, row]));
const roster = {
  deepseek: 'clingy', claude: 'gentle', codex: 'tsundere', antigravity: 'energetic',
  kimi: 'cool', glm: 'gentle', qwen: 'chill', grok: 'tsundere', hunyuan: 'chill', minimax: 'energetic',
};

// Flood-fill the exported alpha plane, including even alpha=1 edge pixels.
function connected({ width, height, alphaAt }) {
  const stride = width + 2;
  const mask = new Uint8Array(stride * (height + 2));
  let count = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (alphaAt(x,y)) { mask[(y+1)*stride+x+1] = 1; count++; }
  }
  const stack = new Int32Array(count);
  let top = 0, seen = 0;
  const start = mask.indexOf(1);
  if (start < 0) return false;
  stack[top++] = start;
  mask[start] = 0;
  const neighbors = [-1,1,-stride,stride,-stride-1,-stride+1,stride-1,stride+1];
  while (top) {
    const at = stack[--top];
    seen++;
    for (const d of neighbors) if (mask[at+d]) {
      mask[at+d] = 0;
      stack[top++] = at+d;
    }
  }
  return seen === count;
}

test('each built-in pair has two connected, versioned 960px illustrations and its default personality', () => {
  assert.equal(pairs.size, 40);
  for (const [identity, personality] of Object.entries(roster)) {
    assert.equal(defaultPersonalityFor(identity), personality);
    const set = resolveCompanionSpriteSet({ appearance2d: identity });
    const male = [set.tietieC1, set.tietieC2];
    const female = male.map(id => 'protagonist_female_' + id);
    for (const id of [...male, ...female]) {
      const row = pairs.get(id);
      assert.equal(row.nativeFacing, 1);
      const png = readRigPng(row.file);
      assert.deepEqual([png.width,png.height], [row.width,960]);
      assert.equal(row.height, 960);
      assert.ok(connected(png), id);
      assert.ok(row.anchorX > .25 && row.anchorX < .75 && row.anchorY > .95 && row.anchorY <= 1);
      assert.equal(row.qc.whiteFringePixels + row.qc.isolatedNoiseComponents, 0, id);
      for (const [file, version] of [[row.file,row.pngVersion],[row.webp,row.webpVersion]]) {
        assert.equal(createHash('sha256').update(readFileSync(new URL(file,root))).digest('hex').slice(0,16), version);
      }
    }
    const [c1, c2] = female.map(id => pairs.get(id));
    assert.deepEqual([c1.width, c1.anchorX, c1.anchorY], [c2.width, c2.anchorX, c2.anchorY]);
  }
  assert.equal(defaultPersonalityFor('custom'), 'gentle');
});

test('paired artwork keeps both sides, switches on the first bounce, and releases to individual sprites', () => {
  const playerSkin = resolvePlayerSkin('navigator-female');
  const spriteSet = resolveCompanionSpriteSet({ appearance2d: 'claude' });
  const pair = resolveTietiePair(playerSkin, spriteSet);
  const assets = new Map([pair.c1,pair.c2].map(id => [id,{ id, nativeFacing:1, image:{} }]));
  for (const direction of [-1,1]) {
    const player = { x: 100, y: 600 };
    const actor = { x: 100+54*direction, y: 594, spriteSet, intimacy:{ since:0 } };
    const frame = t => tietieFrame(assets,player,actor,t,true,playerSkin);
    assert.equal(frame(0), null);
    assert.equal(frame(.68).asset.id,pair.c1);
    assert.equal(frame(.68).opacity,1);
    assert.equal(frame(.68).facing,direction);
    assert.equal(frame(1.12).asset.id,pair.c2);
    assert.ok(frame(1.12).hop > 8 && frame(1.64).hop > 6);
    assert.equal(frame(2.4), null);
    assert.equal(tietieFrame(new Map(),player,actor,1,true,playerSkin), null);
  }
});

test('exact pair registry honors source priority and removes only the selected override', t => {
  const id = 'navigator-female', partner = 'claude';
  const builtin = resolveTietiePair(id, partner);
  assert.equal(listTietiePairs().filter(pair => pair.source === 'builtin').length, 20);
  t.after(() => {
    for (const source of ['independent-pack','character-pack']) unregisterTietiePair(id, partner, source);
    unregisterPlayerSkin('custom-player');
    unregisterCompanionSpriteSet(partner);
  });
  assert.equal(builtin.c1, 'protagonist_female_claude_tietie_c1');
  const original = resolvePlayerSkin();
  assert.equal(resolveTietiePair(original, partner).c1, 'claude_tietie_c1');
  assert.equal(resolveTietiePair('unknown', partner), null);
  const custom = registerPlayerSkin({id:'custom-player',label:'Custom',idle:'custom_idle',tier:1});
  assert.equal(resolveTietiePair(custom, partner), null);
  const character = registerTietiePair(id, partner, {c1:'character-a',c2:'character-b',source:'character-pack'});
  const independent = registerTietiePair(id, partner, {c1:'external-a',c2:'external-b',source:'independent-pack'});
  assert.equal(resolveTietiePair(id, partner), independent);
  assert.equal(unregisterTietiePair(id, partner, 'independent-pack'), true);
  assert.equal(resolveTietiePair(id, partner), character);
  assert.equal(unregisterTietiePair(id, partner, 'character-pack'), true);
  assert.equal(resolveTietiePair(id, partner), builtin);
  const replacement = registerCompanionSpriteSet(partner, {idle:'new_idle',tier:3,
    pairs:{'custom-player':{c1:'custom-a',c2:'custom-b'}}});
  assert.deepEqual(resolveTietiePair(custom, replacement), {c1:'custom-a',c2:'custom-b',source:'character-pack'});
  assert.equal(resolveTietiePair(id, partner), null);
  assert.equal(resolveTietiePair(original, replacement), null);
});
