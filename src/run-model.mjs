export function assertDirectTarget(expected, provider, options, companionId, gearId) {
  if (expected === undefined) return;
  const actual = { companionId: companionId ?? null, gearId: gearId ?? null, provider,
    model: options?.model || '', effort: options?.effort || '',
    service: provider === 'deepseek' ? options?.provider || '' : '' };
  if (!expected || Object.entries(actual).some(([field, value]) => expected[field] !== value))
    throw Object.assign(new Error('发送目标已变化，请确认伙伴和模型后重试。'), { status: 409 });
}

const nonblank = value => typeof value === 'string' && !!value.trim();

export function hasGearModel(gear, fallbackProvider) {
  return nonblank(gear?.model) && ((gear.provider || fallbackProvider) !== 'deepseek' || nonblank(gear.service));
}

export function requireSelectedModel(provider, options) {
  if (!nonblank(options?.model) || (provider === 'deepseek' && !nonblank(options?.provider))) {
    throw Object.assign(new Error('请选择模型'), { status: 409, code: 'model_required' });
  }
}
