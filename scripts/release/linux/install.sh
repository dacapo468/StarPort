#!/bin/sh
set -eu
source_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
prefix="$HOME/.local/opt"
target="$prefix/starport"
bin="$HOME/.local/bin"
desktop="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
icons="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/512x512/apps"
mkdir -p "$prefix" "$bin" "$desktop" "$icons"
lock="$prefix/.starport-install.lock"
mkdir "$lock" || { printf '%s\n' 'A Starport installation is already in progress.' >&2; exit 1; }
stage=
cleanup() {
    if [ ! -e "$target" ] && [ -e "$lock/previous" ]; then mv "$lock/previous" "$target"; fi
    if [ -n "$stage" ]; then rm -rf -- "$stage"; fi
    rm -rf -- "$lock"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
stage=$(mktemp -d "$prefix/.starport-release.XXXXXX")
cp -pR "$source_dir/app" "$stage/app"
cp -p "$source_dir/uninstall.sh" "$stage/uninstall.sh"
test -x "$stage/app/runtime/node"
previous=
if [ -L "$target" ]; then
    previous=$(readlink "$target")
    case "$previous" in "$prefix"/.starport-release.*) ;; *) printf '%s\n' 'Unexpected Starport installation link.' >&2; exit 1;; esac
fi
if [ -e "$target" ]; then
    test -f "$target/app/starport-release.json" || { printf '%s\n' 'Refusing to replace a directory that is not a Starport installation.' >&2; exit 1; }
    "$target/app/runtime/node" "$target/app/scripts/package-control.mjs" stop
    if [ ! -L "$target" ]; then mv "$target" "$lock/previous"; fi
fi
ln -s "$stage" "$lock/next"
mv -Tf "$lock/next" "$target"
stage=
if [ -n "$previous" ]; then rm -rf -- "$previous"; fi
install -m 755 "$source_dir/starport" "$bin/starport"
install -m 644 "$target/app/public/mobile/icon-512.png" "$icons/starport.png"
escaped_bin=$(printf '%s' "$bin/starport" | sed 's/[%]/%%/g; s/["`$]/\\\\&/g')
cat > "$desktop/starport.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Starport
Name[zh_CN]=星港
Exec="$escaped_bin"
Icon=starport
Terminal=false
Categories=Utility;
EOF
printf 'Installed Starport. Run "%s" or open Starport from your applications.\n' "$bin/starport"
