import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
const read = path => readFileSync(new URL('../public/' + path, import.meta.url), 'utf8');

test('history navigation preserves inline SVGs across states and translates every label', () => {
  const attrs = Object.create(null);
  const button = { setAttribute: (key, value) => { attrs[key] = value; } };
  Object.defineProperty(button, 'textContent', { set() { assert.fail('Setting the button text destroys its icons'); } });
  const label = {}, count = {}, retry = {};
  const bar = { dataset: {}, querySelector: selector => ({
    button, '[data-history-label]': label, '[data-history-count]': count, '[data-history-retry]': retry,
  })[selector] };
  const context = { document: { activeElement: null } };
  runInNewContext(read('history-navigation.js'), context);
  const translations = ['更早消息', '还有 {count} 条', '正在加载更早消息…', '历史加载失败', '重试', '回到最新'];
  const dictionary = read('i18n.js');
  for (const key of translations) assert.ok(dictionary.includes(JSON.stringify(key) + ': "'), key);
  for (const path of ['index.html']) {
    const html = read(path);
    for (const state of ['idle', 'loading', 'error']) assert.ok(html.includes('data-history-icon="' + state + '"'), path);
  }
  const translate = (key, values = {}) => {
    assert.ok(translations.includes(key));
    return key.replace('{count}', values.count);
  };
  const render = state => context.StarportHistoryNavigation.render(bar, { ...{ hasOlder: true, olderCount: 1280 }, ...state }, translate);
  render({});
  assert.equal(label.textContent, '更早消息');
  assert.equal(count.textContent, '还有 1280 条');
  render({ loading: true });
  assert.equal(attrs['aria-disabled'], 'true');
  assert.equal(label.textContent, '正在加载更早消息…');
  render({ error: true });
  assert.equal(attrs['aria-disabled'], 'false');
  assert.equal(label.textContent, '历史加载失败');
  assert.equal(retry.hidden, false);
  assert.equal(retry.textContent, '重试');
});
