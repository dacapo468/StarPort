import { themeBounds } from '../workshop/archive.mjs';
import { imageLimit, referencePalette, staticEdge, staticPixels } from './images.mjs';
import { engine } from './engine.mjs';
import { inboxBytes, inboxEntries, originalLimit, shortName } from './inbox.mjs';
import { mediaUses } from './pack.mjs';
import { svgLimit } from './svg.mjs';
import { videoLimit } from './video.mjs';
import '../../public/theme-command.js';

const fence = /^ {0,3}([\x60]{3,}|~{3,})(.*)$/;
const protocolBytes = engine.limits.configBytes;
export const themeReplyLimit = 128 * 1024;
const methods = new Set(['native', 'partner-upscale', 'partner-redraw', 'partner-sr', 'vector']);
const mib = bytes => bytes / (1024 * 1024) + ' MiB';
const COMPOSITION_GUIDE = [
  'If you are unsure, consider these optional guidelines.',
  'Use the window measurements to place focal details where they stay visible as the panels open and close.',
  'Quiet areas behind long passages are easier to read.',
  'With a full-window wallpaper, let the artwork show clearly through the left and right rails: about 0.35 to 0.45 opacity with at most 4 px blur, in both home and chat. The user’s wishes take priority.',
  'Home can showcase the artwork while chat can use the same scene or a quieter variation.',
  'A separate motion layer with a still fallback gives you control over the composition in reduced-motion mode.'
].join('\n');
const NO_IMAGE_GUIDE = "If you lack image generation, do NOT fake images, emit missing paths, or call other companions unasked. Unless the user wants pure vector/color-only, omit `starport-theme` JSON and reply briefly in their language: (1) note you cannot generate bitmap art; (2) offer a self-made vector/animated theme (custom SVG scene, gentle motion, glass palette); (3) list available image-capable companions ({{IMAGE_COMPANIONS}}) so they can switch or ask you to invite one.";
const record = value => value && typeof value === 'object' && !Array.isArray(value);

export const describeTheme = globalThis.StarportThemeCommand.describe;
export function requireThemeReference(description, attachments) {
  if (description === '' && !attachments.some(row => row.mime?.startsWith('image/'))) {
    throw Object.assign(Error('请补充主题描述或参考图。'), { status: 400 });
  }
}

export function themeViewport(value) {
  const number = (v, min, max) => Number.isFinite(v) && v >= min && v <= max;
  if (!number(value?.cssW, 1, 8192) || !number(value?.cssH, 1, 8192) || !number(value?.dpr, .25, 8)) {
    return { cssW: 1920, cssH: 1080, dpr: 1, layout: {} };
  }
  const { cssW, cssH, dpr } = value, layout = {};
  for (const key of ['rail', 'rightRail', 'topbar', 'chat', 'composer']) {
    const box = value.layout?.[key];
    if (box && number(box.x, -8192, 8192) && number(box.y, -8192, 8192) &&
        number(box.width, 0, 8192) && number(box.height, 0, 8192)) {
      const { x, y, width, height } = box;
      layout[key] = { x, y, width, height };
    }
  }
  return { cssW, cssH, dpr, layout };
}
export function themeTarget({ cssW, cssH, dpr }) {
  const physicalW = Math.ceil(cssW * dpr), physicalH = Math.ceil(cssH * dpr);
  return { physicalW, physicalH, targetW: Math.max(2560, physicalW), targetH: Math.max(1440, physicalH) };
}
export function themeOptions(input) {
  const id = input?.baseMessageId;
  if (id != null && (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id))) {
    throw Object.assign(Error('主题基版消息编号无效'), { status: 400 });
  }
  return { viewport: themeViewport(input?.viewport), ...(id != null ? { baseMessageId: id } : {}) };
}
const themeOrder = /^(?:(?:请|麻烦)?\s*(?:调用|邀请|让|叫|找|喊|用)|请|(?:please\s+)?(?:ask|invite|call|have|let)\s)\s*@?\s*/u;
const themeAction = /^(?:档位\s*)?(?:(?:来|去|帮我|帮忙|给我|为我|重新|再)\s*){0,3}(?:画|绘|生成|做)(?!的)|^(?:to\s+)?(?:draw|paint|illustrate|generate|make)\b/u;
const themeHedges = [
  /\?/u,
  /吗|呢(?!喃)|(?<![什那这怎多要])么(?=$|[\s,.;:!、。…~])/u,
  /(\p{Script=Han}{1,2})不\1|有没有|是否|能否|可否|与否|多久|觉得|认为|建议|意见|意下|怎么看|(?:怎么?样|咋样|如何|[不否别])(?=$|[\s,.;:!、。…~])/u,
  /如果|(?<!主)要是|假如|假设|倘若|除非|万一|的话|(?<!若\p{Script=Han})若(?!\p{Script=Han}若|干)|等我|等.{1,12}再|确认|同意|批准|举例|例子|例如|比如说|想知道|在想|想想|没想好|没定|不确定|也许|(?<!尽)可能|大概|前提|愿意|明天|改天|下次|晚点|稍后|回头(?!看)|多少|随便说|玩笑|问(?:一下|问|我|她|他|它|ta)|跟我说/u,
  /先(?:等|问|别(?:画|调|叫|让|找|请|急|$)|不(?:画|调|叫|让|找|请|用)|停)|暂时|暂不|暂停|取消|撤回|算了|作罢|免了|不必了|不对(?!称)|不用了|不画了|(?:别|不要|不用|不必)(?:再)?(?:调用|叫|让|找|邀请|画(?=$|[了吧\s,.;:!、。]))/u,
  /(?:^|[,.;:!、。…—–])\s*(?:(?:先|还是)\s*)?(?:不要|不用|不行|不可以|不能|no)[了吧]?\s*(?=$|[,.;:!、。…—–])/u,
  /(?:还是|或者|或是)(?=\s*(?:你|我|让|叫|找|请|由|算|别|不|先|等))|你来(?:画|做|吧|$|[\s,.;:!、。])|你自己|你画|\bor (?:please )?(?:ask|invite|call|have|let)\b/u,
  /执行|动手|(?:别(?:急着)?|不要)\s*开始|任务|请求|指令|作废|撤销|收回|联系|发给|发出|转告|考虑|(?<!你来)决定|再说|有空(?!间|气)|有时间|费用|预算|免费|花(?:钱|几)|额度|几(?:分钟|小时)/u,
  /\b(?:can (?:i|we|you|he|she|they|it|there|this|that|the)|could|would|shall|if|whether|unless|until|wait|hold|cancel|never\s?mind|approv\w*|confirm\w*|maybe|perhaps|instead|what do you think|should (?:we|i|you)|is (?:that|this|it)|ok(?:ay)?$|or not|not yet|kidding|thoughts|later)\b|(?:^|[,;])\s*right(?=$|[.!?])/u,
  /\b(?:proceed|contact(?!\s+(?:sheets?|shadows?|lenses)\b)|request|forget|scratch that|changed my mind|second thought|leave it to me|costs?|how much|how long|only after|provided|go-ahead|sound good)\b/u,
  /(?:^|[,.;:!、。…—–])\s*stop\b(?!\s+(?:signs?|lights?|motion)\b)|\b(?:please|should|must|never|just|not)\s+stop\b|\bstop\s+(?:now|before|calling|asking|contacting|drawing|working)\b/u
];
const themeKey = value => value.normalize('NFKC').trim().toLowerCase()
  .replace(/\s+/gu, ' ').replace(/\s*的\s*/gu, '的');
const themeWord = /[a-z0-9_]/u;
const themeQuote = '\uE000';
const themeName = '\uE001';

function themeTargetNames(people) {
  const targets = new Map();
  const add = (alias, id, gearId = null) => {
    if (!alias) return;
    const name = themeKey(alias);
    if (!name) return;
    const previous = targets.get(name);
    if (!targets.has(name)) targets.set(name, { id, gearId });
    else if (previous?.id !== id || previous.gearId !== gearId) targets.set(name, null);
  };
  for (const { id, name, gears = [] } of people) {
    add(name, id);
    for (const gear of gears) {
      add(gear.name, id, gear.id);
      if (name && gear.name) {
        for (const join of [' ', '的', '']) add(name + join + gear.name, id, gear.id);
      }
    }
  }
  return targets;
}

function maskThemeNames(prose, targets) {
  const aliasesByFirst = new Map();
  for (const alias of [...targets.keys()].sort((a, b) => b.length - a.length)) {
    const first = alias[0];
    if (!aliasesByFirst.has(first)) aliasesByFirst.set(first, []);
    aliasesByFirst.get(first).push(alias);
  }
  const hits = [];
  let text = '';
  for (let offset = 0; offset < prose.length;) {
    let name;
    for (const alias of aliasesByFirst.get(prose[offset]) || []) {
      const end = offset + alias.length;
      if (!prose.startsWith(alias, offset) ||
          (themeWord.test(alias[0]) && themeWord.test(prose[offset - 1] || '')) ||
          (themeWord.test(alias.at(-1)) && themeWord.test(prose[end] || ''))) continue;
      name ??= alias;
      // A shorter alias can be the intended recipient when the longer one consumes the action.
      if (themeAction.test(prose.slice(end, end + 24).trimStart())) {
        name = alias;
        break;
      }
    }
    if (!name) {
      text += prose[offset++];
      continue;
    }
    if (hits.length === 64) return null;
    text += themeName + String.fromCharCode(0xE100 + hits.length);
    hits.push(targets.get(name));
    offset += name.length;
  }
  return { text, hits };
}

export function themeGrant(grant, brief, people = grant?.callees) {
  if (brief === null || !grant) return grant;
  // Keep quotation boundaries so removing quoted text cannot join pieces of a command.
  const normalized = brief.normalize('NFKC').toLowerCase();
  if (/[\uE000\uE001]/u.test(normalized)) return null;
  const prose = normalized.replace(/(?<=[a-z])[’'](?=[a-z])/gu, '\u02BC')
    .replace(/「[^「」]*」|『[^『』]*』|“[^“”]*”|‘[^‘’]*’|"[^"\n]*"|'[^'\n]*'|\x60[^\x60]*\x60/gu, themeQuote);
  if (/[「」『』“”‘’"'\x60]|^[^\S\r\n\u2028\u2029]*>/mu.test(prose)) return null;

  const masked = maskThemeNames(themeKey(prose.replace(/[\r\n\u2028\u2029]+/gu, '。')), themeTargetNames(people));
  if (!masked?.hits.length || themeHedges.some(pattern => pattern.test(masked.text))) return null;

  const { text, hits } = masked;
  const clauses = text.split(/[,、:;!?。…—–]|\.(?!\d)/u).filter(clause => /[\p{L}\p{N}\uE001]/u.test(clause));
  const selected = new Map();
  let used = 0;
  for (const [index, raw] of clauses.entries()) {
    const clause = raw.replace(/^[^\p{L}\p{N}\p{Co}@]+/u, '');
    const order = themeOrder.exec(clause);
    if (!order) continue;
    const rest = clause.slice(order[0].length);
    if (rest[0] !== themeName) continue;
    const task = rest.slice(2).trim();
    const action = themeAction.exec(task);
    const target = hits[rest.charCodeAt(1) - 0xE100];
    if (!action || !target) continue;
    const comparison = clause.search(/[和跟像照]/u);
    if ((comparison >= 0 && /一样|似的/u.test(clause.slice(comparison + 1))) ||
        /\blike (?:\uE001|[^,.!?;:]{1,64}\b(?:did|does)\b)/u.test(task)) continue;

    const object = task.slice(action[0].length).replace(/^(?:it|this|that|一下|吧|啊|呀|[\s~!])+/u, '').trimEnd();
    if (/^(?:可行|合适|妥当)(?:吧)?$/u.test(object) ||
        (!/[\p{L}\p{N}\p{Co}]/u.test(object) && index < clauses.length - 1)) return null;
    used++;
    if (!selected.has(target.id)) selected.set(target.id, new Set());
    selected.get(target.id).add(target.gearId);
  }
  if (used !== hits.length) return null;
  const callees = grant.callees.flatMap(person => {
    const gears = selected.get(person.id);
    if (!gears || person.id === grant.callerId) return [];
    if (gears.has(null)) return [person];
    const allowed = person.gears.filter(gear => gears.has(gear.id));
    return allowed.length ? [{ ...person, gears: allowed }] : [];
  });
  return callees.length ? { ...grant, explicit: true, callees, canRunCollaboration: false, themeCall: true } : null;
}

function protocol(text) {
  const output = [], proposals = [];
  let boundary, proposal = null, bytes = 0, invalid = false;
  const input = String(text || '');
  for (const line of input.slice(0, themeReplyLimit).split(/\r?\n/)) {
    const match = fence.exec(line);
    if (boundary) {
      const closing = match && match[1][0] === boundary[0] &&
        match[1].length >= boundary.length && !match[2].trim();
      if (proposal) {
        if (closing) {
          if (proposals.length) invalid = true;
          else proposals.push(proposal.join('\n'));
          proposal = null;
        } else {
          bytes += Buffer.byteLength(line) + Number(proposal.length > 0);
          if (bytes > protocolBytes) invalid = true;
          if (!invalid) proposal.push(line);
        }
      } else output.push(line);
      if (closing) boundary = undefined;
    } else if (match) {
      const label = match[2].trim();
      boundary = match[1];
      if (label === 'starport-theme') { proposal = []; bytes = 0; }
      else if (!label || !'starport-theme'.startsWith(label)) output.push(line);
    } else output.push(line);
  }
  return { text: output.join('\n').trimEnd(), proposals, invalid: invalid || !!proposal || input.length > themeReplyLimit };
}
export const themeText = text => protocol(text).text;

// Only completed lines change fence state. An unfinished opening fence stays
// hidden until its label distinguishes prose/code from the theme protocol.
export function themeStreamPreview() {
  let visible = '', tail = '', boundary, hidden = false, plain = false;
  return chunk => {
    const lines = chunk.split('\n');
    lines[0] = tail + lines[0];
    tail = lines.pop();
    for (const input of lines) {
      const line = input.replace(/\r$/, '');
      const match = fence.exec(line);
      if (boundary) {
        if (!hidden) visible += line + '\n';
        if (match && match[1][0] === boundary[0] && match[1].length >= boundary.length && !match[2].trim()) {
          boundary = undefined;
          hidden = false;
        }
      } else if (match) {
        boundary = match[1];
        const label = match[2].trim();
        hidden = label === 'starport-theme';
        if (!label || !'starport-theme'.startsWith(label)) visible += line + '\n';
      } else visible += line + '\n';
      plain = false;
    }
    if (boundary) return hidden ? visible.trimEnd() : (visible + tail).trimEnd();
    const partial = tail.endsWith('\r') ? tail.slice(0, -1) : tail;
    if (!plain && !/^ {0,3}[~\x60]*$/u.test(partial)) {
      const match = fence.exec(partial);
      if (!match) plain = true;
      else {
        const label = match[2].trim();
        if (label && !'starport-theme'.startsWith(label)) plain = true;
      }
    }
    return (plain ? visible + tail : visible).trimEnd();
  };
}

export function imageCompanions(companions, callerId, catalog) {
  return companions.filter(person => person.id !== callerId && person.gears?.some(gear => {
    if (!gear.model) return false;
    const models = catalog(gear.provider || person.provider);
    return [...(models?.models || []), ...(models?.hiddenModels || [])].some(model =>
      (model.id === gear.model || model.resolvedModel === gear.model) &&
      (model.supportsImageGeneration === true || Array.isArray(model.outputModalities) && model.outputModalities.includes('image')));
  })).slice(0, 12).map(person => person.name);
}

export function themeModelVision(catalog, chosen, channel, provider) {
  const selected = [...(catalog?.models || []), ...(catalog?.hiddenModels || [])].find(model => (model.id === chosen || model.resolvedModel === chosen) && (!channel || model.provider === channel)) ||
    (!chosen ? catalog?.models?.find(model => model.default || model.isDefault) : null);
  const modalities = selected?.inputModalities ?? selected?.input_modalities;
  if (Array.isArray(modalities)) return modalities.includes('image');
  if (typeof selected?.supportsImages === 'boolean') return selected.supportsImages;
  if (typeof selected?.vision === 'boolean') return selected.vision;
  if (Array.isArray(selected?.capabilities)) return selected.capabilities.includes('vision');
  const resolved = selected?.resolvedModel || selected?.id || '';
  // Claude's native catalog identifies the official model but omits its input modalities.
  return provider === 'claude' && catalog?.source === 'native' && /^claude-(?:[34]-|(?:opus|sonnet|haiku|fable)-[4-9](?:-|\[|$))/.test(resolved);
}

export async function themeRequest(description, attached, models, chosen, channel, {
  inbox, viewport = themeViewport(), base, baseUnavailable = false, recommendations = [], enabledCalls = false, preview = ''
} = {}) {
  const pictures = attached.filter(row => row.mime?.startsWith('image/'));
  let vision = false;
  if (pictures.length) {
    let catalog;
    try { catalog = await models?.(); } catch {}
    vision = themeModelVision(catalog, chosen, channel);
  }
  const colors = [];
  let palettes = 0;
  if (!vision) for (const [index, row] of pictures.entries()) {
    const label = 'Reference ' + (index + 1);
    try {
      colors.push(label + ' local palette: ' + JSON.stringify(await referencePalette(Buffer.from(row.data, 'base64'))));
      palettes++;
    }
    catch { colors.push(label + ' palette unavailable. Use the written design brief because this model cannot view the reference image.'); }
  }
  if (!description && !vision && !palettes) {
    throw Object.assign(Error('无法从参考图提取配色，请补充文字或更换图片。'), { status: 400 });
  }
  const example = { ...engine.sample(), schemaVersion: 2, wallpaper: { kind: 'none' } };
  if (inbox) {
    const layer = { id: 'background', asset: 'cover.png', fit: 'cover', x: 50, y: 50, opacity: 1, blur: 0 };
    example.scene = { home: { layers: [layer] }, chat: { layers: [layer] } };
  }
  return {
    attached: vision ? attached : attached.filter(row => !pictures.includes(row)),
    prompt: [
      'The current user explicitly invoked StarPort /theme. Create a theme for this user. Reply with readable prose and, if proposing a theme, exactly one fenced starport-theme JSON block.',
      'Use this schema, a name in the user’s language, and 6-digit hex colors. Both home and chat scenes can share a full-window background layer.',
      JSON.stringify(inbox ? { theme: example, sources: { 'cover.png': { method: 'native' } } } : example),
      engine.describeSchema(),
      'The fenced JSON block is limited to ' + engine.limits.configBytes / 1024 + ' KiB of UTF-8.',
      'Window CSS size, DPR, layout boxes in CSS pixels, physical pixel size and cover target: ' + JSON.stringify({ ...viewport, ...themeTarget(viewport) }),
      'Scene layers fill one shared full-window canvas. The left rail, right rail, topbar, cards, messages and composer sit on top of it. The layout boxes describe the current window and can change.',
      'Choose panel and message opacity and blur yourself, including zero. Follow the user’s explicit design preferences.',
      'StarPort checks text and muted text against the composited backdrop. It adjusts foreground colors first, adds a shadow for mixed backgrounds and raises opacity only as needed to achieve 4.5:1 without counting the shadow. Text directly on wallpaper can only get new ink or a shadow; unresolved contrast is reported. Unreadable or unavailable media is measured conservatively. StarPort generates these measurements and reports changes on the proposal.',
      'Themes use only validated fields and local assets. No arbitrary CSS, JavaScript, remote URLs, external fonts, or changes that hide, obscure, or imitate actions, approval prompts, errors or dialogs.',
      COMPOSITION_GUIDE,
      inbox ? 'Write theme files only into this turn’s inbox: ' + JSON.stringify(inbox.path) :
        'This turn has no writable theme inbox. Offer a theme using JSON only and omit media references.',
      ...(inbox ? [
        'Use flat lowercase ASCII filenames, with no directory components or links. Submit the original image normally. StarPort keeps the original and enlarges only eligible cover backgrounds by cubic interpolation.',
        `The inbox accepts up to ${inboxEntries} files totaling ${mib(inboxBytes)}, with up to ${mib(originalLimit)} per original image. Deliverable limits: ${mib(imageLimit)} per bitmap, ${mib(svgLimit)} per SVG, ${mib(videoLimit)} per video; up to ${themeBounds.count - 2} distinct media references and ${mib(themeBounds.expanded)} for the expanded theme package including configuration and manifest. Static output is limited to ${staticEdge} px per edge and ${staticPixels} pixels.`,
        'For a JPEG original, use a .webp reference in theme and set sources[reference].original to the .jpg file. For partner-upscale, partner-redraw or partner-sr, submit both the result and the earliest original.',
        'Each sources entry permits only original (short filename), method (' + [...methods].join(', ') +
          ') and note (up to 120 characters). SVG files must pass the local SVG allowlist and contain no scripts.',
        'Do not reference media library IDs, external URLs, absolute paths, CSS or scripts in the protocol.'
      ] : []),
      NO_IMAGE_GUIDE.replace('{{IMAGE_COMPANIONS}}', () => recommendations.length ? JSON.stringify(recommendations) :
        'no image-capable companions could be verified from the current catalog; suggest checking AI Connections'),
      ...(enabledCalls ? [
        'This turn can call only the explicitly requested partners exposed by StarPort. If one delivers the art, you can propose the theme. Copy the authorized deliverable into this turn’s inbox yourself.',
        "Follow the user's latest clear instruction for each authorized partner. If the user clearly asks that partner to do the work, proceed without reconfirming. If the user puts the request on hold, withdraws it, adds a condition, or says they have not decided after naming a partner, do not call that partner. Reply to the user first and ask for confirmation if needed."
      ] : [
        'StarPort has granted no partner calls for this turn.',
        'If the user seems to want a partner to draw but asks a question, includes a condition or a change of mind, or leaves the drawing unspecified, say you have not contacted the partner and ask for one direct confirmation, for example “/theme 让〈伙伴名〉画一张深海壁纸”. Do not claim the partner is unavailable.'
      ]),
      'Do not install software or apply the theme yourself.',
      ...(preview === 'unavailable' ? ['This turn has no theme preview. Submit normally and say you did not see screenshots.'] : preview ?
        [preview, 'Before submitting, preview the draft once, check it against the user request and revise where needed. Use the same JSON as the final starport-theme block. If preview fails or only provides a text report, submit the theme and state that you did not see screenshots. No need to use all attempts.'] : []),
      ...(baseUnavailable ? ['The latest media theme could not be opened in this turn. Explain this before suggesting a new draft.'] : []),
      ...(base ? [
        'Use this frozen base version for the revision. Preserve all unrelated fields, layer order and files. To improve the wallpaper, work from its original instead of its previous enlarged result.',
        JSON.stringify(base)
      ] : []),
      ...colors,
      description ? 'User design brief: ' + JSON.stringify(description) : 'Create the theme from the supplied visual reference.'
    ].join('\n')
  };
}
function parseProposal(json) {
  const value = JSON.parse(json);
  const wrapped = record(value) && Object.hasOwn(value, 'theme');
  if (wrapped && (Object.keys(value).some(key => !['theme', 'sources'].includes(key)) || value.theme?.schemaVersion !== 2)) return null;
  const theme = engine.validate(engine.withoutBackdrops(wrapped ? value.theme : value), shortName);
  if (!theme || (theme.schemaVersion === 1 && !['animated', 'none'].includes(theme.wallpaper.kind))) return null;
  const refs = mediaUses(theme), sources = Object.create(null), names = new Set(refs.keys());
  if (wrapped && Object.hasOwn(value, 'sources')) {
    if (!record(value.sources)) return null;
    for (const [name, source] of Object.entries(value.sources)) {
      if (!refs.has(name) || !record(source) || Object.keys(source).some(key => !['method', 'original', 'note'].includes(key)) ||
          !methods.has(source.method) || (Object.hasOwn(source, 'original') && !shortName(source.original)) ||
          (source.method.startsWith('partner-') && (!source.original || source.original === name)) ||
          (Object.hasOwn(source, 'note') && (typeof source.note !== 'string' || [...source.note].length > 120 ||
            /[<>\x00-\x1f\x7f]|(?:https?|file|javascript|data):|(?:^|[\s(])(?:[a-z]:[\\/]|\.\.?[\\/]|\/\/)/i.test(source.note)))) return null;
      sources[name] = { method: source.method, ...(source.original ? { original: source.original } : {}),
        ...(source.note ? { note: source.note } : {}) };
      if (source.original) names.add(source.original);
    }
  }
  if (names.size > inboxEntries) return null;
  return { theme, sources };
}
export function parseThemePreviewDraft(draft) {
  if (typeof draft !== 'string' || Buffer.byteLength(draft) > protocolBytes) {
    throw Error('draft 必须是 48 KiB 以内的 starport-theme JSON 文本，不含 Markdown 围栏。');
  }
  let value;
  try { value = JSON.parse(draft); }
  catch { throw Error('草稿 JSON 无法解析，请核对括号、引号和逗号。'); }
  const raw = value?.theme ?? value;
  const candidate = parseProposal(draft);
  if (!candidate) {
    if (!record(raw) || raw.format !== engine.format || ![1, 2].includes(raw.schemaVersion)) {
      throw Error('请填写 theme.format、schemaVersion 和完整色板；媒体草稿使用 schemaVersion 2。');
    }
    const core = Object.fromEntries(Object.entries(raw).filter(([key]) => !['scene', 'mascot', 'surfaces', 'surfaceOverrides', 'typography', 'backdrops'].includes(key)));
    const bad = [['基础字段或 wallpaper', core], ...['scene', 'mascot', 'surfaces', 'surfaceOverrides', 'typography']
      .filter(key => raw[key] !== undefined).map(key => [key, { ...core, [key]: raw[key] }])]
      .find(([, theme]) => !engine.validate(theme, shortName));
    throw Error(bad ? '草稿的 ' + bad[0] + ' 不符合字段范围，媒体引用须为收件目录中的平铺短文件名。' :
      '请核对 sources 键是否被主题引用、method 是否在允许列表及 original 是否为有效文件名。');
  }
  return { proposal: { theme: candidate.theme }, sources: candidate.sources };
}
function canonical(value) {
  return JSON.stringify(value, (_, item) => record(item) ?
    Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
}
const failureCopy = {
  files: '壁纸文件没找到或格式不支持，当前主题未受影响。',
  limit: '壁纸尺寸或文件体积超过了上限，没能载入。',
  safety: '动态素材没通过安全检查，已拦截，当前主题未受影响。',
  config: '主题配置不完整，没能拼出预览。',
  disk: '本机储存空间不足，整理不了壁纸。清理空间后可以重试。',
  busy: '还有其他主题在整理，稍等片刻再试。',
  timeout: '整理壁纸用时太长，请减少素材后重试。',
  other: '整理壁纸时出了点问题，当前主题未受影响。'
};
export function themeIssue(error) {
  if (error?.code === 'ENOSPC' || error?.status === 507) return 'disk';
  if (error?.status === 429) return 'busy';
  if (error?.name === 'TimeoutError' || error?.code === 'THEME_TIMEOUT') return 'timeout';
  if (error?.status === 413) return 'limit';
  const reason = typeof error === 'string' ? error : error?.status ? error.message : '';
  if (/回复超过主题协议大小上限/.test(reason)) return 'limit';
  if (/协议|配置无效/.test(reason)) return 'config';
  if (/大小|容量|超限|上限|尺寸|过大|超过|已满/.test(reason)) return 'limit';
  if (/SVG|动态 WebP|主题视频|视频格式/.test(reason)) return 'safety';
  if (/素材|链接|路径|目录|签名|PNG|WebP|JPEG/.test(reason) && !/超时|暂存/.test(reason)) return 'files';
  return 'other';
}
export function themeFailure(message, reason) {
  const issue = themeIssue(reason);
  const previous = failureCopy[message.details.themeIssue];
  message.details.themeIssue = issue;
  let answer = message.details.finalAnswer || message.content || '';
  const prefix = '未生成主题提案：';
  if (previous && answer.endsWith(prefix + previous)) answer = answer.slice(0, -(prefix + previous).length).trimEnd();
  message.content = [answer, prefix + failureCopy[issue]].filter(Boolean).join('\n\n');
  message.details.finalAnswer = message.content;
}
export function finishTheme(message, userId, runId, content, finalAnswer, { defer = false, overflow = false } = {}) {
  const candidates = new Map();
  let invalid = overflow;
  for (const answer of [finalAnswer, content].filter(Boolean)) {
    const result = protocol(answer);
    invalid ||= result.invalid;
    for (const proposal of result.proposals) {
      try {
        const parsed = parseProposal(proposal);
        if (!parsed) invalid = true;
        else candidates.set(canonical(parsed), parsed);
      } catch { invalid = true; }
    }
  }
  message.content = themeText(content) || themeText(finalAnswer);
  if (finalAnswer !== undefined) message.details.finalAnswer = themeText(finalAnswer) || message.content;
  for (const item of message.details.activity || []) {
    for (const key of ['text', 'answer']) if (typeof item[key] === 'string') item[key] = themeText(item[key]);
  }
  if (!['running', 'complete'].includes(message.status)) return null;
  if (invalid || candidates.size > 1) {
    themeFailure(message, overflow ? '回复超过主题协议大小上限' : '主题协议块无效、未闭合、重复或冲突');
    return null;
  }
  if (!candidates.size) return null;
  const { theme, sources } = candidates.values().next().value;
  const proposal = { userMessageId: userId, assistantMessageId: message.id, runId, theme };
  if (!message.content) message.content = message.details.finalAnswer = '已完成主题设计。';
  if (defer) return { proposal, sources };
  if (engine.mediaRefs(theme).length === 0) message.details.themeProposal = proposal;
  return null;
}
