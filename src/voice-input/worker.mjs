// Runs only in a short-lived child. Use the pinned N-API binding directly.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

// Sherpa accepts pre-tokenized phrases starting with a SentencePiece word marker.
// X-ASR uses a word marker per Han character and a single marker per Latin word.
export function encodeWords(words, tokens) {
  const pieces = new Set(tokens.split(/\r?\n/).map(line => line.split(' ')[0]));
  const unique = new Set();
  for (const phrase of new Set(words.flatMap(word => [word, word.toLowerCase()]))) {
    const parts = phrase.match(/\p{Script=Han}|[a-zA-Z]+|\d+/gu) || [];
    const result = [];
    for (const part of parts) {
      let left = '▁' + part;
      while (left.length) {
        let end = left.length;
        while (end && !pieces.has(left.slice(0, end))) end--;
        if (!end) break;
        result.push(left.slice(0, end));
        left = left.slice(end);
      }
      if (left) { result.length = 0; break; }
    }
    if (result.length > 0 && result.length <= 32 && result[0].startsWith('▁')) unique.add(result.join(' '));
  }
  return [...unique].join('\n');
}

function createEngine(dir, words, file) {
  const lib = createRequire(import.meta.url)(join(dir, 'sherpa-onnx.node'));
  const tokens = join(dir, 'tokens.txt');
  const hints = encodeWords(words, readFileSync(tokens, 'utf8'));
  let recognizer, stream, committed = '';
  if (hints) writeFileSync(file, hints + '\n', { mode: 0o600, flag: 'wx' });
  try {
    recognizer = lib.createOnlineRecognizer({
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: { transducer: {
        encoder: join(dir, 'encoder.int8.onnx'), decoder: join(dir, 'decoder.onnx'), joiner: join(dir, 'joiner.int8.onnx'),
      }, tokens, provider: 'cpu', numThreads: 2, debug: false },
      enableEndpoint: true, rule1MinTrailingSilence: 2.4, rule2MinTrailingSilence: 1.1, rule3MinUtteranceLength: 45,
      decodingMethod: hints ? 'modified_beam_search' : 'greedy_search', maxActivePaths: 4,
      ...(hints && { hotwordsFile: file, hotwordsScore: 1.35 }),
    });
  } finally { if (hints) unlinkSync(file); }
  function result() {
    return JSON.parse(lib.getOnlineStreamResultAsJson(recognizer, stream)).text?.trim() || '';
  }
  function accept(samples, final = false) {
    lib.acceptWaveformOnline(stream, { samples, sampleRate: 16000 });
    if (final) lib.inputFinished(stream);
    while (lib.isOnlineStreamReady(recognizer, stream)) {
      lib.decodeOnlineStream(recognizer, stream);
      if (!final && lib.isEndpoint(recognizer, stream)) {
        const part = result();
        if (part) committed += part + '\n';
        lib.reset(recognizer, stream);
      }
    }
  }
  return {
    start() { stream = lib.createOnlineStream(recognizer); committed = ''; },
    push(pcm) {
      const samples = new Float32Array(pcm.length / 2);
      for (let i = 0; i < samples.length; i++) samples[i] = pcm.readInt16LE(i * 2) / 32768;
      accept(samples);
      return committed + result();
    },
    finish() {
      // Flush the right context, even when the key is released on the last syllable.
      accept(new Float32Array(17600), true);
      const text = (committed + result()).trim();
      stream = undefined;
      committed = '';
      return text;
    },
  };
}

if (process.send && process.argv[1] === import.meta.filename) {
  let engine;
  process.on('disconnect', () => process.exit(0));
  process.on('message', request => {
    try {
      let text = '';
      if (request.op === 'start') {
        engine ??= createEngine(request.dir, request.words, request.file);
        engine.start();
      } else if (request.op === 'audio') text = engine.push(request.audio);
      else if (request.op === 'finish') text = engine.finish();
      else throw Error('invalid');
      process.send({ seq: request.seq, text });
    } catch { process.exit(1); }
  });
}
