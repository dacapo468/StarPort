import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const migrated = [
  'public/primitives.css',
  'public/collab-editor.css',
  'public/style.css',
  'public/workbench-surfaces.css',
  'public/workbench-topbar.css',
  'public/sidebar-list.css',
  'public/sidebar-nav.css',
  'public/user-profile.css',
  'public/settings.css',
  'public/provider-setup.css',
  'public/model-manager.css',
  'public/memory.css',
  'public/work-folders.css',
  'public/external-tools.css',
  'public/mobile-connect.css',
  'public/activity.css',
  'public/agents-room.css',
  'public/files.css',
  'public/chat-transfer.css',
  'public/prompt-snippets.css',
  'public/prompt-enhance.css',
  'public/chat-status.css',
  'public/collaboration.css',
  'public/mention-picker.css',
  'public/code-copy.css',
  'public/theme-studio.css',
  'public/workflows.css',
  'public/mobile-responsive.css',
  'public/music-player.css',
  'public/voice-input.css',
];
const worldStyles = [
  'world.css', 'shell/stage-3a.css', 'shell/world-modals.css',
  'shell/bond-guide.css', 'rhythm/rhythm.css', 'arena/arena.css',
].map(path => 'public/world/' + path);
const windowStyles = [
  ['public/latex/index.html', 'public/latex/editor.css', '/tokens.css', '/primitives.css', '/latex/editor.css'],
  ['src/citation-check/ui/index.html', 'src/citation-check/ui/app.css', '/tokens.css', '/primitives.css', './app.css'],
  ['public/account/index.html', 'public/account/style.css', '/account/tokens.css', '/account/primitives.css', '/account/style.css'],
  ['src/group-windows.mjs', 'public/group-window.css', '/tokens.css', '/primitives.css', '/group-window.css'],
];
const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const stripComments = css => css.replace(/\/\*[\s\S]*?\*\//g, '');

test('migrated styles are loaded in order and use automatic asset versioning', () => {
  const index = read('public/index.html');
  const stylesheets = [...index.matchAll(/<link\b[^>]*\bhref="([^"]+\.css)"[^>]*>/gi)].map(match => match[1]);
  for (const path of migrated) {
    assert.ok(read(path).trim(), path);
    assert.ok(stylesheets.includes('/' + path.slice('public/'.length)), path);
  }
  assert.doesNotMatch(index, /\?v=/);
  for (const [before, after] of [
    ['tokens', 'style'], ['star-sea', 'workbench-surfaces'], ['spaceport', 'workbench-surfaces'],
    ['deep-space', 'workbench-surfaces'], ['workbench-surfaces', 'primitives'], ['primitives', 'theme-studio'], ['workflows', 'collab-editor'],
  ]) {
    const previous = stylesheets.indexOf('/' + before + '.css');
    assert.ok(previous >= 0 && previous < stylesheets.indexOf('/' + after + '.css'), before + ' before ' + after);
  }
});

test('the small planet uses shared controls and automatic asset versioning', () => {
  const entry = read('public/world/index.html');
  const styles = [...entry.matchAll(/href="([^"]+\.css)"/g)].map(([, href]) => href);
  const tokens = styles.indexOf('/tokens.css');
  const primitives = styles.indexOf('/primitives.css');
  assert.ok(tokens >= 0 && primitives > tokens);
  for (const path of worldStyles) assert.ok(styles.indexOf(path.slice(6)) > primitives, path);
  assert.doesNotMatch(entry, /\?v=/);
  assert.match(entry, /class="world-modal sp-dialog"/);
  assert.match(entry, /data-esc-theme="light"/);
});

for (const [entry, css, ...links] of windowStyles) {
  test(css + ' loads after the shared tokens and controls', () => {
    const markup = read(entry);
    const positions = links.map(href => markup.indexOf('href="' + href + '"'));
    assert.ok(positions[0] >= 0 && positions[0] < positions[1] && positions[1] < positions[2], entry);
  });
}

for (const path of [...migrated, ...worldStyles, ...windowStyles.map(([, css]) => css)]) {
  test(path + ' uses semantic colors, unligated monospace and no generated emoji', () => {
    const css = stripComments(read(path));
    for (const [, selector, declarations] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      assert.doesNotMatch(declarations, /(?:#|%23)(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{4}|[\da-f]{3})\b/i, selector.trim());
      assert.doesNotMatch(declarations, /\b(?:rgba?|hsla?)\s*\(/i, selector.trim());
      if (/var\(\s*--mono\s*[,)]/.test(declarations)) {
        assert.match(declarations, /(?:^|;)\s*font-variant-ligatures\s*:\s*none\s*(?:;|$)/, selector.trim());
      }
      for (const [, value] of declarations.matchAll(/(?:^|;)\s*content\s*:\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^;]*)/g)) {
        const decoded = value.replace(/\\([\da-f]{1,6})\s?/gi, (_, hex) => {
          const codepoint = parseInt(hex, 16);
          return codepoint > 0x10ffff ? '\uFFFD' : String.fromCodePoint(codepoint);
        });
        assert.doesNotMatch(decoded, /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3\ufe0f]/u, selector.trim());
      }
    }
  });
}

for (const [file, selector] of [
  ['star-sea', ':root'],
  ['spaceport', 'html[data-theme=port]'],
  ['deep-space', 'html[data-theme=deep-space]'],
]) {
  test(file + '.css only defines workbench wallpaper layers', () => {
    const css = stripComments(read('public/' + file + '.css'));
    const escapedSelector = selector.replace(/[\[\]]/g, '\\$&');
    const rules = new RegExp(escapedSelector + '\\s*\\{((?:\\s*--workbench-wallpaper(?:-[a-z-]+)?:[^{};]+;)+)\\s*\\}', 'g');
    const matches = [...css.matchAll(rules)];
    assert.ok(matches.some(([, body]) => /--workbench-wallpaper:/.test(body)), 'wallpaper image');
    assert.equal(css.replace(rules, '').replace(/@media\s*\([^(){}]+\)\s*\{\s*\}/g, '').trim(), '');
  });
}

const themeTokens = css => new Map(
  [...stripComments(css).matchAll(/(--[\w-]+)\s*:\s*([^;{}]+);/g)]
    .map(([, key, value]) => [key, value.trim()]),
);
const tokens = read('public/tokens.css');
const lightRule = tokens.match(/html\[data-theme=light\]\s*\{([^{}]+)\}/);

test('light defines every workbench theme token', () => {
  assert.ok(lightRule, 'light theme rule');
  const light = themeTokens(lightRule[1]);
  const dark = themeTokens([tokens.replace(lightRule[0], ''), ...[
    'star-sea', 'spaceport', 'deep-space',
  ].map(file => read('public/' + file + '.css'))].join('\n'));
  const shared = new Set([
    '--theme-swatch-sea', '--theme-swatch-port', '--theme-swatch-deep-space', '--theme-swatch-light', '--theme-card-rail', '--theme-card-ink', '--theme-card-accent',
    '--settings-tab-shadow',
    '--radius-xs', '--radius-sm', '--radius-md', '--radius-lg', '--radius-pill',
    '--ease', '--mono', '--starport-caption',
    // These tokens apply to every theme, including the independent PDF reader modes.
    '--pdf-light-toolbar', '--pdf-light-ink', '--pdf-light-muted', '--pdf-light-edge',
    '--pdf-light-surround', '--pdf-light-accent', '--pdf-light-selection', '--pdf-dark-canvas',
    '--pdf-evidence-fill', '--pdf-evidence-edge', '--pdf-evidence-dark', '--shadow-pdf-page',
    '--tex-sync-highlight', '--music-backdrop', '--music-shadow', '--music-menu-shadow',
    '--music-flyout-shadow', '--music-disc', '--music-disc-rim', '--music-danger',
    '--music-remove', '--music-track-edge', '--music-badge-ink',
    // Saved dark themes own these source layers; the resolved wallpaper tokens are covered.
    '--sea-wallpaper-base', '--sea-wallpaper-overlay', '--port-wallpaper-base',
    '--port-wallpaper-overlay', '--port-wallpaper-narrow-overlay', '--deep-space-wallpaper-overlay',
    // Light drafts use the same progress colors over every active workbench theme.
    '--ink-theme-progress-light', '--surface-theme-progress-light',
    // Port has a legacy settings frame.
    '--hud', '--hud-line',
  ]);
  assert.deepEqual([...dark.keys()].filter(key => !light.has(key) && !shared.has(key)), []);
});

test('light text, controls, placeholders and focus meet contrast targets', t => {
  const light = themeTokens(lightRule[1]);
  const color = key => {
    const value = light.get('--' + key);
    const alias = /^var\(--([\w-]+)\)$/.exec(value);
    if (alias) return color(alias[1]);
    assert.match(value, /^#[\da-f]{6}$/i, key);
    return value.slice(1).match(/../g).map(channel => parseInt(channel, 16) / 255);
  };
  const blend = (front, back, alpha) => front.map((channel, index) => channel * alpha + back[index] * (1 - alpha));
  const luminance = channels => channels.reduce((sum, channel, index) => {
    const linear = channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
    return sum + linear * [.2126, .7152, .0722][index];
  }, 0);
  const disabled = Number(light.get('--disabled-opacity'));
  const composer = color('surface-control');
  const placeholder = blend(color('faint'), color('green'), .9);
  const disabledButton = color('surface-main');
  const cases = [
    ['Message body', blend(color('ink'), color('ink-navigation'), .55), color('surface-main'), 4.5],
    ['Sidebar secondary', color('muted'), color('surface-rail'), 4.5],
    ['Menu secondary', color('ink-interactive'), color('surface-popover'), 4.5],
    ['Welcome gear', color('ink'), color('welcome-card-surface'), 4.5],
    ['Welcome check icon', color('accent'), color('welcome-card-surface'), 3],
    ['Primary action', color('action-primary-ink'), color('action-primary-fill'), 4.5],
    ['Primary action hover', color('action-primary-ink'), color('action-primary-hover'), 4.5],
    ['Dialog primary action', color('accent-ink'), color('accent'), 4.5],
    ['Dialog secondary action', color('ink'), color('surface-control'), 4.5],
    ['Composer placeholder', placeholder, composer, 4.5],
    ['Disabled input', color('muted'), color('surface-control-disabled'), 3],
    ['Disabled primary action', blend(color('accent-ink'), disabledButton, disabled),
      blend(color('accent'), disabledButton, disabled), 3],
    ['Disabled send icon', blend(color('accent'), composer, disabled), composer, 3],
    ['Inline code', color('code-inline-ink'), color('code-inline-surface'), 4.5],
    ['Code block', color('code-pre-ink'), color('code-block-surface'), 4.5],
    ['Text selection', color('ink-selection'), color('surface-selection'), 4.5],
    ['Planet floating controls', color('ink'), color('surface-control'), 4.5],
    ['Planet floating control edge', color('border-dialog-control'), color('surface-control'), 3],
    ['Planet panel labels', color('muted'), color('surface-popover'), 4.5],
    ['Dialog field edge', color('border-dialog-control'), color('surface-control'), 3],
    ['Selected segment', color('segment-active-ink'), color('segment-active-surface'), 4.5],
    ['Focus border', color('border-focus'), color('surface-control'), 3],
    ['Danger text', color('ink-danger'), color('surface-danger'), 4.5],
    ['Warning text', color('ink-warning'), color('surface-busy'), 4.5],
    ['Success text', color('ink-success'), color('surface-success'), 4.5],
  ];
  for (const [label, foreground, background, minimum] of cases) {
    const [dark, pale] = [luminance(foreground), luminance(background)].sort((a, b) => a - b);
    const contrast = (pale + .05) / (dark + .05);
    t.diagnostic(label + ': ' + contrast.toFixed(2) + ':1 (target ' + minimum + ':1)');
    assert.ok(contrast >= minimum, label + ' needs ' + minimum + ':1, got ' + contrast.toFixed(2) + ':1');
  }
});

test('Clear Sky persists and hides the dark-theme wallpaper setting', () => {
  const index = read('public/index.html');
  assert.deepEqual([...index.matchAll(/data-theme-choice="([^"]+)"/g)].map(match => match[1]),
    ['light', 'sea', 'port', 'deep-space']);
  const root = { dataset: {} }, stored = new Map([['starport-theme', 'port']]), meta = new Map();
  const wallpaperRow = {};
  const context = {
    localStorage: { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value) },
    document: {
      documentElement: root,
      querySelector(selector) {
        if (selector === '#chat-wallpaper-setting') return wallpaperRow;
        return { setAttribute: (attribute, value) => meta.set(selector + ' ' + attribute, value) };
      },
      querySelectorAll: () => [], addEventListener() {},
    },
  };
  runInNewContext(read('public/theme.js'), context);
  assert.equal(root.dataset.theme, 'port');
  assert.equal(root.dataset.chatWallpaper, 'off');
  assert.equal(context.StarportTheme.chatWallpaper, false);
  assert.equal(wallpaperRow.hidden, false);
  context.StarportTheme.setChatWallpaper(true);
  assert.equal(root.dataset.chatWallpaper, 'on');
  assert.equal(stored.get('starport-chat-wallpaper'), 'on');
  runInNewContext(read('public/theme.js'), context);
  assert.equal(root.dataset.chatWallpaper, 'on');
  context.StarportTheme.setChatWallpaper(false);
  context.StarportTheme.set('light');
  context.StarportTheme.set('unknown');
  assert.equal(stored.get('starport-theme'), 'light');
  runInNewContext(read('public/theme.js'), context);
  assert.equal(root.dataset.theme, 'light');
  assert.equal(wallpaperRow.hidden, true);
  assert.equal(meta.get('meta[name="color-scheme"] content'), 'light');
  context.StarportTheme.set('deep-space');
  assert.equal(wallpaperRow.hidden, false);
  assert.equal(root.dataset.chatWallpaper, 'off');
  assert.equal(meta.get('meta[name="color-scheme"] content'), 'dark');
});
