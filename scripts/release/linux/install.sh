#!/bin/sh
set -eu
case "$#:${1:-}" in
    0:) desktop_choice=auto ;;
    1:--desktop-shortcut) desktop_choice=yes ;;
    1:--no-desktop-shortcut) desktop_choice=no ;;
    1:--help) printf '%s\n' 'Usage: install.sh [--desktop-shortcut | --no-desktop-shortcut]'; exit 0 ;;
    *) printf '%s\n' 'Usage: install.sh [--desktop-shortcut | --no-desktop-shortcut]' >&2; exit 1 ;;
esac
source_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
prefix="$HOME/.local/opt"
target="$prefix/starport"
bin="$HOME/.local/bin"
case "${XDG_DATA_HOME:-}" in
    /*) data_home=$XDG_DATA_HOME ;;
    *) data_home="$HOME/.local/share" ;;
esac
applications="$data_home/applications"
icons="$data_home/icons/hicolor/512x512/apps"
mkdir -p "$prefix" "$bin" "$applications" "$icons"
lock="$prefix/.starport-install.lock"
mkdir "$lock" || { printf '%s\n' 'A Starport installation is already in progress.' >&2; exit 1; }
stage=
pending=
cleanup() {
    if [ ! -e "$target" ] && [ -e "$lock/previous" ]; then mv "$lock/previous" "$target"; fi
    if [ -n "$pending" ]; then rm -f -- "$pending"; fi
    if [ -n "$stage" ]; then rm -rf -- "$stage"; fi
    rm -rf -- "$lock"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
stage=$(mktemp -d "$prefix/.starport-release.XXXXXX")
cp -pR "$source_dir/app" "$stage/app"
cp -p "$source_dir/uninstall.sh" "$stage/uninstall.sh"
install -m 755 "$source_dir/starport" "$stage/starport"
test -x "$stage/app/runtime/node"
previous=
if [ -L "$target" ]; then
    previous=$(readlink "$target")
    case "$previous" in
        "$prefix"/.starport-release.??????) ;;
        *) printf '%s\n' 'Unexpected Starport installation link.' >&2; exit 1 ;;
    esac
    case "${previous#"$prefix"/}" in */*) exit 1 ;; esac
    test ! -L "$previous"
fi
first_install=yes
mkdir "$stage/integrations"

desktop_entry() {
    printf '[Desktop Entry]\nType=Application\nName=Starport\nName[zh_CN]=星港\nExec="%s"\nIcon=starport\nTerminal=false\nCategories=Utility;\n' "$1"
}

matches_file() {
    [ -f "$1" ] && [ ! -L "$1" ] && cmp -s -- "$1" "$2"
}

seed_legacy_entry() {
    if matches_file "$2" "$3"; then
        cp -- "$3" "$stage/integrations/$1.entry"
        printf '%s\n' "$2" > "$stage/integrations/$1.path"
    fi
}

if [ -e "$target" ]; then
    first_install=no
    test -f "$target/app/starport-release.json" || { printf '%s\n' 'Refusing to replace a directory that is not a Starport installation.' >&2; exit 1; }
    if [ -d "$target/integrations" ]; then
        cp -pR "$target/integrations/." "$stage/integrations"
    else
        # Older releases recorded no ownership. Adopt only files matching what they installed.
        legacy_exec=$(printf '%s' "$bin/starport" | sed 's/[%]/%%/g; s/["`$]/\\\\&/g')
        desktop_entry "$legacy_exec" > "$lock/legacy.desktop"
        seed_legacy_entry menu "$applications/starport.desktop" "$lock/legacy.desktop"
        seed_legacy_entry command "$bin/starport" "$source_dir/starport"
        seed_legacy_entry icon "$icons/starport.png" "$target/app/public/mobile/icon-512.png"
    fi
    "$target/app/runtime/node" "$target/app/scripts/package-control.mjs" stop
    "$stage/app/runtime/node" "$stage/app/scripts/workshop-migrate.mjs" prepare "$target/app" "$stage/app/src/workshop/legacy.json"
    if [ ! -L "$target" ]; then mv "$target" "$lock/previous"; fi
fi
ln -s "$stage" "$lock/next"
mv -Tf "$lock/next" "$target"
stage=
if [ -n "$previous" ]; then rm -rf -- "$previous"; fi
integrations="$target/integrations"

register_entry() {
    name=$1 destination=$2 source=$3 mode=$4
    old_path=$(cat -- "$integrations/$name.path" 2>/dev/null || :)
    old_entry="$integrations/$name.entry"
    if [ -e "$destination" ] || [ -L "$destination" ]; then
        if [ "$destination" != "$old_path" ] || ! matches_file "$destination" "$old_entry"; then
            printf 'Keeping existing file: %s\n' "$destination" >&2
            return 1
        fi
        if matches_file "$destination" "$source"; then return 0; fi
        replace=yes
    else
        replace=no
    fi
    if ! pending=$(mktemp "${destination%/*}/.starport.XXXXXX"); then
        printf 'Could not prepare launcher: %s\n' "$destination" >&2
        return 1
    fi
    if ! install -m "$mode" -- "$source" "$pending"; then
        rm -f -- "$pending"
        pending=
        return 1
    fi
    if [ "$replace" = yes ]; then
        # Recheck after preparing the new file.
        if matches_file "$destination" "$old_entry"; then mv -Tf -- "$pending" "$destination" || :; fi
    else
        mv -nT -- "$pending" "$destination" || :
    fi
    if [ -e "$pending" ]; then
        rm -f -- "$pending"
        pending=
        printf 'Could not install launcher: %s\n' "$destination" >&2
        return 1
    fi
    pending=
    if [ -n "$old_path" ] && [ "$old_path" != "$destination" ] && matches_file "$old_path" "$old_entry"; then
        rm -f -- "$old_path" || exit 1
    fi
    cp -- "$source" "$old_entry" || exit 1
    printf '%s\n' "$destination" > "$integrations/$name.path" || exit 1
}

register_entry command "$bin/starport" "$target/starport" 755 || :
register_entry icon "$icons/starport.png" "$target/app/public/mobile/icon-512.png" 644 || :
escaped_launcher=$(printf '%s' "$target/starport" | sed 's/%/%%/g; s/[\\"`$]/\\&/g; s/\\/\\\\/g')
desktop_entry "$escaped_launcher" > "$lock/starport.desktop"
printf '%s\n' 'StartupWMClass=starport' >> "$lock/starport.desktop"
register_entry menu "$applications/starport.desktop" "$lock/starport.desktop" 644 || :

find_desktop_dir() {
    if command -v xdg-user-dir >/dev/null 2>&1; then
        directory=$(xdg-user-dir DESKTOP) || return 1
    elif [ ! -f "${XDG_CONFIG_HOME:-$HOME/.config}/user-dirs.dirs" ]; then
        directory="$HOME/Desktop"
    else
        return 1
    fi
    case "$directory" in /) return 1 ;; /*) ;; *) return 1 ;; esac
    directory=$(CDPATH= cd -P -- "$directory" 2>/dev/null && pwd -P) || return 1
    [ "$directory" != "$(CDPATH= cd -P -- "$HOME" && pwd -P)" ] || return 1
    printf '%s\n' "$directory"
}

if [ "$desktop_choice" = no ]; then
    shortcut=$(cat -- "$integrations/desktop.path" 2>/dev/null || :)
    if matches_file "$shortcut" "$integrations/desktop.entry"; then rm -f -- "$shortcut"; fi
    rm -f -- "$integrations/desktop.entry" "$integrations/desktop.path"
elif [ "$desktop_choice" = yes ] || [ "$first_install" = yes ]; then
    if desktop_dir=$(find_desktop_dir); then
        if [ "$desktop_choice" = auto ] && [ -t 0 ]; then
            printf 'Create a Starport desktop shortcut? [Y/n] '
            read -r answer || answer=
            case "$answer" in n|N|no|No|NO) desktop_choice=no ;; esac
        fi
        if [ "$desktop_choice" != no ]; then
            if register_entry desktop "$desktop_dir/starport.desktop" "$lock/starport.desktop" 755; then
                printf 'Desktop shortcut: %s\n' "$desktop_dir/starport.desktop"
                case ":${XDG_CURRENT_DESKTOP:-}:" in
                    *:[Gg][Nn][Oo][Mm][Ee]:*|*:[Uu][Bb][Uu][Nn][Tt][Uu]:*)
                        printf '%s\n' 'If GNOME asks for permission to launch the desktop shortcut, right-click it and choose “Allow Launching”.' ;;
                esac
            fi
        fi
    elif [ "$desktop_choice" = yes ]; then
        printf '%s\n' 'Desktop shortcut skipped: no usable XDG desktop directory was found.' >&2
    fi
fi

printf 'Installed Starport. Run "%s" or open Starport from your applications.\n' "$target/starport"
case ":${XDG_CURRENT_DESKTOP:-}:" in
    *:[Kk][Dd][Ee]:*|*:[Pp][Ll][Aa][Ss][Mm][Aa]:*)
        printf '%s\n' 'KDE Plasma: right-click Starport in the application launcher and choose “Pin to Task Manager”.' ;;
    *:[Gg][Nn][Oo][Mm][Ee]:*|*:[Uu][Bb][Uu][Nn][Tt][Uu]:*)
        printf '%s\n' 'GNOME: find Starport in the applications overview, right-click it and choose “Add to Favorites” (or “Pin to Dash”).' ;;
esac
