export function deferred() {
  if (typeof Promise.withResolvers === 'function') return Promise.withResolvers();
  let resolve, reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

export function requestLifetime(ms, ...parents) {
  parents = parents.filter(Boolean);
  const controller = new AbortController();
  const abort = event => { controller.abort(event.target.reason); dispose(); };
  const timer = setTimeout(() => {
    controller.abort(new DOMException('The operation timed out', 'TimeoutError'));
    dispose();
  }, ms);
  function dispose() {
    clearTimeout(timer);
    for (const parent of parents) parent.removeEventListener('abort', abort);
  }
  const canceled = parents.find(parent => parent.aborted);
  if (canceled) abort({ target: canceled });
  else for (const parent of parents) parent.addEventListener('abort', abort, { once: true });
  return { signal: controller.signal, dispose };
}

export async function untilAbort(signal, run) {
  signal.throwIfAborted();
  let cancel;
  const aborted = new Promise((_, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    return await Promise.race([Promise.resolve().then(() => {
      signal.throwIfAborted();
      return run();
    }), aborted]);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
