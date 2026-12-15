import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub } from '../src/server.mjs';

test('entry pages fetch revisions that include Qoder CLI CN', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'starport-provider-assets-'));
  const hub = createHub({ dataDir, port: 0, registry: { list: async () => [] } });
  t.after(async () => { await hub.close(); await rm(dataDir, { recursive: true, force: true }); });
  const origin = 'http://127.0.0.1:' + await hub.listen();
  const pages = {
    '/': ['/i18n.js', '/ui-kit.js', '/app-messages.js', '/workflows.js'],
    '/world/': ['/i18n.js'],
    '/latex/': ['/i18n.js'],
    '/mobile/index.html': ['/mobile/app.js'],
    '/mobile/remote.html': ['/mobile/remote.js']
  };
  for (const [page, expected] of Object.entries(pages)) {
    const response = await fetch(origin + page);
    assert.equal(response.status, 200, page);
    const scripts = [...(await response.text()).matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)]
      .map(match => new URL(match[1], origin));
    for (const path of expected) {
      const matches = scripts.filter(url => url.pathname === path);
      assert.equal(matches.length, 1, page + ' ' + path);
      const asset = await fetch(matches[0]);
      assert.equal(asset.status, 200, matches[0].href);
      const bytes = Buffer.from(await asset.arrayBuffer());
      assert.equal(matches[0].searchParams.get('v'), createHash('sha256').update(bytes).digest('hex').slice(0,16));
      // The workbench state client receives provider labels from the server.
      if(path!=='/workflows.js')assert.match(bytes.toString('utf8'), /\bqodercn\b/, path);
    }
  }
});
