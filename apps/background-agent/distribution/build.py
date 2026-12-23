"""Build from the standalone source. Requires Windows x64, Python 3.11+, Node 24 and npm.

Only the pinned official Node archive and the locked npm packages are fetched.
Use --node-zip to reuse a local archive. No signing, uploads or Git operations.
"""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NODE_VERSION = "24.24.0"
NODE_NAME = f"node-v{NODE_VERSION}-win-x64"
NODE_SHA256 = "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc"
EXE_SHA256 = "48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e"


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def sha(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def inspect_tree(root):
    files = {}
    for path in sorted(root.rglob("*")):
        name = path.relative_to(root)
        require(not path.is_symlink() and not getattr(path.lstat(), "st_file_attributes", 0) & 1024,
                f"Reparse point in output {name}")
        require(not any(part.lower() in {".git", ".data", ".npmrc", ".env", ".cache", "auth.json"}
                        or part.lower().startswith(".env.") for part in name.parts), f"Local state {name}")
        if path.is_file():
            require(path.suffix.lower() not in {".sqlite", ".log", ".pem", ".key", ".pfx", ".p12", ".db"},
                    f"Unexpected file {name}")
            files[name.as_posix()] = sha(path)
    require(len(files) == len({n.casefold() for n in files}), "Duplicate names")
    return files


def archive(root, target):
    files = inspect_tree(root)
    with zipfile.ZipFile(target, "x") as dest:
        for name in files:
            entry = zipfile.ZipInfo("QuietUse/" + name, (2026, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            dest.writestr(entry, (root / name).read_bytes(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=6)
    with zipfile.ZipFile(target) as saved:
        require(len(files) == len(saved.namelist()), "Archive size mismatch")
        for name, digest in files.items():
            with saved.open("QuietUse/" + name) as member:
                require(hashlib.file_digest(member, "sha256").hexdigest() == digest, f"Archive mismatch {name}")
    print(f"Verified {len(files)} files in {target.name}", flush=True)
    return f"{sha(target)}  {target.name}\n"


def runtime(out, app, local):
    zip_path = local or (out / (NODE_NAME + ".zip"))
    if local is None:
        url = f"https://nodejs.org/dist/v{NODE_VERSION}/{NODE_NAME}.zip"
        with urllib.request.urlopen(url, timeout=90) as source, zip_path.open("xb") as target:
            shutil.copyfileobj(source, target)
    require(sha(zip_path) == NODE_SHA256, "Unexpected Node archive checksum")
    dest = app / "runtime"
    dest.mkdir()
    with zipfile.ZipFile(zip_path) as source:
        for member, file in (("node.exe", "node.exe"), ("LICENSE", "LICENSE.txt")):
            with source.open(f"{NODE_NAME}/{member}") as stream, (dest / file).open("xb") as target:
                shutil.copyfileobj(stream, target)
    node = dest / "node.exe"
    require(sha(node) == EXE_SHA256, "Unexpected runtime checksum")
    return node


def build():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("out", type=Path, help="A new output directory")
    p.add_argument("--node-zip", type=Path, help=f"Cached {NODE_NAME}.zip")
    args = p.parse_args()
    require(sys.version_info >= (3, 11) and sys.platform == "win32", "Use Windows x64 and Python 3.11+")
    pkg = json.loads((ROOT / "package.json").read_text("utf-8"))
    require(pkg.get("name") == "quiet-use", "Run in the standalone source tree")
    node, npm = shutil.which("node.exe"), shutil.which("npm.cmd")
    require(node and npm, "Install Node.js 24 and npm for development")
    preferred = os.environ.get("STARPORT_TEST_BROWSER")
    browsers = [preferred] if preferred else [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    ]
    browser = next((item for item in browsers if Path(item).is_file()), None)
    require(browser, "Install Edge or Chrome, or set STARPORT_TEST_BROWSER to a local browser executable")
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=False)
    run = subprocess.run
    app = out / "QuietUse"
    run([node, "apps/background-agent/assemble.mjs", str(app)], cwd=ROOT, check=True)
    require(json.loads((app / "package.json").read_text("utf-8")) == pkg,
            "Manifest differs from the exported metadata. Reconcile versions and dependencies first.")
    name = "QuietUse-" + pkg["version"]
    source = archive(app, out / f"{name}-src.zip")
    runtime_exe = runtime(out, app, args.node_zip)
    # npm includes an optional WASM fallback alongside the native library.
    # Stage only Windows x64 for the portable build. Keep the source lock intact.
    deps = out / "dependency-staging"
    deps.mkdir()
    for filename in ("package.json", "package-lock.json"):
        shutil.copyfile(app / filename, deps / filename)
    run([npm, "ci", "--ignore-scripts", "--omit=dev", "--no-audit", "--no-fund", "--no-bin-links"],
        cwd=deps, check=True)
    modules = deps / "node_modules"
    inspect_tree(modules)
    require((modules / "@img/sharp-win32-x64/versions.json").is_file(), "Missing sharp for Windows x64")

    # npm 11 releases differ in whether they leave the two WASM-only
    # dependencies installed on Windows. Detect lockfile changes before
    # excluding them so a new native dependency cannot be silently dropped.
    lock = json.loads((app / "package-lock.json").read_text("utf-8"))["packages"]
    wasm_deps = {"@emnapi/runtime": "@img/sharp-wasm32", "tslib": "@emnapi/runtime"}
    for path, item in lock.items():
        for kind in ("dependencies", "optionalDependencies", "peerDependencies"):
            for dep_name in item.get(kind, {}):
                if dep_name in wasm_deps:
                    require(path == "node_modules/" + wasm_deps[dep_name],
                            f"Check native use of {dep_name} in {path or 'root'}")

    def skip(directory, _names):
        if Path(directory) == modules / "@img":
            return {"sharp-wasm32"}
        if Path(directory) == modules / "@emnapi":
            return {"runtime"}
        return {".package-lock.json", "tslib"} if Path(directory) == modules else set()

    shutil.copytree(modules, app / "node_modules", ignore=skip)
    run([runtime_exe, "--input-type=module", "-e",
         "import {writeDependencyNotices} from './scripts/release/dependency-notices.mjs';"
         "writeDependencyNotices(process.cwd(),{includeNpm:false});"], cwd=app, check=True)
    for dep in json.loads((app / "DEPENDENCY-LICENSES.json").read_text("utf-8")):
        require(lock[dep["path"]]["version"] == dep["version"], "Unexpected package version")
    run([runtime_exe, "apps/background-agent/start.mjs", "--check"], cwd=app, check=True)
    run([runtime_exe, "--test", "tests/background-agent.test.mjs", "tests/background-browser.test.mjs",
         "tests/background-start.test.mjs"], cwd=app, check=True,
        env={**os.environ, "STARPORT_TEST_BROWSER": browser})
    portable = archive(app, out / f"{name}-win-x64.zip")
    (out / "SHA256SUMS").write_text(source + portable, encoding="utf-8", newline="\n")
    print(source + portable, end="")


if __name__ == "__main__":
    build()
