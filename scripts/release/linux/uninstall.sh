#!/bin/sh
set -eu
case "$#:${1:-}" in 0:|1:--purge) ;; *) printf '%s\n' 'Usage: uninstall.sh [--purge]' >&2; exit 1;; esac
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
    case "$release" in
        "$prefix"/.starport-release.??????) ;;
        *) printf '%s\n' 'Unexpected Starport installation link.' >&2; exit 1 ;;
    esac
    case "${release#"$prefix"/}" in */*) exit 1 ;; esac
    test ! -L "$release"
fi
operation=stop
if [ "${1:-}" = --purge ]; then operation=purge; fi
"$app/runtime/node" "$app/scripts/package-control.mjs" "$operation"
for name in desktop menu command icon; do
    record="$target/integrations/$name"
    [ -f "$record.path" ] && [ -f "$record.entry" ] || continue
    path=$(cat -- "$record.path")
    if [ -f "$path" ] && [ ! -L "$path" ] && cmp -s -- "$path" "$record.entry"; then
        rm -f -- "$path"
    fi
done
rm -rf -- "$target"
if [ -n "$release" ]; then rm -rf -- "$release"; fi
