import { localSpeech } from '../voice-input/engine.mjs';
import { voiceAssets } from '../voice-input/assets.mjs';
import { join } from 'node:path';

export const name = 'voice-input';
export const meta = {
  optional: true, title: '离线语音输入',
  description: '在自己的电脑上实时识别中英文。首次使用时按需下载引擎和模型。',
};
export const inject = ['pluginDataDir', 'voice'];

export function apply(ctx) {
  ctx.effect(() => {
    const root = ctx.pluginDataDir(name);
    const { localDir, verifyPackage } = ctx.voice;
    const local = process.env.STARPORT_VOICE_ARCHIVES || (localDir && join(localDir, 'voice'));
    const engine = localSpeech(root, { verifyPackage, assets: voiceAssets(root, { local }) });
    const detach = ctx.voice.attach(engine);
    return async () => { detach(); await engine.close(); };
  });
}
