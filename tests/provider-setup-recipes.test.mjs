import test from 'node:test';
import assert from 'node:assert/strict';
import { PROVIDER_IDS } from '../src/provider-ids.mjs';
import { SETUP_RECIPES } from '../src/provider-setup-recipes.mjs';

test('the setup catalog contains only documentation for built-in providers', () => {
  assert.deepEqual(Object.keys(SETUP_RECIPES).sort(), [...PROVIDER_IDS].sort());
  for (const id of ['codex','claude','ollama']) assert.ok(SETUP_RECIPES[id].guide);
});

for (const id of PROVIDER_IDS) {
  test(id + ' links to the official site over HTTPS', () => {
    const recipe = SETUP_RECIPES[id];
    assert.ok(recipe.url);
    for (const [key, link] of Object.entries(recipe)) {
      assert.ok(['url','guide'].includes(key));
      const url = new URL(link);
      assert.equal(url.protocol, 'https:');
      assert.equal(url.username + url.password, '');
      assert.doesNotMatch(url.pathname, /\.(sh|ps1|cmd|exe|msi)$/i);
    }
  });
}
