import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const read = name => readFileSync(new URL('../public/' + name, import.meta.url), 'utf8');

function declarations(css, selector) {
  const escaped = selector.replace(/[.*+?^\${}()|[\]\\]/g, '\\$&');
  const rule = css.match(new RegExp('(?:^|[}\\n])\\s*' + escaped + '\\s*\\{([^}]*)\\}'));
  assert.ok(rule, 'Missing rule for ' + selector);
  return rule[1];
}

test('settings has a definite dialog height and keeps overflowing content inside its panels', () => {
  const css = read('settings.css');
  const dialog = declarations(css, '#settings-dialog');
  assert.match(dialog, /overflow:\s*hidden\s*;/);
  const maxHeights = [...dialog.matchAll(/(?:max-height|--sp-dialog-max-height):\s*min\(88(d?vh)[^;]+--starport-keyboard-height[^;]+safe-area-inset-bottom[^;]+;/g)];
  assert.deepEqual(maxHeights.map(match => match[1]), ['vh', 'dvh']);
  const open = declarations(css, '#settings-dialog[open]');
  const shell = declarations(read('primitives.css'), ':root dialog.sp-dialog[open]');
  assert.match(read('index.html'), /id="settings-dialog" class="[^"]*\bsp-dialog\b/);
  assert.match(shell, /display:\s*flex\s*;/);
  assert.match(shell, /flex-direction:\s*column\s*;/);
  assert.match(open, /height:\s*min\(700px,\s*88vh\);\s*height:\s*min\(700px,\s*88dvh\);/);
  const layout = declarations(css, '.settings-layout');
  assert.match(layout, /display:\s*flex\s*;/);
  assert.match(layout, /flex:\s*1 1 auto\s*;/);
  assert.match(layout, /min-height:\s*0\s*;/);
  assert.match(layout, /overflow:\s*hidden\s*;/);
  for (const selector of ['.settings-tabs', '#settings-dialog .settings-panels']) {
    const body = declarations(css, selector);
    assert.match(body, /min-height:\s*0\s*;/, selector);
    assert.match(body, /overflow-y:\s*auto\s*;/, selector);
  }
});

test('settings switches to horizontal tabs at the shared 650px mobile breakpoint', () => {
  const settings = read('settings.css');
  const mobile = read('mobile-responsive.css');
  assert.doesNotMatch(settings, /max-width:\s*640px/);
  assert.match(settings, /@media \(max-width:\s*650px\)\s*\{\s*\.settings-layout\s*\{\s*flex-direction:\s*column\s*;/);
  assert.match(declarations(mobile, '#settings-dialog .settings-layout'), /flex-direction:\s*column\s*;/);
  assert.match(settings, /\.settings-tabs\s*\{\s*flex:\s*none;\s*flex-direction:\s*row;\s*overflow-x:\s*auto;\s*overflow-y:\s*hidden;/);
});

test('multi-companion settings are rendered inside the settings tab', () => {
  const html = read('index.html'), settings = read('settings.js'), editor = read('workflow-editor.js');
  assert.match(html, /id="settings-workflows"[^>]*>[\s\S]*?id="workflow-settings-content"/);
  assert.doesNotMatch(html, /open-workflow-settings/);
  assert.match(settings, /current === 'workflows'.*renderSettings/);
  assert.match(editor, /StarportSettings\?\.open\('workflows'\)/);
  assert.doesNotMatch(editor, /verifyRetries|点名时验收不通过/);
});

test('settings and context controls inherit the shared dialog fields and select arrow', () => {
  const css = read('primitives.css');
  const html = read('index.html');
  for (const id of ['settings-dialog', 'context-dialog']) {
    assert.match(html, new RegExp('id="' + id + '" class="[^"]*\\bsp-dialog\\b[^"]*\\bsp-dialog-standard\\b'));
  }
  assert.match(css, /--sp-field-edge: var\(--border-dialog-control\);/);
  assert.match(css, /border: 1px solid var\(--sp-field-edge, var\(--border-hairline\)\);/);
  assert.match(css, /background: var\(--surface-control\);/);
  const select = declarations(css, ':root dialog.sp-dialog select');
  assert.match(select, /appearance: none;/);
  assert.match(select, /background-image:\s*linear-gradient/);
  assert.match(select, /text-overflow: ellipsis;/);
  assert.match(declarations(css, '.sp-dialog select option'), /background: var\(--surface-popover\);/);
});

test('room checkboxes have themed unchecked, checked and keyboard focus states', () => {
  const css = read('agents-room.css');
  const checkbox = ".room-check input[type='checkbox']";
  const unchecked = declarations(css, checkbox);
  assert.match(unchecked, /appearance: none;/);
  assert.match(unchecked, /border: 1px solid var\(--line\);/);
  assert.match(unchecked, /background: var\(--field\);/);
  assert.match(declarations(css, checkbox + ':checked'), /background: var\(--accent\);/);
  assert.match(declarations(css, checkbox + ':checked::before'), /border: solid var\(--bg\);/);
  assert.match(css, /\.room-check input\[type='checkbox'\]:focus-visible\s*\{[^}]*outline: 2px solid var\(--accent\);/);
});

test('dispatch settings wrap the new copy and preserve the context model grid', () => {
  const css = read('settings.css');
  assert.doesNotMatch(css, /#workflow-settings-content \.wf-planner/);
  assert.match(declarations(css, '.workflow-settings-form .room-field-hint'), /line-height: 1\.65;/);
  assert.match(declarations(css, '.context-settings-section .wf-planner'), /grid-template-columns:/);
  assert.match(css, /\.context-settings-section \.wf-planner \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/);
  assert.match(read('workflows.css'), /\.wf-planners \{[\s\S]*?display: grid;/);
});

test('plugin settings uses the shared settings row and switch layout', () => {
  const html = read('index.html');
  const css = read('settings.css');
  assert.match(html, /role="tab"[^>]+data-settings-tab="plugins"[^>]+aria-controls="settings-plugins"/);
  assert.match(html, /id="settings-plugins"[^>]+role="tabpanel"[^>]+aria-labelledby="settings-tab-plugins"/);
  assert.match(read('settings.js'), /class: 'settings-switch sp-switch', role: 'switch'/);
  assert.match(declarations(read('primitives.css'), '.sp-switch'), /flex:\s*none/);
  assert.match(declarations(css, '.settings-plugin-row .settings-switch'), /flex:\s*none/);
});

// Shared translation revisions and the workbench cache suffix are covered in i18n.test.mjs.
test('the workbench omits the built-in selection tool', () => {
  assert.doesNotMatch(read('index.html'), /selection-tools|settings-tab-selection/);
  for (const file of ['src/explain.mjs', 'public/selection-tools.js', 'public/selection-tools.css', 'tests/explain.test.mjs'])
    assert.equal(existsSync(new URL('../' + file, import.meta.url)), false, file);
  for (const file of ['plugin-ai.mjs', 'plugin-text-ai.mjs'])
    assert.equal(existsSync(new URL('../src/' + file, import.meta.url)), true, file);
});

test('usage and memory bodies use their intrinsic flex basis', () => {
  const workbench = read('workbench-surfaces.css');
  for (const [css, selector] of [
    [workbench, '.usage-body'],
    [read('memory.css'), '.memory-body']
  ]) {
    assert.match(declarations(css, selector), /flex:\s*1 1 auto\s*(?:;|$)/, selector);
  }
});

test('the app shell declares the settings and dialog stylesheets', () => {
  const html = read('index.html');
  for (const file of ['settings', 'agents-room', 'mobile-responsive', 'star-sea', 'memory']) {
    assert.ok(html.includes('href="/' + file + '.css"'), file);
  }
});
