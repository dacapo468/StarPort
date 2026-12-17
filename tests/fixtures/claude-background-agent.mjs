// Synthetic CLI protocol through the real Agent SDK transport.
import { createInterface } from 'node:readline';

const mode = process.argv[2];
const send = message => process.stdout.write(JSON.stringify(message) + '\n');
const session_id = 'fixture-session';
const usage = { input_tokens: 5, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const agent = { task_id: 'agent-1', task_type: 'local_agent', description: 'Find workflow UI' };
const isBash = mode.startsWith('bash-');
const scenario = mode === 'bash-incident' || mode === 'bash-services' || mode === 'bash-stop' || mode === 'monitor';
const incident = [
  'cd /c/work/starport-public && npm ci --ignore-scripts > ../npm-ci.log 2>&1; echo "ci exit $?" >> ../npm-ci.log; npm test > ../npm-test.log 2>&1; echo "test exit $?" >> ../npm-test.log',
  'L=/c/work/npm-test.log; until grep -q "test exit" $L; do sleep 15; done; grep -E "^# (tests|pass|fail|cancelled|skipped|duration)|test exit" $L'
];
const commands = {
  'bash-incident': incident,
  'bash-stop': [incident[1]],
  'bash-services': ['npm run dev', 'python -m http.server 8000', 'cd /c/work && tail -f npm-test.log'],
  monitor: ['tail -f npm-test.log'],
};
const task = isBash ? { task_id: 'tests-1', task_type: 'local_bash', description: 'Run full test suite before pushing' } : agent;
const tool_use_id = isBash ? 'bash-call' : 'agent-call';
let inputs = 0, timer;
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.type === 'control_request') {
    send({ type: 'control_response', response: { subtype: 'success', request_id: request.request_id, response: {} } });
  } else if (request.type === 'user') {
    if (++inputs !== 1) throw new Error('The current request was sent more than once');
    send({ type: 'system', subtype: 'init', session_id, model: 'fixture-model', permissionMode: 'default' });
    if (scenario) {
      const tasks = commands[mode].map((command, index) => ({
        task_id: 'scenario-' + index, task_type: 'local_bash', description: 'Command ' + index,
        tool_use_id: 'call-' + index, command
      }));
      for (const { command, ...task } of tasks) {
        const monitor = mode === 'monitor';
        send({ type: 'assistant', session_id, parent_tool_use_id: null, message: { id: task.tool_use_id, role: 'assistant', content: [
          { type: 'tool_use', id: task.tool_use_id, name: monitor ? 'Monitor' : 'Bash',
            input: { command, description: task.description, ...(monitor ? { timeout_ms: 300000 } : { run_in_background: true }) } }
        ] } });
        send({ type: 'system', subtype: 'task_started', session_id, ...task, is_backgrounded: monitor ? undefined : true });
        send({ type: 'user', session_id, parent_tool_use_id: null, message: { role: 'user', content: [
          { type: 'tool_result', tool_use_id: task.tool_use_id, content: 'Running in background' }
        ] }, tool_use_result: monitor ? { taskId: task.task_id, timeoutMs: 300000 } : { backgroundTaskId: task.task_id } });
      }
      if (mode !== 'monitor') {
        send({ type: 'system', subtype: 'background_tasks_changed', session_id,
          tasks: tasks.map(({ command, tool_use_id, ...task }) => task) });
      }
      send({ type: 'result', subtype: 'success', session_id, is_error: false,
        result: "I'll get a notification when it finishes.", num_turns: 2, usage, user_message_uuids: [request.uuid] });
      if (mode === 'bash-services' || mode === 'bash-stop') continue;
      timer = setTimeout(() => {
        for (const task of tasks) send({ type: 'system', subtype: 'task_notification', session_id,
          task_id: task.task_id, tool_use_id: task.tool_use_id, status: 'completed', summary: 'Done' });
        send({ type: 'system', subtype: 'background_tasks_changed', session_id, tasks: [] });
        send({ type: 'system', subtype: 'init', session_id, model: 'fixture-model', permissionMode: 'default' });
        send({ type: 'result', subtype: 'success', session_id, is_error: false,
          result: 'I received the task result.', num_turns: 1, usage });
      }, 150);
      continue;
    }
    if (isBash) {
      send({ type: 'assistant', session_id, parent_tool_use_id: null, message: { id: 'bash-message', role: 'assistant', content: [
        { type: 'tool_use', name: 'Bash', id: tool_use_id, input: { description: task.description, run_in_background: true, timeout: 3600000,
          command: 'cd /c/work/harness-hub && npm.cmd test > "$TEMP/starport-prepush-full.log" 2>&1; echo exit=$?; grep -E \'^ℹ (tests|pass|fail|skipped)\' "$TEMP/starport-prepush-full.log"' } },
      ] } });
    }
    send({ type: 'system', subtype: 'background_tasks_changed', session_id, tasks: [task] });
    send({ type: 'system', subtype: 'task_started', session_id, ...task, tool_use_id,
      subagent_type: isBash ? undefined : 'Explore', is_backgrounded: true });
    if (isBash) {
      send({ type: 'user', session_id, parent_tool_use_id: null, message: { role: 'user', content: [
        { type: 'tool_result', tool_use_id, content: `Command running in background with ID: ${task.task_id}.` },
      ] }, tool_use_result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: task.task_id } });
    }
    send({ type: 'result', subtype: 'success', session_id, is_error: false,
      result: isBash ? 'Running the full test suite.' : 'Looking it up; I will reply when it finishes.',
      num_turns: 2, usage, user_message_uuids: [request.uuid], result_index: 0 });
    if (mode === 'bash-stuck') continue;
    timer = setTimeout(() => {
      const failed = mode === 'bash-failed';
      const outcome = isBash ? (failed ? 'The test suite failed.' : 'All tests passed.') : 'Here is the step-by-step tutorial.';
      send({ type: 'system', subtype: 'task_notification', session_id, task_id: task.task_id, tool_use_id,
        status: failed ? 'failed' : 'completed', output_file: '', summary: outcome });
      send({ type: 'system', subtype: 'background_tasks_changed', session_id, tasks: [] });
      if (mode.endsWith('silent')) return;
      send({ type: 'system', subtype: 'init', session_id, model: 'fixture-model', permissionMode: 'default' });
      send({ type: 'result', subtype: 'success', session_id, is_error: false, result: outcome,
        num_turns: 1, usage, result_index: 1 });
    }, 150);
  }
}
clearTimeout(timer);
