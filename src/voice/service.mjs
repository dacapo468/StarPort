import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { editSpeech, formatSpeech, vocabulary } from './text.mjs';
import { cloudSpeech } from './cloud.mjs';
import { archiveNames } from './archives.mjs';

const idPattern = /^[a-f0-9-]{32,40}$/;
export const recordingLimit = 600;
const maxBytes = 32000 * recordingLimit;
const fail = (code, status = 400) => Object.assign(Error(code), { status, voice: true });
const ownerId = device => device ? 'mobile:' + device : 'desktop';

function decodeAudio(value) {
  if (typeof value !== 'string' || !value.length || value.length > 86000 || value.length % 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw fail('voice_frame');
  const pcm = Buffer.from(value, 'base64');
  if (!pcm.length || pcm.length > 64000 || pcm.length % 2 || pcm.toString('base64') !== value) throw fail('voice_frame');
  return pcm;
}

export function createVoiceService({ workshop, workflows, store, inference, cloud = cloudSpeech(), idleMs = 30000 } = {}) {
  let engine, current, closed = false;
  const stopped = new Map();
  function targets() {
    const list = [];
    const providers = new Map();
    for (const companion of workflows?.companions() || []) {
      for (const gear of companion.gears || []) {
        const { model, service } = gear, provider = gear.provider || companion.provider;
        if (!model || !inference?.supports(provider)) continue;
        if (!providers.has(provider)) providers.set(provider, inference.configured?.(provider) ?? true);
        if (!providers.get(provider) || provider === 'deepseek' &&
            !['deepseek-account', 'deepseek-official'].includes(service)) continue;
        // Consent follows this exact destination. A changed gear needs a new selection.
        const id = createHash('sha256').update(JSON.stringify([companion.id, gear.id, provider, service, model])).digest('hex');
        const preset = gear.name && gear.name !== model ? companion.name + ' / ' + gear.name : companion.name;
        list.push({ id, provider, model, service, label: model + ' (' + provider + ') · ' + preset });
      }
    }
    return list;
  }
  function reset(record, cancel) {
    if (!record || current !== record) return;
    clearTimeout(record.timer);
    current = null;
    record.stop.abort();
    record.chunks.length = 0;
    if (cancel && !record.cloud) record.engine?.cancel();
  }
  function expire(record, ms = idleMs) {
    clearTimeout(record.timer);
    record.timer = setTimeout(() => reset(record, true), ms);
    record.timer.unref();
  }
  function ensure(record) {
    if (record !== current || record.stop.signal.aborted) throw fail('voice_expired', 409);
  }
  async function begin(input, owner, mobile, signal) {
    if (signal?.aborted) throw fail('voice_expired', 409);
    if (typeof input.id !== 'string' || !idPattern.test(input.id) || typeof input.custom !== 'string' || input.custom.length > 3000 ||
        !['offline', 'cloud'].includes(input.source)) throw fail('voice_request');
    if (stopped.has(owner + '/' + input.id)) throw fail('voice_expired', 409);
    if (current) throw fail('voice_busy', 409);
    const useCloud = input.source === 'cloud';
    if (useCloud && (mobile || !cloud.available || input.cloudConsent !== true)) throw fail('voice_cloud', 403);
    if (!useCloud && !engine) throw fail('voice_setup', 409);
    if (mobile && input.target) throw fail('voice_desktop', 403);
    // The automatic vocabulary is local to this computer, never a cloud prompt.
    const words = vocabulary({ custom: input.custom, companions: workflows?.companions(),
      workflows: workflows?.workflows(), projects: store?.workbench?.list() });
    const record = current = { id: input.id, owner, engine, cloud: useCloud, words, stop: new AbortController(),
      chunks: [], bytes: 0, seq: 0, pending: true, started: Date.now() };
    const abort = () => reset(record, true);
    signal?.addEventListener('abort', abort, { once: true });
    expire(record, 60000);
    try {
      if (!useCloud) {
        const status = await engine.assets.status();
        ensure(record);
        if (!status.ready) throw fail('voice_setup', 409);
        await record.engine.start(words);
      }
      ensure(record);
      expire(record);
      record.pending = false;
      return { ready: true };
    } catch (e) { reset(record, true); throw e; }
    finally { signal?.removeEventListener('abort', abort); }
  }
  async function handle(action, input, { device, signal, plugins } = {}) {
    const mobile = !!device, owner = ownerId(device);
    if (closed) throw fail('voice_expired', 503);
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail('voice_request');
    if (action === 'status') {
      const model = await engine?.assets.status();
      const active = !!engine;
      const plugin = plugins?.listCatalog().plugins.find(p => p.id === 'voice-input');
      const listing = workshop?.get?.('voice-input');
      return { mobile, active, model, limit: recordingLimit,
        ...(!mobile && { archives: archiveNames(), recording: !!current, installed: active || !!plugin, available: listing?.source === 'official',
          cloud: cloud.available, ...(input.targets === true && { targets: targets().map(({ id, label }) => ({ id, label })) }) }) };
    }
    if (['install', 'abort-install', 'remove'].includes(action)) {
      if (mobile) throw fail('voice_desktop', 403);
      if (current) throw fail('voice_busy', 409);
      if (!engine) throw fail('voice_setup', 409);
      if (action === 'install') engine.assets.start();
      if (action === 'abort-install') await engine.assets.cancel();
      if (action === 'remove') { engine.cancel(); await engine.assets.remove(); }
      return { ok: true };
    }
    if (action === 'start') return begin(input, owner, mobile, signal);
    if (typeof input.id !== 'string' || !idPattern.test(input.id)) throw fail('voice_request');
    const record = current;
    const mine = record && record.owner === owner && record.id === input.id;
    if (action === 'cancel') {
      if (mine) reset(record, true);
      // Esc can overtake a slow initial POST. Never restart a cancelled request.
      if (stopped.size >= 128) stopped.delete(stopped.keys().next().value);
      stopped.set(owner + '/' + input.id, true);
      return { ok: true };
    }
    if (!mine) throw fail('voice_expired', 409);
    if (record.pending || record.seq !== input.seq) throw fail('voice_frame', 409);
    if (!['audio', 'finish'].includes(action)) throw fail('voice_request');
    record.pending = true;
    expire(record, 65000);
    const abort = () => reset(record, true);
    signal?.addEventListener('abort', abort, { once: true });
    try {
      if (signal?.aborted) throw fail('voice_expired', 409);
      if (action === 'audio') {
        const bytes = decodeAudio(input.pcm);
        record.bytes += bytes.length;
        if (record.bytes > maxBytes || record.seq >= recordingLimit * 15 ||
            Date.now() - record.started > (recordingLimit + 90) * 1000) throw fail('voice_limit', 413);
        record.seq++;
        let text = '';
        if (record.cloud) record.chunks.push(bytes);
        else text = await record.engine.push(bytes);
        ensure(record);
        expire(record);
        return { partial: formatSpeech(text, record.words, false) };
      }
      if (mobile && input.target) throw fail('voice_desktop', 403);
      let text;
      if (!record.bytes) { reset(record, true); return { original: '', text: '' }; }
      if (record.cloud) {
        try { text = await cloud.transcribe(record.chunks, record.bytes, record.stop.signal); }
        catch { throw fail('voice_cloud', 502); }
      } else text = await record.engine.finish();
      ensure(record);
      const original = formatSpeech(text, record.words);
      const target = input.smart === true && input.target ? targets().find(item => item.id === input.target) : null;
      const edited = input.smart === true && original ? await editSpeech(original, {
        target, inference, signal: record.stop.signal, words: record.words,
      }) : { text: original, editor: 'literal' };
      if (input.smart === true && input.target && !target) edited.editor = 'fallback';
      ensure(record);
      reset(record, false);
      return { original, ...edited };
    } catch (e) {
      reset(record, true);
      throw e;
    } finally {
      record.pending = false;
      signal?.removeEventListener('abort', abort);
    }
  }
  return {
    // This location is for hash-checked model archives only. It cannot add
    // catalog entries or change how Workshop installs a signed plugin.
    localDir: workshop?.sources?.localDir || (workshop?.root && join(workshop.root,
      ...(workshop.managed ? [] : ['output']), 'StarPort-Workshop')),
    async verifyPackage() {
      if (!workshop?.managed) return;
      const record = workshop.records.get('voice-input');
      if (record?.source !== 'official') throw fail('voice_integrity', 422);
      await workshop.verifyPlugin(record);
    },
    get busy() { return !!current || !!engine?.assets.busy; },
    attach(instance) {
      if (closed || engine) throw fail('voice_busy', 409);
      engine = instance;
      return () => {
        if (engine === instance) {
          if (current?.engine === instance && !current.cloud) reset(current, true);
          engine = null;
        }
      };
    },
    async request(action, input, options) {
      try { return await handle(action, input, options); }
      catch (e) {
        if (e?.voice) throw e;
        if (e?.code === 'voice_integrity') throw fail('voice_integrity', 422);
        throw fail('voice_engine', 503);
      }
    },
    close() { closed = true; reset(current, true); },
  };
}
