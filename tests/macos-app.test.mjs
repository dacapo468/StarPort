import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findMacApp } from '../scripts/macos-app.mjs';

test('native launcher only reuses an app for this checkout and port', () => {
  const root = mkdtempSync(join(tmpdir(), 'starport-native-detection-'));
  const previousData = process.env.HARNESS_HUB_DATA;
  delete process.env.HARNESS_HUB_DATA;
  try {
    const app = join(root, '星港.app'), resources = join(app, 'Contents/Resources');
    mkdirSync(resources, { recursive: true }); mkdirSync(join(app, 'Contents/MacOS'));
    const file = join(resources, 'starport-config.json');
    writeFileSync(file, JSON.stringify({ root, port: 3210 }));
    assert.equal(findMacApp(root, { candidates: [app] }), null, 'unfinished bundle is not launchable');
    writeFileSync(join(app, 'Contents/MacOS/StarPort'), 'native binary');
    assert.equal(findMacApp(root, { candidates: [app] }), app);
    assert.equal(findMacApp(join(root, 'other'), { candidates: [app] }), null, 'another checkout must not expose its data');
    assert.equal(findMacApp(root, { port: 3211, candidates: [app] }), null);
    assert.equal(findMacApp(root, { dataDir: join(root, 'other-data'), candidates: [app] }), null);
    writeFileSync(file, JSON.stringify({ root, port: 3210, environment: { HARNESS_HUB_DATA: join(root, 'other-data') } }));
    assert.equal(findMacApp(root, { candidates: [app], dataDir: join(root, 'other-data') }), app);
    writeFileSync(file, '{broken');
    assert.equal(findMacApp(root, { candidates: [app] }), null);
  } finally {
    if (previousData === undefined) delete process.env.HARNESS_HUB_DATA;
    else process.env.HARNESS_HUB_DATA = previousData;
    rmSync(root, { recursive: true });
  }
});

test('native desktop alias resolves to the app and preserves existing items', { skip: process.platform !== 'darwin' }, () => {
  const root = mkdtempSync(join(tmpdir(), 'starport-desktop-alias-'));
  try {
    const source = fileURLToPath(new URL('../scripts/macos/StarPort.swift', import.meta.url));
    for (const arch of ['arm64', 'x86_64']) {
      execFileSync('xcrun', ['swiftc', '-typecheck', '-target', `${arch}-apple-macos14.0`, source], { timeout: 60_000 });
    }

    const swift = readFileSync(source, 'utf8');
    const launch = swift.lastIndexOf('\nlet app = NSApplication.shared');
    assert.notEqual(launch, -1, 'native launch entry point is present');
    const harness = join(root, 'AliasTest.swift');
    // Exercise the production helper without launching the app or touching the real Desktop.
    writeFileSync(harness, swift.slice(0, launch) + `

let files = FileManager.default
let root = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let target = root.appendingPathComponent("测试 Starport.app", isDirectory: true)
let desktop = root.appendingPathComponent("Desktop", isDirectory: true)
try files.createDirectory(at: target, withIntermediateDirectories: false)
try files.createDirectory(at: desktop, withIntermediateDirectories: false)
let entry = desktop.appendingPathComponent(DesktopAlias.name)

func assertCollision() throws {
    do {
        try DesktopAlias.create(for: target, in: desktop)
        fatalError("Replaced an existing Desktop item")
    } catch let error as POSIXError where error.code == .EEXIST {}
    let names = try files.contentsOfDirectory(atPath: desktop.path)
    precondition(names == [DesktopAlias.name], "Staging directory was left behind")
}

try DesktopAlias.create(for: target, in: desktop)
let resolved = try URL(resolvingAliasFileAt: entry, options: .withoutUI)
precondition(resolved.resolvingSymlinksInPath().path == target.resolvingSymlinksInPath().path)
let originalAlias = try Data(contentsOf: entry)
try assertCollision()
let keptAlias = try Data(contentsOf: entry)
precondition(keptAlias == originalAlias)
try files.removeItem(at: entry)

let personalFile = Data("keep this".utf8)
try personalFile.write(to: entry)
try assertCollision()
let keptFile = try Data(contentsOf: entry)
precondition(keptFile == personalFile)
try files.removeItem(at: entry)

let missing = root.appendingPathComponent("missing")
try files.createSymbolicLink(at: entry, withDestinationURL: missing)
try assertCollision()
let keptLink = try files.destinationOfSymbolicLink(atPath: entry.path)
precondition(keptLink == missing.path)
try files.removeItem(at: entry)

try files.createDirectory(at: entry, withIntermediateDirectories: false)
try assertCollision()
let item = try entry.resourceValues(forKeys: [.isDirectoryKey])
precondition(item.isDirectory == true)
`);
    const binary = join(root, 'AliasTest');
    const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
    execFileSync('xcrun', ['swiftc', '-target', `${arch}-apple-macos14.0`, harness, '-o', binary], { timeout: 60_000 });
    execFileSync(binary, [root], { timeout: 10_000 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
