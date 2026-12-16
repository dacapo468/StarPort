import { join } from 'node:path';
import { createAce } from './engines/ace-music.mjs';
import { createOllama } from './engines/ollama.mjs';
import { createHardware } from './hardware.mjs';
import { createJobs } from './jobs.mjs';
import { createModelRoutes } from './routes.mjs';

export { modelManagerPrefix } from './routes.mjs';

export const hubShutdownMs = 8000;

export function createModelManager({ root, store, registry, activeModels, options = {} }) {
  const jobs = createJobs(options.jobs);
  const ollama = createOllama({ registry, jobs, activeModels, ...options.ollama });
  const ace = createAce({ store, jobs, suggested: join(root, '..', 'ACE-Music'), ...options.ace });
  const engines = new Map([['ollama', ollama], ['ace-music', ace]]);
  const hardware = createHardware(options.hardware);
  const cli = async refresh => (await (registry.listCli?.(refresh) ?? registry.list(refresh, { cliOnly: true }))).filter(provider =>
    provider.id !== 'ollama')
    .map(provider => ({
      id: provider.id, name: provider.name, command: provider.command || null, version: provider.version || null,
      installed: provider.status === 'check-failed' ? null : provider.installed ?? null,
      loggedIn: provider.loggedIn ?? null
    }));
  return {
    handle: createModelRoutes({ cli, hardware, engines, jobs }),
    get activeJobs() { return jobs.size + Number(ace.active !== false); },
    refreshActivity: ace.refreshActivity,
    // In-process consumers get a read-only facade. Future operations must be explicitly exposed.
    engine(id) {
      const engine = engines.get(id);
      return engine ? Object.freeze({ status: engine.status }) : null;
    },
    async close() {
      const signal = AbortSignal.timeout(hubShutdownMs - 750);
      ace.beginClose(signal);
      try { await jobs.close(signal); }
      catch (error) {
        if (!signal.aborted) throw error;
        console.warn('[Model manager] shutdown deadline reached while waiting for jobs');
      } finally { await ace.close(signal); }
    }
  };
}
