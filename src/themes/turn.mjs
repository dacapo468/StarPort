import { referencePalette } from './images.mjs';
import { engine } from './engine.mjs';

const fence = /^ {0,3}([\x60]{3,}|~{3,})(.*)$/;
import '../../public/theme-command.js';

export const describeTheme = globalThis.StarportThemeCommand.describe;
export function requireThemeReference(description, attachments) {
  if (description === '' && !attachments.some(row => row.mime?.startsWith('image/'))) {
    throw Object.assign(Error('请补充主题描述或参考图。'), { status: 400 });
  }
}
function protocol(text) {
  const output = [], proposals = [];
  let boundary, proposal = null;
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = fence.exec(line);
    if (boundary) {
      const closing = match && match[1][0] === boundary[0] &&
        match[1].length >= boundary.length && !match[2].trim();
      if (proposal) {
        if (closing) {
          proposals.push(proposal.join('\n'));
          proposal = null;
        } else proposal.push(line);
      } else output.push(line);
      if (closing) boundary = undefined;
    } else if (match) {
      const label = match[2].trim();
      boundary = match[1];
      if (label === 'starport-theme') proposal = [];
      else if (!label || !'starport-theme'.startsWith(label)) output.push(line);
    } else output.push(line);
  }
  return { text: output.join('\n').trimEnd(), proposals, unfinished: !!proposal };
}
export const themeText = text => protocol(text).text;

export async function themeRequest(description, attached, models, chosen, channel) {
  const pictures = attached.filter(row => row.mime?.startsWith('image/'));
  let vision = false;
  if (pictures.length) {
    let catalog;
    try { catalog = await models?.(); } catch {}
    const selected = [...(catalog?.models || []), ...(catalog?.hiddenModels || [])].find(model => (model.id === chosen || model.resolvedModel === chosen) && (!channel || model.provider === channel)) ||
      (!chosen ? catalog?.models?.find(model => model.default || model.isDefault) : null);
    const modalities = selected?.inputModalities ?? selected?.input_modalities;
    vision = Array.isArray(modalities) ? modalities.includes('image') :
      selected?.supportsImages === true || selected?.vision === true ||
      Array.isArray(selected?.capabilities) && selected.capabilities.includes('vision');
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
  const example = engine.sample();
  return {
    attached: vision ? attached : attached.filter(row => !pictures.includes(row)),
    prompt: [
      'The current user explicitly invoked StarPort /theme. Create a theme for this user, and reply with readable prose plus exactly one fenced starport-theme JSON block.',
      'Use exactly the fields in this example. Name the theme in the user’s language. Use only 6-digit hex colors.',
      JSON.stringify(example),
      'Wallpaper may be {"kind":"none"} or the illustrated animated object. Effects: ' + engine.effects.join(', ') + '. Strength 0.1–1, x/y 0–100, blur 0–16. Shade 0.60–0.98; radius soft, standard, or crisp; base light or dark.',
      'Do not include filenames, URLs, assets, CSS, scripts, or prose inside the JSON. Do not apply the theme or edit any files.',
      ...colors,
      description ? 'User design brief: ' + JSON.stringify(description) : 'Create the theme from the supplied visual reference.'
    ].join('\n')
  };
}
export function finishTheme(message, userId, runId, content, finalAnswer) {
  const answers = [finalAnswer, content].filter(Boolean);
  const candidates = new Set();
  let invalid = false;
  for (const answer of answers) {
    const { proposals, unfinished } = protocol(answer);
    if (proposals.length > 1 || unfinished) invalid = true;
    for (const proposal of proposals) {
      if (proposal.length > 8192) { invalid = true; continue; }
      try {
        const theme = engine.validate(JSON.parse(proposal));
        if (!theme || !['animated', 'none'].includes(theme.wallpaper.kind)) invalid = true;
        else candidates.add(JSON.stringify(theme));
      } catch { invalid = true; }
    }
  }
  message.content = themeText(content) || themeText(finalAnswer);
  if (finalAnswer !== undefined) message.details.finalAnswer = themeText(finalAnswer) || message.content;
  for (const item of message.details.activity || []) {
    if (typeof item.text === 'string') item.text = themeText(item.text);
  }
  if (message.status === 'complete' && !invalid && candidates.size === 1) {
    message.details.themeProposal = { userMessageId: userId, assistantMessageId: message.id, runId,
      theme: JSON.parse(candidates.values().next().value) };
  }
}
