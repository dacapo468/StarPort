#!/bin/sh
set -eu
case "${1:-}" in ''|--purge) ;; *) printf '%s\n' 'Usage: uninstall.sh [--purge]' >&2; exit 1;; esac
prefix="$HOME/.local/opt"
target="$prefix/starport"
if [ ! -d "$target" ]; then
    if [ "${1:-}" = --purge ]; then printf '%s\n' 'Reinstall Starport first, then run uninstall.sh --purge.' >&2; exit 1; fi
    exit 0
fi
lock="$prefix/.starport-install.lock"
mkdir "$lock" || { printf '%s\n' 'Another Starport install or uninstall is already in progress.' >&2; exit 1; }
trap 'rmdir "$lock"' EXIT
trap 'exit 1' HUP INT TERM
test -f "$target/app/starport-release.json"
app="$target/app"
release=
if [ -L "$target" ]; then
    release=$(readlink "$target")
    case "$release" in "$prefix"/.starport-release.*) ;; *) printf '%s\n' 'Unexpected Starport installation link.' >&2; exit 1;; esac
fi
operation=stop
if [ "${1:-}" = --purge ]; then operation=purge; fi
"$app/runtime/node" "$app/scripts/package-control.mjs" "$operation"
data_home="${XDG_DATA_HOME:-$HOME/.local/share}"
rm -f -- "$HOME/.local/bin/starport" "$data_home/applications/starport.desktop" "$data_home/icons/hicolor/512x512/apps/starport.png"
rm -rf -- "$target"
if [ -n "$release" ]; then rm -rf -- "$release"; fi
