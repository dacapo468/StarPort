import { randomUUID } from 'node:crypto';
import { addAbortListener } from 'node:events';

export async function withinDeadline(work, signal) {
  if (!signal) return work();
  signal.throwIfAborted();
  let subscription;
  try {
    const deadline = new Promise((_, reject) => {
      subscription = addAbortListener(signal, () => reject(signal.reason));
    });
    return await Promise.race([deadline, Promise.resolve().then(work)]);
  } finally {
    subscription[Symbol.dispose]();
  }
}

export class ModelError extends Error {
  constructor(code, status, detail) {
    super(code);
    Object.assign(this, { code, status, detail: detail.slice(0, 400) });
  }
}

export function modelError(code, status = 400, detail = '') {
  return new ModelError(code, status, detail);
}

export function createJobs({ pullLimit = 2 } = {}) {
  const active = new Map(), records = new Map();
  let closing = false;

  function start(key, kind, target, work) {
    if (closing) throw modelError('closing', 503);
    const existing = active.get(key);
    if (existing) {
      if (kind === 'pull' && existing.data.kind === kind && !existing.signal.aborted) return existing.data;
      throw modelError('job_conflict', 409);
    }
    if (kind === 'pull' && [...active.values()].filter(job => job.data.kind === kind).length >= pullLimit) {
      throw modelError('pull_limit', 429);
    }
    const controller = new AbortController(), { signal } = controller;
    const data = { id: randomUUID(), kind, target, state: 'running', startedAt: Date.now() };
    const job = { data, signal, abort: () => controller.abort() };
    active.set(key, job);
    records.set(data.id, job);
    job.done = Promise.resolve().then(() => work(signal, progress => { data.progress = progress; })).then(result => {
      if (result !== undefined) data.result = result;
      data.state = 'succeeded';
    }, error => {
      data.state = signal.aborted ? 'cancelled' : 'failed';
      if (!signal.aborted) {
        data.error = { code: error.status ? error.code : 'job_failed', detail: error.detail };
        if (typeof error.logPath === 'string') data.error.logPath = error.logPath;
        if (error.aceReason) data.error.reason = error.aceReason;
      }
    }).finally(() => {
      data.finishedAt = Date.now();
      active.delete(key);
      for (const [id, old] of records) {
        if (records.size <= 50) break;
        if (old.data.finishedAt) records.delete(id);
      }
    });
    return data;
  }

  function get(id) {
    const job = records.get(id);
    if (!job) throw modelError('job_missing', 404);
    return job;
  }

  return {
    start,
    list: () => [...records.values()].reverse().map(job => job.data),
    get: id => get(id).data,
    active: key => active.has(key),
    get size() { return active.size; },
    cancel(id) {
      const job = get(id);
      if (!['pull', 'start'].includes(job.data.kind)) throw modelError('job_not_cancellable', 409);
      if (job.data.state === 'running') {
        job.data.state = 'cancelling';
        job.abort();
      }
      return job.data;
    },
    async close(signal) {
      closing = true;
      const pending = [...active.values()];
      for (const job of pending) job.abort();
      await withinDeadline(() => Promise.all(pending.map(job => job.done)), signal);
    }
  };
}
