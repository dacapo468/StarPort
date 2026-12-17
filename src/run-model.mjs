const nonblank = value => typeof value === 'string' && !!value.trim();

export function hasGearModel(gear, fallbackProvider) {
  return nonblank(gear?.model) && ((gear.provider || fallbackProvider) !== 'deepseek' || nonblank(gear.service));
}

export function requireSelectedModel(provider, options) {
  if (!nonblank(options?.model) || (provider === 'deepseek' && !nonblank(options?.provider))) {
    throw Object.assign(new Error('请选择模型'), { status: 409, code: 'model_required' });
  }
}
