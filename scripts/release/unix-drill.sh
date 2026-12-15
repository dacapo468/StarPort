#!/bin/sh
set -eu
platform="$1"
source_dir=$(pwd)
dist="$source_dir/output/release/dist"
sandbox=$(mktemp -d)
export HARNESS_HUB_DATA="$sandbox/data"
export HARNESS_HUB_PORT=45330
export STARPORT_MUTE_ALERTS=1
export HOME="$sandbox/home"
export XDG_DATA_HOME="$sandbox/share"
export npm_config_registry=http://127.0.0.1:1
mkdir -p "$HOME"
original_home=$HOME
v1=${2:-0.3.0-rc.1}
v2=${3:-0.3.0-rc.2}
fixture="$sandbox/expected.json"
if [ "$platform" = linux-x64 ]; then
    app="$HOME/.local/opt/starport/app"
    launcher="$HOME/.local/bin/starport"
else
    bundle="$HOME/Applications/StarPort.app"
    app="$bundle/Contents/Resources/app"
fi

control() { "$app/runtime/node" "$app/scripts/package-control.mjs" "$@"; }
launch() {
    if [ "$platform" = linux-x64 ]; then "$launcher" --no-open
    else "$app/runtime/node" "$app/scripts/launch.mjs" --no-open; fi
}
install_release() {
    version=$1
    staged="$sandbox/$version"
    mkdir -p "$staged"
    if [ "$platform" = linux-x64 ]; then
        tar -xzf "$dist/StarPort-$version-$platform.tar.gz" -C "$staged"
        "$staged/install.sh"
    else
        ditto -x -k "$dist/StarPort-$version-$platform.zip" "$staged"
        codesign --verify --deep --strict "$staged/StarPort.app"
        mkdir -p "$HOME/Applications"
        if [ -e "$bundle" ]; then mv "$bundle" "$sandbox/old.app"; fi
        mv "$staged/StarPort.app" "$bundle"
    fi
}
smoke() { "$app/runtime/node" "$source_dir/scripts/release/smoke.mjs" "$@" "$fixture" "$sandbox/project"; }
cleanup() {
    if [ -x "$app/runtime/node" ]; then
        control stop || true
        chmod -R u+w "$app" || true
    fi
    test "$HOME" = "$original_home"
    rm -rf -- "$sandbox"
}
trap cleanup EXIT
install_release "$v1"
start=$(date +%s)
chmod -R a-w "$app"
launch
printf 'First start in %ss\n' "$(($(date +%s) - start))"
smoke seed "$v1"
smoke claude-failure "$v1"
chmod -R u+w "$app"
# Simulate legacy data to exercise the automatic backup before a schema change.
printf '%s\n' '{"schema":0}' > "$HARNESS_HUB_DATA/package-schema.json"
install_release "$v2"
chmod -R a-w "$app"
launch
smoke verify "$v2"
control stop
launch
smoke verify "$v2"
backup=$(find "$HARNESS_HUB_DATA/backups" -type d -name 'schema-0-to-1-*' | head -n 1)
test -n "$backup"
control restore-data "$backup"
launch
smoke verify "$v2"
control stop
chmod -R u+w "$app"
if [ "$platform" = linux-x64 ]; then "$HOME/.local/opt/starport/uninstall.sh"
else rm -rf -- "$bundle"; fi
test ! -e "$app"
test -f "$HARNESS_HUB_DATA/hub.sqlite"
printf '%s\n' 'Uninstall preserved user data.'
install_release "$v2"
launch
smoke verify "$v2"
control stop
if [ "$platform" = linux-x64 ]; then
    "$HOME/.local/opt/starport/uninstall.sh" --purge
    test ! -e "$HARNESS_HUB_DATA"
    printf '%s\n' 'Linux purge removed user data.'
else
    rm -rf -- "$bundle"
fi
