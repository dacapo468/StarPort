'use strict';

// Sending: a new message, guidance for a running task, or a sentence the room takes (@ or 工作流);
// and stopping the running task.

// The server's answer to a send puts the user's message and the reply in place right away;
// the live stream keeps them current afterwards.
function acceptMessageResult(chatId, data) {
  if (state.chat?.id !== chatId || !data?.user || !data?.assistant) return;
  for (const row of [data.user, data.assistant]) {
    const index = state.messages.findIndex(message => message.id === row.id);
    if (index >= 0) {
      state.messages[index] = StarportLive.preferMessage(state.messages[index], row);
    } else {
      const before = row.role === 'user' ? state.messages.findIndex(message => message.id === data.assistant.id) : -1;
      state.messages.splice(before < 0 ? state.messages.length : before, 0, row);
    }
  }
  renderMessages();
}

let sendingMessage = false;
let stoppingRun = null;
let draftChatCreation = null;
const sendTargetChanged = '发送目标已变化，请确认伙伴和模型后重试。';

// The first message of a new chat creates it, with the tool options chosen beforehand.
async function createDraftChat({ collaboration = false, requireModel = !collaboration, expectedTarget, verifyDraft } = {}) {
  verifyDraft?.();
  const sourceDraft = draftKey();
  const revision = viewRevision;
  const room = globalThis.StarportAgentsRoom;
  room?.reconcileActiveCompanionOptions?.();
  const selected = state.selected;
  const draftProvider = selected || (!requireModel ? state.providers?.find(p => !p.retired)?.id || 'codex' : null);
  const draftGroup = state.draftGroup ?? null;
  const draftComp = room?.captureDraftCompanion?.(draftProvider, draftGroup);
  const companion = draftComp?.companion;
  const activeOptions = opts();
  const gear = room?.resolveComposerGear?.(companion, draftProvider, activeOptions);
  if (requireModel && !validDraftModel(draftProvider, companion, gear, activeOptions)) throw new Error(t('请选择模型'));
  // Submit explicit draft choices only. Untouched tools receive the server's
  // latest defaults, including changes made in another Starport window.
  const draftOptions = { ...state.options };
  if (companion) {
    draftOptions[draftProvider] = {
      model: companion.model || '',
      effort: companion.effort || '',
      ...(draftProvider === 'deepseek' ? { provider: companion.service || '' } : {}),
      ...draftOptions[draftProvider],
      ...(gear ? { model: gear.model || '', effort: gear.effort || '',
        ...(draftProvider === 'deepseek' ? { provider: gear.service || '' } : {}) } : {})
    };
  }
  const stillViewing = () => revision === viewRevision && !state.chat &&
    (state.draftGroup ?? null) === draftGroup && state.selected === selected &&
    (!draftComp || room.draftCompanionIsCurrent?.(draftComp) !== false);
  const requireCurrentDraft = () => {
    verifyDraft?.();
    if (!stillViewing()) throw new Error(t('发送前对话或输入已改变，请检查草稿后重试'));
  };
  const creationKey = JSON.stringify([revision, draftComp?.version, draftGroup, draftProvider,
    state.draftFollowsProject, state.workspace, state.draftWorkspaces, companion?.id, expectedTarget]);
  const reused = draftChatCreation?.key === creationKey;
  const initialOptions = JSON.stringify(draftOptions[draftProvider] || {});
  if (!reused) {
    const request = api('/workbench/chats', 'POST', {
      provider: draftProvider,
      ...(state.draftFollowsProject ? {} : { workspace: state.workspace, workspaces: state.draftWorkspaces }),
      project_id: draftGroup,
      options: draftOptions,
      ...(selected ? { directToolSelected: true } : !requireModel ? { placeholderProvider: true } : {}),
      ...(expectedTarget ? { expectedTarget } : {}),
      ...(companion ? { companionId: companion.id, gearId: gear?.id } : {})
    });
    draftChatCreation = { key: creationKey, request, initialOptions };
  }
  const creation = draftChatCreation;
  let chat;
  try {
    chat = await creation.request;
  } catch (error) {
    if (draftChatCreation === creation) draftChatCreation = null;
    throw error;
  }
  // Keep the created conversation for retries while an older backend still needs a separate bind.
  requireCurrentDraft();
  const companionId = await room?.confirmDraftCompanion?.(chat, draftComp, gear?.id);
  requireCurrentDraft();
  const editedSinceCreation = reused && initialOptions !== creation.initialOptions;
  // A legacy backend may ignore options on creation, or the draft may have changed before a retry.
  if (!state.providerPreferencesReady || editedSinceCreation) {
    const saved = await queueSave({
      options: { ...activeOptions, ...draftOptions[draftProvider] },
      rememberPermissions: false
    }, chat);
    requireCurrentDraft();
    chat = { ...chat, options: saved.options };
  }
  if (draftChatCreation === creation) draftChatCreation = null;
  room?.finishDraftCompanion?.(draftComp);
  state.draftWorkspaces = [];
  state.chat = chat;
  state.selectedId = chat.id;
  globalThis.StarportComposer?.moveDraft(sourceDraft, draftKey());
  globalThis.StarportMentionPicker?.moveDraft(sourceDraft, draftKey());
  if (globalThis.StarportDrafts) StarportDrafts.move(chat.id, $('#prompt').value);
  else localStorage.setItem(draftKey(), $('#prompt').value);
  globalThis.StarportDrafts?.selection(chat.id);
  localStorage.setItem('hub-chat', chat.id);
  localStorage.removeItem('hub-draft-new');
  return { chat: state.chat, companionId, gearId: gear?.id };
}

// metadata.replyTo: the text answers a question form; problems are thrown back to the form
// instead of shown in a toast. metadata.preserveDraft: keep what is in the composer.
function validDraftModel(id, companion, gear, options) {
  const model = companion ? gear?.model : options.model;
  const service = companion ? gear?.service : options.provider;
  return !!id && !!model?.trim() && (id !== 'deepseek' || !!service?.trim());
}

function isDraftModelReady(p) {
  if (!p || p.retired) return false;
  const runnable = globalThis.StarportSetup?.canRun?.(p) ?? (p.installed && p.loggedIn !== false);
  const room = globalThis.StarportAgentsRoom;
  const comp = room?.activeCompanion?.();
  const values = opts(p.id);
  const gear = room?.resolveComposerGear?.(comp, p.id, values);
  return runnable && validDraftModel(p.id, comp, gear, values);
}

function sendTargetFields(target) {
  const { provider, options, companion } = target;
  return { companionId: companion?.id ?? null, gearId: companion?.gearId ?? null,
    provider, model: options.model || '', effort: options.effort || '',
    service: provider === 'deepseek' ? options.provider || '' : '' };
}

async function sendMessage(text, metadata = {}) {
  const refuse = (message, values) => {
    if (metadata.replyTo) throw new Error(t(message, values));
    toast(message, values);
  };
  if (coverOpen || sendingMessage) {
    if (metadata.replyTo) throw new Error(t('正在提交…'));
    return;
  }
  let attachmentIds = metadata.replyTo ? [] : globalThis.StarportComposer?.ids() || [];
  const sourceDraft = draftKey();
  const originalInput = $('#prompt').value;
  const computerAuthorizationVersion=metadata.replyTo||themeDescription(text)!==null?null:visibleComputerAuthorization(state.chat?.id);
  // A quote card from the LaTeX editor (latex-dock.js) can go out on its own, like an attachment.
  const quoted = !metadata.replyTo && !!state.chat && !!globalThis.StarportLatexDock?.has(state.chat.id);
  if (!text.trim() && !attachmentIds.length && !quoted) return;
  if (!metadata.replyTo && globalThis.StarportComposer?.busy) {
    toast('请等待附件添加完成');
    return;
  }
  if (!metadata.replyTo && missingThemeReference(text, attachmentIds)) return refuse('请补充主题描述或参考图。');
  if (globalThis.StarportPermissions?.busy) return refuse('正在保存权限，请稍候');
  if (!text.trim() && attachmentIds.length) text = t('请查看这些附件。');
  let expectedTarget, wasRunnable, hadFailed;
  const checkDraft = revision => {
    if (revision !== viewRevision || sourceDraft !== draftKey() || originalInput !== $('#prompt').value) {
      throw new Error(t('发送前对话或输入已改变，请检查草稿后重试'));
    }
    if (!expectedTarget) return;
    globalThis.StarportAgentsRoom?.reconcileActiveCompanionOptions?.();
    const current = currentProvider();
    let target;
    try { target = sendTargetFields(snapshotChatTarget(state.chat?.id)); } catch {}
    if (JSON.stringify(expectedTarget) !== JSON.stringify(target) ||
        (wasRunnable && (!current?.installed || current.retired || globalThis.StarportSetup?.canRun?.(current) === false)) ||
        (!hadFailed && current?.verification?.ok === false)) throw new Error(t(sendTargetChanged));
  };

  sendingMessage = true;
  $('#send').disabled = true;
  try {
    // A tool option still being edited is saved before the message goes out.
    const field = document.activeElement;
    if (field?.closest('#provider-options')) field.dispatchEvent(new Event('change'));
    const chatBeforeSend = state.chat?.id;
    const room = globalThis.StarportAgentsRoom;
    if (!metadata.replyTo) room?.reconcileActiveCompanionOptions?.();
    const p = currentProvider();
    const setup = globalThis.StarportSetup;
    const requireModel = metadata.requireModel !== false && !metadata.collaboration;
    if (!state.chat && requireModel && !metadata.replyTo && (room?.composerMode?.() ?? 'chat') === 'chat') {
      const comp = room?.activeCompanion?.();
      const values = opts();
      const gear = room?.resolveComposerGear?.(comp, p?.id, values);
      if (p && !p.retired && !p.custom && setup && !setup.canRun(p) && setup.recover(p)) return;
      if (!validDraftModel(p?.id, comp, gear, values)) {
        if (!room?.requestModel?.()) toast('请选择模型');
        return;
      }
    }
    if (requireModel && !metadata.replyTo && globalThis.unselectedComposerTarget?.()) {
      if (!room?.openCompanionPicker?.({ origin: 'send', preserveRoute: true,
        isCurrent: room.selectionContext({ protectDraft: true }) })) toast('请选择模型');
      return;
    }
    if (p?.retired) return refuse(p.statusLabel);
    if ((state.chat || requireModel) && !p?.installed) {
      if (!metadata.replyTo && setup?.recover(p)) return;
      return refuse(p ? '尚未找到 {name}，请在AI接入中配置程序。' : '请选择模型', { name: p?.name });
    }
    const target = !metadata.replyTo && (globalThis.StarportAgentsRoom?.resolveComposerGear || globalThis.StarportMobileOffline)
      ? snapshotChatTarget(state.chat?.id) : undefined;
    if (!metadata.replyTo && p && requireModel) {
      expectedTarget = sendTargetFields(target || snapshotChatTarget(chatBeforeSend));
      wasRunnable = p.installed && (setup?.canRun?.(p) ?? true);
      hadFailed = p.verification?.ok === false;
    }
    const revision = viewRevision;
    if (chatBeforeSend && state.queueTarget?.chatId === chatBeforeSend && !state.run && !state.collabRunning && !state.workflowRunning) {
      await flushQueueTargetBeforeSend(chatBeforeSend);
      checkDraft(revision);
    }
    await saveChain;
    // A send hook can wait for user input. Recheck the draft before sending.
    checkDraft(revision);
    if (!metadata.replyTo) await globalThis.StarportComposer?.beforeSend?.(text);
    checkDraft(revision);
    attachmentIds = metadata.replyTo ? [] : globalThis.StarportComposer?.ids() || [];
    if (!metadata.replyTo && missingThemeReference(text, attachmentIds)) return refuse('请补充主题描述或参考图。');
    const useDraft = !metadata.replyTo && !metadata.preserveDraft;
    const receipt = useDraft && globalThis.StarportDrafts?.capture(state.chat?.id, originalInput);
    const created = state.chat ? null : await createDraftChat({ requireModel, expectedTarget, verifyDraft: () => checkDraft(revision) });

    const chatId = state.chat.id;
    const sentDraft = draftKey();
    const path = messagePath(chatId);
    const body = messageBody(chatId, text, attachmentIds, state.chat.provider || p?.id, metadata.replyTo,
      created?.companionId ?? (target ? target.companion?.id || null : undefined), created?.gearId || target?.companion?.gearId,
      computerAuthorizationVersion);
    if (expectedTarget && state.chat.project_bound && !state.chat.options?.desk) body.expectedTarget = expectedTarget;
    if (receipt) body.draftReceipt = receipt;
    if (!metadata.replyTo && !quoted && !attachmentIds.length &&
        !globalThis.StarportWorkRequests.has(path, body) &&
        await globalThis.StarportMobileOffline?.submit(chatId, text, target, receipt, originalInput)) {
      if (useDraft) clearSentDraft(sentDraft, originalInput, receipt, true);
      return;
    }
    const accepted = await globalThis.StarportWorkRequests.post(api, path, body);
    if (!metadata.replyTo) globalThis.StarportLatexDock?.sent(chatId);
    if (!metadata.replyTo) {
      if (globalThis.StarportComposer?.consume) StarportComposer.consume(attachmentIds, sentDraft);
      else globalThis.StarportComposer?.clear(sentDraft);
    }
    if (useDraft) clearSentDraft(sentDraft, originalInput, receipt);
    acceptMessageResult(chatId, accepted);
    await liveSync?.reconcile();
    refresh().catch(error => toast(error.message));
    if (state.chat?.id === chatId) stickConversationToBottom();
    return accepted;
  } catch (error) {
    if (error?.cancelled === true) return;
    if (metadata.replyTo) throw error;
    if (sourceDraft === draftKey() && (error.code === 'model_required' || error.message === '请选择模型' || error.message === t('请选择模型')) &&
        globalThis.StarportAgentsRoom?.requestModel?.()) return;
    if (sourceDraft === draftKey() && globalThis.StarportSetup?.connectionError(error.message) &&
        StarportSetup.recover(currentProvider())) return;
    if (!globalThis.StarportMobileOffline?.revoked) toast(error.message);
  } finally {
    sendingMessage = false;
    renderRun();
  }
}

// While a task or collaboration runs, a message waits in the queue (carrying the chosen
// model/options); an answer to the tool's question can go straight into the task when steer is ready.
async function sendGuidance(text, metadata = {}) {
  if (coverOpen || sendingMessage) throw new Error(t('正在提交…'));
  const direct = !!metadata.replyTo && state.run?.inputMode === 'steer';
  const chatBusy = !!state.run || !!state.collabRunning || !!state.workflowRunning;
  if (!state.chat || !chatBusy || (direct && !state.run?.inputReady)) {
    throw new Error(t('当前任务暂不接收补充消息；输入已保留，请稍后再试。'));
  }
  const chatId = state.chat.id;
  const runId = state.run?.id || null;
  let attachmentIds = metadata.replyTo ? [] : globalThis.StarportComposer?.ids() || [];
  const quoted = !metadata.replyTo && !!globalThis.StarportLatexDock?.has(chatId);
  if (attachmentIds.length && state.run && state.run.takesAttachments !== true) {
    throw new Error(t('运行中的补充消息暂仅支持文字，请先移除附件。'));
  }
  if (attachmentIds.length && globalThis.StarportComposer?.busy) throw new Error(t('请等待附件添加完成'));
  if (typeof text === 'string' && !text.trim() && attachmentIds.length) text = t('请查看这些附件。');
  if ((typeof text !== 'string' || !text.trim()) && !quoted) {
    throw new Error(t(metadata.replyTo ? '请输入问题的回答' : '请输入消息内容'));
  }
  if (!metadata.replyTo) {
    const targetProv = currentProvider();
    if (targetProv?.retired) throw new Error(t(targetProv.statusLabel));
    if (targetProv && !targetProv.installed &&
        globalThis.StarportSetup?.recover(targetProv)) return;
    if (targetProv && !targetProv.installed) {
      throw new Error(t('尚未找到 {name}，请在AI接入中配置程序。', { name: targetProv.name }));
    }
  }
  const key = draftKey();
  const originalInput = $('#prompt').value;
  sendingMessage = true;
  renderRun();
  try {
    let target;
    let pendingTarget;
    if (!metadata.replyTo) {
      const field = document.activeElement;
      if (field?.closest('#provider-options')) field.dispatchEvent(new Event('change'));
      target = snapshotChatTarget(chatId);
      pendingTarget = state.queueTarget;
      const revision = viewRevision;
      await saveChain;
      const unchanged = () =>
        revision === viewRevision && key === draftKey() && originalInput === $('#prompt').value;
      if (!unchanged()) throw new Error(t('发送前对话或输入已改变，请检查草稿后重试'));
      await globalThis.StarportComposer?.beforeSend?.(text);
      if (!unchanged()) throw new Error(t('发送前对话或输入已改变，请检查草稿后重试'));
      attachmentIds = globalThis.StarportComposer?.ids() || [];
      if (attachmentIds.length && state.run && state.run.takesAttachments !== true) {
        throw new Error(t('运行中的补充消息暂仅支持文字，请先移除附件。'));
      }
    }
    const sentText = metadata.replyTo ? text : globalThis.StarportLatexDock?.withQuote(chatId, text) ?? text;
    const payload = direct
      ? {
          text: sentText,
          runId,
          clientId: crypto.randomUUID(),
          ...(attachmentIds.length ? { attachments: attachmentIds } : {}),
          replyTo: metadata.replyTo
        }
      : {
          text: sentText,
          ...(runId ? { runId } : {}),
          clientId: crypto.randomUUID(),
          ...(target || {provider:state.run?.provider || state.chat.provider}),
          ...(attachmentIds.length ? { attachments: attachmentIds } : {}),
          ...(metadata.replyTo ? { replyTo: metadata.replyTo } : {})
        };
    const useDraft = !metadata.replyTo && !metadata.preserveDraft;
    const receipt = useDraft && globalThis.StarportDrafts?.capture(chatId, originalInput);
    if (receipt) payload.draftReceipt = receipt;
    const submission = globalThis.StarportWorkRequests?.started?.();
    const inOutbox = !metadata.replyTo && !quoted && !attachmentIds.length &&
      await globalThis.StarportMobileOffline?.submit(chatId, sentText, target, receipt, originalInput);
    const result = inOutbox ? {} : await api('/chats/' + chatId + (direct ? '/guidance' : '/queue'), 'POST', payload);
    if (['not-delivered', 'unconfirmed'].includes(result.delivery)) {
      throw new Error(result.user?.details?.error || t('未送达原工具'));
    }
    if (!inOutbox) globalThis.StarportWorkRequests?.accepted?.(chatId, submission);
    if (!metadata.replyTo && pendingTarget?.chatId === chatId) markQueueTargetSent(pendingTarget, result.queued);
    if (attachmentIds.length) globalThis.StarportComposer?.consume(attachmentIds, key);
    if (!metadata.replyTo) globalThis.StarportLatexDock?.sent(chatId);
    if (useDraft) clearSentDraft(key, originalInput, receipt, inOutbox);
    if (state.chat?.id === chatId) {
      liveSync?.receive({
        chatId,
        ...(result.user ? { message: result.user } : {}),
        ...(result.queue ? { queue: result.queue, queueVersion: result.queueVersion,
          queuePaused: result.queuePaused, queuePauseReason: result.queuePauseReason } : {})
      });
      renderMessages();
    }
    liveSync?.reconcile();
    return result;
  } catch (error) {
    if (error?.cancelled !== true) throw error;
  } finally {
    sendingMessage = false;
    renderRun();
  }
}

function snapshotChatTarget(chatId) {
  const provider = currentId();
  const options = { ...opts(provider) };
  const queued = state.queueTarget?.chatId === chatId ? state.queueTarget : null;
  const comp = globalThis.StarportAgentsRoom?.activeCompanion?.();
  const gearId = queued?.gearId || comp?.gearId;
  const resolve = globalThis.StarportAgentsRoom?.resolveComposerGear;
  const gear = resolve ? resolve(comp, provider, options) : globalThis.StarportQueue?.matchingGear?.(comp, provider, options, gearId);
  if (queued?.gearId && !gear) throw new Error(t('档位已改变，请重新选择模型'));
  if (comp && Array.isArray(comp.gears) && !comp.gears.length) throw new Error(t('请选择模型'));
  const companion = comp && (comp.provider === provider || gear) ? { id: comp.id, name: comp.name,
    ...(gear ? { gearId: gear.id, gearName: gear.name } : {}) } : null;
  if (gear && (!gear.model?.trim() || provider === 'deepseek' && !gear.service?.trim())) throw new Error(t('请选择模型'));
  if (gear) {
    options.model = gear.model || '';
    options.effort = gear.effort || '';
    if (provider === 'deepseek') options.provider = gear.service || '';
  }
  return { provider, options, ...(companion || queued ? { companion } : {}) };
}

function messagePath(chatId) {
  return '/chats/' + chatId + '/messages';
}

function visibleComputerAuthorization(chatId) {
  if(typeof currentId==='function'&&typeof opts==='function'&&currentId()==='codex'&&opts('codex')?.mode==='goal')return null;
  const data=globalThis.document?.querySelector?.('.sp-computer-bar[data-computer-authorization]')?.dataset;
  return data?.computerChat===chatId&&data?.computerAuthorization?Number(data.computerAuthorization):null;
}

function themeDescription(text) {
  return globalThis.StarportThemeCommand ? globalThis.StarportThemeCommand.describe(text) :
    /^\/theme\s*$/u.test(text) ? '' : /^\/theme[ \t]+(\S[\s\S]*)$/u.exec(text)?.[1] ?? null;
}
function missingThemeReference(text, attachmentIds) {
  return themeDescription(text) === '' && !globalThis.StarportComposer?.hasImages?.(attachmentIds);
}

function messageBody(chatId, text, attachmentIds, providerId, replyTo, companionId, gearId,
  computerAuthorizationVersion=visibleComputerAuthorization(chatId)) {
  const companion = globalThis.StarportAgentsRoom?.activeCompanion?.();
  if (companionId === undefined && companion?.id && companion.provider === providerId) companionId = companion.id;
  if (companionId && companion?.id === companionId && !gearId) {
    const options = typeof opts === 'function' ? opts(providerId) : {};
    const resolve = globalThis.StarportAgentsRoom?.resolveComposerGear;
    gearId = (resolve ? resolve(companion, providerId, options) :
      globalThis.StarportQueue?.matchingGear?.(companion, providerId, options, companion.gearId))?.id;
  }
  return {
    text: replyTo ? text : globalThis.StarportLatexDock?.withQuote(chatId, text) ?? text,
    attachments: attachmentIds,
    ...(computerAuthorizationVersion!=null && (replyTo || themeDescription(text)===null) ? { computerAuthorizationVersion } : {}),
    ...(companionId ? { companionId, ...(gearId ? { gearId } : {}) } : {}),
    ...(replyTo ? { replyTo } : {})
  };
}

// What Enter or the send button does with the composer's text. An @mention of room companions,
// or workflow mode, dispatches through the selected workbench action (agents-room.js).
function sendInput() {
  if (globalThis.StarportVoice?.busy) return Promise.resolve();
  if (globalThis.StarportComposer?.isComposing?.()) return Promise.resolve();
  const selecting = globalThis.StarportAgentsRoom?.pendingGearChoice?.() ||
    globalThis.StarportWorkflows?.pendingSidebarSeatChoice?.();
  if (selecting) {
    const source = draftKey(), text = $('#prompt').value;
    return selecting.then(selected => {
      if (selected && draftKey() === source && $('#prompt').value === text) return sendInput();
    });
  }
  if (globalThis.StarportAgentsRoom?.routeSend()) return Promise.resolve();
  const text = $('#prompt').value;
  const queueingChat = !!state.run || !!state.collabRunning || !!state.workflowRunning;
  const takesAttachments = !state.run || state.run.takesAttachments === true;
  const quoted = !!state.chat && !!globalThis.StarportLatexDock?.has(state.chat.id);
  if (queueingChat && !text.trim() && !(takesAttachments && globalThis.StarportComposer?.ids().length) && !quoted) {
    return Promise.resolve();
  }
  if (queueingChat && state.chat) {
    if (missingThemeReference(text, globalThis.StarportComposer?.ids() || [])) return toast('请补充主题描述或参考图。');
    const chatId = state.chat.id;
    const attachments = globalThis.StarportComposer?.ids() || [];
    const sentText = !text.trim() && attachments.length ? t('请查看这些附件。') : text;
    const body = messageBody(chatId, sentText, attachments, currentProvider()?.id || state.chat.provider);
    if (!globalThis.StarportWorkRequests?.has(messagePath(chatId), body)) return sendGuidance(text);
  }
  return sendMessage(text);
}

// The send button turns into a stop button while a task runs and the composer is empty.
async function stopCurrentRun() {
  const chatId = state.chat?.id;
  const runId = state.run?.id;
  if (!chatId || !runId || stoppingRun === runId) return;
  stoppingRun = runId;
  renderComposerAction();
  try {
    const dispatch = state.messages.find(row => row.id === state.run?.dispatchCardId)?.details?.workflowRun;
    if (dispatch) await StarportWorkflows.stopRun(dispatch.id);
    else await api('/chats/' + chatId + '/stop', 'POST', {});
    await liveSync?.reconcile();
  } catch (error) {
    toast(error.message);
  } finally {
    if (stoppingRun === runId) stoppingRun = null;
    renderComposerAction();
  }
}

// Once a send is accepted, the sent text leaves the draft it came from: the composer while that
// conversation is still open, otherwise its saved draft, which would bring the sent message back
// on return. Anything typed after it stays; a draft edited mid-send is left alone.
// True when the open composer changed.
function clearSentDraft(key, sent, receipt, outbox = false) {
  if (globalThis.StarportComposer?.afterComposition?.(key, () => clearSentDraft(key, sent, receipt, outbox))) return false;
  const id = key.slice('hub-draft-'.length);
  const drafts = globalThis.StarportDrafts;
  const sync = () => { if (receipt && !outbox) drafts?.pull(id).catch(() => {}); };
  const open = draftKey() === key;
  const value = open ? $('#prompt').value : (drafts?.text?.(id) ?? localStorage.getItem(key) ?? '');
  if (!value.startsWith(sent) || (receipt && !drafts?.canClear(id, receipt))) {
    sync();
    return false;
  }
  const rest = sent ? value.slice(sent.length).replace(/^\s+/, '') : value;
  if (rest !== value || !rest) globalThis.StarportMentionPicker?.clearSent(key, value, rest);
  if (receipt && drafts) drafts.sent(id, receipt, rest, rest !== value);
  else if (rest) localStorage.setItem(key, rest);
  else localStorage.removeItem(key);
  sync();
  if (!open || rest === value) return false;
  $('#prompt').value = rest;
  resizePrompt();
  return true;
}

function resizePrompt() {
  globalThis.StarportComposer?.resizePrompt?.();
}
