// The Little Planet music controls and playback share the always-on library.
export const name = 'music';
export const meta = {
  title: '音乐播放器',
  description: '在对话顶栏显示音乐播放器入口。',
  optional: true,
  defaultEnabled: true
};
export const inject = ['ui'];

export function apply(ctx) {
  ctx.effect(() => ctx.ui.register({ id: name, title: meta.title }), 'music player toolbar');
}
