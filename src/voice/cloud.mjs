// Desktop opt-in only. Credentials stay on the host. Never forward vocabulary,
// project names or a whole conversation along with a recording.
export function wavHeader(size) {
  const h = Buffer.alloc(44);
  h.write('RIFF'); h.writeUInt32LE(36 + size, 4);
  h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(size, 40);
  return h;
}

export function cloudSpeech({ key = process.env.STARPORT_VOICE_OPENAI_API_KEY?.trim(), fetcher = fetch } = {}) {
  return {
    available: !!key,
    async transcribe(chunks, size, signal) {
      if (!key || !size || size > 32000 * 600) throw Error('voice_cloud');
      const form = new FormData();
      form.set('file', new Blob([wavHeader(size), ...chunks], { type: 'audio/wav' }), 'speech.wav');
      form.set('model', 'gpt-transcribe');
      const r = await fetcher('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
        headers: { Authorization: 'Bearer ' + key }, body: form, redirect: 'error',
      });
      if (!r.ok) { await r.body?.cancel(); throw Error('voice_cloud'); }
      const { text } = await r.json();
      if (typeof text !== 'string' || text.length > 50000) throw Error('voice_cloud');
      return text;
    },
  };
}
