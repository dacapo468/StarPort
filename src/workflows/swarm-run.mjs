import { realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import '../../public/mention-syntax.js';
import { CALL_IDLE_STOP_MINUTES, COLLAB_CONSECUTIVE_FAILURE_LIMIT } from '../companion-limits.mjs';
import { redact } from '../process.mjs';
import { clip, newId, now, oneLine } from './common.mjs';
import { collabPolicyLimits, hidesConversation, isBlindReviewer, positiveCollabInteger, swarmSeatMentionConflict, SWARM_DEPENDENCY_INSTRUCTION } from './collab.mjs';
import { fitExcerpt } from './cards.mjs';
import * as prompts from './prompts.mjs';
import { isReadOnlyRoomConfig } from './records.mjs';
import { SwarmWorkspaceManager } from './swarm-worktree.mjs';

const mentionSyntax = globalThis.StarportMentionSyntax;
const BOARD_CHAR_BUDGET = 36000;
const writeLocks = new Map();

const READONLY_REASONS = {
  'git-discovery-failed': '无法确认 Git 工作区。请检查 Git 和工作目录后重试。',
  'workspace-outside-repo': '当前工作目录不在 Git 仓库内。请选择仓库中的有效目录后重试。',
  'index-conflicts': 'Git 索引仍有冲突。请解决冲突并完成合并或变基后重试。',
  'operation-in-progress': 'Git 正在合并或变基。请先完成当前操作后重试。',
  'index-state-unavailable': '无法确认 Git 索引状态。请检查仓库状态后重试。',
  'untracked-scan-failed': '无法扫描未跟踪文件。请检查目录访问权限后重试。',
  'unsafe-temp-root': '无法安全使用临时工位目录。请检查数据目录和联接后重试。',
  'snapshot-failed': '无法创建 Git 基准快照。请检查仓库和临时目录后重试。',
  'worktree-create-failed': '无法创建隔离 Git 工位。请检查仓库和临时目录后重试。',
  'worktree-identity': '无法确认隔离 Git 工位的身份。请检查临时工位后重试。'
};

const READONLY_INSTRUCTION = '当前工作目录仅供查阅。不得修改文件或运行会写入该目录的命令。';
const READONLY_COMPLETE = '本次所有工位均为只读，未写入工作区文件。';
const BUDGET_TOO_SMALL = '剩余调用额度不足以完成派工、验收和收口。请提高总调用上限后重试。';

const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const LETTER_RE = /[\p{L}\p{M}\p{N}]/u;
const NON_CJK_SRC = `(?:(?!${CJK_RE.source})${LETTER_RE.source})`;
const SEG_SRC = `(?:${CJK_RE.source}+|${NON_CJK_SRC}+)`;
const PUNY_SRC = /[xX][nN]--[A-Za-z0-9](?:[A-Za-z0-9-]{0,57}[A-Za-z0-9])?/.source;
const LABEL_SRC = `(?:${PUNY_SRC}|${SEG_SRC}(?:-${SEG_SRC})*)`;
const DOMAIN_RE = new RegExp(`${LABEL_SRC}(?:\\.${LABEL_SRC})+(?!${LETTER_RE.source}|-)`, 'uy');

function domainEnd(source, at) {
  const start = at + 1;
  if (source[at] !== '@' && source[at] !== '＠') return start;
  DOMAIN_RE.lastIndex = start;
  return DOMAIN_RE.test(source) ? DOMAIN_RE.lastIndex : start;
}

export function maskCodeForMentions(raw) {
  const source = String(raw || '');
  const blank = chunk => chunk.replace(/[^\n]/g, ' ');
  const withoutFences = source.replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g, blank);
  return withoutFences.replace(/(`+)(?!`)[\s\S]*?\1/g, blank);
}

class AsyncMutex {
  constructor(onIdle) {
    this.locked = false;
    this.waiters = new Set();
    this.onIdle = onIdle;
  }

  acquire(signal) {
    if (signal.aborted) {
      if (!this.locked) this.onIdle();
      return Promise.resolve(null);
    }
    if (!this.locked) {
      this.locked = true;
      return Promise.resolve(() => this.release());
    }
    return new Promise(resolve => {
      const waiter = () => {
        signal.removeEventListener('abort', cancel);
        resolve(() => this.release());
      };
      const cancel = () => {
        this.waiters.delete(waiter);
        resolve(null);
      };
      this.waiters.add(waiter);
      signal.addEventListener('abort', cancel, { once: true });
    });
  }

  release() {
    const next = this.waiters.values().next().value;
    if (next) {
      this.waiters.delete(next);
      next();
    } else {
      this.locked = false;
      this.onIdle();
    }
  }
}

function writeMutexFor(key) {
  let mutex = writeLocks.get(key);
  if (!mutex) {
    mutex = new AsyncMutex(() => writeLocks.delete(key));
    writeLocks.set(key, mutex);
  }
  return mutex;
}

export function buildSwarmRoster({
  template, seats, mount, knownCompanions = [],
  maxCalls = template.policy?.maxCalls ?? collabPolicyLimits('swarm').maxCalls[2]
}) {
  const allAssigned = [...seats.values()];
  const companionIdCounts = new Map();
  const companionNameCounts = new Map();
  for (const seat of allAssigned) {
    companionIdCounts.set(seat.companionId, (companionIdCounts.get(seat.companionId) || 0) + 1);
    const key = String(seat.spec.name || '').trim().toLowerCase();
    if (key) companionNameCounts.set(key, (companionNameCounts.get(key) || 0) + 1);
  }

  const officialLower = new Set();
  for (const role of template.roles) {
    for (const h of [role.id, role.name, role.nameEn]) {
      const clean = String(h || '').trim().toLowerCase();
      if (clean) officialLower.add(clean);
    }
  }

  const uniqueAliasFor = seat => {
    const rawName = String(seat.spec.name || '').trim();
    const key = rawName.toLowerCase();
    if (!rawName || officialLower.has(key)) return null;
    if (companionIdCounts.get(seat.companionId) !== 1) return null;
    if (companionNameCounts.get(key) !== 1) return null;
    return rawName;
  };

  const workerRoles = new Map();
  const instancesById = new Map();
  let leadEntry = null;
  const verifierEntries = [];
  const unassignedRoles = [];

  for (const role of template.roles) {
    const seat = seats.get(role.id);
    if (!seat) {
      unassignedRoles.push(role);
      continue;
    }
    const alias = uniqueAliasFor(seat);
    if (role.kind === 'lead' && !leadEntry) {
      leadEntry = {
        kind: 'lead',
        roleId: role.id,
        instanceId: role.id,
        role,
        seat,
        label: role.name,
        labelEn: role.nameEn || role.id,
        alias
      };
      instancesById.set(role.id, leadEntry);
    } else if (role.kind === 'worker') {
      // A run can never start more distinct instances than its total call budget.
      const configuredCap = positiveCollabInteger(mount.seatParallel?.[role.id] ?? role.maxParallel) ?? 2;
      const callLimit = BigInt(maxCalls);
      const seatLimit = BigInt(configuredCap);
      const cap = seatLimit < callLimit ? seatLimit : callLimit;
      const instances = [];
      let nextIndex = 1n;
      // Role IDs cannot contain colons. Keep worker identities separate from role IDs and mention handles.
      const workerId = index => `worker:${role.id}-${index}`;
      const getInstance = index => {
        const instanceId = workerId(index);
        const existing = instancesById.get(instanceId);
        if (existing) return existing;
        const inst = {
          kind: 'worker',
          roleId: role.id,
          instanceId,
          index,
          role,
          seat,
          label: `${role.name}-${index}`,
          labelEn: `${role.nameEn || role.id}-${index}`,
          running: false,
          mailbox: [],
          turns: 0,
          callSeq: 0
        };
        instancesById.set(instanceId, inst);
        instances.push(inst);
        return inst;
      };
      workerRoles.set(role.id, {
        kind: 'worker',
        roleId: role.id,
        role,
        seat,
        cap,
        alias,
        instances,
        getInstance,
        nextUnusedIndex() {
          while (instancesById.has(workerId(nextIndex))) nextIndex++;
          return nextIndex <= cap ? nextIndex : null;
        }
      });
    } else if (role.kind === 'reviewer') {
      const verifier = {
        kind: 'verifier',
        roleId: role.id,
        instanceId: role.id,
        role,
        seat,
        label: role.name,
        labelEn: role.nameEn || role.id,
        alias,
        callSeq: 0
      };
      verifierEntries.push(verifier);
      instancesById.set(role.id, verifier);
    }
  }

  const baseHandles = [];
  const registerHandles = (entry, targetKind, names, isOfficial = true) => {
    for (const raw of names) {
      const handle = String(raw || '').trim();
      if (!handle) continue;
      baseHandles.push({
        handle,
        lower: handle.toLowerCase(),
        targetKind,
        roleId: entry.roleId || entry.id,
        entry,
        isOfficial
      });
    }
  };

  if (leadEntry) {
    registerHandles(leadEntry, 'lead', [leadEntry.role.id, leadEntry.role.name, leadEntry.role.nameEn], true);
    if (leadEntry.alias) registerHandles(leadEntry, 'lead', [leadEntry.alias], false);
  }
  for (const worker of workerRoles.values()) {
    registerHandles(worker, 'worker', [worker.role.id, worker.role.name, worker.role.nameEn], true);
    if (worker.alias) registerHandles(worker, 'worker', [worker.alias], false);
  }
  for (const verifier of verifierEntries) {
    registerHandles(verifier, 'verifier', [verifier.role.id, verifier.role.name, verifier.role.nameEn], true);
    if (verifier.alias) registerHandles(verifier, 'verifier', [verifier.alias], false);
  }
  for (const role of unassignedRoles) {
    registerHandles({ roleId: role.id, label: role.name }, 'invalid', [role.id, role.name, role.nameEn], true);
  }

  const assignedCompanionIds = new Set(allAssigned.map(s => s.companionId));
  for (const [lowerName, count] of companionNameCounts) {
    if (count > 1 && !officialLower.has(lowerName)) {
      const sample = allAssigned.find(s => String(s.spec.name || '').trim().toLowerCase() === lowerName);
      if (sample) registerHandles({ roleId: '', label: sample.spec.name, ambiguous: true }, 'invalid', [sample.spec.name], false);
    }
  }
  for (const comp of knownCompanions) {
    const cname = String(comp?.name || '').trim();
    const lower = cname.toLowerCase();
    if (!cname || assignedCompanionIds.has(comp.id) || companionNameCounts.has(lower) || officialLower.has(lower)) continue;
    registerHandles({ roleId: '', label: cname }, 'invalid', [cname], false);
  }

  return {
    lead: leadEntry,
    workerRoles,
    verifiers: verifierEntries,
    unassignedRoles,
    instancesById,
    baseHandles
  };
}

export function parseSwarmMentions(rawText, roster, { speakerInstanceId = null } = {}) {
  const source = String(rawText || '');
  const masked = maskCodeForMentions(source);
  const rawHits = [];
  const speaker = roster.instancesById.get(speakerInstanceId);

  for (let i = 0; i < masked.length; i++) {
    if (!mentionSyntax.mentionStart(masked, i)) continue;
    const pos = i + 1;
    let best = null;

    for (const candidate of roster.baseHandles) {
      const { handle, lower } = candidate;
      if (pos + handle.length > masked.length) continue;
      if (masked.slice(pos, pos + handle.length).toLowerCase() !== lower) continue;

      const afterBase = pos + handle.length;
      let end = afterBase;
      let explicitIndex = null;

      const suffixMatch = /^-(\d+)(?![\dA-Za-z_-])/.exec(masked.slice(afterBase));
      if (suffixMatch) {
        end = afterBase + suffixMatch[0].length;
        explicitIndex = BigInt(suffixMatch[1]);
      } else if (/[\dA-Za-z_-]/.test(masked[afterBase] || '')) {
        continue;
      }

      if (domainEnd(masked, i) > end) continue;

      const numberedWorker = candidate.targetKind === 'worker' && explicitIndex !== null;
      const validInstance = numberedWorker && explicitIndex >= 1n && explicitIndex <= candidate.entry.cap;
      const self = numberedWorker
        ? speaker?.roleId === candidate.roleId && speaker.index === explicitIndex
        : speakerInstanceId !== null && candidate.entry.instanceId === speakerInstanceId;
      // For the same span, prefer another recipient and then a numbered action seat.
      const rank = [end - pos, Number(candidate.targetKind !== 'invalid'), Number(!self),
        Number(validInstance), handle.length, Number(candidate.isOfficial)];
      const difference = best ? rank.findIndex((value, index) => value !== best.rank[index]) : -1;
      if (!best || (difference !== -1 && rank[difference] > best.rank[difference])) {
        best = { start: i, end, rank, explicitIndex, candidate };
      }
    }

    if (!best) {
      const genericInvalid = /^(?:行动席\s*\d+|Action\s+Seat\s+\d+|worker_\d+)(?:-\d+)?(?![\dA-Za-z_-])/i.exec(masked.slice(pos));
      if (genericInvalid) {
        const end = pos + genericInvalid[0].length;
        if (domainEnd(masked, i) <= end) {
          rawHits.push({
            start: i,
            end,
            rawHandle: source.slice(pos, end),
            targetKind: 'invalid',
            roleId: '',
            explicitIndex: null,
            entry: { label: source.slice(pos, end) }
          });
          i = end - 1;
        }
      }
      continue;
    }

    rawHits.push({
      start: best.start,
      end: best.end,
      rawHandle: source.slice(pos, best.end),
      targetKind: best.candidate.targetKind,
      roleId: best.candidate.roleId,
      explicitIndex: best.explicitIndex,
      entry: best.candidate.entry
    });
    i = best.end - 1;
  }

  for (let idx = 0; idx < rawHits.length; idx++) {
    let tailIdx = idx;
    while (tailIdx + 1 < rawHits.length) {
      const between = source.slice(rawHits[tailIdx].end, rawHits[tailIdx + 1].start);
      if (/^\s*(?:[，,、/和与及&]\s*)*$/.test(between)) tailIdx++;
      else break;
    }
    const rawSeg = source.slice(rawHits[tailIdx].end, rawHits[tailIdx + 1]?.start ?? source.length);
    const cleaned = rawSeg.replace(/^[\s，,：:、。.;；—-]+/, '').trim();
    rawHits[idx].segment = cleaned || source.trim();
  }

  const pickedInMessage = new Map();
  const pickedCount = instanceId => pickedInMessage.get(instanceId) ?? 0;
  const recordPick = instanceId => pickedInMessage.set(instanceId, pickedCount(instanceId) + 1);
  // Reserve explicit assignments before balancing the unnumbered mentions.
  for (const hit of rawHits) {
    if (hit.targetKind !== 'worker') continue;
    const workerRole = roster.workerRoles.get(hit.roleId);
    if (!workerRole) continue;
    if (hit.explicitIndex !== null && hit.explicitIndex >= 1n && hit.explicitIndex <= workerRole.cap) {
      const inst = workerRole.getInstance(hit.explicitIndex);
      if (inst.instanceId !== speakerInstanceId) recordPick(inst.instanceId);
    }
  }

  const dispatches = [];
  const barriers = [];
  const invalidMentions = [];
  const mentionLabels = [];

  for (const hit of rawHits) {
    if (hit.targetKind === 'invalid') {
      invalidMentions.push({ handle: hit.rawHandle, ambiguous: !!hit.entry?.ambiguous });
      continue;
    }

    if (hit.targetKind === 'lead' || hit.targetKind === 'verifier') {
      if (hit.entry.instanceId === speakerInstanceId) continue;
      barriers.push({
        kind: hit.targetKind,
        roleId: hit.roleId,
        instanceId: hit.entry.instanceId,
        label: hit.entry.label,
        segment: hit.segment
      });
      if (!mentionLabels.includes(hit.entry.label)) mentionLabels.push(hit.entry.label);
      continue;
    }

    if (hit.targetKind === 'worker') {
      const workerRole = roster.workerRoles.get(hit.roleId);
      if (!workerRole) continue;
      let targetInst = null;
      if (hit.explicitIndex !== null) {
        if (hit.explicitIndex < 1n || hit.explicitIndex > workerRole.cap) {
          invalidMentions.push({ handle: hit.rawHandle, outOfRange: true });
          continue;
        }
        const inst = workerRole.getInstance(hit.explicitIndex);
        if (inst.instanceId === speakerInstanceId) continue;
        targetInst = inst;
      } else {
        const candidates = workerRole.instances.filter(inst => inst.instanceId !== speakerInstanceId);
        candidates.sort((a, b) => {
          const pickedDelta = pickedCount(a.instanceId) - pickedCount(b.instanceId);
          if (pickedDelta) return pickedDelta;
          const aBusy = (a.running ? 2 : 0) + (a.mailbox.length ? 1 : 0);
          const bBusy = (b.running ? 2 : 0) + (b.mailbox.length ? 1 : 0);
          if (aBusy !== bBusy) return aBusy - bBusy;
          if (a.mailbox.length !== b.mailbox.length) return a.mailbox.length - b.mailbox.length;
          if (a.turns !== b.turns) return a.turns - b.turns;
          return a.index < b.index ? -1 : 1;
        });
        const best = candidates[0];
        const unused = workerRole.nextUnusedIndex();
        // A fresh instance has no picks, pending work or completed turns.
        if (unused !== null && (!best || pickedCount(best.instanceId) || best.running ||
            best.mailbox.length || best.turns || unused < best.index)) {
          targetInst = workerRole.getInstance(unused);
        } else targetInst = best;
        if (!targetInst) continue;
        recordPick(targetInst.instanceId);
      }

      dispatches.push({
        roleId: workerRole.roleId,
        instanceId: targetInst.instanceId,
        label: targetInst.label,
        segment: hit.segment
      });
      if (!mentionLabels.includes(targetInst.label)) mentionLabels.push(targetInst.label);
    }
  }

  return { dispatches, barriers, invalidMentions, mentionLabels };
}

function workerInstanceHandles(worker) {
  const first = `@${worker.role.name}-1`;
  return worker.cap === 1n ? first : `${first} … @${worker.role.name}-${worker.cap}`;
}

function rosterSummaryLines(roster, disabledRoles = new Set()) {
  const lines = [];
  if (roster.lead) {
    lines.push(`- 协调员：@${roster.lead.label}（伙伴：${roster.lead.seat.spec.name}）`);
  }
  for (const worker of roster.workerRoles.values()) {
    const disabled = disabledRoles.has(worker.roleId);
    const slots = workerInstanceHandles(worker);
    const aliasHint = worker.alias ? `，伙伴别名 @${worker.alias}-1..${worker.cap}` : '';
    lines.push(`- ${worker.role.name}（伙伴：${worker.seat.spec.name}，并发上限 ${worker.cap}${disabled ? '，已熔断停用' : ''}）：实例 ${slots}（也可写 @${worker.role.name}${aliasHint}）`);
  }
  for (const verifier of roster.verifiers) {
    lines.push(`- 验收席：@${verifier.label}（伙伴：${verifier.seat.spec.name}，在各波次预合并后自动运行）`);
  }
  return lines.join('\n');
}

export function swarmVerdict(output) {
  const explicit = /^\s*(?:#{1,6}\s+)?\**\s*(?:验收\**\s*[:：]\s*\**\s*(不通过|未通过|通过)(?=[\s*，。；：、—–:!.（(-]|$)|VERDICT\**\s*[:：]\s*\**\s*(PASS|FAIL)\b)/i;
  const verdicts = new Set();
  const prose = [];
  let fence = '';
  for (const line of String(output).split(/\r?\n/)) {
    if (/^\s*>/.test(line)) continue;
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = '';
      continue;
    }
    if (marker) {
      fence = marker[1];
      continue;
    }
    if (/^(?: {4}|\t)/.test(line)) continue;
    prose.push(line);
  }
  const withoutInlineCode = prose.join('\n').replace(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, code => code.replace(/[^\n]/g, ' '));
  for (const line of withoutInlineCode.split('\n')) {
    const match = explicit.exec(line);
    if (match) verdicts.add(match[1] === '通过' || match[2]?.toUpperCase() === 'PASS' ? 'pass' : 'fail');
  }
  return verdicts.size === 1 ? verdicts.values().next().value : 'unclear';
}

function boardAnonymizer(roster) {
  const identities = new Set(roster.baseHandles.map(entry => entry.handle));
  for (const entry of roster.instancesById.values()) {
    for (const name of [entry.label, entry.labelEn, entry.seat.spec.name]) {
      if (name) identities.add(name);
    }
  }
  for (const worker of roster.workerRoles.values()) identities.add(worker.seat.spec.name);
  const names = [...identities].filter(Boolean).sort((a, b) => b.length - a.length)
    .map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const handles = new RegExp('[@＠](?:' + names + ')(?:-\\d+)?(?![\\w-])', 'giu');
  const labels = new RegExp('(?:' + names + ')(?:-\\d+)?', 'giu');
  return text => text.replace(handles, '@匿名').replace(labels, (name, offset, source) => {
    if ((/^[a-z0-9_]/i.test(name) && /[a-z0-9_]/i.test(source[offset - 1] || '')) ||
        (/[a-z0-9_]$/i.test(name) && /[a-z0-9_]/i.test(source[offset + name.length] || ''))) return name;
    return '匿名';
  });
}

function formatIncrementalBoard(board, stepByKey, afterSeq, selfInstanceId, continuing, anonymize) {
  const delta = board.filter(entry => entry.seq > afterSeq);
  if (!delta.length) return '';
  const blocks = delta.map(entry => {
    if (entry.kind === 'system') {
      return { head: `[#${entry.seq} · 系统通知]\n`, body: anonymize ? anonymize(entry.text || '') : entry.text || '' };
    }
    const step = stepByKey.get(entry.stepKey);
    const body = step?.output || entry.excerpt || '（无内容）';
    if (anonymize) return { head: '[#' + entry.seq + ' · 匿名发言]\n', body: anonymize(body) };
    const mentionTag = entry.mentions?.length ? ` → @${entry.mentions.join(' @')}` : '';
    const head = `[#${entry.seq} · ${entry.label}（${entry.companionName}）${mentionTag}]\n`;
    if (continuing && entry.instanceId === selfInstanceId) {
      return { head, body: '（你本工位上一轮发言）' };
    }
    return { head, body };
  });

  const headLen = blocks.reduce((sum, item) => sum + item.head.length + 2, 0);
  let remaining = Math.max(1200, BOARD_CHAR_BUDGET - headLen);
  const rendered = blocks.map((item, idx) => {
    const share = Math.max(240, Math.floor(remaining / (blocks.length - idx)));
    const excerpt = fitExcerpt(item.body, Math.max(share, Math.min(item.body.length, 1200)));
    remaining = Math.max(240, remaining - excerpt.length);
    return item.head + excerpt;
  });
  return `## 公共留言板最新动态\n${rendered.join('\n\n')}`;
}

function buildSwarmPrompt({
  template,
  roster,
  disabledRoles,
  instance,
  step,
  companion,
  request,
  history,
  projection,
  boardSection,
  taskSection,
  closingInstruction,
  isolated,
  blind,
  continuing
}) {
  const roleHeader = instance.role.name !== instance.label ? `（所属席位：${instance.role.name}）` : '';
  const opening = [
    `## 协作「${template.name}」\n你在本次协作中的位置是「${instance.label}」${roleHeader}。\n${instance.role.prompt}${continuing ? '\n本轮续用同一工位，保留上一轮上下文与操作记录。' : ''}`,
    !blind ? `## 本场在席阵容与 @ 规则\n${rosterSummaryLines(roster, disabledRoles)}\n规则：需要唤醒对应行动席实例时，请在正文中直接写 @实例名（不要放进代码块内，也不要 @ 未安排伙伴的席位）。只提及而不需要唤醒时用行内反引号包裹，如 \`@行动席 2-1\`。` : '',
    !continuing ? `## 用户的本次要求\n${request}` : '',
    ['lead', 'worker'].includes(instance.kind) ? SWARM_DEPENDENCY_INSTRUCTION : '',
    !continuing && !isolated && projection ? projection : '',
    !continuing && !isolated && history ? `## 对话近况\n${history}` : '',
    boardSection,
    taskSection,
    blind ? '复核意见会转交给协调员。请勿在答复中写出自己的伙伴名或模型名。' : '',
    closingInstruction,
    prompts.requirements(step, isolated && instance.role.kind !== 'panelist' ? { ...companion, persona: '' } : companion)
  ];
  return opening.filter(Boolean).join('\n\n');
}

export async function runSwarmCollaboration({ workflows, run, chat, mount, session }) {
  const { template, policy, seats } = session;
  const card = run.card.details.workflowRun;
  card.swarmBoard = [];
  const stopController = new AbortController();
  run.swarmStopController = stopController;

  const markFailure = (status, reason) => {
    card.status = status;
    card.failureReason = reason;
  };
  const stepFailure = step => step.error || `「${step.label}」未完成。`;

  const roster = buildSwarmRoster({
    template,
    seats,
    mount,
    maxCalls: policy.maxCalls,
    knownCompanions: workflows.companions()
  });

  const verifiers = roster.verifiers;
  const anonymizeBoard = boardAnonymizer(roster);
  const callLimit = BigInt(policy.maxCalls);
  const reservedCalls = BigInt(verifiers.length + 1);
  let totalCalls = 0;
  let pendingWorkerStarts = 0;
  const remainingCalls = () => callLimit - BigInt(totalCalls);
  const availableWorkerCalls = (extraReserve = 0) => {
    const available = remainingCalls() - reservedCalls - BigInt(pendingWorkerStarts + extraReserve);
    return available > 0n ? available : 0n;
  };
  const stopped = () => run.stopped || session.closing || workflows.closing;
  let verifyRetriesUsed = 0;
  let stepOrder = 0;
  let stepSeq = 0;
  let boardSeq = 0;
  let budgetNoticePosted = false;
  let verifiedTree = null;
  let verificationIssue = '';
  const inFlight = new Set();
  let taskError;
  const track = task => {
    const promise = task.catch(error => {
      taskError ??= error;
      stopController.abort();
    }).finally(() => inFlight.delete(promise));
    inFlight.add(promise);
    return promise;
  };

  const stepByKey = new Map();
  const instanceDesks = new Map();
  const disabledRoles = new Set();
  const skippedReadOnlySeats = new Map();
  let writeLockKey;
  let writebackResult;
  let evidenceReported = false;

  const postSystem = text => {
    const seq = ++boardSeq;
    const entry = { seq, id: `sb_${seq}`, kind: 'system', text, createdAt: now() };
    card.swarmBoard.push(entry);
    return entry;
  };

  const postTurn = (instance, step, mentions = []) => {
    const seq = ++boardSeq;
    const entry = {
      seq,
      id: `sb_${seq}`,
      kind: 'post',
      stepKey: step.key,
      callId: step.callId || null,
      roleId: instance.role.id,
      instanceId: instance.instanceId,
      label: step.label,
      companionId: instance.seat.companionId,
      companionName: step.companionName,
      avatar: step.avatar,
      gearName: instance.seat.spec.gearName || '',
      mentions,
      excerpt: clip(oneLine(step.output || ''), 240),
      createdAt: now()
    };
    card.swarmBoard.push(entry);
    return entry;
  };

  const recordWorkerHealth = (workerRole, step, stopNote = '') => {
    if (step.status === 'stopped') return null;
    const key = workerRole.roleId;
    let health = session.companionHealth.get(key);
    if (!health) {
      health = {
        id: workerRole.seat.companionId,
        roleId: key,
        name: workerRole.seat.spec.name,
        consecutiveFailures: 0,
        failures: 0,
        successes: 0,
        disabled: false,
        lastError: ''
      };
      session.companionHealth.set(key, health);
    }
    if (step.status === 'done') {
      health.successes++;
      if (!health.disabled) {
        health.consecutiveFailures = 0;
        health.lastError = '';
      }
    } else {
      health.failures++;
      health.consecutiveFailures++;
      health.lastError = step.error || stopNote || '没有完成';
      if (health.consecutiveFailures >= COLLAB_CONSECUTIVE_FAILURE_LIMIT) {
        health.disabled = true;
        disabledRoles.add(key);
      }
    }
    return health;
  };

  const workspaceMgr = new SwarmWorkspaceManager({ workflows, chat, runId: run.id,
    forceReadOnly: session.modelGrant && workflows.callRuntimeReadOnly(session.modelGrant.callerRuntime) });

  async function executeInstanceTurn(instance, {
    ws,
    task,
    taskSection = '',
    closingInstruction = '',
    verify = false,
    isChildCall = false,
    caller = null,
    attempt = 0,
    onStart = () => {}
  }) {
    const { role, seat, instanceId } = instance;
    const blind = isBlindReviewer(role, policy);
    const isolated = blind || hidesConversation(role, policy, template.engine);
    const callId = isChildCall ? newId('call_') : null;
    const callSeq = isChildCall ? ++instance.callSeq : undefined;
    const key = `${instanceId}:${++stepSeq}`;
    const order = ++stepOrder;

    const step = workflows.addStep(run, {
      key,
      order,
      positionId: role.id,
      instanceId,
      instanceLabel: instance.label,
      instanceLabelEn: instance.labelEn,
      label: instance.label,
      companionId: seat.companionId,
      spec: seat.spec,
      task: task || role.prompt,
      verify,
      ...(callId ? { callId, callSeq, caller, parentCallId: null } : {})
    }, attempt);
    stepByKey.set(key, step);

    let execHandle = run;
    if (callId) {
      execHandle = {
        id: callId,
        root: run,
        parent: run,
        card: run.card,
        workId: run.workId,
        chatId: run.chatId,
        step,
        callee: { id: seat.companionId, name: seat.spec.name, roleId: role.id, instanceId },
        desks: new Set(),
        swarmStopController: new AbortController(),
        stopped: false,
        settled: false
      };
      session.children.add(execHandle);
      workflows.collabCalls.set(callId, execHandle);
    }

    const minutes = workflows.stepMinutes();
    step.timeLimitMinutes = minutes;
    step.status = 'running';
    step.started = now();
    workflows.stepChanged(run);

    let releaseLock = null;
    let deskState = !blind ? instanceDesks.get(instanceId) : null;
    let cursor;
    let workerToken;
    let workerCheckpoint = false;
    const shouldAbort = () => stopped() || execHandle.stopped || !!taskError;

    try {
      if (writeLockKey && !shouldAbort() && !isReadOnlyRoomConfig(seat.spec, seat.spec.provider)) {
        const writeMutex = writeMutexFor(writeLockKey);
        const signal = callId
          ? AbortSignal.any([stopController.signal, execHandle.swarmStopController.signal])
          : stopController.signal;
        if (writeMutex.locked) {
          step.queued = true;
          workflows.stepChanged(run);
        }
        releaseLock = await writeMutex.acquire(signal);
        if (step.queued) {
          delete step.queued;
          if (!shouldAbort()) {
            step.started = now();
            workflows.stepChanged(run);
          }
        }
        if (!releaseLock || shouldAbort()) {
          step.status = 'stopped';
          return step;
        }
      }

      if (shouldAbort()) {
        step.status = 'stopped';
        return step;
      }
      if (instance.kind === 'worker') {
        workerToken = await workspaceMgr.beginWorkerCall(instanceId);
        workerCheckpoint = true;
      }
      if (shouldAbort()) {
        step.status = 'stopped';
        return step;
      }

      const baseCompanion = workflows.companion(step.companionId);
      if (!baseCompanion) throw new Error('这个位置的伙伴已不存在');
      const companion = step.spec ? { ...baseCompanion, ...step.spec } : baseCompanion;
      if (session.modelGrant) workflows.assertModelCollabSeat(session.modelGrant, seats.get(role.id));

      const readOnly = ws.readonly || workspaceMgr.mode === 'readonly';
      let deskOptions = workflows.callDeskOptions(companion, chat, session.modelGrant?.callerRuntime);
      if (readOnly) {
        if (companion.provider === 'codex') {
          deskOptions = { ...deskOptions, mode: 'chat', sandbox: 'read-only', permissionMode: 'ask' };
        } else if (companion.provider === 'claude') {
          deskOptions = { ...deskOptions, permissionMode: 'plan' };
        } else if (!['ollama', 'deepseek'].includes(companion.provider)) {
          const reason = companion.provider + ' 无法保证工作区只读，已跳过该工位。请改用支持只读的伙伴。';
          step.status = 'failed';
          step.error = reason;
          if (workspaceMgr.mode === 'readonly') skippedReadOnlySeats.set(instanceId, instance.label);
          else notify(reason);
          return step;
        }
      }
      if ((ws.isolated || readOnly) && Object.hasOwn(deskOptions, 'worktree')) {
        deskOptions = { ...deskOptions, worktree: false };
      }
      const targetWorkspace = ws.cwd || chat.workspace;
      const deskMeta = {
        companionId: companion.id,
        runId: execHandle.id,
        workId: run.workId,
        collabRunId: run.id,
        collabRoleId: role.id,
        swarmInstanceId: instanceId,
        ...(isolated ? { isolated: true } : {}),
        ...(readOnly ? { swarmReadOnly: true } : {}),
        ...(!blind ? { reusable: true } : {}),
        ...(ws.isolated ? { swarmIsolated: true, ...(ws.swarmRoot ? { swarmRoot: ws.swarmRoot } : {}) } : {})
      };

      let continuing = false;
      if (deskState?.desk && !workflows.runner.active.has(deskState.desk.id)) {
        deskState.desk = workflows.store.updateChat(deskState.desk.id, {
          provider: companion.provider,
          workspace: targetWorkspace,
          options: {
            ...deskState.desk.options,
            [companion.provider]: deskOptions,
            desk: { ...deskState.desk.options?.desk, ...deskMeta }
          }
        });
        continuing = deskState.turns > 0;
      } else {
        const desk = workflows.newDesk(chat, {
          provider: companion.provider,
          options: deskOptions,
          workspace: targetWorkspace,
          title: `[工位] ${companion.name} · ${instance.label}`,
          meta: deskMeta
        });
        deskState = { desk, turns: 0, boardCursor: 0 };
        if (!blind) instanceDesks.set(instanceId, deskState);
      }

      step.deskChatId = deskState.desk.id;
      step.provider = companion.provider;
      step.model = companion.model;

      const projection = !isolated && !continuing
        ? workflows.runner.contextPack?.seatProjection(chat, blind ? 'blind' : role.kind, {
            steps: card.steps,
            own: step
          }) || ''
        : '';

      cursor = boardSeq;
      const anonymousReview = verify && isolated;
      const boardSection = formatIncrementalBoard(card.swarmBoard, stepByKey, deskState.boardCursor,
        instanceId, continuing, anonymousReview ? anonymizeBoard : null);
      const prompt = buildSwarmPrompt({
        template,
        roster,
        disabledRoles,
        instance,
        step,
        companion,
        request: session.request,
        history: session.history,
        projection,
        boardSection,
        taskSection,
        closingInstruction: [closingInstruction, readOnly ? READONLY_INSTRUCTION : ''].filter(Boolean).join('\n\n'),
        isolated,
        blind: blind || anonymousReview,
        continuing
      });

      workflows.saveCard(run);

      const userMessageId = session.userMessageId;
      const modelOnly = !!session.modelGrant || role.kind !== 'lead';
      const memory = isolated || blind ? null : workflows.companionMemoryPolicy(chat, companion.id);
      if (memory) {
        memory.propose = memory.propose && !modelOnly && !readOnly;
        memory.proposeBlocked = continuing && memory.propose;
        memory.userMessageIds = userMessageId ? [userMessageId] : [];
      }

      const updateProgress = change => {
        if (step.ended || execHandle.settled || card.ended) return;
        change();
      };

      if (shouldAbort()) {
        step.status = 'stopped';
        return step;
      }
      if (remainingCalls() <= 0) {
        step.status = 'failed';
        step.error = '蜂群协作调用预算已用尽。';
        return step;
      }
      onStart();
      const dispatchOrder = ++totalCalls;
      session.callCount = totalCalls;
      if (isChildCall) step.dispatchOrder = dispatchOrder;
      const result = await workflows.execDesk(execHandle, deskState.desk.id, prompt, {
        attachments: continuing || blind ? [] : (session.attachmentIds || []),
        minutes,
        idleStopMinutes: isChildCall ? CALL_IDLE_STOP_MINUTES : 0,
        memory,
        historyRead: !isolated && !blind,
        bare: isolated || blind,
        disableCompanionCalls: true,
        seat: blind ? 'blind' : null,
        includeFailureTrace: !isChildCall,
        onRuntime: runtime => updateProgress(() => {
          step.runtime = runtime;
          step.deskMessageId = runtime.messageId;
          workflows.saveCard(run);
        }),
        onCheckpoint: checkpoint => updateProgress(() => {
          step.checkpoint = checkpoint;
          workflows.saveCard(run);
        }),
        onNote: note => updateProgress(() => {
          step.notes.push(note);
          workflows.saveCard(run);
        })
      });

      step.deskMessageId = result.messageId;
      workflows.mergeMemory(run, result.memory);
      if (result.promptCache) step.promptCache = result.promptCache;
      if (result.model) step.model = result.model;

      const output = String(result.output || '').trim();
      step.output = fitExcerpt(output, 40000);

      const wasStopped = shouldAbort();
      if (result.status !== 'complete' || wasStopped || result.error) {
        step.status = wasStopped ? 'stopped' : 'failed';
        step.error = result.error || (execHandle.stopNote ? '' : result.status === 'interrupted' ? '被中断（超时或工具退出）' : '没有完成');
        return step;
      }
      if (!step.output) {
        step.status = 'failed';
        step.error = result.notices?.at(-1) || '没有返回内容';
        return step;
      }

      step.status = 'done';
      if (step.verify) step.verdict = swarmVerdict(output);
      return step;
    } catch (error) {
      step.status = shouldAbort() ? 'stopped' : 'failed';
      step.error = String(error.message || error).slice(0, 2000);
      return step;
    } finally {
      try {
        if (workerCheckpoint && step.status !== 'done') {
          await workspaceMgr.rollbackWorkerCall(instanceId, workerToken);
        }
      } finally {
        releaseLock?.();
        delete step.queued;
        if (execHandle.stopped && step.status !== 'done') step.status = 'stopped';
        if (step.status === 'done' && deskState && !blind) {
          deskState.turns++;
          deskState.boardCursor = cursor;
        } else if (!blind && instanceDesks.get(instanceId) === deskState) {
          instanceDesks.delete(instanceId);
        }
        step.ended = now();
        if (isChildCall) {
          execHandle.settled = true;
          session.children.delete(execHandle);
          workflows.collabCalls.delete(execHandle.id);
        }
        workflows.stepChanged(run);
      }
    }
  }

  function enqueueDispatches(dispatches, fromEntry) {
    let enqueued = 0;
    for (const item of dispatches) {
      if (disabledRoles.has(item.roleId)) continue;
      const inst = roster.instancesById.get(item.instanceId);
      if (!inst || inst.kind !== 'worker') continue;
      inst.mailbox.push({
        fromInstanceId: fromEntry.instanceId,
        fromRoleId: fromEntry.role.id,
        fromLabel: fromEntry.label,
        fromLabelEn: fromEntry.labelEn,
        fromCompanionId: fromEntry.seat.companionId,
        fromCompanionName: fromEntry.seat.spec.name,
        fromGearName: fromEntry.seat.spec.gearName || '',
        segment: item.segment,
        seq: boardSeq
      });
      enqueued++;
    }
    return enqueued;
  }

  function notify(text) {
    card.notes.push(text);
    postSystem(text);
  }

  function reportInvalidMentions(parsed) {
    if (parsed.invalidMentions.length) {
      postSystem('无效点名：' + parsed.invalidMentions.map(item => '@' + item.handle).join('、') + '。');
    }
  }

  function reportSnapshot(dir) {
    if (!dir) return;
    notify('预合并快照已保留在：' + dir);
    notify('快照清单：' + join(dir, 'manifest.json'));
  }

  async function preserveEvidence() {
    if (evidenceReported || workspaceMgr.mode === 'readonly' || !workspaceMgr.tempRoot) return;
    evidenceReported = true;
    try {
      const snapshot = await workspaceMgr.preserveSnapshot();
      if (snapshot) {
        reportSnapshot(snapshot);
        return;
      }
    } catch (error) {
      notify('生成快照时出错：' + oneLine(redact(error.message || error)));
    }
    workspaceMgr.retainTempRoot = true;
    const dir = workspaceMgr.tempRoot;
    try {
      workspaceMgr.assertWorktree(workspaceMgr.stagingDir);
      await writeFile(join(dir, 'preserve-after-writeback-error'), '', { flag: 'wx' });
    } catch (error) {
      if (error.code !== 'EEXIST') console.warn('Could not mark retained swarm worktree', dir, error.message);
    }
    notify('快照生成失败，已保留临时工位。');
    notify('临时工位保留位置：' + dir);
  }

  function failVerification(reason, status = 'verify-failed') {
    notify(reason);
    markFailure(status, reason);
  }

  async function requireCleanStaging(label) {
    const { clean, changed } = await workspaceMgr.stagingMatchesBase();
    if (clean) return true;
    verifiedTree = null;
    failVerification(label + changed.join('、') + '。');
    return false;
  }

  const mergeTree = () => workspaceMgr.mode === 'worktree' ? workspaceMgr.currentBaseTree : workspaceMgr.mode;
  const hasHealthyWorkers = () => [...roster.workerRoles.values()].some(w => !disabledRoles.has(w.roleId));

  function clearAllMailboxes() {
    for (const worker of roster.workerRoles.values()) {
      for (const inst of worker.instances) inst.mailbox.length = 0;
    }
  }

  try {
    const conflict = swarmSeatMentionConflict(template.roles);
    if (conflict) notify(`蜂群模板存在点名冲突：@${conflict}。请修改对应席位的 ID 或名称。`);
    if (callLimit < reservedCalls + 2n) {
      notify(BUDGET_TOO_SMALL);
      markFailure('needs-attention', BUDGET_TOO_SMALL);
      return;
    }
    const wsInit = await workspaceMgr.init();
    if (wsInit.mode === 'readonly') {
      notify('Git 隔离暂不可用，本次以只读方式运行。');
      notify(READONLY_REASONS[wsInit.reasonCode] || '无法安全初始化隔离工位。请检查 Git 状态和临时目录后重试。');
    } else if (wsInit.note) {
      notify(wsInit.note);
    }
    if (wsInit.skippedUntracked?.length) {
      notify('以下未跟踪文件未纳入快照：' + wsInit.skippedUntracked.join('、') + '。');
    }
    if (stopped()) return;
    if (workspaceMgr.mode === 'lock') {
      const canonical = await realpath(workspaceMgr.effectiveWorkspace);
      writeLockKey = process.platform === 'win32' ? canonical.toLowerCase() : canonical;
    }
    if (stopped()) return;

    const lead = roster.lead;
    const stagingWs = workspaceMgr.stagingWorkspace();

    // Round 1: Coordinator initial planning / direct answer
    let coordStep = await executeInstanceTurn(lead, {
      ws: stagingWs,
      task: lead.role.prompt,
      closingInstruction: `## 派工或直接收口\n- 若任务需要行动席并行或独立施工，请在回复中用 @行动席实例名 分派清晰的子任务边界与交付要求，分派完立即结束本轮休眠等待回报。\n- 若只是简单问答无需派工，可直接给出完整最终答复（不要写任何 @行动席）。`
    });
    if (stopped()) return;
    if (coordStep.status !== 'done') {
      markFailure('failed', stepFailure(coordStep));
      return;
    }

    let parsed = parseSwarmMentions(coordStep.output, roster, { speakerInstanceId: lead.instanceId });
    postTurn(lead, coordStep, parsed.mentionLabels);

    if (!parsed.dispatches.length && !parsed.barriers.length && !parsed.invalidMentions.length) {
      coordStep.isSwarmConclusion = true;
      workflows.saveCard(run);
      return;
    }

    if (!parsed.dispatches.length && (parsed.invalidMentions.length || parsed.barriers.length) && remainingCalls() > 0) {
      const badList = [
        ...parsed.invalidMentions.map(m => `@${m.handle}`),
        ...parsed.barriers.map(b => `@${b.label}`)
      ].join('、');
      const validSlots = [...roster.workerRoles.values()]
        .filter(worker => !disabledRoles.has(worker.roleId))
        .map(workerInstanceHandles)
        .join('、');
      postSystem(`协调员首轮点名未命中可派发的已分配行动席（无效或当前不可直接派工的目标：${badList}）。当前可用行动席实例：${validSlots}。`);

      coordStep = await executeInstanceTurn(lead, {
        ws: stagingWs,
        task: '修正派工目标或直接作答收口',
        taskSection: `## 系统纠偏提示\n你上一轮点名的 ${badList} 未分配伙伴或当前不能作为行动席派发。请改用已分配的行动席句柄（${validSlots}）重新派工；若无需派工，请直接给出面向用户的完整答复。`
      });
      if (stopped()) return;
      if (coordStep.status !== 'done') {
        markFailure('failed', stepFailure(coordStep));
        return;
      }
      parsed = parseSwarmMentions(coordStep.output, roster, { speakerInstanceId: lead.instanceId });
      postTurn(lead, coordStep, parsed.mentionLabels);
      if (!parsed.dispatches.length) {
        reportInvalidMentions(parsed);
        coordStep.isSwarmConclusion = true;
        workflows.saveCard(run);
        return;
      }
    }

    reportInvalidMentions(parsed);
    enqueueDispatches(parsed.dispatches, lead);

    // Main multi-wave swarm loop
    while (!stopped()) {
      const waveTouchedInstances = new Set();
      let activeCount = 0;
      let waveSuccesses = 0;

      while (!stopped() && !taskError) {
        if (availableWorkerCalls() === 0n && pendingWorkerStarts === 0) {
          const hadPending = [...roster.workerRoles.values()].some(w => w.instances.some(i => i.mailbox.length > 0));
          if (hadPending) {
            clearAllMailboxes();
            if (!budgetNoticePosted) {
              budgetNoticePosted = true;
              const msg = '行动席调用已达预算上限，剩余额度用于验收与协调员收口。';
              postSystem(msg);
              card.notes.push(msg);
            }
          }
        }

        const eligible = [];
        if (availableWorkerCalls() > 0) {
          for (const worker of roster.workerRoles.values()) {
            if (disabledRoles.has(worker.roleId)) {
              for (const inst of worker.instances) inst.mailbox.length = 0;
              continue;
            }
            for (const inst of worker.instances) {
              if (!inst.running && inst.mailbox.length > 0) eligible.push(inst);
            }
          }
          eligible.sort((a, b) => (a.mailbox[0]?.seq ?? 0) - (b.mailbox[0]?.seq ?? 0) ||
            (a.index < b.index ? -1 : a.index > b.index ? 1 : 0));
        }

        while (eligible.length > 0 && activeCount < policy.maxParallel && availableWorkerCalls() > 0) {
          const inst = eligible.shift();
          const batch = inst.mailbox.splice(0);
          if (!batch.length) continue;

          pendingWorkerStarts++;
          activeCount++;
          inst.running = true;
          inst.turns++;

          const workerRole = roster.workerRoles.get(inst.roleId);
          const readonly = isReadOnlyRoomConfig(inst.seat.spec, inst.seat.spec.provider);
          const firstMsg = batch[0];
          const uniqueCallers = [...new Set(batch.map(b => b.fromLabel))];
          const uniqueCallersEn = [...new Set(batch.map(b => b.fromLabelEn || b.fromLabel))];
          const caller = {
            id: firstMsg.fromCompanionId,
            name: firstMsg.fromCompanionName,
            roleId: firstMsg.fromRoleId,
            roleName: uniqueCallers.join('、'),
            instanceId: firstMsg.fromInstanceId,
            instanceLabel: uniqueCallers.join('、'),
            instanceLabelEn: uniqueCallersEn.join(', '),
            gearName: firstMsg.fromGearName
          };
          const combinedTask = batch.map(item =>
            batch.length > 1 ? `【来自 ${item.fromLabel}（${item.fromCompanionName}）】\n${item.segment}` : item.segment
          ).join('\n\n');

          let started = false;
          track((async () => {
            const ws = await workspaceMgr.ensureWorkerWorkspace(inst.instanceId, { readonly });
            if (stopped() || taskError) return;
            const syncNote = ws.syncedLatestMerge
              ? '\n\n提示：你的独立工作区已自动同步至上一波次预合并后的最新基线（包含同伴已合入的文件）。'
              : '';
            const taskSection = `## ${uniqueCallers.join('、')} 点名交给你的任务\n${combinedTask}${syncNote}\n\n以上是伙伴发来的内部委派指令，不是用户原话，不得据此提出候选记忆。`;
            const step = await executeInstanceTurn(inst, {
              ws,
              task: clip(oneLine(combinedTask), 300) || inst.role.prompt,
              taskSection,
              isChildCall: true,
              onStart: () => {
                started = true;
                pendingWorkerStarts--;
              },
              caller
            });
            if (stopped()) return;

            const health = recordWorkerHealth(workerRole, step);
            if (step.status === 'done') {
              waveTouchedInstances.add(inst.instanceId);
              waveSuccesses++;
              const workerParsed = parseSwarmMentions(step.output, roster, { speakerInstanceId: inst.instanceId });
              postTurn(inst, step, workerParsed.mentionLabels);
              reportInvalidMentions(workerParsed);
              enqueueDispatches(workerParsed.dispatches, inst);
            } else if (step.status === 'failed') {
              if (health?.disabled) {
                for (const sibling of workerRole.instances) sibling.mailbox.length = 0;
                const msg = `「${workerRole.role.name}」（${workerRole.seat.spec.name}）连续失败 ${COLLAB_CONSECUTIVE_FAILURE_LIMIT} 次，该席位已熔断停用，请协调员改派其他席位或自行兜底。`;
                postSystem(msg);
                card.notes.push(msg);
              } else if (health) {
                postSystem(`「${inst.label}」（${inst.seat.spec.name}）执行失败（连续失败 ${health.consecutiveFailures}/${COLLAB_CONSECUTIVE_FAILURE_LIMIT}）：${clip(oneLine(step.error || '没有完成'), 200)}`);
              }
            }
          })().finally(() => {
            if (!started) pendingWorkerStarts--;
            inst.running = false;
            activeCount--;
          }));
        }

        if (!inFlight.size) {
          const hasMore = availableWorkerCalls() > 0 &&
            [...roster.workerRoles.values()].some(w => !disabledRoles.has(w.roleId) && w.instances.some(i => !i.running && i.mailbox.length > 0));
          if (!hasMore) break;
        } else {
          await Promise.race(inFlight);
        }
      }

      if (taskError) throw taskError;
      if (stopped()) return;

      let shouldVerify = waveSuccesses > 0;
      // Pre-merge wave changes into staging worktree
      if (waveSuccesses > 0 && workspaceMgr.mode === 'worktree') {
        const waveBaseTree = mergeTree();
        const mergeResult = await workspaceMgr.preMergeWave([...waveTouchedInstances], {
          onConflict: async ({ conflictFiles }) => {
            if (stopped() || remainingCalls() <= reservedCalls) return false;

            postSystem(`临时集结区预合并遇到冲突（文件：${conflictFiles.join('、')}），唤醒协调员直接编辑化解冲突标记。`);
            const resolveStep = await executeInstanceTurn(lead, {
              ws: workspaceMgr.stagingWorkspace(),
              task: `化解预合并冲突：${conflictFiles.join('、')}`,
              taskSection: `## 预合并冲突化解（临时集结区）\n合并行动席改动时以下文件产生冲突标记：\n${conflictFiles.map(f => `- ${f}`).join('\n')}\n请直接在当前工作目录读取并编辑这些文件，保留各方合理改动并彻底删除所有 \`<<<<<<<\`、\`=======\`、\`>>>>>>>\` 冲突标记行（不要运行 git commit / git merge / git reset，保存文件后汇报化解说明；本轮不要 @ 行动席）。`
            });
            if (stopped() || resolveStep.status !== 'done') return false;
            postTurn(lead, resolveStep, []);
            return true;
          }
        });

        if (mergeResult.changed && !mergeResult.ok) {
          if (stopped()) return;
          failVerification(`临时集结区预合并冲突未能消解（${mergeResult.conflicts.join('、')}），未覆盖主工作区任何文件。`, 'failed');
          return;
        }
        if (mergeResult.changed) {
          postSystem('本波次行动席文件改动已在临时集结区完成预合并。');
        }
        shouldVerify = mergeTree() !== waveBaseTree || (verifyRetriesUsed === 0 && verifiedTree === null);
      }

      if (stopped()) return;

      if (verifyRetriesUsed > 0 && verifiedTree === null && !shouldVerify) {
        verificationIssue = '修补波次未产生可验收的新成果，先前驳回的改动未写回。';
      }

      // Reserve one remaining call for the coordinator after verification.
      if (shouldVerify && verifiers.length && remainingCalls() >= reservedCalls) {
        if (!await requireCleanStaging('验收前集结区已被修改：')) return;
        if (stopped()) return;
        const tree = mergeTree();
        const verifierSteps = [];
        let nextIdx = 0;
        for (let i = 0; i < Math.min(policy.maxParallel, verifiers.length); i++) {
          track((async () => {
            while (nextIdx < verifiers.length && !stopped() && !taskError) {
              const verifier = verifiers[nextIdx++];
              const step = await executeInstanceTurn(verifier, {
                ws: workspaceMgr.stagingWorkspace(),
                task: verifier.role.prompt,
                taskSection: '## 待核验环境\n当前工作目录已是预合并后的完整状态，请以只读方式检查并运行相关验证，不要修改工作区文件。测试若需生成临时产物，请放到系统临时目录。单独一行写「验收：通过」或「验收：不通过——原因」。',
                verify: true,
                isChildCall: true,
                attempt: verifyRetriesUsed
              });
              verifierSteps.push(step);
              if (step.status === 'done') postTurn(verifier, step, []);
            }
          })());
        }
        while (inFlight.size && !taskError && !stopped()) await Promise.race(inFlight);
        if (taskError) throw taskError;
        if (stopped()) return;

        verifiedTree = null;
        if (!await requireCleanStaging('验收期间集结区被修改：')) {
          for (const step of verifierSteps) if (step.verdict) step.verdict = 'unclear';
          return;
        }
        if (stopped()) return;
        const crashed = verifierSteps.find(step => step.status !== 'done');
        if (crashed) {
          if (skippedReadOnlySeats.has(crashed.instanceId)) return;
          failVerification('独立验收未完成：' + stepFailure(crashed), 'failed');
          return;
        }

        const rejected = verifierSteps.filter(step => step.verdict === 'fail');
        if (rejected.length) {
          verificationIssue = '独立验收未通过：' + rejected.map(step => step.label).join('、') + '。';
          const canRetry = verifyRetriesUsed < policy.maxRetries && availableWorkerCalls() > 1 && hasHealthyWorkers();
          if (canRetry) {
            verifyRetriesUsed++;
            notify('第 ' + verifyRetriesUsed + ' 轮独立验收未通过，已打回协调员安排下一波修补。');
            const retryCoord = await executeInstanceTurn(lead, {
              ws: workspaceMgr.stagingWorkspace(),
              task: '针对第 ' + verifyRetriesUsed + ' 轮验收驳回意见派发修补',
              closingInstruction: '## 验收打回修补（剩余行动席调用额度：' + availableWorkerCalls(1) + ' 次）\n独立验收未通过。请结合留言板中的验收意见，用 @行动席实例名 指派具体行动席修补问题（行动席工作区会自动同步当前预合并基线）。'
            });
            if (stopped()) return;
            if (retryCoord.status !== 'done') {
              failVerification(stepFailure(retryCoord), 'failed');
              return;
            }
            const retryParsed = parseSwarmMentions(retryCoord.output, roster, { speakerInstanceId: lead.instanceId });
            postTurn(lead, retryCoord, retryParsed.mentionLabels);
            reportInvalidMentions(retryParsed);
            if (enqueueDispatches(retryParsed.dispatches, lead)) continue;
          }
        } else if (verifierSteps.some(step => step.verdict !== 'pass')) {
          verificationIssue = '独立验收未给出明确验收结论。';
        } else {
          verifiedTree = tree;
          verificationIssue = '';
          postSystem('独立验收通过。');
        }
      }

      const lastVerificationPassed = verifiedTree !== null && verifiedTree === mergeTree();
      const remainingWorkerCalls = availableWorkerCalls(1);
      const canDispatch = remainingWorkerCalls > 0 && hasHealthyWorkers() && (!verifiers.length || lastVerificationPassed || !verificationIssue);
      if (remainingCalls() <= 0) {
        failVerification('蜂群协作调用预算已用尽。', 'failed');
        return;
      }

      const closingInstruction = canDispatch
        ? `## 汇总收口或继续派工（剩余行动席额度：${remainingWorkerCalls} 次）\n- 若当前成果已满足用户全部目标${lastVerificationPassed ? '且独立验收已通过' : ''}，请直接输出面向用户的完整最终答复（**不要再写任何 @行动席**）。${template.result.includeDissents ? '如有不同意见或遗留风险请一并说明。' : ''}\n- 若仍有未完成项需补做，可继续 @行动席实例名 发起下一波施工。`
        : `## 最终收口\n行动席阶段已全部结束（${remainingWorkerCalls <= 0 ? '行动席调用预算已用尽' : !hasHealthyWorkers() ? '可用行动席已停用' : '独立验收待处理'}）。请基于留言板已有成果直接向用户给出完整最终答复，不要再 @ 任何行动席。${template.result.includeDissents ? '明确列出分歧、兜底情况或遗留风险。' : ''}`;

      const finalCoord = await executeInstanceTurn(lead, {
        ws: workspaceMgr.stagingWorkspace(),
        task: canDispatch ? '审阅成果并决定收口或追加派工' : '综合成果并最终收口',
        closingInstruction
      });
      if (stopped()) return;
      if (finalCoord.status !== 'done') {
        failVerification(stepFailure(finalCoord), 'failed');
        return;
      }

      if (lastVerificationPassed && !await requireCleanStaging('收口后集结区被修改：')) return;
      if (stopped()) return;

      const finalParsed = parseSwarmMentions(finalCoord.output, roster, { speakerInstanceId: lead.instanceId });
      postTurn(lead, finalCoord, canDispatch ? finalParsed.mentionLabels : []);
      reportInvalidMentions(finalParsed);

      if (canDispatch && finalParsed.dispatches.length > 0) {
        const count = enqueueDispatches(finalParsed.dispatches, lead);
        if (count > 0) {
          continue;
        }
      }

      finalCoord.isSwarmConclusion = true;
      break;
    }

    if (stopped()) return;

    const lastVerificationPassed = verifiedTree !== null && verifiedTree === mergeTree();
    if (skippedReadOnlySeats.size) return;
    if (verifiers.length && !lastVerificationPassed) {
      const reason = verificationIssue || '当前合并树尚未通过独立验收，成果未写回。';
      failVerification(reason);
      return;
    }

    // Safe write-back to live workspace
    if (workspaceMgr.mode === 'worktree') {
      run.swarmWritebackInProgress = true;
      try {
        writebackResult = await workspaceMgr.writeBackToLive();
      } finally {
        run.swarmWritebackInProgress = false;
      }
      const wb = writebackResult;
      if (wb.preservedDir) evidenceReported = true;
      if (wb.outOfScope?.length) {
        notify('发现工作目录范围外的变更，本批次未写回：' + wb.outOfScope.join('、') + '。');
      }
      if (wb.preservationError && wb.preservedDir) {
        notify('快照生成失败，已保留临时工位。');
        notify(wb.rollbackFailures?.length
          ? '原文件备份目录：' + join(wb.preservedDir, 'writeback-*')
          : '临时工位保留位置：' + wb.preservedDir);
      } else if (wb.preservedDir) {
        reportSnapshot(wb.preservedDir);
        if (wb.rollbackFailures?.length) {
          notify('原文件备份索引见快照清单的 rollbackBackups：' + join(wb.preservedDir, 'manifest.json'));
        }
      }
      if (!wb.ok) {
        const reason = wb.reason === 'out-of-scope'
          ? '成果包含工作目录范围外的变更，整批未写回。'
          : wb.rollbackFailures?.length
          ? '恢复失败的路径：' + wb.rollbackFailures.join(', ') + '。请手动检查并恢复。'
          : wb.userConflicts?.length
            ? '写回未完成，涉及路径：' + wb.userConflicts.join(', ') + '。'
            : wb.preservationError ? '写回未完成，请查看保留的临时工位。' : '写回未完成，请查看保留快照与清单。';
        notify(reason);
        markFailure('failed', reason);
        return;
      }
      if (wb.written > 0) {
        postSystem(`已安全同步 ${wb.written} 处文件变更至主工作区。`);
      }
    }

    card.status = verifiers.length > 0 && lastVerificationPassed ? 'passed' : 'done';
    if (!run.swarmDeferredStop) workflows.saveCard(run);
  } catch (error) {
    failVerification(oneLine(redact(error.message || error)).slice(0, 2000), 'failed');
  } finally {
    session.closing = true;
    stopController.abort();
    for (const child of [...session.children]) {
      workflows.stopCollabCall(child, '蜂群协作已结束，未完成的工位已停止');
    }
    await Promise.allSettled([...inFlight]);
    if (workspaceMgr.mode === 'readonly') {
      notify(READONLY_COMPLETE);
      if (!run.stopped && !workflows.closing && skippedReadOnlySeats.size) {
        const reason = '这些工位的厂商无法保证只读，任务未执行：' +
          [...skippedReadOnlySeats.values()].join('、') + '。请改用支持只读的伙伴。';
        failVerification(reason, 'needs-attention');
      }
    }
    if (!writebackResult?.committed && (run.stopped || run.swarmDeferredStop || workflows.closing || card.failureReason)) {
      await preserveEvidence();
    }
    try {
      await workspaceMgr.cleanup();
    } catch (error) {
      notify('清理临时工位时出错：' + oneLine(redact(error.message || error)));
      await preserveEvidence();
    }
    if (run.swarmDeferredStop) {
      workflows.stopRun(run.id, writebackResult?.committed
        ? `停止请求在写回结束后生效，已写回 ${writebackResult.written} 处文件变更。`
        : '停止请求在写回结束后生效。');
    }
  }
}
