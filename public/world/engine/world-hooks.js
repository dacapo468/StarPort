const text = value => typeof value === 'string' && !!value.trim() && [...value].length <= 48;
const between = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
const shape = (value, validators) => value && typeof value === 'object' &&
  Object.keys(value).length === Object.keys(validators).length &&
  Object.entries(validators).every(([key, valid]) => Object.hasOwn(value, key) && valid(value[key]));
const duration = value => between(value, .1, 4);
const validators = {
  nudgeReaction: { text, duration, jump: value => typeof value === 'boolean' },
  bubble: { text, duration, tone: value => ['soft', 'busy', 'playful'].includes(value) },
  voiceProfile: { pitchScale: value => between(value, .5, 2), cadence: value => between(value, .09, .22),
    waveform: value => ['sine', 'triangle', 'square', 'sawtooth'].includes(value) },
};

export function companionIdentity(actor) {
  const id = actor.resident?.companionId;
  const companionId = typeof id === 'string' && id.trim() ? id : null;
  const customId = companionId && !companionId.startsWith('default_') ? companionId : null;
  return { companionId, actorId: actor.id,
    identityKey: actor.identityKey ?? customId ?? actor.rigBase ?? actor.spriteSet?.idle ?? companionId ?? actor.id };
}

export function createWorldHooks() {
  const resolvers = new Map();
  const events = new EventTarget();
  return {
    events,
    emit(name, detail) { events.dispatchEvent(new CustomEvent(name, { detail: Object.freeze({ ...detail }) })); },
    // Resolvers run within the current simulation tick and return synchronous values.
    registerResolver(name, fn) {
      if (!Object.hasOwn(validators, name) || typeof fn !== 'function') return () => {};
      resolvers.set(name, fn);
      return () => { if (resolvers.get(name) === fn) resolvers.delete(name); };
    },
    resolve(name, context, fallback) {
      try {
        const value = resolvers.get(name)?.(Object.freeze({ ...context }));
        if (typeof value?.then === 'function') {
          void Promise.resolve(value).catch(() => {});
          return fallback;
        }
        if (value && shape(value, validators[name])) return Object.freeze({ ...value });
      } catch {}
      return fallback;
    },
  };
}
