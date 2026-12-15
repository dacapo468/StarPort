// Presentation of attended dispatch turns, shared by the workbench and server.
(() => {
  'use strict';

  const attended = step => !!step.directReply || step.companionId === 'main';

  function project(messages, { keepPendingRequest = false } = {}) {
    const cards = new Map(), byId = new Map(), requests = new Map(), answers = new Map(), linked = new Map();
    const targets = new Map(), replies = new Map(), projected = new Map();
    for (const row of messages) {
      byId.set(row.id, row);
      const run = row.details?.workflowRun;
      if (run?.kind === 'adhoc' && Array.isArray(run.steps) && run.steps.some(step => step && attended(step)))
        cards.set(row.id, row);
      const link = row.details?.dispatchStep;
      if (row.role === 'user' && link?.cardId) requests.set(link.cardId, row);
      if (row.role === 'assistant' && row.details?.userMessageId && !run)
        answers.set(row.details.userMessageId, row);
      if (row.role === 'assistant' && link?.cardId && !run) linked.set(link.cardId, row);
    }
    for (const [id, card] of cards) {
      const run = card.details.workflowRun;
      const original = run.steps.find(step => step && attended(step));
      const request = requests.get(id);
      if (request && (request.chat_id !== card.chat_id || request.details.dispatchStep.runId &&
          request.details.dispatchStep.runId !== run.id)) continue;
      const answer = byId.get(original.mainMessageId) || linked.get(id) || answers.get(request?.id);
      const reply = answer?.role === 'assistant' && !answer.details?.workflowRun && answer.chat_id === card.chat_id
        && (!request || answer.details?.userMessageId === request.id) ? answer : null;
      if (request && (reply || original.directReply && !(keepPendingRequest && run.status === 'running')))
        targets.set(request.id, id);
      if (!reply) continue;
      targets.set(reply.id, id);
      replies.set(id, reply);
      const author = reply.details?.replyAuthor;
      const legacy = original.companionId === 'main' && !original.directReply;
      const step = {
        ...original,
        directReply: true,
        mainMessageId: reply.id,
        ...(legacy && author?.id ? { companionId: author.id } : {}),
        companionName: author?.name || (legacy ? '' : original.companionName),
        avatar: author?.avatar ?? (legacy ? '' : original.avatar),
        avatarImage: author?.avatarImage ?? (legacy ? '' : original.avatarImage),
        gearName: author?.gearName || original.gearName,
        provider: reply.provider || original.provider,
        model: reply.details?.model || reply.details?.context?.model || original.model,
        output: reply.details?.finalAnswer || reply.content || original.output
      };
      projected.set(id, { ...card, details: { ...card.details, workflowRun: {
        ...run,
        title: legacy && step.companionName ? run.title?.replace('当前对话的伙伴', () => step.companionName) : run.title,
        steps: run.steps.map(item => item === original ? step : item)
      } } });
    }
    return {
      rows: messages.flatMap(row => targets.has(row.id) ? [] : [projected.get(row.id) || row]),
      targets,
      replies,
      projected
    };
  }

  globalThis.StarportMentionTurns = Object.freeze({ attended, project });
})();
