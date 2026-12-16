import { parentPort, workerData } from 'node:worker_threads';
import { agentLogHistory } from './agent-log-history.mjs';

const adapters = agentLogHistory(workerData);

parentPort.on('message', async ({ id, provider, method, args }) => {
  try {
    if (!Object.hasOwn(adapters, provider) || !['list', 'read'].includes(method)) throw new Error('未知工具');
    const data = await adapters[provider][method](...args);
    parentPort.postMessage({ id, data });
  } catch (error) {
    parentPort.postMessage({ id, error: error.message || '无法读取本机历史' });
  }
});
