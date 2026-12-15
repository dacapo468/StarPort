export function createAssetQueue({ decode, commit, failed, concurrency = 4, backgroundConcurrency = 2, now = Date.now }) {
  const jobs = new Map();
  const loaded = new Set();
  const failures = new Map();
  let active = 0;
  let background = 0;
  let disposed = false;

  function cancel(id, job) {
    jobs.delete(id);
    job.controller.abort();
    job.resolve(false);
  }

  function start() {
    if (disposed) return;
    while (active < concurrency) {
      const job = [...jobs.values()].filter(job => !job.started)
        .sort((a, b) => b.priority - a.priority)[0];
      if (!job || (job.priority === 0 && background >= backgroundConcurrency)) return;
      job.started = true;
      void run(job, job.priority === 0);
    }
  }

  async function run(job, isBackground) {
    const { entry, controller, resolve } = job;
    const { signal } = controller;
    active++;
    if (isBackground) background++;
    try {
      const image = await decode(entry, signal);
      if (signal.aborted) return;
      commit(entry, image);
      loaded.add(entry.id);
      failures.delete(entry.id);
      resolve(true);
    } catch (error) {
      if (!signal.aborted) {
        const count = (failures.get(entry.id)?.count ?? 0) + 1;
        failures.set(entry.id, { count, until: now() + Math.min(8000, 600 * 2 ** (count - 1)) });
        failed?.(entry, error);
      }
    } finally {
      if (jobs.get(entry.id) === job) jobs.delete(entry.id);
      resolve(false);
      active--;
      if (isBackground) background--;
      start();
    }
  }

  return {
    load(entries, priority = 1) {
      if (disposed) return Promise.resolve([]);
      const completed = entries.map(entry => {
        if (loaded.has(entry.id)) return Promise.resolve(true);
        if (failures.get(entry.id)?.until > now()) return Promise.resolve(false);
        let job = jobs.get(entry.id);
        if (!job) {
          job = { entry, priority, controller: new AbortController(), started: false };
          job.promise = new Promise(resolve => { job.resolve = resolve; });
          jobs.set(entry.id, job);
        }
        job.priority = Math.max(job.priority, priority);
        return job.promise;
      });
      start();
      return Promise.all(completed);
    },
    prioritize(ids) {
      for (const id of ids) {
        const job = jobs.get(id);
        if (job) job.priority = Math.max(2, job.priority);
      }
      start();
    },
    retryIn(id, { automatic = false } = {}) {
      const failure = failures.get(id);
      if (!failure || jobs.has(id) || (automatic && failure.count >= 4)) return null;
      return Math.max(0, failure.until - now());
    },
    resumeRetries() {
      for (const failure of failures.values()) {
        if (failure.count >= 4) failure.count = 1;
      }
    },
    retain(ids) {
      for (const [id, job] of jobs) if (!ids.has(id)) cancel(id, job);
      for (const id of loaded) if (!ids.has(id)) loaded.delete(id);
      for (const id of failures.keys()) if (!ids.has(id)) failures.delete(id);
    },
    dispose() {
      disposed = true;
      this.retain(new Set());
    },
  };
}
