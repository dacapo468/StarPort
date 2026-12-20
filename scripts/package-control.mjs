import { mkdirSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { dirname, join, parse, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { appRoot, dataDirectory, installedRelease } from '../src/install-layout.mjs';
import { acquireRestartLock, canRestart, readHubSnapshot, stopServer } from './restart-when-idle.mjs';
import { replaceData } from './package-data.mjs';

function configuration(data) {
  try { return JSON.parse(readFileSync(join(data, 'server.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
}

function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code !== 'ESRCH') throw error; return false; }
}

async function stopInstalled(data, root) {
  const config = configuration(data);
  if (!config) return;
  if (!Number.isSafeInteger(config.pid) || config.pid < 1) throw Error('Invalid Starport server record.');
  if (!alive(config.pid)) return;
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65534 ||
      typeof config.root !== 'string' || resolve(config.root) !== root) {
    throw Error('Another program or Starport installation is using this data directory.');
  }
  const snapshot = await readHubSnapshot(`http://127.0.0.1:${config.port}`, root);
  if (!canRestart(snapshot, root)) throw Error('Starport is busy. Wait for conversations and workflows to finish, then try again. / 星港正在运行任务，请等待完成后重试。');
  await stopServer(config.pid, { data, root, port: config.port, gracefulOnly: true });
}

async function main() {
  const [operation, input] = process.argv.slice(2);
  if (!installedRelease()) throw Error('This command requires an installed Starport release.');
  const data = dataDirectory();
  if (data === parse(data).root || appRoot === data || appRoot.startsWith(data + (process.platform === 'win32' ? '\\' : '/'))) {
    throw Error('Invalid Starport data directory.');
  }
  if (!['stop', 'purge', 'import-data', 'restore-data'].includes(operation)) {
    throw Error('Usage: package-control.mjs stop | purge | import-data <old .data> | restore-data <backup>');
  }
  if (!existsSync(data) && ['stop', 'purge'].includes(operation)) return;
  if (operation === 'import-data' && input) {
    const source = configuration(resolve(input));
    if (source && alive(source.pid)) throw Error('Stop the source Starport instance before importing its data.');
  }
  const lockDir = dirname(data);
  mkdirSync(lockDir, { recursive: true });
  const lockName = `.${parse(data).base}.starport-maintenance.lock`;
  const deadline = Date.now() + (operation === 'stop' && process.platform === 'win32' ? 18000 : 0);
  let release = await acquireRestartLock(lockDir, { lockName });
  while (!release && Date.now() < deadline) {
    await delay(200);
    release = await acquireRestartLock(lockDir, { lockName });
  }
  if (!release) throw Error('Starport startup or maintenance is already in progress. Try again in a moment.');
  try {
    await stopInstalled(data, appRoot);
    if (operation === 'purge') {
      if (!existsSync(join(data, 'hub.sqlite'))) throw Error('Refusing to purge a directory that does not contain a Starport database.');
      rmSync(data, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    } else if (operation.endsWith('-data')) {
      if (!input) throw Error('Provide the path to the Starport data directory or backup.');
      const previous = replaceData(data, input, { restore: operation === 'restore-data' });
      if (previous) console.log(`Previous data saved at ${previous}`);
    }
  } finally { await release(); }
}

await main().catch(error => { console.error(error.message); process.exitCode = 1; });
