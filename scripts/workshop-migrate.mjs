// Also runs with the previous installation's bundled Node BEFORE Inno copies
// files. Use built-ins only. Old code is read as bytes, never imported here.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync,
  rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key =>
    JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
function checkDirectory(parent, name, create = true) {
  const dir = join(parent, name);
  if (create && !existsSync(dir)) mkdirSync(dir, { mode: 0o700 });
  const info = lstatSync(dir);
  if (info.isSymbolicLink() || !info.isDirectory() || relative(realpathSync(parent), realpathSync(dir)) !== name)
    throw Error('Unexpected migration directory.');
  return dir;
}
function safeRead(root, name) {
  const path = join(root, name);
  if (!existsSync(path)) return null;
  const info = lstatSync(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 40 * 1024 * 1024 ||
      relative(realpathSync(root), realpathSync(path)).replaceAll('\\', '/') !== name) return null;
  return readFileSync(path);
}
function legacyBytes(bytes, hash, name) {
  if (!bytes || sha(bytes) === hash) return bytes;
  if (name.endsWith('.ps1')) {
    const crlf = Buffer.from(bytes.toString('utf8').replace(/\r?\n/g, '\r\n'));
    if (sha(crlf) === hash) return crlf;
  }
  return null;
}
// An install may stop between writing a pointer and copying the new runtime.
// Never rely on a pointer alone to decide if an original file is disposable.
function complete(parent, { item, manifest }) {
  const root = checkDirectory(parent, item.version, false);
  const expected = new Map(Object.entries({ ...manifest.files, 'starport.json': item.manifestSha256 }));
  const folders = [''];
  while (folders.length) {
    const folder = folders.pop();
    for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
      const path = folder + entry.name;
      if (entry.isSymbolicLink()) return false;
      if (entry.isDirectory()) {
        if (!Object.keys(manifest.files).some(name => name.startsWith(path + '/'))) return false;
        folders.push(path + '/');
        continue;
      }
      if (!entry.isFile() || !expected.has(path)) return false;
      const bytes = safeRead(root, path);
      if (!bytes || sha(bytes) !== expected.get(path)) return false;
      expected.delete(path);
    }
  }
  return expected.size === 0;
}
function migrating(pointer, item) {
  return pointer?.migrating === true && !pointer.removed && pointer.item && canonical(pointer.item) === canonical(item);
}
function dataRoot() {
  if (process.env.HARNESS_HUB_DATA) return resolve(process.env.HARNESS_HUB_DATA);
  if (process.platform === 'win32') return join(process.env.LOCALAPPDATA, 'StarPort');
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'StarPort');
  return join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'starport');
}

export function migrate(root, plan, data = dataRoot()) {
  const marker = JSON.parse(readFileSync(join(root, 'starport-release.json')));
  if (marker.app !== 'StarPort') throw Error('Unrecognized application.');
  if (marker.workshop === 1) return { migrated: 0, skipped: 0, files: {} };
  if (!Object.hasOwn(plan.versions, marker.version))
    throw Error('No verified upgrade path for StarPort ' + marker.version + '. Install 0.3.5 first.');
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const packages = checkDirectory(data, 'packages');
  const report = { migrated: 0, skipped: 0, files: {}, verified: [] };
  const commits = [];
  for (const key of plan.versions[marker.version]) {
    const { item, manifest, inputs, patches } = plan.plans[key];
    const parent = checkDirectory(packages, item.id);
    const current = join(parent, 'current.json');
    const target = join(parent, item.version);
    // Never re-enable an uninstalled package or undo a later Workshop install.
    if (existsSync(current)) {
      const pointer = JSON.parse(safeRead(parent, 'current.json')?.toString('utf8') || 'null');
      if (!pointer || (!pointer.removed && pointer.item?.id !== item.id)) throw Error('Invalid existing installation record for ' + item.id);
      if (!migrating(pointer, item)) {
        if (pointer.migrating && pointer.item?.sha256 === item.sha256)
          throw Error('Inconsistent migration record for ' + item.id);
        report.skipped++;
        continue;
      }
      if (existsSync(target) && complete(parent, plan.plans[key])) {
        for (const [name, digest] of Object.entries(manifest.files)) {
          const input = inputs[name] || { name, digest, remove: true };
          if (input.remove) report.files[input.name] = input.digest;
        }
        report.verified.push(key);
        report.skipped++;
        continue;
      }
    }
    const stage = mkdtempSync(join(parent, '.legacy-'));
    const cleanup = {};
    try {
      const metadata = Buffer.from(canonical(manifest) + '\n');
      if (sha(metadata) !== item.manifestSha256) throw Error('Migration manifest is inconsistent.');
      for (const [name, digest] of Object.entries(manifest.files)) {
        const input = inputs[name] || { name, digest, remove: true };
        let bytes = input.name && legacyBytes(safeRead(root, input.name), input.digest, input.name);
        // The target notice is itself bound by the official signed manifest.
        // Neither program code nor artwork is eligible for this fallback.
        const notice = /^public\/world\/(?:CHARACTER-ART-LICENSE\.md|companion-portraits\/gallery\.json|(?:assets|companion-avatars)\/LICENSE\.txt)$/.test(name);
        if (!bytes && notice && plan.notices?.[digest]) bytes = Buffer.from(plan.notices[digest], 'base64');
        if (!bytes) throw Error('Missing or changed ' + item.id + ' file: ' + input.name);
        if (patches[name] && sha(bytes) !== digest) bytes = Buffer.concat(patches[name].map(part => typeof part === 'string' ?
          Buffer.from(part, 'base64') : bytes.subarray(part[0], part[0] + part[1])));
        if (sha(bytes) !== digest) throw Error('Migration file is inconsistent: ' + name);
        const dest = join(stage, name);
        mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
        writeFileSync(dest, bytes, { flag: 'wx', mode: 0o600 });
        if (input.remove) cleanup[input.name] = input.digest;
      }
      writeFileSync(join(stage, 'starport.json'), metadata, { flag: 'wx' });
      if (existsSync(target)) {
        // Preserve edits and rebuild a damaged copy from the original installer.
        if (!complete(parent, plan.plans[key])) {
          const inactive = join(parent, '.inactive-' + randomUUID());
          renameSync(target, inactive);
          try { renameSync(stage, target); }
          catch (error) { renameSync(inactive, target); throw error; }
        }
      } else renameSync(stage, target);
      commits.push({ current, item });
      report.verified.push(key);
      Object.assign(report.files, cleanup);
      report.migrated++;
    } finally {
      rmSync(stage, { recursive: true, force: true, maxRetries: 3 });
    }
  }
  // Publish no new pointer until all legacy bytes have passed validation.
  const versionFile = join(packages, 'migrated-from.json');
  if (!existsSync(versionFile)) {
    writeFileSync(versionFile, JSON.stringify({ version: marker.version }), { flag: 'wx', mode: 0o600, flush: true });
  }
  for (const { current, item } of commits) {
    const temp = current + '.' + randomUUID();
    writeFileSync(temp, JSON.stringify({ item, migrating: true }), { flag: 'wx', mode: 0o600, flush: true });
    renameSync(temp, current);
  }
  return report;
}

// Called only after the installation succeeds. Delete only known old files
// whose bytes were actually migrated. User-modified and unrelated files stay.
export function cleanup(root, plan, report, data = dataRoot()) {
  if (!report.verified?.length) return;
  const packages = checkDirectory(data, 'packages', false);
  const known = new Map();
  // Recheck every destination before unlinking even one source. Paths and
  // digests come from the trusted plan, never from an arbitrary receipt.
  for (const key of report.verified) {
    if (!Object.hasOwn(plan.plans, key)) throw Error('Unknown migration record.');
    const { item, manifest, inputs } = plan.plans[key];
    const parent = checkDirectory(packages, item.id, false);
    const pointer = JSON.parse(safeRead(parent, 'current.json')?.toString('utf8') || 'null');
    if (!migrating(pointer, item) || !complete(parent, plan.plans[key]))
      throw Error('Incomplete migration; keeping original files for ' + item.id);
    for (const [name, digest] of Object.entries(manifest.files)) {
      const input = inputs[name] || { name, digest, remove: true };
      if (!input.remove) continue;
      if (!known.has(input.name)) known.set(input.name, new Set());
      known.get(input.name).add(input.digest);
    }
  }
  for (const [name, digest] of Object.entries(report.files || {})) {
    if (known.get(name)?.has(digest) && legacyBytes(safeRead(root, name), digest, name)) unlinkSync(join(root, name));
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [action, app, recipe, receipt] = process.argv.slice(2);
  const root = resolve(app);
  const plan = JSON.parse(readFileSync(recipe, 'utf8'));
  if (action === 'prepare') {
    let report;
    try { report = migrate(root, plan); }
    catch (error) {
      if (receipt) writeFileSync(receipt + '.error', String(error.message).slice(0, 700), { mode: 0o600 });
      throw error;
    }
    if (receipt) writeFileSync(receipt, JSON.stringify(report), { mode: 0o600 });
    console.log('Carried over ' + report.migrated + ' packages. Skipped ' + report.skipped + '.');
  } else if (action === 'cleanup' && receipt) {
    cleanup(root, plan, JSON.parse(readFileSync(receipt, 'utf8')));
  } else throw Error('Unknown Workshop migration command.');
}
