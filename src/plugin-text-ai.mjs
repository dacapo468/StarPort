import { ollamaHost, ollamaRequest, ollamaEffortLevels, ollamaThink } from './adapters/ollama.mjs';
import { readClaudeNetworkPolicy } from './claude-network.mjs';
import { isDeepseekDesktop } from './deepseek-desktop.mjs';
import { childEnvironment, exec } from './process.mjs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const deepseekTextWorker = fileURLToPath(new URL('../scripts/deepseek-text-inference.cjs', import.meta.url));
const outputLimit = (requested, fallback) => Number.isInteger(requested)
  ? Math.min(6144, Math.max(128, requested)) : fallback;

export function lightModelRank(value) {
  if (/(?:^|[^a-z])(nano|lite|tiny)(?:$|[^a-z])|轻量/i.test(value)) return 2;
  return /(?:^|[^a-z])(flash|mini|haiku|fast|small)(?:$|[^a-z])|快速/i.test(value) ? 1 : 0;
}

export function selectLightModel(models, automatic, fallback = '') {
  let first = '';
  let best = '';
  let rank = 0;
  for (const id of models) {
    if (typeof id !== 'string' || !id) continue;
    first ||= id;
    const score = lightModelRank(id);
    if (score > rank) {
      best = id;
      rank = score;
    }
  }
  return (automatic && best) || fallback || first;
}

export function chooseLightEffort(levels, requested) {
  return (levels.includes(requested) ? requested : levels[0]) || '';
}

// A separate plugin inference path. It speaks only completion APIs with no
// tool declarations, agent processes, workspaces, stored threads or callbacks.
export function createPluginTextAI({ root, dataDir, registry, env = process.env, fetchClaude = fetch }) {
  async function ollama({ model, effort, automatic, systemPrompt, prompt, signal, maxTokens, jsonSchema, timeoutMs }) {
    const host = ollamaHost(env);
    const request = (path, body) => ollamaRequest(host, path, { body, signal, timeout: timeoutMs });
    if (!model) {
      const { models } = await request('/api/tags');
      model = selectLightModel((models || []).map(row => row.name), automatic);
    }
    if (!model) return null;
    const info = await request('/api/show', { model });
    if (!Array.isArray(info.capabilities)) return null;
    effort = chooseLightEffort(ollamaEffortLevels(model, info.capabilities), effort);
    const think = ollamaThink(effort);
    const { message } = await request('/api/chat', {
      model, stream: false,
      messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: prompt }],
      ...(jsonSchema && { format: jsonSchema }),
      think, options: { num_predict: outputLimit(maxTokens, think ? 512 : 160), ...(jsonSchema && { temperature: 0.1 }) }
    });
    if (message?.tool_calls?.length) return null;
    return { text: message?.content, model, effort };
  }

  async function claude({ model, effort, automatic, systemPrompt, prompt, signal, maxTokens }) {
    const key = env.STARPORT_WORLD_CHAT_ANTHROPIC_API_KEY?.trim();
    const base = env.ANTHROPIC_BASE_URL?.trim().replace(/\/$/, '');
    if (!key || (base && base !== 'https://api.anthropic.com') || readClaudeNetworkPolicy(root, dataDir)) return null;
    async function request(path, body) {
      const response = await fetchClaude('https://api.anthropic.com/v1/' + path, {
        method: body ? 'POST' : 'GET', signal, redirect: 'error',
        headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined
      });
      if (!response.ok) return null;
      return response.json();
    }
    let info;
    if (model && !/\[1m\]$/.test(model) && model.startsWith('claude-')) {
      info = await request('models/' + encodeURIComponent(model));
    } else {
      // CLI aliases such as haiku/sonnet/opus have no meaning on the HTTP wire.
      const alias = model.replace(/\[1m\]$/, '');
      const { data = [] } = await request('models?limit=100') || {};
      const rows = alias ? data.filter(row => row.line === alias || row.id?.startsWith('claude-' + alias + '-')) : data;
      const id = selectLightModel(rows.map(row => row.id), automatic);
      info = rows.find(row => row.id === id);
    }
    const caps = info?.capabilities;
    if (!info?.id || !caps) return null;
    const levels = ['low', 'medium', 'high', 'xhigh', 'max'].filter(level => caps.effort?.[level]?.supported);
    effort = chooseLightEffort(levels, effort);
    const types = caps.thinking?.types;
    const quiet = effort === (levels[0] || '');
    let thinking;
    if (quiet && types?.disabled?.supported) thinking = { type: 'disabled' };
    else if (quiet && types?.between_tools?.supported) thinking = { type: 'between_tools' };
    else if (types?.adaptive?.supported) thinking = { type: 'adaptive' };
    else if (types?.disabled?.supported) thinking = { type: 'disabled' };
    const result = await request('messages', {
      model: info.id, max_tokens: outputLimit(maxTokens, thinking?.type === 'adaptive' ? 512 : 160),
      system: systemPrompt, messages: [{ role: 'user', content: prompt }],
      thinking, output_config: effort ? { effort } : undefined
    });
    if (!Array.isArray(result?.content) || result.content.some(block => /tool/.test(block.type))) return null;
    return { text: result.content.filter(block => block.type === 'text').map(block => block.text).join('\n'), model: info.id, effort };
  }

  async function deepseek({ service, model, effort, automatic, systemPrompt, prompt, signal, maxTokens, timeoutMs }) {
    const runtime = registry?.resolve('deepseek');
    if (!isDeepseekDesktop(runtime) || runtime.claudeNetwork) return null;
    const running = exec(runtime.command, ['--expose-internals', deepseekTextWorker, runtime.prefixArgs[1]], {
      cwd: tmpdir(), env: childEnvironment({ ...env, ...runtime.env }), signal,
      timeout: timeoutMs ?? (maxTokens ? 14000 : 5000), maxBuffer: 64 * 1024, windowsHide: true
    });
    running.child.stdin.on('error', () => {});
    running.child.stdin.end(JSON.stringify({ service, model, effort, automatic, systemPrompt, prompt,
      maxTokens: outputLimit(maxTokens, undefined) }));
    const { stdout } = await running;
    return JSON.parse(stdout.trim().split('\n').at(-1));
  }

  const transports = { ollama, claude, deepseek };
  return {
    supports: provider => Object.hasOwn(transports, provider),
    configured(provider) {
      if (provider === 'claude') {
        const base = env.ANTHROPIC_BASE_URL?.trim().replace(/\/$/, '');
        return !!env.STARPORT_WORLD_CHAT_ANTHROPIC_API_KEY?.trim() &&
          (!base || base === 'https://api.anthropic.com') && !readClaudeNetworkPolicy(root, dataDir);
      }
      if (provider === 'deepseek') {
        const runtime = registry?.resolve('deepseek');
        return isDeepseekDesktop(runtime) && !runtime.claudeNetwork;
      }
      return provider === 'ollama';
    },
    run: input => !input.signal?.aborted && Object.hasOwn(transports, input.provider) ? transports[input.provider](input) : null
  };
}
