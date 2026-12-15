import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';

const schemaFile = 'package-schema.json';
const transient = new Set(['server.json', 'idle-restart.lock', 'package-launch.lock', 'subagent-update.json',
  'backups', 'runtime', 'webview2-window', 'edge-window', 'browser-window', 'windows-app', 'dependencies.sha256']);
const persistent = name => !transient.has(name) && !name.endsWith('.log');

function copyData(source, destination) {
  cpSync(source, destination, {
    recursive: true, verbatimSymlinks: true,
    filter(file) {
      const [top] = relative(source, file).split(sep);
      return persistent(top);
    },
  });
}

export function beforeSchemaChange(data, schema) {
  const marker = join(data, schemaFile);
  const previous = existsSync(marker) ? JSON.parse(readFileSync(marker, 'utf8')).schema : 0;
  if (!Number.isSafeInteger(previous) || previous < 0 || previous > schema) {
    throw Error('This data requires a newer version of Starport. Restore a compatible backup to roll back.');
  }
  if (previous === schema || !existsSync(join(data, 'hub.sqlite'))) return;
  const dir = join(data, 'backups');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = join(dir, `schema-${previous}-to-${schema}-${randomUUID()}`);
  const stage = mkdtempSync(join(dirname(data), '.starport-backup-'));
  try {
    copyData(data, stage);
    renameSync(stage, target);
  } finally { rmSync(stage, { recursive: true, force: true }); }
  return target;
}

export function markSchema(data, schema) {
  const marker = join(data, schemaFile);
  const stage = marker + '.' + process.pid;
  writeFileSync(stage, JSON.stringify({ schema }), { mode: 0o600 });
  renameSync(stage, marker);
}

export function replaceData(data, input, { restore = false } = {}) {
  const source = resolve(input);
  if (!existsSync(join(source, 'hub.sqlite'))) throw Error('Choose a Starport data directory containing hub.sqlite.');
  const parent = dirname(data);
  mkdirSync(parent, { recursive: true });
  if (!restore && existsSync(data) && readdirSync(data).length) {
    throw Error('Import requires an empty destination. Set HARNESS_HUB_DATA to a new folder.');
  }
  const stage = mkdtempSync(join(parent, '.starport-data-'));
  const previous = join(parent, `${basename(data)}-previous-${randomUUID()}`);
  const movedOld = [], movedNew = [];
  let keepStage = false;
  try {
    copyData(source, stage);
    mkdirSync(data, { recursive: true, mode: 0o700 });
    const current = readdirSync(data).filter(persistent);
    if (current.length) mkdirSync(previous, { mode: 0o700 });
    try {
      // An idle database can be restored even if WebView2 still has its profile open.
      for (const name of current) {
        renameSync(join(data, name), join(previous, name));
        movedOld.push(name);
      }
      for (const name of readdirSync(stage)) {
        renameSync(join(stage, name), join(data, name));
        movedNew.push(name);
      }
    }
    catch (error) {
      try {
        for (const name of movedNew.reverse()) renameSync(join(data, name), join(stage, name));
        for (const name of movedOld.reverse()) renameSync(join(previous, name), join(data, name));
        if (current.length) rmSync(previous, { recursive: true, force: true });
      } catch (rollback) {
        keepStage = true;
        throw new Error(`Restore was interrupted. Keep the recovery directories ${previous} and ${stage}.`, { cause: rollback });
      }
      throw error;
    }
    return current.length ? previous : null;
  } finally { if (!keepStage) rmSync(stage, { recursive: true, force: true }); }
}
