import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PROVIDERS } from './providers.mjs';
import { deskOptions } from './workflows/records.mjs';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const tuning = ({ provider, model = '', effort = '', service = '' }) => ({ provider, model, effort, service });

export function createPluginAI({ store, runner, workflows, registry }) {
  async function listTargets() {
    const providers = (await registry.list()).map(({ id, name, available, installed, loggedIn, temporarilyUnavailable }) => ({
      id, name, available: Boolean(available ?? (installed && loggedIn !== false && !temporarilyUnavailable))
    }));
    const available = new Set(providers.filter(provider => provider.available).map(provider => provider.id));
    const companions = workflows.companions().map(({ id, name, avatar, avatarImage, role, gears, ...companion }) => ({
      id, name, avatar, avatarImage, role, ...tuning(companion), available: available.has(companion.provider),
      gears: gears.map(gear => ({ id: gear.id, name: gear.name, ...tuning(gear), available: available.has(gear.provider) }))
    }));
    const companion = companions.find(item => item.available && item.gears[0]?.available);
    const fallback = providers.find(item => item.available);
    const defaultTarget = companion
      ? { companionId: companion.id, gearId: companion.gears[0].id, ...tuning(companion.gears[0]) }
      : fallback ? { provider: fallback.id } : null;
    return { companions, providers, defaultTarget };
  }

  async function runOnce({ companionId, gearId, provider, model, effort, service, prompt, systemPrompt, signal, timeoutMs = 180000 }) {
    const aborted = () => fail('插件任务已中止', 499);
    if (signal?.aborted) throw aborted();
    if (typeof prompt !== 'string' || !prompt.trim()) throw fail('请输入插件任务提示词');
    if (systemPrompt != null && typeof systemPrompt !== 'string') throw fail('系统提示词格式无效');
    if (companionId != null) {
      const companion = workflows.companion(companionId);
      if (!companion) throw fail('伙伴不存在', 404);
      const gear = gearId == null ? companion.gears[0] : companion.gears.find(item => item.id === gearId);
      if (!gear) throw fail('档位不存在', 404);
      ({ provider, model, effort, service } = tuning(gear));
    }
    if (!Object.hasOwn(PROVIDERS, provider)) throw fail('请选择有效的工具');
    const options = deskOptions(provider, { model, effort, service, access: 'readonly' });
    const fullPrompt = [systemPrompt?.trim(), prompt.trim()].filter(Boolean).join('\n\n');
    const requestedTimeout = Number(timeoutMs);
    const timeout = Math.min(600000, Math.max(5000, Number.isNaN(requestedTimeout) ? 180000 : requestedTimeout));
    // Keep CLI project discovery outside the hub checkout, including when it contains dataDir.
    const workspace = mkdtempSync(join(tmpdir(), 'starport-plugin-ai-'));
    let desk, starting, timer, watch;
    let finished = false, cancelled = false;
    const cancellation = Promise.withResolvers();
    const cancel = error => {
      cancelled = true;
      cancellation.reject(error);
      if (runner.active.has(desk.id)) runner.stop(desk.id).catch(() => {});
    };
    const onAbort = () => cancel(aborted());
    try {
      desk = store.newChat({ group_id: null, title: '[工位] 插件任务', provider, workspace,
        options: { [provider]: options, desk: { parentChatId: null, plugin: true } } });
      starting = runner.start(desk.id, fullPrompt, [], { desk: true, bare: true, memory: {} });
      const handled = new Set();
      watch = setInterval(() => {
        const active = runner.active.get(desk.id);
        if (!active) return;
        for (const request of active.approvals.values()) {
          if (handled.has(request.id)) continue;
          handled.add(request.id);
          runner.answer(desk.id, request.id, { decision: request.kind === 'question' ? 'skip' : 'decline' }).catch(() => {});
        }
      }, 800);
      timer = setTimeout(() => cancel(fail('插件任务已超时', 504)), timeout);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
      const settled = starting.then(async started => {
        if (cancelled) runner.stop(desk.id).catch(() => {});
        await started.done?.catch(() => {});
        finished = true;
        return started;
      }, error => {
        finished = true;
        throw fail(error.message || '插件任务未能启动', 502);
      });
      const started = await Promise.race([settled, cancellation.promise]);
      const message = store.messageById(desk.id, started.assistant.id);
      if (message?.status === 'interrupted') throw aborted();
      if (message?.status !== 'complete') throw fail(message?.details?.error || '插件任务未完成', 502);
      const text = (message.details?.finalAnswer || message.content || '').trim();
      if (!text) throw fail('模型没有返回内容', 502);
      return { text, provider, model: message.details?.model || model || '', companionId: companionId || null, gearId: gearId || null };
    } finally {
      clearInterval(watch);
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      const remove = () => {
        try { if (desk) store.deleteChat(desk.id); }
        finally { rmSync(workspace, { recursive: true, force: true }); }
      };
      const active = desk && runner.active.get(desk.id);
      if (active || (starting && !finished)) {
        const stopped = active?.done || starting.then(started => started.done);
        void Promise.resolve(stopped).catch(() => {}).then(remove).catch(() => {});
      } else remove();
    }
  }
  return { listTargets, runOnce };
}
