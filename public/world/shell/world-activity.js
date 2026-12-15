export function mergeBusySnapshot(target, incoming) {
  if (!Number.isSafeInteger(incoming?.busyVersion) || incoming.busyVersion <= target.busyVersion ||
      !Array.isArray(incoming.busyCompanionIds)) return false;
  target.busyVersion = incoming.busyVersion;
  target.busyCompanionIds = new Set(incoming.busyCompanionIds);
  return true;
}

export function sceneWorkflowSteps(chats = [], runs = [], companionId) {
  if (!companionId) return [];
  const visible = new Set(chats.filter(chat=>chat.world_visible !== 0 && !chat.options?.desk).map(chat=>chat.id));
  const byId = new Map(runs.map(run => [run.id, run]));
  const roots = new Set(runs.map(run => run.collabRunId).filter(Boolean));
  return runs.flatMap(run => {
    const root = byId.get(run.collabRunId);
    const parentChatId = root?.chatId || run.parentChatId || run.chatId;
    if (!visible.has(parentChatId) || (root && run.chatId !== root.chatId)) return [];
    const teamKey = run.collabRunId || (roots.has(run.id) ? run.id : parentChatId);
    return (run.steps || []).filter(step => step.companionId === companionId)
      .map(step => ({ ...step, runId: run.id, parentChatId, teamKey }));
  });
}

export function liveWorkStatus(chatId, { approval, asking, step, editingFiles }) {
  if (step?.queued) return 'queued';
  if (chatId && approval.has(chatId)) return 'awaiting-approval';
  if (chatId && asking.has(chatId)) return 'asking';
  return editingFiles ? 'editingFiles' : 'running';
}
