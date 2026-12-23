'use strict';

// The conversation: messages and run cards, branch links, questions and approvals from the tool,
// and the run's status line, queue and goal under the composer.

function markdown(text) {
  text = globalThis.StarportMemoryProtocol?.split(text).text ?? text;
  const div = el('div', { class: 'message-body' });
  const files = new Map();
  const mathSources = new Map();
  let mathNonce;
  const registerMathSource = tex => {
    mathNonce ??= crypto.getRandomValues(new Uint32Array(4)).join('-');
    const key = `${mathNonce}:${mathSources.size}`;
    mathSources.set(key, tex);
    return key;
  };
  const context = { chatId: state.chat?.id, texLinks: !state.chat?.options?.desk };
  let prefix = 'starport-local-file-';
  while (String(text).includes(prefix)) prefix += 'x';
  const localLink = reference => {
    if (!globalThis.StarportFiles?.isReference(reference, { explicit: true })) return null;
    const key = '#' + prefix + files.size;
    files.set(key, reference);
    return key;
  };
  try {
    div.innerHTML = DOMPurify.sanitize(
      StarportMarkdown.render(text, {
        errorLabel: t('公式暂无法渲染，保留原文'),
        pendingLabel: t('公式尚未完整，等待后续内容'),
        localLink,
        registerMathSource
      }),
      {
        FORBID_TAGS: ['img', 'iframe', 'form', 'input', 'button', 'video', 'audio'],
        FORBID_ATTR: ['id', 'name', 'data-math-tex'],
        ADD_ATTR: ['target']
      }
    );
    // Authored HTML can carry data attributes. Only keys issued during this render can restore TeX.
    for (const node of div.querySelectorAll('[data-starport-math-key]')) {
      const key = node.getAttribute('data-starport-math-key');
      node.removeAttribute('data-starport-math-key');
      if (mathSources.has(key)) node.dataset.mathTex = mathSources.get(key);
    }
  } catch {
    div.textContent = text;
    div.classList.add('plain-text');
    repairMarkdown();
  }
  for (const link of div.querySelectorAll('a')) {
    const href = link.getAttribute('href') || '';
    if (href.startsWith('#starport-chat=')) {
      link.classList.add('starport-chat-link');
      link.onclick = event => {
        event.preventDefault();
        globalThis.StarportSharedContext?.openCitation(href);
      };
    } else if (files.has(href)) {
      StarportFiles.bind(link, files.get(href), context);
    } else if (!/^https?:\/\//i.test(href)) {
      link.removeAttribute('href');
    } else {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    }
  }
  globalThis.StarportFiles?.decorate(div, context);
  globalThis.StarportCodeCopy?.decorate(div);
  return div;
}

// The renderer's scripts load once with the page. When one does not arrive (npm replacing
// node_modules/dompurify, a server restart mid-load), every reply in that window used to show as
// one run-together block until a reload. Meanwhile the text keeps its line breaks; the missing
// scripts are fetched again, and the conversation is redrawn once they are all in.
const markdownScripts = [
  ['marked', '/vendor/marked.min.js'],
  ['katex', '/vendor/katex.min.js'],
  ['DOMPurify', '/vendor/purify.min.js'],
  ['StarportMarkdown', '/markdown.js']
];
let markdownGeneration = 0;
let markdownRepair = null;

function loadScript(src) {
  return new Promise(resolve => {
    const script = document.createElement('script');
    script.src = src;
    script.onload = script.onerror = () => {
      script.remove();
      resolve();
    };
    document.head.append(script);
  });
}

function repairMarkdown() {
  const missing = () => markdownScripts.filter(([name]) => !globalThis[name]);
  if (markdownRepair || !missing().length) return;
  markdownRepair = (async () => {
    // A few tries over about half a minute; a later failed render starts another round.
    for (let attempt = 0; attempt < 5 && missing().length; attempt++) {
      if (attempt) await new Promise(resolve => setTimeout(resolve, 2000 * 2 ** (attempt - 1)));
      for (const [, src] of missing()) await loadScript(src);
    }
  })().finally(() => {
    markdownRepair = null;
    if (missing().length) return;
    markdownGeneration++;
    renderMessages();
  });
}

function formatDuration(seconds) {
  seconds = Math.max(0, Math.round(seconds));
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? t('{m} 分 {s} 秒', { m, s }) : t('{s} 秒', { s });
}

// A row is rebuilt only when its message, or what is drawn around it, has changed: a long
// conversation then redraws in milliseconds while a run streams, and the page's clocks keep ticking.
// Messages are never edited in place (live.js replaces them), so a signature per object is enough.
let messageRows = new Map();
const messageSignatures = new WeakMap();
let messageRowsChat = null;
let previousMessageRows = null;
// Keep one recent conversation's rows around for quick switches, with a bound on retained nodes.
const MAX_CACHED_MESSAGE_ROWS = 350;
const dividerNodes = new Map();

function dividerFor(msg, date, today) {
  const key = [i18n.locale, msg.created, today.toDateString()].join('|');
  const prior = dividerNodes.get(msg.id);
  if (prior?.key === key) return prior.node;
  const time = String(date.getHours()).padStart(2,'0') + ':' + String(date.getMinutes()).padStart(2,'0');
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate()-1);
  const en = i18n.language === 'en';
  let prefix = '';
  if (date.toDateString() !== today.toDateString()) {
    const year = date.getFullYear() !== today.getFullYear();
    if (date.toDateString() === yesterday.toDateString()) prefix = en ? 'Yesterday' : '昨天';
    else prefix = en ? date.toLocaleDateString('en-US',{month:'short',day:'numeric',...(year?{year:'numeric'}:{})}) + ','
      : (year ? date.getFullYear()+'年' : '') + (date.getMonth()+1)+'月'+date.getDate()+'日';
  }
  const node = el('div',{class:'message-time-divider','data-time-for':msg.id},[
    el('time',{datetime:date.toISOString(),title:date.toLocaleString(i18n.locale),text:[prefix,time].filter(Boolean).join(' ')})
  ]);
  dividerNodes.set(msg.id,{key,node});
  return node;
}

// cyrb53: a fast 53-bit string hash.
function hashText(text) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

// A running reply, drawn by activity.js, which changes only the parts a push changed.
const liveReply = msg =>
  msg.role === 'assistant' && msg.status === 'running' && !msg.details?.workflowRun;

// A running reply's signature leaves out what its process view compares part by part (activity.js)
// and what changes on every push without showing, so a long reply is not serialized on each push.
function messageSignature(msg) {
  let signature = messageSignatures.get(msg);
  if (signature === undefined) {
    const shown = liveReply(msg)
      ? {
          ...msg,
          content: '',
          details: {
            ...msg.details,
            activity: null,
            tools: null,
            subagents: null,
            finalAnswer: null,
            themeProgress: msg.details?.themeProgress,
            contextCompaction: null,
            liveRevision: null,
            usage: null,
            context: msg.details?.context?.model
          }
        }
      : msg;
    signature = hashText(JSON.stringify(shown));
    messageSignatures.set(msg, signature);
  }
  return signature;
}

// Built-in names also cover replies shown before the companion roster has loaded.
const defaultReplyAuthorNames = new Map([
  ['codex', 'ChatGPT'], ['claude', 'Claude'], ['antigravity', 'Gemini'],
  ['deepseek', 'DeepSeek'], ['ollama', 'Ollama'], ['grok', 'Grok'],
  ['kimi', 'Kimi'], ['qwen', 'Qwen'], ['codebuddy', 'Hunyuan'], ['qoder', 'Qoder'], ['qodercn', 'Qoder CN'], ['mcode', 'MiniMax'], ['opencode', 'OpenCode'], ['copilot', 'GitHub Copilot CLI'], ['zcode', 'GLM']
]);

function replyAuthor(providerId) {
  const room = globalThis.StarportAgentsRoom;
  const companion = room?.replyCompanion?.(providerId);
  if (companion?.name) return companion;
  const companions = globalThis.StarportWorkflows?.companions?.() || [];
  const matches = companions.filter(companion => companion.provider === providerId);
  if (matches.length === 1) return matches[0];
  return { name: defaultReplyAuthorNames.get(providerId) || provider(providerId)?.name || (providerId?.startsWith('acp-') ? providerId : t('助手')) };
}

const replyAuthorKey = author => JSON.stringify([author?.name, author?.avatar, author?.avatarImage]);
let renderedReplyAuthors = new Map();

function refreshReplyAuthorNames() {
  if (!state.chat || state.chat.id !== messageRowsChat) return;
  for (const [providerId, key] of renderedReplyAuthors) {
    if (replyAuthorKey(replyAuthor(providerId)) !== key) {
      renderMessages();
      return;
    }
  }
}

// What a row shows besides its message: language, the Markdown renderer coming back, trace level,
// reply author, tool name, chat title for memory receipts, a failed read of its process log, and for run cards
// their companions and toggles (StarportWorkflows.cardContext).
function rowContext(msg, author) {
  return [
    i18n.language,
    markdownGeneration,
    globalThis.StarportActivityModel?.level,
    provider(msg.provider)?.name,
    replyAuthorKey(author),
    state.chat?.title,
    msg.role==='user' ? globalThis.StarportUserProfile?.avatarSrc() : '',
    msg.id===messageEdit?.id ? 'editing' : '',
    msg.deferredTrace ? traceReads.get(traceKey(msg))?.error || '' : '',
    msg.details?.workflowRun ? globalThis.StarportWorkflows?.cardContext?.(msg) : '',
    msg.legacyCallSignature || '',
    msg.companionCalls?.map(call => [messageSignature(call), globalThis.StarportWorkflows?.cardContext?.(call)]) || '',
    msg.mentionReply ? [messageSignature(msg.mentionReply), traceReads.get(traceKey(msg.mentionReply))?.error] : ''
  ].join('|');
}

// A finished reply arrives with an outline of its process log: names, statuses and commentary.
// The log itself, with every input and output, is read the first time its process view opens.
const traceReads = new Map();
const traceKey = msg => (state.chat?.id || '') + ':' + msg.id;

function readTrace(msg) {
  const chatId = state.chat?.id;
  const key = traceKey(msg);
  if (!chatId || traceReads.get(key)?.loading) return;
  traceReads.set(key, { loading: true });
  api('/chats/' + chatId + '/messages/' + msg.id + '/trace')
    .then(trace => {
      traceReads.delete(key);
      const index = state.chat?.id === chatId ? state.messages.findIndex(row => row.id === msg.id) : -1;
      if (!state.messages[index]?.deferredTrace) return;
      const next = { ...state.messages[index] };
      next.details = { ...next.details, activity: trace.activity, tools: trace.tools };
      delete next.deferredTrace;
      state.messages[index] = next;
    })
    .catch(error => traceReads.set(key, { error: error.message }))
    .finally(() => renderMessages());
}

function activityOptions(msg, afterProcess, assignment) {
  const options = { el, t, markdown, chatId: state.chat?.id || '', autoOpen: false, collapseButton: true,
    nativeTree: true, afterProcess, ...traceOptions(msg) };
  // A saved turn with no tool log still needs a disclosure for its assignment.
  if (assignment && !options.lead && !options.pending && msg.status !== 'running' &&
      !StarportActivityModel.entries(msg).some(entry => entry.type !== 'agent')) options.lead = () => [];
  return options;
}

function renderMessageActivity(msg, afterProcess, assignment) {
  const display = globalThis.StarportThemeStudio?.replyForDisplay(msg) ?? msg;
  const node = StarportActivity.render(display, activityOptions(msg, afterProcess, assignment));
  return assignment ? StarportWorkflows.showAssignment(node, assignment, markdown) : node;
}

function traceOptions(msg) {
  // The outline lists every step, so one with none has no process worth opening.
  const model = globalThis.StarportActivityModel;
  if (!msg.deferredTrace || (model && !model.entries(msg).length)) return {};
  const error = traceReads.get(traceKey(msg))?.error;
  if (!error) return { pending: true, onOpen: () => readTrace(msg) };
  const retry = el('button', { type: 'button', class: 'secondary-button', text: t('重试') });
  retry.onclick = () => {
    traceReads.delete(traceKey(msg));
    readTrace(msg);
  };
  return { lead: () => [el('p', { class: 'native-empty', text: error }), retry] };
}

// The branch line is kept too while its source chat's title stays the same.
let branchRow = null;
function branchLine(branch) {
  const key = [JSON.stringify(branch), state.chats.find(row => row.id === branch.chatId)?.title, i18n.language].join('|');
  if (branchRow?.key !== key) branchRow = { key, node: branchOrigin(branch) };
  return branchRow.node;
}

let historyScrollTop;
let lastConversationScrollTop;
let olderMessageRequest;
let cancelHistoryAnchor;
let cancelBottomStick;
let conversationBottomReleased = false;
let conversationCollapsePosition;

function collapseAtHeading(heading, close, anchor = heading) {
  const box = heading.closest('#conversation');
  if (!box) {
    close();
    heading.focus({ preventScroll: true });
    return;
  }
  const bounds = box.getBoundingClientRect();
  const offset = anchor.getBoundingClientRect().top - bounds.top;
  const visible = offset >= 0 && offset + anchor.offsetHeight <= box.clientHeight;
  cancelHistoryAnchor?.();
  cancelStickToBottom();
  close();
  heading.focus({ preventScroll: true });
  box.scrollTo({
    top: box.scrollTop + anchor.getBoundingClientRect().top - bounds.top - (visible ? offset : 8),
    behavior: 'instant'
  });
  historyScrollTop = box.scrollTop;
  conversationCollapsePosition = { chatId: state.chat?.id, top: box.scrollTop };
}

// Keep the activity view's own close handler, which records its disclosure state.
$('#conversation')?.addEventListener('click', event => {
  const button = event.target.closest('.workflow-collapse');
  const heading = button?.closest('.native-workflow')?.querySelector(':scope > summary');
  if (!heading || !button.onclick) return;
  event.stopImmediatePropagation();
  collapseAtHeading(heading, () => button.onclick(event));
}, true);

function setupScrollToBottom() {
  const box = $('#conversation');
  const button = $('#scroll-to-bottom');
  if (!box || !button) return;
  let returning = false;
  function sync() {
    const distance = box.scrollHeight - box.scrollTop - box.clientHeight;
    if (returning && distance <= 2) return finish();
    const threshold = Math.max(180, Math.min(320, Math.round(box.clientHeight * .48)));
    button.hidden = returning || !box.clientHeight || distance <= threshold;
  }
  function finish() {
    if (!returning) return;
    returning = false;
    stickConversationToBottom();
    sync();
  }
  button.onclick = () => {
    cancelHistoryAnchor?.();
    cancelStickToBottom();
    conversationBottomReleased = false;
    returning = true;
    sync();
    const instant = matchMedia('(prefers-reduced-motion: reduce)').matches;
    box.scrollTo({ top: box.scrollHeight, behavior: instant ? 'instant' : 'smooth' });
    if (instant) finish();
  };
  function interrupt() {
    if (!returning) return;
    returning = false;
    sync();
  }
  for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown']) box.addEventListener(event, interrupt, { passive: true });
  box.addEventListener('scrollend', finish);
  box.addEventListener('scroll', sync, { passive: true });
  const observer = new ResizeObserver(() => {
    if (!box.clientHeight) returning = false;
    sync();
  });
  for (const node of [box, $('#messages'), $('#run-status'), $('#approvals'), $('#questions')]) {
    if (node) observer.observe(node);
  }
  sync();
  return () => {
    if (!returning) return;
    interrupt();
    box.scrollTo({ top: box.scrollTop, behavior: 'instant' });
  };
}
const cancelScrollToBottom = setupScrollToBottom();

function cancelStickToBottom() {
  cancelScrollToBottom?.();
  pendingConversationStick = undefined;
  cancelBottomStick?.();
}

function isConversationAtBottom(box) {
  const distance = box.scrollHeight - box.scrollTop - box.clientHeight;
  if (conversationCollapsePosition && conversationCollapsePosition.chatId === state.chat?.id) return false;
  return distance <= 1.5 || (!conversationBottomReleased && distance < 110);
}

function stickConversationToBottom() {
  const container = $('#conversation');
  cancelHistoryAnchor?.();
  cancelStickToBottom();
  conversationBottomReleased = false;
  conversationCollapsePosition = undefined;
  cancelBottomStick = StarportLive.stickToBottom(container, {
    targets: [container, $('#messages'), $('#approvals'), $('#questions'), $('#run-status')].filter(Boolean),
    onScroll: top => { historyScrollTop = top; },
    onFinish: reason => {
      cancelBottomStick = undefined;
      if (reason === 'user') conversationBottomReleased = true;
    },
  });
}

function renderMessageHistoryBar() {
  StarportHistoryNavigation.render($('#messages-history-bar'), state.messagePage, t);
}

function canFillMessageViewport(box, height = box.scrollHeight) {
  return state.messagePage.hasOlder && !state.messagePage.error && box.clientHeight > 0 && height < box.clientHeight * 1.4;
}

async function fillMessageViewport() {
  const page = state.messagePage;
  const box = $('#conversation');
  for (let i = 0; i < 3 && page === state.messagePage; i++) {
    if (i > 0 && !canFillMessageViewport(box)) break;
    if (!await loadOlderMessages()) break;
  }
}

async function loadOlderMessages({ includeMessageId } = {}) {
  const page = state.messagePage;
  const id = state.chat?.id, revision = viewRevision;
  if (!id || !page.hasOlder || !page.oldestId || state.openingChat) return false;
  if (page.loading) {
    if (!includeMessageId) return false;
    await olderMessageRequest;
    if (revision !== viewRevision || page !== state.messagePage || state.messages.some(row => row.id === includeMessageId)) return false;
    return loadOlderMessages({ includeMessageId });
  }
  const before = page.oldestId;
  page.loading = true;
  page.error = false;
  renderMessageHistoryBar();
  const query = new URLSearchParams({ before });
  if (includeMessageId) query.set('include', includeMessageId);
  const valid = () => revision === viewRevision && page === state.messagePage && page.oldestId === before;
  const pending = (async () => {
    try {
      const result = await api('/chats/' + id + '/messages?' + query);
      if (!valid()) return false;
      cancelStickToBottom();
      cancelHistoryAnchor?.();
      const box = $('#conversation');
      let anchor = StarportLive.messageAnchor(box, $('#messages').querySelectorAll(':scope > .message'));
      state.messages = StarportLive.prependMessagePage(state.messages, result.messages, state.deferredMessages);
      Object.assign(page, result.page, {
        oldestId: state.messages[0]?.id ?? null,
        totalCount: result.page.olderCount + state.messages.length,
        loading: false
      });
      box.classList.add('prepending-history');
      try {
        renderMessages({ stickToBottom: false });
        if (anchor && !anchor.row.isConnected) anchor = { ...anchor, row: findMessageTarget(anchor.row.dataset.messageId)?.row };
        if (!includeMessageId) {
          cancelHistoryAnchor = anchor?.row && StarportLive.restoreMessageAnchor(box, anchor, top => { historyScrollTop = top; }, () => {
            cancelHistoryAnchor = undefined;
            box.classList.remove('prepending-history');
          });
        } else if (anchor?.row?.isConnected) {
          box.scrollTo({ top: box.scrollTop + anchor.row.getBoundingClientRect().top - anchor.top, behavior: 'instant' });
        }
        historyScrollTop = box.scrollTop;
      } finally {
        if (!cancelHistoryAnchor) box.classList.remove('prepending-history');
      }
      return result.messages.length > 0;
    } catch (error) {
      if (valid()) page.error = true;
      return false;
    } finally {
      if (page === state.messagePage) {
        page.loading = false;
        renderMessageHistoryBar();
      }
    }
  })();
  olderMessageRequest = pending;
  return pending;
}

StarportHistoryNavigation.bind($('#messages-history-bar'), loadOlderMessages);
$('#conversation')?.addEventListener('scroll', ({ currentTarget: box }) => {
  const top = box.scrollTop;
  const previousTop = historyScrollTop ?? lastConversationScrollTop;
  lastConversationScrollTop = top;
  if (historyScrollTop !== undefined && Math.abs(top - historyScrollTop) <= 1) return;
  historyScrollTop = undefined;
  if (conversationCollapsePosition && Math.abs(top - conversationCollapsePosition.top) > 1)
    conversationCollapsePosition = undefined;
  const dist = box.scrollHeight - top - box.clientHeight;
  if (dist <= 1.5 || (top > previousTop && dist <= 28)) conversationBottomReleased = false;
  else if (top < previousTop) conversationBottomReleased = true;
  const page = state.messagePage;
  if (!state.openingChat && page.hasOlder && !page.loading && !page.error &&
      !document.body.classList.contains('world-fullscreen') &&
      box.clientHeight > 0 && box.scrollTop <= Math.max(240, box.clientHeight)) loadOlderMessages();
}, { passive: true });

// A direct reply and all its descendants share a work id. An ambiguous or
// unloaded parent leaves the calls visible in their own rows.
function projectDirectCalls(messages, chatId, mention) {
  const roots = new Map(), calls = new Map(), targets = new Map();
  const addRoot = (workId, row) => {
    if (!workId) return;
    roots.set(workId, roots.has(workId) && roots.get(workId)?.id !== row.id ? null : row);
  };
  const byId = new Map(messages.map(row => [row.id, row]));
  for (const row of messages) {
    if (row.chat_id !== chatId || row.role !== 'assistant') continue;
    const run = row.details?.workflowRun;
    if (run?.kind === 'adhoc' && (run.steps?.length || run.plan?.rows?.length) === 1) {
      addRoot(run.workId, row);
    } else if (!run) {
      const card = byId.get(mention.targets.get(row.id));
      if (card?.details.workflowRun?.steps?.length === 1) addRoot(row.details?.workId, card);
      else if (!row.details?.dispatchStep && !mention.targets.has(row.id)) addRoot(row.details?.workId, row);
    }
  }
  for (const row of messages) {
    const run = row.details?.workflowRun;
    if (row.chat_id !== chatId || row.role !== 'assistant' || run?.kind !== 'call' || run.collabRunId || !run.id) continue;
    const root = roots.get(run.workId);
    if (!root) continue;
    if (!calls.has(root.id)) calls.set(root.id, []);
    calls.get(root.id).push(row);
    targets.set(row.id, root.id);
  }
  for (const rows of calls.values()) rows.sort((a, b) => Date.parse(a.created) - Date.parse(b.created));
  return { calls, targets };
}

// Fold the displayed rows while keeping the raw page available for pagination and live sync.
let foldedCallTargets = new Map();
function projectCollaborationRows(messages, chatId) {
  const roots = new Map(), projected = new Map(), targets = new Map();
  for (const message of messages) {
    const run = message.details?.workflowRun;
    if (message.chat_id === chatId && run?.kind === 'collab' && run.id) roots.set(run.id, message);
  }
  for (const message of messages) {
    const call = message.details?.workflowRun, root = roots.get(call?.collabRunId);
    if (!root || message.chat_id !== chatId || call.kind !== 'call' || !call.id || call.steps?.length !== 1) continue;
    const step = call.steps[0], callId = step?.callId || call.id;
    if (!step?.companionId) continue;
    const run = root.details.workflowRun;
    let entry = projected.get(root.id);
    if (!entry) {
      entry = { steps: [...run.steps || []], signatures: [], ids: new Set(run.steps?.map(item => item.callId) || []) };
      projected.set(root.id, entry);
    }
    targets.set(message.id, root.id);
    if (entry.ids.has(callId)) {
      const index = entry.steps.findIndex(item => item.callId === callId);
      if (index >= 0 && !entry.steps[index].legacyMessageId) {
        entry.steps[index] = { ...entry.steps[index], legacyMessageId: message.id };
        entry.signatures.push([message.id]);
      }
      continue;
    }
    entry.ids.add(callId);
    entry.steps.push({ ...step, callId, key: 'legacy:' + message.id, roleId: step.roleId || step.positionId,
      caller: step.caller || call.caller, legacyCall: message,
      parentCallId: step.parentCallId === undefined ? call.parentCallId : step.parentCallId,
      notes: [...new Set([...step.notes || [], ...call.notes || []])] });
    entry.signatures.push([message.id, message.details.liveRevision, messageSignature(message)]);
  }
  const mention = StarportMentionTurns.project(messages);
  const direct = projectDirectCalls(messages, chatId, mention);
  foldedCallTargets = new Map([...targets, ...mention.targets, ...direct.targets]);
  return messages.flatMap(raw => {
    if (mention.targets.has(raw.id) || direct.targets.has(raw.id)) return [];
    if (targets.has(raw.id)) return [];
    const entry = projected.get(raw.id);
    const input = mention.projected.get(raw.id) || raw;
    if (direct.calls.has(raw.id) || mention.projected.has(raw.id)) {
      return [{ raw, msg: { ...input, companionCalls: direct.calls.get(raw.id), mentionReply: mention.replies.get(raw.id) } }];
    }
    if (!entry?.signatures.length) return [{ msg: raw, raw }];
    return [{ raw, msg: { ...raw, legacyCallSignature: JSON.stringify(entry.signatures),
      details: { ...raw.details, workflowRun: { ...raw.details.workflowRun, steps: entry.steps } } } }];
  });
}

function findMessageTarget(id, { open = false } = {}) {
  const rootId = foldedCallTargets.get(id);
  const row = [...$('#messages').children].find(node => node.dataset.messageId === (rootId || id));
  if (!row) return null;
  if (!open) return { row, target: row };
  if (rootId || row.querySelector(':scope > .wf-direct-call-card'))
    row.querySelector('.wf-card-head[aria-expanded="false"]')?.click();
  if (!rootId) return { row, target: row };
  const step = [...row.querySelectorAll('[data-call-message-id],[data-legacy-message-id]')]
    .find(node => node.dataset.callMessageId === id || node.dataset.legacyMessageId === id);
  if (step) {
    for (let parent = step.parentElement; parent && parent !== row; parent = parent.parentElement) {
      if (parent.matches('details.wf-call-tree:not([open])')) parent.querySelector(':scope > summary').click();
      if (parent.matches('.wf-call-fold-body[hidden]')) {
        parent.parentElement.querySelector('.wf-call-fold-toggle').click();
      }
    }
    if (step.matches('details:not([open])')) step.querySelector(':scope > summary').click();
    step.querySelector(':scope > header .wf-call-toggle[aria-expanded="false"]')?.click();
    return { row, target: step };
  }
  const mentionStep = row.querySelector('[data-mention-input]')?.closest('.wf-step');
  return { row, target: mentionStep || row };
}

function renderMessages({ stickToBottom = true } = {}) {
  const container = $('#conversation');
  const atBottom = stickToBottom && (cancelBottomStick || isConversationAtBottom(container));
  renderMessageHistoryBar();
  const root = $('#messages');
  const focusedInput = document.activeElement;
  globalThis.StarportActivity?.remember(root);
  const chatId = state.chat?.id || null;
  const switching = messageRowsChat !== chatId;
  if (switching) {
    globalThis.StarportThemeStudio?.syncPreview(chatId, root);
    const nextRows = previousMessageRows?.chatId === chatId ? previousMessageRows.rows : new Map();
    previousMessageRows = messageRowsChat && !globalThis.StarportMobileOffline && messageRows.size <= MAX_CACHED_MESSAGE_ROWS
      ? { chatId: messageRowsChat, rows: messageRows }
      : null;
    messageRows = nextRows;
    messageRowsChat = chatId;
  }
  if (switching) messageEdit = null;
  const wanted = [];
  const branch = state.chat?.options?.branch;
  if (branch && !branch.at) wanted.push(branchLine(branch));
  const today = new Date();
  let previousDate;
  const seen = new Set();
  const replyAuthors = new Map();
  for (const { msg, raw } of projectCollaborationRows(StarportLive.orderedMessages(state.messages), chatId)) {
    const date = new Date(msg.created);
    if (Number.isFinite(date.getTime())) {
      if (!previousDate || previousDate.toDateString()!==date.toDateString() || date-previousDate>=600000)
        wanted.push(dividerFor(msg,date,today));
      previousDate = date;
    }
    let author;
    try {
      const signature = messageSignature(raw);
      if (msg.role === 'assistant' && !msg.details?.workflowRun) {
        author = msg.details?.replyAuthor;
        if (!author?.name) {
          if (!replyAuthors.has(msg.provider)) replyAuthors.set(msg.provider, replyAuthor(msg.provider));
          author = replyAuthors.get(msg.provider);
        }
      }
      const context = rowContext(msg, author);
      const cached = messageRows.get(msg.id);
      // Session recovery buttons follow the run state, not the message.
      let reuse = cached && cached.signature === signature && cached.context === context && !msg.details?.nativeConflict;
      // Rebuilding a live editor for a title/locale refresh destroys the OS composition.
      // Keep its old context so the next render after editing still refreshes the row.
      if (msg.id === messageEdit?.id && cached?.node.contains(document.activeElement) &&
          document.activeElement.closest('.message-edit-form')) reuse = true;
      const streamingUpdate = reuse && cached.raw !== raw && liveReply(msg);
      // A running reply keeps its row; its process and answer change in place.
      if (streamingUpdate)
        reuse = !!cached.activity && StarportActivity.update(cached.activity, msg,
          activityOptions(msg, cached.activity.querySelector(':scope > .wf-direct-calls')));
      const row = reuse ? cached.node : messageRow(msg, author);
      if (reuse) {
        if (streamingUpdate) syncReplyCopy(row);
        if (msg.mentionReply && cached.msg.mentionReply !== msg.mentionReply)
          updateMentionTurn(row, msg.mentionReply);
        cached.msg = msg;
        cached.raw = raw;
      }
      else messageRows.set(msg.id, { signature, context, node: row, msg, raw,
        activity: replyContent(row).querySelector(':scope > .native-activity') });
      wanted.push(row);
    } catch (error) {
      console.error('Could not render message', { chatId, messageId: msg.id }, error);
      messageRows.delete(msg.id);
      wanted.push(failedMessageRow(msg, author, error));
    }
    seen.add(msg.id);
    if (state.chat?.options?.branch?.at === msg.id) wanted.push(branchLine(state.chat.options.branch));
  }
  for (const id of dividerNodes.keys()) if (!seen.has(id)) dividerNodes.delete(id);
  for (const id of messageRows.keys()) if (!seen.has(id)) messageRows.delete(id);
  renderedReplyAuthors = new Map([...replyAuthors].map(([id, author]) => [id, replyAuthorKey(author)]));
  // Put rows in order. Rows that stay are never moved: moving one makes the browser restyle and
  // lay out everything after it again, which takes most of a second in a long conversation.
  if (switching) {
    const fragment = document.createDocumentFragment();
    for (const node of wanted) fragment.append(node);
    root.replaceChildren(fragment);
  } else {
    const keep = new Set(wanted);
    let cursor = root.firstChild;
    for (const node of wanted) {
      while (cursor && !keep.has(cursor)) {
        const next = cursor.nextSibling;
        cursor.remove();
        cursor = next;
      }
      if (node === cursor) cursor = cursor.nextSibling;
      else root.insertBefore(node, cursor);
    }
    while (cursor) {
      const next = cursor.nextSibling;
      cursor.remove();
      cursor = next;
    }
  }
  globalThis.StarportThemeStudio?.syncPreview(chatId, root, true);
  renderRun();
  if (focusedInput !== document.activeElement && focusedInput?.isConnected && runInputPanels.some(panel => panel.contains(focusedInput)))
    focusedInput.focus({ preventScroll: true });
  globalThis.StarportSubagents?.tick();
  globalThis.StarportActivity?.restoreFocus(root);
  if (atBottom) {
    if (cancelBottomStick) cancelBottomStick.sync();
    else {
      container.scrollTo({ top: container.scrollHeight, behavior: 'instant' });
      historyScrollTop = container.scrollTop;
    }
  }
  markViewed();
  globalThis.StarportAgentsRoom?.scheduleRender();
}

function replyContent(row) {
  return row.querySelector(':scope > .wf-direct-call-card > .wf-card-body') || row;
}

// Streaming replies keep their row when the answer first appears or changes.
function syncReplyCopy(row) {
  const content = replyContent(row);
  const button = content.querySelector(':scope > .message-actions > .message-copy');
  if (button) button.hidden = !content.querySelector(':scope > .native-activity > .native-final-answer');
}

// One message as a conversation row.
function failedMessageRow(msg, author, error) {
  const run = msg.details?.workflowRun;
  const header = run?.title || (msg.role === 'user' ? t('你') : author?.name || msg.details?.replyAuthor?.name || t('助手'));
  const summary = String(error?.message ?? error).split(/\r?\n/, 1)[0].slice(0, 180);
  const steps = Array.isArray(run?.steps) ? run.steps : [];
  const dispatchTask = msg.role === 'user' ? msg.details?.dispatchStep?.task : '';
  const content = dispatchTask || msg.content ||
    steps.filter(step => typeof step?.output === 'string' && step.output)
      .map(step => [step.companionName, step.output].filter(Boolean).join('\n')).join('\n\n');
  const label = i18n.language === 'en' ? 'Could not display this message' : '这条消息无法显示';
  return el('article', { class: 'message ' + msg.role, 'data-message-id': msg.id }, [
    el('div', { class: 'message-header' }, [
      el('strong', { text: header })
    ]),
    el('div', { class: 'error-note', text: summary ? `${label} · ${summary}` : label }),
    content ? el('div', { class: 'message-body plain-text', text: content }) : null
  ]);
}

const mentionAssignments = new WeakMap();

function mentionTurnContent(reply, assignment) {
  const current = state.messages.find(row => row.id === reply.id) || reply;
  const node = el('div', { class: 'wf-attended-reply' }, [messageRow(current, null, { inline: true, assignment })]);
  if (assignment) mentionAssignments.set(node, assignment);
  return node;
}

function updateMentionTurn(card, reply) {
  const row = card.querySelector('.wf-attended-reply > .message');
  if (!row) return;
  const assignment = mentionAssignments.get(row.parentElement);
  const preview = row.parentElement.parentElement.querySelector('.wf-attended-preview');
  if (preview) preview.hidden = !!StarportWorkflows.splitDuty(StarportActivityModel.answer(reply).text).duty;
  const process = row.querySelector(':scope > .native-activity');
  if (StarportActivity.update(process, reply, activityOptions(reply, undefined, assignment))) {
    if (assignment) StarportWorkflows.showAssignment(process, assignment, markdown);
    syncReplyCopy(row);
  } else {
    StarportActivity.remember(row);
    const next = messageRow(reply, null, { inline: true, assignment });
    row.replaceWith(next);
    StarportActivity.restoreFocus(next);
  }
}

function messageRow(msg, author, { inline = false, assignment } = {}) {
  // A workflow or @companion run is a card the server keeps current, not a model reply.
  const workflows = msg.details?.workflowRun ? globalThis.StarportWorkflows : null;
  // Show the task assigned to the current companion.
  const dispatchStep = msg.role === 'user' ? msg.details?.dispatchStep : null;
  const userText = msg.role === 'user' ? (dispatchStep ? dispatchStep.task : msg.content) : '';
  const ordinaryUser = msg.role === 'user' && !dispatchStep;
  const userAttachments = ordinaryUser ? msg.details?.attachments || [] : [];
  const rawModel = msg.details?.model || msg.details?.context?.model;
  const callCard = !workflows && msg.companionCalls ? globalThis.StarportWorkflows : null;
  const header = inline || callCard ? null : workflows
    ? workflows.cardHeader(msg)
    : dispatchStep ? el('div', { class: 'message-header' }, [
        el('span', { class: 'provider-mark', text: '@' }),
        el('strong', { text: t('点名里交给当前对话伙伴的部分') })
      ])
    : ordinaryUser ? null : StarportUI.replyHeader({ ...author, name: author?.name || t('助手') },
        msg.details?.replyAuthor?.gearName, rawModel);
  const row = el(
    'article',
    { class: 'message ' + msg.role + (workflows ? ' workflow-run' : '') + (dispatchStep ? ' dispatch-step' : ''), 'data-message-id': msg.id,
      ...(ordinaryUser ? { 'aria-label': t('你') } : {}) },
    [
      header,
      msg.role === 'user' && msg.details?.runRef && globalThis.StarportWorkflows
        ? StarportWorkflows.refChip(msg.details.runRef)
        : null,
      dispatchStep && globalThis.StarportWorkflows ? StarportWorkflows.cardRef(dispatchStep.cardId) : null,
      msg.role === 'user'
        ? el('div', { class: 'message-body', text: userText })
        : workflows
          ? workflows.renderCard(msg)
          : renderMessageActivity(msg, callCard?.directCallList(msg, author), assignment)
    ]
  );
  const themeCard = globalThis.StarportThemeStudio?.card(msg, state.chat?.id || null);
  if (themeCard) row.append(themeCard);
  if (msg.details?.attachments?.length && !dispatchStep && messageEdit?.id !== msg.id) {
    row.append(globalThis.StarportComposer?.attachmentList(msg.details.attachments) || '');
  }

  if (msg.details?.guidance) {
    const labels = {
      sending: '正在提交…',
      queued: '已排队，当前任务完成后继续',
      accepted: '已交给当前任务',
      delivered: '已发送至原工具',
      'not-delivered': '未送达原工具'
    };
    if (msg.provider === 'claude') labels.queued = '等待 Claude 在执行间隙接收';
    if (['opencode', 'codebuddy', 'grok'].includes(msg.provider)) labels.queued = '等待原工具在执行间隙接收';
    row.append(
      el('small', { class: 'guidance-receipt', text: t(labels[msg.details.guidance.state] || '未确认送达') })
    );
  }
  if (msg.status === 'running' && msg.details?.connectionRetry) {
    row.append(el('div', { class: 'notice connection-retry', text: t('服务连接中断，正在重连。') }));
  }
  const recovered = msg.status === 'complete'
    ? new Set((msg.details?.diagnostics || []).filter(entry => entry.kind === 'native-error' && entry.willRetry).map(entry => entry.error))
    : null;
  for (const text of msg.details?.notices || []) {
    if (recovered && (recovered.has(text) || msg.provider === 'claude' && /^服务重试 \d+\/\d+:/.test(text))) continue;
    if (/^(?:(?:较早的|摘要之后另有) \d+ 条消息未直接附带给本次模型|有 \d+ 条较早的消息既未经整理也未附带)/.test(text)) continue;
    const receipt = el('div', { class: 'notice', text: notice(text) });
    if (String(text).startsWith('最新请求或本轮材料超过')) {
      receipt.append(el('button', {
        type: 'button', class: 'context-settings-link', text: t('原理 / 调整交接预算'),
        onclick: () => globalThis.StarportContextSettings?.open()
      }));
    }
    row.append(receipt);
  }
  if (msg.details?.error && !(inline && msg.status === 'interrupted')) {
    row.append(el('div', { class: 'error-note', text: notice(msg.details.error) }));
    const setup = globalThis.StarportSetup;
    if (setup?.connectionError(msg.details.error) && provider(msg.provider) && !provider(msg.provider).custom) {
      row.append(el('button', {type:'button',class:'room-text-action',text:t('排查连接'),
        onclick:() => setup.recover(provider(msg.provider), true)}));
      const original = state.messages.at(-2);
      if (!inline && state.messages.at(-1)?.id === msg.id && original?.role === 'user' &&
          !state.chat?.options?.desk && !original.details?.dispatchStep && !original.details?.guidance &&
          !original.details?.nativeQuestionReply) {
        row.append(el('button', {type:'button',class:'room-text-action',text:t('编辑并重发'),
          onclick:() => beginMessageEdit(original)}));
      }
    }
    const recovery = globalThis.StarportCodexSession?.render(msg);
    if (recovery) row.append(recovery);
  } else if (!inline && msg.status === 'interrupted') {
    row.append(el('div', { class: 'message-status-note', text: t('本次执行已停止，已有内容已保存。') }));
  }
  const actions = el('div', { class: 'message-actions' });
  const copy = globalThis.StarportCodeCopy?.messageButton;
  const editable = ordinaryUser && !msg.details?.guidance && !msg.details?.nativeQuestionReply && !state.chat?.options?.desk;
  if (editable) actions.append(messageAction('branch','从这里分支',() => branchFrom(msg.id)),
    messageAction('edit','编辑消息',() => beginMessageEdit(msg)));
  if (msg.role === 'user' && (userText?.trim() || userAttachments.length) && copy) {
    actions.append(copy(() => userText, {attachments:userAttachments}));
  }
  if (msg.role === 'assistant' && !workflows && copy) {
    actions.append(copy(() => StarportActivityModel.answer(
      (inline ? state.messages.find(row => row.id === msg.id) : messageRows.get(msg.id)?.msg) ?? msg).text, { reply: true }));
  }
  if (msg.role === 'assistant' && !workflows && !['running','pending'].includes(msg.status)) {
    if (!state.chat?.options?.desk) actions.append(messageAction('branch','从这里分支',() => branchFrom(msg.id)));
    const cache = globalThis.StarportPromptCache;
    const stat = cache?.stat(msg.promptCache ?? cache.legacy(msg), el);
    if (stat) actions.append(stat);
  }
  if (actions.childElementCount && messageEdit?.id !== msg.id) {
    row.append(actions);
    if (msg.role === 'assistant') syncReplyCopy(row);
  }
  row.oncontextmenu = event => {
    if (event.defaultPrevented || StarportFiles.nativeContext(event)) return;
    if (!event.target.closest('.message-body') || event.target.closest('button, a, summary, img, [role="button"]')) return;
    const available = [['copy', '复制'], ['branch', '分支'], ['edit', '编辑']].flatMap(([kind, label]) => {
      const button = actions.querySelector('.message-' + kind);
      if (!button?.isConnected || button.hidden || (kind === 'edit' && messageEditBlocked())) return [];
      return [{ label, disabled: button.disabled, action: () => button.click() }];
    });
    if (!available.length) return;
    event.preventDefault();
    StarportFiles.contextMenu(event.target.closest('.message-body'), event, {
      id: 'message-actions-menu',
      label: '消息操作',
      actions: available
    });
  };
  if (ordinaryUser) {
    const main = el('div',{class:'user-message-main'},Array.from(row.childNodes));
    if (messageEdit?.id === msg.id) main.querySelector('.message-body').replaceWith(editForm(msg,messageEdit));
    const avatar = el('img',{class:'user-avatar message-user-avatar',alt:'',draggable:'false',
      src:globalThis.StarportUserProfile?.avatarSrc() || '/world/player-avatars/navigator-male.png'});
    row.append(el('div',{class:'user-message-row'},[main,avatar]));
  }
  if (callCard) row.append(callCard.directCallCard(msg, author, Array.from(row.childNodes)));
  return row;
}

let messageEdit = null;

function messageAction(kind,label,onclick) {
  const button = el('button',{type:'button',class:'message-'+kind,title:t(label),'aria-label':t(label),onclick});
  const path = kind === 'branch'
    ? '<circle cx="7" cy="5" r="2"/><circle cx="7" cy="19" r="2"/><circle cx="17" cy="6" r="2"/><path d="M7 7v10m10-9c0 5-10 3-10 8"/>'
    : '<path d="m4 16-1 5 5-1L20 8a2.8 2.8 0 0 0-4-4L4 16Zm10-10 4 4"/>';
  button.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+path+'</svg>';
  return button;
}

function messageEditBlocked() {
  return !state.chat || state.run || state.collabRunning || state.workflowRunning ||
    state.active?.includes(state.chat.id) || globalThis.StarportWorkflows?.chatBusy?.(state.chat.id);
}

function beginMessageEdit(msg) {
  if (!state.chat) return;
  if (messageEditBlocked()) return toast('请先停止当前任务后再编辑消息');
  if (messageEdit?.saving) return;
  cancelStickToBottom();
  const attachments = [...(msg.details?.attachments || [])];
  const text = globalThis.StarportMessageClipboard?.attachmentOnly(msg.content || '', attachments) ? '' : msg.content;
  messageEdit = {id:msg.id,chatId:state.chat.id,text,attachments,attachmentsDirty:false,uploading:false,
    isolated:msg.details?.dispatch?.isolated === true,
    mentionRefs:Array.isArray(msg.details?.mentionRefs) ? msg.details.mentionRefs.map(ref=>({...ref})) : []};
  renderMessages({stickToBottom:false});
  const area = $('.message-edit-form textarea');
  area.focus();
  area.setSelectionRange(area.value.length,area.value.length);
  area.dispatchEvent(new Event('input'));
  area.form.scrollIntoView({block:'nearest',behavior:'instant'});
}

function editForm(msg,edit) {
  const area = el('textarea',{value:edit.text,'aria-label':t('编辑消息')});
  const mentionArea = el('div',{class:'message-edit-input'},[area]);
  const W = globalThis.StarportWorkflows;
  const room = globalThis.StarportAgentsRoom;
  const cancel = el('button',{type:'button',text:t('取消'),onclick:() => {
    if (edit.saving) return;
    messageEdit=null;
    renderMessages({stickToBottom:false});
    findMessageTarget(msg.id)?.row?.querySelector('.message-edit')?.focus();
  }});
  const save = el('button',{type:'submit',class:'primary-button',text:t('保存并重发')});
  const hasLater = state.messages.at(-1)?.id !== msg.id;
  const attachmentStrip = el('div',{class:'message-edit-attachments'});
  const recipients = el('small',{class:'message-edit-recipients',hidden:true,'aria-live':'polite'});
  const oneWay = el('button',{type:'button',class:'room-one-way',text:t('单向可见'),hidden:true,
    onclick:()=>{edit.isolated=!edit.isolated;refreshMentions();}});
  const form = el('form',{class:'message-edit-form'},[mentionArea,attachmentStrip,recipients,hasLater?
    el('small',{text:t('修改后将清除此后的对话轮次并重新发送（仅修改对话记录，不会撤销已改动的文件）。')}):null,
    el('div',{class:'message-edit-actions'},[oneWay,el('div',{class:'message-edit-buttons'},[cancel,save])])]);
  const picker = globalThis.StarportMentionPicker?.attach(area,{initialRefs:edit.mentionRefs,container:mentionArea});
  const scanMentions = () => {
    const refs=edit.mentionRefs=picker?.refs() ?? edit.mentionRefs;
    const {hits,error}=W?.status === 'ready' ?
      W.scanMentions(edit.text,room?.mentionMembers() || [],{main:true,refs}) : {hits:[]};
    const unique=[...new Map(hits.map(({companion})=>[companion.id,companion])).values()];
    return {hits,error,refs,unique,card:unique.length>0&&(edit.isolated||unique.length>1||!unique[0].main)};
  };
  const refreshMentions = () => {
    const {hits,error,unique,card}=scanMentions();
    oneWay.hidden=!W?.data?.oneWay||!hits.length||(!edit.isolated&&unique.some(c=>c.id==='main'));
    oneWay.setAttribute('aria-pressed',String(edit.isolated));
    oneWay.title=t(edit.isolated?'允许伙伴查看之前的对话':'仅让伙伴查看本条消息');
    recipients.hidden=!!error||!card;
    recipients.textContent=recipients.hidden?'':t('点名：{names}',{
      names:unique.map(c=>c.id==='main'?t(c.name):c.name).join(t('、'))
    });
    picker?.refresh();
  };
  const syncSave = () => {
    save.disabled=edit.saving||edit.uploading||!(edit.text.trim()||edit.attachments.length);
    oneWay.disabled=!!edit.saving;
  };
  const refreshAttachments = () => {
    attachmentStrip.hidden = !edit.attachments.length;
    attachmentStrip.replaceChildren();
    const list = edit.attachments.length && globalThis.StarportComposer?.attachmentList(edit.attachments,{
      compact:true,onRemove:row=>{
        if(edit.saving||edit.uploading)return;
        updateAttachments(edit.attachments.filter(item=>item.id!==row.id));
      }
    });
    if(list)attachmentStrip.append(list);
    syncSave();
  };
  const updateAttachments = rows => {
    if(messageEdit!==edit || (rows.length===edit.attachments.length &&
        rows.every((row,index)=>row.id===edit.attachments[index].id)))return;
    edit.attachments=rows;
    edit.attachmentsDirty=true;
    refreshAttachments();
  };
  refreshAttachments();
  refreshMentions();
  area.oninput=()=>{
    edit.text=area.value; area.style.height='auto'; area.style.height=area.scrollHeight+'px';
    refreshMentions(); syncSave();
  };
  area.addEventListener('compositionend',refreshMentions);
  area.onpaste=event=>globalThis.StarportMessageClipboard?.paste(event,{
    readRows:()=>edit.attachments,commit:updateAttachments,
    busy:async work=>{
      if(edit.saving||edit.uploading)return;
      edit.uploading=true;syncSave();
      try{await work();}
      finally{edit.uploading=false;syncSave();}
    }
  });
  form.onkeydown=event=>{
    if(picker?.keydown(event)||event.isComposing||event.keyCode===229)return;
    if(event.key==='Escape'){event.preventDefault();cancel.click();}
    if(event.key==='Enter'&&(event.ctrlKey||event.metaKey)){event.preventDefault();form.requestSubmit();}
  };
  form.onsubmit=async event=>{
    event.preventDefault();
    edit.text=area.value;
    if(edit.saving||edit.uploading||!(edit.text.trim()||edit.attachments.length))return;
    const {hits,error,refs,card}=scanMentions();
    if(error)return toast(t(error));
    const body={text:edit.text};
    if(hits.length){
      const rest=hits.reduceRight((text,hit)=>text.slice(0,hit.start)+text.slice(hit.end),edit.text).trim();
      if(!rest&&!edit.attachments.length)return toast(t('写下要交给他们的事'));
      if(!rest)body.text=edit.text.trimEnd()+' '+t('请查看这些附件。');
      body.dispatch={isolated:!!edit.isolated,...(refs.length?{mentionRefs:refs}:{})};
    }
    edit.saving=save.disabled=cancel.disabled=area.disabled=true;
    syncSave();
    const submission=globalThis.StarportWorkRequests?.started?.();
    try {
      const saveBeforeEdit=saveChain;
      if(edit.attachmentsDirty)body.attachments=edit.attachments.map(row=>row.id);
      if(globalThis.StarportThemeCommand?.describe(body.text)!=null&&!state.chat?.options?.desk){
        const previous=edit.themeSnapshot;
        body.viewport=previous?.text===body.text?previous.viewport:globalThis.StarportThemeCommand.viewport();
        edit.themeSnapshot={text:body.text,viewport:body.viewport};
      }
      const resend=async collab=>{
        const target=collab||card?null:snapshotChatTarget(edit.chatId);
        await saveBeforeEdit;
        if(state.chat?.id!==edit.chatId||messageEdit!==edit)return;
        if(collab)body.collab=collab;
        else if(target?.companion?.id){
          body.companionId=target.companion.id;
          if(target.companion.gearId)body.gearId=target.companion.gearId;
        }
        return api('/chats/'+edit.chatId+'/messages/'+msg.id+'/edit','POST',body);
      };
      const result=await (hits.length?resend(null):room?.withSelectedCollabSeats
        ?room.withSelectedCollabSeats(edit.chatId,resend):resend(room?.selectedCollabRunTarget?.(edit.chatId)));
      if(!result)return;
      globalThis.StarportWorkRequests?.accepted?.(edit.chatId,submission);
      if(result.assistant?.details?.workflowRun)globalThis.StarportWorkflows?.load?.();
      if(state.chat?.id!==edit.chatId)return;
      messageEdit=null;
      const {id,user,assistant,...snapshot}=result;
      applyChatSnapshot(snapshot,false);
      renderView();
      stickConversationToBottom();
      liveSync?.reconcile();
    } catch(error){ toast(error.message); }
    finally {edit.saving=cancel.disabled=area.disabled=false;syncSave();}
  };
  return form;
}

async function branchFrom(messageId, {draftText} = {}) {
  const chatId = state.chat?.id;
  if (!chatId) return;
  try {
    const route = state.chat.project_bound ? '/workbench/chats/' : '/chats/';
    const chat = await api(route + chatId + '/branch', 'POST', { messageId });
    if (chat.project_bound && !state.chats.some(row => row.id === chat.id)) state.chats = [chat, ...state.chats];
    const draft = chat.branchDraft?.text ?? draftText;
    if (typeof draft === 'string') {
      globalThis.StarportMentionPicker?.forget(draftKey(chat.id));
      if (globalThis.StarportDrafts) StarportDrafts.edit(chat.id, draft);
      else localStorage.setItem(draftKey(chat.id), draft);
    }
    await openChat(chat.id);
    if (state.chat?.id===chat.id && typeof draft === 'string') {
      $('#prompt').focus();
    }
    toast('已开分支：{title}', { title: chat.title });
  } catch (error) {
    toast(error.message);
  }
}
function branchOrigin(branch) {
  const source = state.chats.find(row => row.id === branch.chatId);
  const line = el('div', { class: 'branch-origin' });
  if (!source) {
    line.append(el('span', { text: t('分支起点 · 原对话已删除') }));
    return line;
  }
  const open = el('button', { type: 'button', text: source.title });
  open.onclick = () => openChat(source.id).catch(error => toast(error.message));
  line.append(el('span', { text: t('分支起点 · 以上内容复制自') }), open);
  return line;
}

let approvalKey = '';
let questionKey = '';
const runInputPanels = [$('#approvals'), $('#questions')].filter(Boolean);

function renderQuestions() {
  const root = runInputPanels.find(panel => panel.id === 'questions');
  if (!root || !globalThis.StarportQuestions) return;
  const { message, questions } = StarportQuestions.latest(state);
  const chatId = state.chat?.id;
  const key = JSON.stringify([
    i18n.language,
    chatId,
    message?.id,
    questions.map(q => q.id),
    state.run?.inputMode,
    !!state.run,
    state.run?.inputReady
  ]);
  if (key === questionKey) return;
  questionKey = key;
  StarportApprovals.remember(root);
  root.replaceChildren();
  if (!questions.length || !chatId) return;

  const description = state.run
    ? t(
        state.run.inputMode === 'steer'
          ? '回答会作为补充指示加入当前任务，不会停止任务。'
          : '回答会加入队列，原工具完成当前任务后继续处理。'
      )
    : t('提交后继续这段对话；输入框里的草稿会保留。');

  root.append(
    StarportApprovals.render(
      {
        id: 'text:' + message.id,
        provider: message.provider,
        kind: 'question',
        params: {
          title: t('回答助手的问题'),
          description,
          questions,
          canCancel: false,
          submitDisabled: !!state.run && !state.run.inputReady
        }
      },
      {
        el,
        t,
        scope: chatId,
        answer: async response => {
          if (
            state.chat?.id !== chatId ||
            state.messages.findLast(row => row.role === 'assistant')?.id !== message.id
          ) {
            throw new Error(t('问题已失效，请重新打开对话'));
          }
          if (response.decision === 'skip') {
            const data = await api('/chats/' + chatId + '/question-skip', 'POST', {
              replyTo: { messageId: message.id, questions: questions.map(q => q.id) }
            });
            liveSync?.receive(data);
            if (state.chat?.id === chatId) renderQuestions();
            return;
          }
          const text = StarportQuestions.answerText(questions, response.answers);
          const metadata = {
            replyTo: { messageId: message.id, questions: questions.map(q => q.id) },
            preserveDraft: true
          };
          if (state.run) return sendGuidance(text, metadata);
          return sendMessage(text, metadata);
        },
        onError: error => toast(error.message)
      }
    )
  );
}

function runStatusLine(run) {
  if (!run) return '';
  const approvals = run.approvals?.length;
  // The reply is in; Claude Code continues once its background agents report.
  const background = run.phase === 'background';
  const parts = [
    t(approvals ? '等待你的决定' : background ? '正在等待后台任务…' : '正在处理…')
  ];
  if (!approvals && !background) {
    const tools = [...state.messages].reverse().find(m => m.role === 'assistant')?.details?.tools || [];
    const current = tools.filter(tool => tool.status === 'running').pop();
    if (current) parts.push(t('正在执行：{name}', { name: current.name || t('工具') }));
  }
  const children =
    globalThis.StarportSubagents?.rows([...state.messages].reverse().find(m => m.role === 'assistant')) || [];
  if (children.length) parts.push(StarportSubagents.summary(children));
  parts.push(t('已运行 {time}', { time: formatDuration((Date.now() - new Date(run.started).getTime()) / 1000) }));
  if (run.stalled) {
    parts.push(t('已 {time} 没有新输出', { time: formatDuration((Date.now() - run.lastEventAt) / 1000) }));
  }
  return parts.join(' · ');
}

function describeQueueTarget(row) {
  const W = globalThis.StarportWorkflows;
  if (row?.details?.collab) {
    const { mountId, collabId, snapshot } = row.details.collab;
    const mount = mountId ? W?.collabMount?.(mountId) : null;
    const id = collabId || mount?.collabId;
    const template = id && W?.collaboration?.(id);
    const name = W?.collabName?.(template) || t('协作');
    if (Array.isArray(snapshot?.seats)) {
      const seats = snapshot.seats.map(seat => ({
        role: (i18n.language === 'en' ? seat.roleNameEn || seat.roleName : seat.roleName) || '',
        person: { id: seat.companionId, name: seat.companionName, avatar: seat.avatar, avatarImage: seat.avatarImage },
        gear: seat.gearName,
        capacity: seat.capacity
      }));
      return { label: name, seats, title: [name, ...seats.map(({ role, person, gear, capacity }) =>
        [role, person.name, gear, capacity == null ? '' : '×' + capacity].filter(Boolean).join(' · ')),
        row.details.error].filter(Boolean).join('\n') };
    }
    const chatId = state.chat?.id;
    if (W?.status !== 'ready' || !W.collabTarget) return { label: name };
    let issue;
    if (mountId && (!mount || mount.chatId !== chatId)) issue = t('已卸下');
    else if (!template) issue = t('协作模板不存在');
    else if (mount && mount.collabId !== id) issue = t('协作挂载与模板不一致');

    const target = issue ? null : W.collabTarget(id, chatId, state.chat?.project_id);
    if (target) {
      if (target.active === false && (mountId || !state.chat?.project_bound)) issue = t('已暂停');
      else issue = target.blockers?.[0];
    } else if (!issue) issue = t('协作挂载不存在');
    const seats = target ? W.collabParticipants(target).seats.filter(seat => seat.person)
      .map(({ roleLabel, person, gear }) => ({
        role: roleLabel, gear, person: { id: person.id, name: person.name, avatar: person.avatar, avatarImage: person.avatarImage }
      })) : [];
    return { label: issue ? name + ' · ' + issue : name, seats,
      title: [name, ...seats.map(({ role, person, gear }) => [role, person.name, gear].filter(Boolean).join(' · ')), issue]
        .filter(Boolean).join('\n') };
  }
  if (row?.details?.workflow) {
    const mount = W?.mount?.(row.details.workflow.mountId);
    const wf = W?.workflow?.(mount?.workflowId || row.details.workflow.workflowId);
    const name = wf?.name || row.details.workflow.workflowId || t('工作流');
    const suffix = !mount ? ' · ' + t('已卸下') : '';
    return t('工作流') + ' · ' + name + suffix;
  }
  const p = provider(row?.provider);
  const comp = row?.details?.companion?.id
    ? W?.companion?.(row.details.companion.id)
    : null;
  const who = comp?.name || row?.details?.companion?.name || p?.name || row?.provider || '';
  const gear = globalThis.StarportQueue?.matchingGear(comp, row.provider, row.details?.options, row.details?.companion?.gearId);
  const parts = [who, row.details?.companion?.gearName || gear?.name || row.details?.options?.model];
  return parts.filter(Boolean).join(' · ');
}

function queueTargetChoices() {
  const chatId = state.chat?.id;
  if (!chatId) return null;
  const W = globalThis.StarportWorkflows;
  const room = globalThis.StarportAgentsRoom;
  const collabs = (room?.availableCollabs?.(chatId) || []).filter(target => !target.blockers?.length)
    .map(target => ({
      mountId: target.active === false && W.data.collabInheritance ? undefined : target.mountId,
      collabId: target.collabId,
      name: W.collabName(W.collaboration(target.collabId))
    }));
  const workflows = W?.status === 'ready'
    ? W.mountsFor(chatId).map(mount => ({
        mountId: mount.id,
        workflowId: mount.workflowId,
        name: W.workflow(mount.workflowId)?.name || t('工作流')
      }))
    : [];
  const companions = W?.status === 'ready'
    ? (room?.currentRoom?.()?.members || []).map(c => ({
        id: c.id,
        name: c.name, gears: c.gears || [], gearId: c.gearId, avatar: c.avatar, avatarImage: c.avatarImage,
        provider: c.provider,
        model: c.model || '',
        effort: c.effort || '',
        service: c.service || ''
      }))
    : [];
  const providers = (state.providers || []).map(p => ({ id: p.id, name: p.name, installed: p.installed }));
  return {
    collabs,
    workflows,
    companions,
    providers,
    workspace: modelWorkspace(),
    getModels: pid => globalThis.StarportModelCatalog?.peek?.(pid) || null,
    fetchModels: pid => globalThis.StarportModelCatalog?.fetch?.(pid) || Promise.resolve(null),
    watchModels: (pid, update, active) => globalThis.StarportProviderCatalog?.watch(
      pid, state.chat?.workspace || state.workspace || '', api, update, active
    ),
    defaultOptions: pid => opts(pid)
  };
}

function composerTargetSummary(mode) {
  const W = globalThis.StarportWorkflows;
  const room = globalThis.StarportAgentsRoom;
  if (mode === 'collab') {
    const mount = room?.selectedCollabMount?.(state.chat?.id);
    const name = mount && W ? W.collabName(W.collaboration(mount.collabId)) : t('协作');
    return { label: t('协作') + ' · ' + name, matchesRun: false };
  }
  const pid = currentId();
  const p = provider(pid);
  const o = opts(pid);
  const comp = room?.activeCompanion?.();
  const gear = globalThis.StarportQueue?.matchingGear(comp, pid, o, comp?.gearId);
  const parts = [comp?.name || p?.name || pid, gear?.name || o.model];
  const matchesRun = !!state.run &&
    state.run.provider === pid &&
    (o.model || '') === (state.run.model || '') &&
    (o.effort || '') === (state.run.effort || '') &&
    (pid !== 'deepseek' || (o.provider || '') === (state.run.service || ''));
  return { label: parts.filter(Boolean).join(' · '), matchesRun };
}

function renderComposerAction() {
  const button = $('#send');
  const mode = globalThis.StarportAgentsRoom?.composerMode?.() || 'chat';
  // Any active run, collaboration, or workflow queues non-dispatch sends.
  const queueing = (!!state.run || !!state.collabQueueing) && mode !== 'dispatch';
  const quoted = !!state.chat && !!globalThis.StarportLatexDock?.has(state.chat.id);
  const stop =
    !!state.run && !$('#prompt').value.trim() && !(state.run.takesAttachments && globalThis.StarportComposer?.ids().length) && !quoted;
  const label = t(stop ? '停止任务' : queueing ? '加入队列' : '发送消息');
  button.type = stop ? 'button' : 'submit';
  button.dataset.action = stop ? 'stop' : 'send';
  button.disabled =
    sendingMessage ||
    stoppingRun === state.run?.id ||
    (!stop && !$('#prompt').value.trim() && !globalThis.StarportComposer?.ids().length && !quoted);
  button.setAttribute('aria-label', label);
  button.title = label + (stop ? '' : ' · Enter');
  button.querySelector('.send-icon').toggleAttribute('hidden', stop);
  button.querySelector('.stop-icon').toggleAttribute('hidden', !stop);
}

function syncChatBusy() {
  // A collaboration or workflow run works in its own desks, so the conversation has no state.run;
  // the queue still needs to know that companions are at work.
  state.collabRunning = !!state.chat?.id && !!globalThis.StarportWorkflows?.collabRunning?.(state.chat.id);
  state.workflowRunning = !!state.chat?.id && !!globalThis.StarportWorkflows?.chatBusy?.(state.chat.id);
  if (globalThis.StarportThemeMascot?.active) {
    const busy = !!(state.run || state.collabRunning || state.workflowRunning);
    const runs = globalThis.StarportWorkflows?.data?.running || [];
    const ids = busy ? [state.run?.id, ...runs.filter(run => run.chatId === state.chat?.id && run.kind !== 'call').map(run => run.id)] : [];
    globalThis.StarportThemeMascot.sync(state.chat?.id, busy, ids, state.messages);
  }
}

function renderRun() {
  globalThis.StarportWorkflows?.renderSeatWait?.();
  syncChatBusy();
  globalThis.StarportPermissions?.render();
  const mode = globalThis.StarportAgentsRoom?.composerMode?.() || 'chat';
  if (typeof finishQueueTarget === 'function') finishQueueTarget();
  state.collabQueueing = (state.collabRunning || state.workflowRunning) && mode !== 'dispatch';
  globalThis.StarportContext?.render();
  renderComposerAction();
  const queueing = (!!state.run || state.collabQueueing) && mode !== 'dispatch';
  const prompt = $('#prompt');
  if (!queueing) prompt.placeholder = globalThis.StarportAgentsRoom?.composerPlaceholder?.() || t(state.chat && (state.messages?.length || state.messagePage?.hasOlder) ? '写下你想继续的事…' : '想让伙伴帮你做什么？');
  else if (state.queuePaused) prompt.placeholder = t('队列已暂停，加入后需手动继续发送…');
  else {
    const target = composerTargetSummary(mode);
    prompt.placeholder = t(!state.run ? '协作结束后发给 {target}…' :
      target.matchesRun && state.run.inputMode === 'steer' ? '加入队列，可引导当前任务…' :
      '当前任务结束后发给 {target}…', { target: target.label });
  }
  const newChatPlaceholder = !queueing && prompt.placeholder === t('想让伙伴帮你做什么？');
  if (prompt.hasAttribute('data-new-chat-placeholder') !== newChatPlaceholder) {
    prompt.toggleAttribute('data-new-chat-placeholder', newChatPlaceholder);
    resizePrompt();
  }
  globalThis.StarportQueue?.render($('#message-queue'), {
    state,
    el,
    t,
    language: i18n.language,
    describeTarget: describeQueueTarget,
    targetChoices: queueTargetChoices,
    onError: error => toast(error.message),
    togglePause: async (chatId, pause) => {
      const head = state.queue[0];
      try {
        const data = await api('/chats/' + chatId + '/queue/' + (pause ? 'pause' : 'resume'), 'POST');
        if (!pause && head && !data.queue.some(row => row.id === head.id)) {
          globalThis.StarportWorkRequests?.retireQueued?.(chatId, head.client_id);
        }
        if (state.chat?.id === chatId) {
          liveSync?.receive({ chatId, ...data });
          renderMessages();
        }
      } catch (error) {
        toast(error.message);
      } finally {
        liveSync?.reconcile();
      }
    },
    move: async (chatId, payload) => {
      try {
        const data = await api('/chats/' + chatId + '/queue', 'PATCH', payload);
        if (state.chat?.id === chatId) {
          liveSync?.receive({ chatId, ...data });
          renderRun();
        }
      } finally {
        liveSync?.reconcile();
      }
    },
    action: async (type, row, payload) => {
      const chatId = row.chat_id;
      const base = '/chats/' + chatId + '/queue/' + row.id;
      const editText = typeof payload === 'string' ? payload : payload?.text;
      const editTarget = typeof payload === 'object' && payload?.target ? payload.target : undefined;
      const W = globalThis.StarportWorkflows;
      const old = row.details?.collab;
      const next = editTarget?.collab;
      const nextId = type === 'refresh-seats' ? old?.collabId : next?.collabId || W?.collabMount?.(next?.mountId)?.collabId;
      const sameTarget = next && old && (next.mountId
        ? next.mountId === (old.snapshot?.mountId || old.mountId) : next.collabId === old.collabId);
      const scope = nextId && !sameTarget ? W?.collabTarget?.(nextId, chatId, state.chat?.project_id) : null;
      const send = (expected = {}) => api(
        base + (type === 'begin-edit' ? '/edit' : ['steer', 'cancel-edit', 'refresh-seats'].includes(type) ? '/' + type : ''),
        type === 'edit' ? 'PATCH' : type === 'delete' ? 'DELETE' : 'POST',
        {
          revision: row.revision,
          ...(type === 'edit' ? { text: editText, ...(payload?.attachments ? { attachments: payload.attachments } : {}),
            ...(!row.details?.themeTurn&&globalThis.StarportThemeCommand?.describe(editText)!=null?{viewport:globalThis.StarportThemeCommand.viewport()}:{}),
            ...(editTarget ? { target: next ? { ...editTarget, collab: { ...next, ...expected } } : editTarget } : {}) } : {}),
          ...(type === 'refresh-seats' ? expected : {}),
          ...(type === 'steer' ? { runId: state.run?.id } : {})
        }
      );
      const data = await (scope && W.withCollabSeats ? W.withCollabSeats(scope, send) : send());
      if (data && type !== 'begin-edit') globalThis.StarportWorkRequests?.retireQueued?.(chatId, row.client_id);
      if (type === 'delete' && typeof restoreDeletedQueueTarget === 'function') restoreDeletedQueueTarget(chatId, row.id);
      if (state.chat?.id === chatId) {
        liveSync?.receive({ chatId, ...data });
        renderMessages();
      }
      liveSync?.reconcile();
      return data;
    }
  });
  const status = runStatusLine(state.run);
  $('#cover-run-status').textContent = status;
  const currentReply = state.run && state.messages?.findLast(msg => msg.role === 'assistant' && msg.details?.runId === state.run.id);
  const thinking = currentReply && messageRows.get(currentReply.id)?.node.querySelector('.native-workflow[data-status="running"]');
  const cardId = state.run?.dispatchCardId || foldedCallTargets.get(currentReply?.id);
  const mentionCard = cardId && messageRows.get(cardId)?.node.querySelector('.wf-mention-card');
  const showStatus = !mentionCard && status && (!thinking || state.run.approvals?.length || state.run.phase === 'background' || state.run.stalled);
  $('#run-status').hidden = !showStatus;
  $('#run-status').textContent = showStatus ? status : '';
  $('#run-status').classList.toggle('stalled', !!state.run?.stalled);
  $('#run-status').title = state.run?.stalled
    ? t('可能仍在执行一个长步骤，也可能卡住了。不会自动停止：可以继续等待，或用停止按钮结束。')
    : '';
  globalThis.StarportComposer?.render();
  globalThis.StarportPermissions?.render();

  const approvals = state.run?.approvals || [];
  const chatId = state.chat?.id;
  const key = i18n.language + chatId + state.run?.id + JSON.stringify(approvals.map(a => a.id));
  if (approvalKey !== key) {
    approvalKey = key;
    const root = runInputPanels[0];
    StarportApprovals.remember(root);
    root.replaceChildren();
    const approvalRunId=state.run?.id;
    for (const request of approvals) {
      root.append(
        StarportApprovals.render(request, {
          el,
          t,
          scope: chatId + ':' + state.run.id,
          answer: answer => api('/chats/' + chatId + '/approval', 'POST', {...answer,runId:approvalRunId}),
          onError: error => toast(error.message)
        })
      );
    }
  }
  renderQuestions();
  if (approvals.length && mentionCard)
    mentionCard.querySelector('.wf-card-head[aria-expanded="false"]')?.click();
  const input = mentionCard?.querySelector?.('[data-mention-input]');
  const home = $('#run-status');
  for (const panel of runInputPanels) {
    if (input && panel.parentElement !== input) input.append(panel);
    else if (!input && panel.parentElement !== home.parentElement) home.before(panel);
  }

  const goal = state.run?.goal || [...state.messages].reverse().find(m => m.details?.goal)?.details.goal;
  const goalProvider = state.run?.provider || currentId();
  const box = $('#goal-status');
  box.hidden = !goal || goalProvider !== 'codex';
  box.replaceChildren();
  if (goal && goalProvider === 'codex') {
    const names = {
      active: '进行中',
      paused: '已暂停',
      blocked: '等待处理',
      usageLimited: '用量受限',
      budgetLimited: '已达预算',
      complete: '已完成'
    };
    const head = el('div', {}, [
      el('strong', { text: '◎ ' + t('目标') + ' · ' + t(names[goal.status] || goal.status) })
    ]);
    if (state.run && goal.status === 'active') {
      const pause = el('button', { text: t('暂停目标') });
      pause.onclick = () =>
        api('/chats/' + state.chat.id + '/goal', 'POST', { action: 'pause' }).catch(e => toast(e.message));
      head.append(pause);
    }
    box.append(
      head,
      el('p', { text: goal.objective }),
      el('small', {
        text: t('已用 {tokens} Token{budget} · {minutes} 分钟', {
          tokens: (goal.tokensUsed || 0).toLocaleString(i18n.locale),
          budget: goal.tokenBudget ? ' / ' + goal.tokenBudget.toLocaleString(i18n.locale) : '',
          minutes: Math.round((goal.timeUsedSeconds || 0) / 60)
        })
      })
    );
    if (!state.run && goal.status === 'paused') {
      const resume = el('button', { text: t('继续目标') });
      resume.onclick = () => {
        const options = { ...opts(), mode: 'goal', objective: goal.objective, tokenBudget: goal.tokenBudget || '' };
        state.chat.options.codex = options;
        queueSave({ options })
          .then(() => sendMessage(t('继续完成当前目标。'), { preserveDraft: true }))
          .catch(e => toast(e.message));
      };
      box.append(resume);
    }
  }
}
