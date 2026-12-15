import assert from 'node:assert/strict';
import test from 'node:test';
import { Effects } from '../public/world/engine/vfx.js';

function drawGlyphs(effects) {
  const glyphs = [];
  effects.render({
    save() {},
    restore() {},
    fillText(text, x, y) { glyphs.push({ text, x, y }); },
  });
  return glyphs;
}

test('poke and taunt draw distinct impact bursts with bounded travel and lifetime', () => {
  const actor = { x: 200, y: 250 };
  for (const [name, symbols] of [
    ['poke', ['\u2736', '\u2726']],
    ['taunt', ['\u2736', '!', '\u2726']],
  ]) {
    const effects = new Effects();
    effects.spawnGesture(actor, { x: 1, y: 0 }, name);
    const origin = drawGlyphs(effects);
    assert.deepEqual(origin.map(glyph => glyph.text), symbols);
    assert.ok(origin.every(glyph => glyph.y < actor.y && glyph.x > actor.x));

    effects.update(.99);
    const moving = drawGlyphs(effects);
    assert.equal(moving.length, symbols.length);
    for (const [i, glyph] of moving.entries()) {
      assert.ok(Math.abs(glyph.x - origin[i].x) < 40);
      assert.ok(glyph.y < origin[i].y && glyph.y >= origin[i].y - 46);
    }
    effects.update(.22);
    assert.deepEqual(drawGlyphs(effects), []);
  }
});

test('scattering replaces one listener’s note with four short-lived notes and two comic glyphs', () => {
  const actor = { x: 200, y: 250 };
  const neighbor = { x: 400, y: 250 };
  const effects = new Effects();
  effects.spawnListeningNote(actor);
  effects.spawnListeningNote(neighbor);
  assert.deepEqual(drawGlyphs(effects), [actor, neighbor].map(listener => ({
    text: '\u266B', x: listener.x + 14, y: listener.y - 114,
  })));

  effects.scatterNotes(actor, true);
  assert.equal(effects.effects.filter(fx => fx.listener === actor).length, 0);
  const allGlyphs = drawGlyphs(effects);
  assert.deepEqual(allGlyphs.slice(-2).map(glyph => glyph.text), ['!', '?']);
  const origin = allGlyphs.slice(1, 5);
  assert.deepEqual(origin.map(glyph => glyph.text), ['\u266A', '\u266B', '\u266A', '\u266B']);

  effects.update(.54);
  const [remaining, ...moving] = drawGlyphs(effects);
  assert.equal(remaining.text, '\u266B');
  assert.equal(effects.effects[0].listener, neighbor);
  assert.equal(moving.length, 4);
  for (const [i, glyph] of moving.entries()) {
    assert.ok((glyph.x - origin[i].x) * Math.sign(i - 1.5) > 0);
    assert.ok(Math.abs(glyph.x - actor.x) < 135);
    assert.ok(glyph.y < origin[i].y && glyph.y >= actor.y - 145);
  }

  effects.update(.31);
  assert.equal(effects.effects.length, 1);
  effects.scatterNotes(neighbor, false);
  assert.deepEqual(drawGlyphs(effects), []);
});
