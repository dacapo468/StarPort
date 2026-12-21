export const version = '2.0.4';
export const model = 'sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05';

export function archiveNames(platform = process.platform, arch = process.arch) {
  const target = (platform === 'win32' ? 'win' : platform) + '-' + arch;
  if (!/^(?:win|darwin|linux)-(?:x64|arm64)$/.test(target)) return [];
  return ['sherpa-onnx-' + target + '-' + version + '.tgz', model + '.tar.bz2'];
}
