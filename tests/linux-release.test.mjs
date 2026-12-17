import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const shell = process.env.STARPORT_LINUX_TEST_SHELL || (process.platform === 'linux' ? 'sh' : null);
const repo = new URL('../', import.meta.url);

const fixture = String.raw`
set -eu
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
cp scripts/release/linux/install.sh scripts/release/linux/uninstall.sh scripts/release/linux/starport "$root"
cd "$root"
export HOME="$root/temporary home %"
export XDG_DATA_HOME="$HOME/data directory"
export XDG_CONFIG_HOME="$HOME/config"
export XDG_CURRENT_DESKTOP=ubuntu:GNOME
export TEST_DESKTOP="$HOME/桌面"
export PATH="$root/commands:$PATH"
menu="$XDG_DATA_HOME/applications/starport.desktop"
shortcut="$TEST_DESKTOP/starport.desktop"
target="$HOME/.local/opt/starport"
icon="$XDG_DATA_HOME/icons/hicolor/512x512/apps/starport.png"
mkdir -p "$TEST_DESKTOP" "$XDG_CONFIG_HOME" commands app/runtime app/public/mobile
printf '%s\n' 'favorites set by the user' > "$XDG_CONFIG_HOME/favorites"
printf '#!/bin/sh\nprintf "%%s\\n" "$TEST_DESKTOP"\n' > commands/xdg-user-dir
printf '#!/bin/sh\nprintf "%%s\\n" "$2" >> "$HOME/operations"\n' > app/runtime/node
chmod +x commands/xdg-user-dir app/runtime/node
printf '{}\n' > app/starport-release.json
printf 'image version 1\n' > app/public/mobile/icon-512.png
`;

function scenario(name, script) {
  test(name, { skip: !shell && 'Requires a Linux shell with GNU coreutils' }, () => {
    const result = spawnSync(shell, ['-s'], {
      cwd: repo,
      encoding: 'utf8',
      input: fixture + script,
      timeout: 30_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
}

scenario('installs both launchers by default and uninstalls after XDG paths change', String.raw`
sh install.sh > result
grep -F 'Add to Favorites' result
grep -F 'Allow Launching' result
grep -Fx 'Name[zh_CN]=星港' "$menu"
grep -Fx 'StartupWMClass=starport' "$menu"
grep -Fx "Exec=\"$root/temporary home %%/.local/opt/starport/starport\"" "$menu"
cmp "$shortcut" "$menu"
if [ "$(uname -s)" = Linux ]; then test -x "$shortcut"; fi
test -x "$HOME/.local/bin/starport"
test -f "$icon"
if command -v desktop-file-validate >/dev/null; then desktop-file-validate "$menu"; fi
"$target/starport" stop
sh install.sh
test -f "$shortcut"
export XDG_DATA_HOME="$HOME/other data"
export TEST_DESKTOP="$HOME/other desktop"
sh "$target/uninstall.sh"
test ! -e "$target"
test ! -e "$menu"
test ! -e "$shortcut"
test ! -e "$icon"
test ! -e "$HOME/.local/bin/starport"
test "$(cat "$XDG_CONFIG_HOME/favorites")" = 'favorites set by the user'
test "$(cat "$HOME/operations")" = "$(printf 'stop\nstop\nstop')"
`);

scenario('respects a deleted shortcut on upgrade and honors explicit choices', String.raw`
export XDG_CURRENT_DESKTOP=KDE
sh install.sh > result
grep -F 'Pin to Task Manager' result
test -f "$shortcut"
rm "$shortcut"
printf 'image version 2\n' > app/public/mobile/icon-512.png
sh install.sh
test ! -e "$shortcut"
cmp "$icon" app/public/mobile/icon-512.png
sh install.sh --desktop-shortcut
test -f "$shortcut"
sh install.sh --no-desktop-shortcut
test ! -e "$shortcut"
sh install.sh
test ! -e "$shortcut"
test -f "$menu"
sh uninstall.sh --purge
test "$(tail -n 1 "$HOME/operations")" = purge
`);

scenario('preserves user files, edited launchers and dangling symlinks', String.raw`
mkdir -p "$XDG_DATA_HOME/applications" "$HOME/.local/bin"
printf 'user menu\n' > "$menu"
printf 'user command\n' > "$HOME/.local/bin/starport"
ln -s "$HOME/missing" "$shortcut"
sh install.sh
test -L "$shortcut"
test "$(cat "$menu")" = 'user menu'
test "$(cat "$HOME/.local/bin/starport")" = 'user command'
rm "$shortcut"
sh install.sh --desktop-shortcut
printf '# edited by user\n' >> "$shortcut"
sh install.sh --desktop-shortcut
sh install.sh --no-desktop-shortcut
grep -Fx '# edited by user' "$shortcut"
sh uninstall.sh
grep -Fx '# edited by user' "$shortcut"
test "$(cat "$menu")" = 'user menu'
test "$(cat "$HOME/.local/bin/starport")" = 'user command'
`);

scenario('skips disabled or missing desktop directories and supports a first-install opt-out', String.raw`
configured="$TEST_DESKTOP"
export TEST_DESKTOP="$HOME"
sh install.sh --desktop-shortcut > result 2>&1
grep -F 'no usable XDG desktop directory' result
test ! -e "$HOME/starport.desktop"
export TEST_DESKTOP="$HOME/missing desktop"
sh install.sh --desktop-shortcut
test ! -e "$TEST_DESKTOP"
sh uninstall.sh
export TEST_DESKTOP="$configured"
sh install.sh --no-desktop-shortcut
test ! -e "$shortcut"
test -f "$menu"
sh install.sh
test ! -e "$shortcut"
`);

scenario('upgrades an original release without treating it as a first install', String.raw`
mkdir -p "$target" "$XDG_DATA_HOME/applications" "$HOME/.local/bin"
cp -pR app "$target/app"
cp starport "$HOME/.local/bin/starport"
cat > "$menu" <<EOF
[Desktop Entry]
Type=Application
Name=Starport
Name[zh_CN]=星港
Exec="$root/temporary home %%/.local/bin/starport"
Icon=starport
Terminal=false
Categories=Utility;
EOF
sh install.sh
grep -Fx 'StartupWMClass=starport' "$menu"
test ! -e "$shortcut"
sh uninstall.sh
test ! -e "$menu"
`);

test('the packaged Linux app window and its launcher share a window class', () => {
  const launcher = readFileSync(new URL('scripts/launch.mjs', repo), 'utf8');
  const installer = readFileSync(new URL('scripts/release/linux/install.sh', repo), 'utf8');
  const windowClass = installer.match(/StartupWMClass=([\w.-]+)/)?.[1];
  assert.equal(windowClass, 'starport');
  assert.match(launcher, /release&&process\.platform==='linux'/);
  assert.ok(launcher.includes(`'--class=${windowClass}'`));
});
