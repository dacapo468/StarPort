"""Export an explicit list of Git blobs and scan public trees before distribution."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[2]
MANIFEST = 'scripts/release/public-files.txt'
PUBLIC_AGENTS = 'scripts/release/public/AGENTS.md'
BLOCKED = re.compile(
    r'(?i)(?:^|/)(?:\.git|\.data|\.runtime|\.starport|\.reference|\.cache|\.gradle|'
    r'\.idea|\.codex|\.agents|assets-src|output|backups?|browser-profile|\.env(?:\..*)?)'
    r'(?:/|$)|\.(?:sqlite3?|db|log|jsonl|pem|key|pfx|p12|keystore|jks|zip)$'
    r'|(?:^|/)node_modules/@anthropic-ai(?:/|$)'
)
RULES = {
    'local path': r'(?i)(?:[a-z]:[/\\]+users[/\\]+(?![/\\]|public(?:[/\\]|[\x22\x27]))|'
                  r'[a-z]:[/\\]+desktop[/\\]+|\bmy[_-]car\b)',
    'private repository': r'(?i)starport[-_]private',
    'credential': r'(?<![\w])(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[\w]{50,}|'
                  r'sk-(?:proj-|ant-api\d+-)?[A-Za-z0-9_-]{30,}|'
                  r'AKIA[A-Z0-9]{16}|ASIA[A-Z0-9]{16}|AIza[\w-]{35}|xox[baprs]-[\w-]{20,}|'
                  r'eyJ[\w-]{12,}\.eyJ[\w-]{12,}\.[\w-]{20,}|'
                  r'-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----'
                  r'(?:\r?\n|(?:\\r)?\\n)[A-Za-z0-9+/]{40,})(?![\w])',
}

INSTALLED_REQUIRED = {
    'LICENSE', 'THIRD_PARTY_NOTICES.md', 'DEPENDENCY-LICENSES.json', 'runtime/LICENSE',
    'licenses/LGPL-3.0.txt', 'licenses/GPL-3.0.txt', 'licenses/LIBVIPS-SOURCE.md',
    'licenses/sharp-libvips-v1.3.5-NOTICES.md', 'public/world/CHARACTER-ART-LICENSE.md',
    'public/world/SOUND-EFFECTS.md', 'public/vendor/katex-fonts/OFL.txt',
    'public/world/companion-portraits/gallery.json', 'src/portrait-gallery.mjs',
    'src/workshop/catalog.json', 'src/workshop/keys.json', 'src/workshop/manager.mjs',
    'public/theme.js', 'public/theme-engine.js', 'public/theme-studio.js', 'public/theme-studio.css', 'public/theme-wallpaper.js',
    'src/themes/backdrops.mjs', 'src/themes/engine.mjs', 'src/themes/images.mjs', 'src/themes/pack.mjs', 'src/themes/store.mjs',
    'src/themes/turn.mjs', 'src/themes/video.mjs', 'src/workshop/catalog-version.mjs',
    'src/headless-browser.mjs', 'src/themes/preview.mjs', 'src/themes/preview-render.mjs',
    'public/theme-command.js', 'public/download-status.js', 'src/net-proxy.mjs', 'src/voice/archives.mjs',
    'public/workshop.js', 'public/world/assets/manifest.json', 'public/world/art-packages.js',
    'public/voice-input.js', 'public/voice-input.css', 'public/voice-settings.js', 'public/voice-mix.js',
    'public/voice-capture.js', 'public/voice-pcm.js', 'src/voice/service.mjs', 'src/voice/text.mjs', 'src/voice/cloud.mjs',
    'public/prompt-enhance.js', 'public/prompt-enhance.css', 'src/prompt-enhance.mjs',
    'src/plugins/world.mjs', 'src/plugins/music.mjs', 'src/plugins/music-toolbar.mjs',
    'src/plugins/prompt-snippets.mjs',
}

# Signed catalogs keep these for earlier clients. Releases no longer carry them.
# Keep in step with retiredIds in src/workshop/format.mjs.
RETIRED_PLUGINS = {'computer-use'}


def git(*args):
    return subprocess.check_output(['git', '-C', str(ROOT), *args])


def path_safe(name):
    path = PurePosixPath(name)
    return (
        not path.is_absolute() and not {'..', '.'}.intersection(path.parts)
        and str(path) == name and not re.search(r'[:\\\x00-\x1f]', name)
        and (name == 'deploy/.env.example' or not BLOCKED.search(name))
    )


def uses_catalog_v2(directory):
    metadata = json.loads((directory / 'starport-release.json').read_bytes())
    match = re.fullmatch(r'(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?', metadata['version'])
    if not match:
        raise ValueError('Invalid version in the application release metadata')
    version = tuple(map(int, match.groups()[:3]))
    return version > (0, 5, 0) or (version == (0, 5, 0) and match[4] is None)


def bundled_plugins(catalog_path):
    # This runs on clean machines without Node. Pin the same repository catalog
    # verified at build time, never an allowlist read from the installation.
    current = ROOT / catalog_path
    if not current.is_file():
        raise SystemExit(f'{catalog_path}: missing approved Workshop metadata')
    catalog = json.loads(current.read_bytes())
    return {f"first-view/{item['id']}.zip": item for item in catalog['items']
            if item['type'] == 'plugin' and item['source'] == 'official'
            and item['id'] not in RETIRED_PLUGINS and re.fullmatch(r'[a-z0-9-]+', item['id'])}


def inspect_plugin(data, item):
    if len(data) != item['bytes'] or hashlib.sha256(data).hexdigest() != item['sha256']:
        raise ValueError('differs from the approved Workshop package')
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries = archive.infolist()
        if len(entries) > 1500 or sum(e.file_size for e in entries) > 160 * 1024**2:
            raise ValueError('oversize Workshop package')
        for entry in entries:
            if not path_safe(entry.filename) or entry.is_dir() or entry.file_size > 40 * 1024**2:
                raise ValueError('excluded path or oversize file in Workshop package')
            yield entry.filename.encode()
            yield archive.read(entry)


def scan(directory, private_markers=(), installed=False, inno_installed=False):
    rules = {key: re.compile(value.encode()) for key, value in RULES.items()}
    if private_markers:
        rules['private identity'] = re.compile('|'.join(map(re.escape, private_markers)).encode(), re.I)
    findings = []
    rows = []
    use_v2 = installed and uses_catalog_v2(directory)
    catalog_path = 'src/workshop/catalog-v2.json' if use_v2 else 'src/workshop/catalog.json'
    plugins = bundled_plugins(catalog_path) if installed else {}
    excluded_art = re.compile(r'^public/world/(?:assets|companion-avatars|companion-portraits)/.+\.(?:png|webp|jpg|jpeg|gif)$', re.I)
    for parent, dirs, files in os.walk(directory):
        dirs.sort()
        files.sort()
        if Path(parent) == directory and '.git' in dirs:
            dirs.remove('.git')
            if installed:
                findings.append('.git: excluded history')
        if Path(parent) == directory and inno_installed:
            # Inno writes machine-specific uninstall state during installation.
            files = [name for name in files if not re.fullmatch(r'unins\d{3}\.(exe|dat|msg)', name, re.I)]
        for name in [*dirs, *files]:
            path = Path(parent, name)
            rel = path.relative_to(directory).as_posix()
            if path.is_symlink() or path.is_junction() or not (path_safe(rel) or rel in plugins):
                findings.append(f'{rel}: excluded path or link')
            if excluded_art.fullmatch(rel):
                findings.append(f'{rel}: artwork belongs in a separate signed package')
        for name in files:
            path = Path(parent, name)
            if path.is_symlink():
                continue
            rel = path.relative_to(directory).as_posix()
            data = path.read_bytes()
            views = [rel.encode(), data]
            if installed and rel in ('src/workshop/catalog.json', 'src/workshop/catalog-v2.json', 'src/workshop/keys.json'):
                if not (ROOT / rel).is_file() or data != (ROOT / rel).read_bytes():
                    findings.append(f'{rel}: differs from the approved Workshop metadata')
            if rel in plugins:
                try:
                    views.extend(inspect_plugin(data, plugins[rel]))
                except (ValueError, RuntimeError, zipfile.BadZipFile) as error:
                    findings.append(f'{rel}: {error}')
            views += [view.replace(b'\0', b'') for view in views if b'\0' in view]
            for label, rule in rules.items():
                candidates = views
                if label == 'local path' and rel in (
                    'node_modules/@qoder-ai/qoder-agent-sdk/dist/_worker/qoder-worker-runtime.obf.mjs',
                    'node_modules/@qodercn-ai/qodercn-agent-sdk/dist/_worker/qoder-worker-runtime.obf.mjs',
                ):
                    # Qoder's shell help quotes a literal ellipsis, not a user profile.
                    # Still scan the rest of both files, and all bytes for every other rule.
                    example = rb'\`C:' + rb'\\Users\\...\`'
                    candidates = (view.replace(example, b' ') for view in views)
                if any(rule.search(view) for view in candidates):
                    findings.append(f'{rel}: {label}')
            rows.append({'path': rel, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()})
    if installed:
        present = {row['path'] for row in rows}
        required = INSTALLED_REQUIRED | ({catalog_path} if use_v2 else set())
        for name in sorted((required | set(plugins)) - present):
            findings.append(f'{name}: missing')
        for name in sorted(present):
            if (name.startswith('src/plugins/') and name not in required) or name.startswith((
                'src/citation-check/', 'src/focus-timer/', 'src/latex/', 'src/edge-bridge/', 'src/voice-input/',
                'public/latex/', 'public/latex-dock.', 'public/latex-keybinds.', 'extensions/edge/', 'src/computer-use/',
                'public/vendor/pdfjs/', 'public/vendor/codemirror', 'public/vendor/latex-vendor.',
            )) or name in ('src/edge.mjs', 'src/videos.mjs'):
                findings.append(f'{name}: optional plugin found in the slim application')
    if findings:
        raise SystemExit('\n'.join(findings))
    return sorted(rows, key=lambda row: row['path'])


def snapshot(revision, destination, private_markers):
    if destination.exists():
        raise SystemExit('Snapshot destination must not exist.')
    commit = git('rev-parse', '--verify', f'{revision}^{{commit}}').decode().strip()
    names = git('show', f'{commit}:{MANIFEST}').decode().splitlines()
    paths = [name for name in names if name and not name.startswith('#')]
    if len(paths) != len(set(path.casefold() for path in paths)) or any(
        not path_safe(path) or path in {'AGENTS.md', PUBLIC_AGENTS} or
        'node_modules' in PurePosixPath(path).parts for path in paths
    ):
        raise SystemExit('Invalid or duplicate public manifest path.')
    tree = {}
    for entry in git('ls-tree', '-rz', commit).decode().split('\0'):
        if entry:
            metadata, name = entry.split('\t', 1)
            mode, kind, obj = metadata.split()
            if kind == 'blob' and mode in {'100644', '100755'}:
                tree[name] = (mode, obj)
    catalog_v2 = 'src/workshop/catalog-v2.json'
    if catalog_v2 in tree and catalog_v2 not in paths:
        paths.append(catalog_v2)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='public-snapshot-', dir=destination.parent) as temporary:
        staged = Path(temporary) / 'tree'
        staged.mkdir()
        with subprocess.Popen(
            ['git', '-C', str(ROOT), 'cat-file', '--batch'],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE
        ) as process:
            for name in [*paths, PUBLIC_AGENTS]:
                if name not in tree:
                    raise SystemExit(f'Public entry missing or not a regular Git blob: {name}')
                mode, obj = tree[name]
                process.stdin.write((obj + '\n').encode())
                process.stdin.flush()
                header = process.stdout.readline().split()
                if len(header) != 3 or header[1] != b'blob':
                    raise SystemExit(f'Git returned an invalid blob header: {name}')
                size = int(header[2])
                data = process.stdout.read(size)
                if len(data) != size or process.stdout.read(1) != b'\n':
                    raise SystemExit(f'Git returned an incomplete blob: {name}')
                path = staged / ('AGENTS.md' if name == PUBLIC_AGENTS else name)
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(data)
                if mode == '100755':
                    path.chmod(0o755)
            process.stdin.close()
            if process.wait():
                raise SystemExit('git cat-file failed.')
        rows = scan(staged, private_markers)
        shutil.move(staged, destination)
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--private-markers', type=Path, help='Local-only literal strings, one per line')
    parser.add_argument('--inventory', type=Path, help='Write file sizes and SHA-256 outside the scanned tree')
    sub = parser.add_subparsers(dest='command', required=True)
    export = sub.add_parser('snapshot')
    export.add_argument('commit')
    export.add_argument('destination', type=Path)
    inspect = sub.add_parser('scan')
    inspect.add_argument('directory', type=Path)
    inspect.add_argument('--installed', action='store_true')
    inspect.add_argument('--inno-installed', action='store_true')
    args = parser.parse_args()
    markers = (args.private_markers.read_text(encoding='utf-8-sig').splitlines()
               if args.private_markers else [])
    if args.command == 'snapshot':
        rows = snapshot(args.commit, args.destination.resolve(), [x for x in markers if x])
    else:
        if not args.directory.is_dir():
            raise SystemExit('Scan root must be a directory.')
        if args.inno_installed and not args.installed:
            parser.error('--inno-installed requires --installed')
        rows = scan(args.directory.resolve(), [x for x in markers if x], args.installed, args.inno_installed)
    if args.inventory:
        args.inventory.write_text(json.dumps(rows, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'Scan passed: {len(rows)} files.')


if __name__ == '__main__':
    main()
