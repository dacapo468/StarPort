import { check } from '../workshop/archive.mjs';

export const svgLimit = 1024 * 1024;
export const svgCsp = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox";
const namespace = 'http://www.w3.org/2000/svg';
const words = list => new Set(list.split(' '));
const elements = words('svg title desc defs g path rect circle ellipse line polyline polygon linearGradient radialGradient stop clipPath mask filter feGaussianBlur use style animate animateTransform animateMotion');
const primitive = words('path rect circle ellipse line polyline polygon');
const smil = words('animate animateTransform animateMotion');
const containers = words('svg defs g clipPath mask');
const descriptions = words('title desc');
const id = /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/;
const numeric = '[+-]?(?:\\d{1,6}(?:\\.\\d{0,8})?|\\.\\d{1,8})(?:[eE][+-]?\\d{1,2})?';
const dimension = new RegExp('^(' + numeric + ')(?:px|%|deg|rad|turn)?$');
const finite = (value, max = 100000) => {
  const match = dimension.exec(value);
  return !!match && Math.abs(Number(match[1])) <= max;
};
const list = value => value.trim().split(/[\s,]+/);
const numbers = (value, min = 1, max = 8, limit) => {
  const parts = list(value);
  return parts.length >= min && parts.length <= max && parts.every(part => finite(part, limit));
};
const geometry = words('x y x1 y1 x2 y2 cx cy r rx ry fx fy fr width height stroke-width stroke-dashoffset');
const alpha = words('opacity fill-opacity stroke-opacity stop-opacity');
const cssColors = words('none transparent currentColor black white red green blue cyan magenta yellow gray grey teal purple orange pink navy lime aqua silver gold brown rebeccapurple');
const fragment = /^url\(\s*(#[a-zA-Z_][a-zA-Z0-9_-]{0,63})\s*\)$/;
const color = value => cssColors.has(value) || /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(value) ||
  value.length <= 96 && /^(?:rgb|rgba)\(\s*[\d.%, /]+\s*\)$/.test(value);
const pathData = value => value.length <= 65536 && /^[Mm][MmZzLlHhVvCcSsQqTtAa0-9eE.,+\s-]+$/.test(value) &&
  (value.match(new RegExp(numeric, 'g')) || []).every(part => finite(part));
const transform = value => {
  if (value === 'none') return true;
  const calls = [...value.matchAll(/(?:matrix|translate[XY]?|scale[XY]?|rotate|skew[XY])\(([^()]*)\)/g)];
  return calls.length > 0 && calls.length <= 12 && !value.replace(/(?:matrix|translate[XY]?|scale[XY]?|rotate|skew[XY])\([^()]*\)/g, '').trim() &&
    calls.every(call => numbers(call[1], 1, 6, 20000));
};
const timing = /^-?(?:\d{1,3}(?:\.\d{1,6})?|\.\d{1,6})(?:ms|s)$/;
const animationKeyword = words('none infinite normal reverse alternate alternate-reverse forwards backwards both running paused linear ease ease-in ease-out ease-in-out step-start step-end');
const animValue = value => value.length <= 512 &&
  value.replace(/\bsteps\(\s*(?:[1-9]|[1-9]\d)\s*,\s*(?:start|end)\s*\)/g, 'linear')
    .replace(/\bcubic-bezier\(\s*-?[\d.]+\s*,\s*-?[\d.]+\s*,\s*-?[\d.]+\s*,\s*-?[\d.]+\s*\)/g, 'linear')
    .split(',').every(part => part.trim().split(/\s+/).every(token => timing.test(token) ||
      id.test(token) || animationKeyword.has(token) || /^\d{1,3}$/.test(token)));

function paint(key, value) {
  if (geometry.has(key)) return finite(value, 20000);
  if (alpha.has(key)) return finite(value, 100) && /^[\d.]+%?$/.test(value) && parseFloat(value) <= (value.endsWith('%') ? 100 : 1);
  switch (key) {
    case 'fill': case 'stroke': return color(value) || fragment.test(value);
    case 'stop-color': return color(value);
    case 'filter': case 'mask': case 'clip-path': return value === 'none' || fragment.test(value);
    case 'fill-rule': case 'clip-rule': return /^(nonzero|evenodd)$/.test(value);
    case 'stroke-linecap': return /^(butt|round|square)$/.test(value);
    case 'stroke-linejoin': return /^(miter|round|bevel)$/.test(value);
    case 'stroke-dasharray': return value === 'none' || numbers(value, 1, 32, 20000);
    case 'stroke-miterlimit': return finite(value, 100);
    case 'transform': return transform(value);
    case 'transform-origin': return numbers(value, 1, 3, 20000) || /^(?:(?:center|top|right|bottom|left)\s?){1,2}$/.test(value);
    case 'transform-box': return /^(fill-box|stroke-box|view-box)$/.test(value);
    case 'visibility': return /^(visible|hidden)$/.test(value);
    case 'vector-effect': return /^(none|non-scaling-stroke)$/.test(value);
    default: return false;
  }
}
const cssAnimation = words('animation animation-name animation-duration animation-delay animation-timing-function animation-direction animation-iteration-count animation-fill-mode animation-play-state');
function selector(value) {
  const token = /[a-zA-Z][a-zA-Z0-9-]*|[.#][a-zA-Z_][a-zA-Z0-9_-]*|:(?:first-child|last-child|only-child|root)(?![\w-])|:nth-(?:last-)?child\(\s*(?:odd|even|[+-]?\d{0,4}n(?:\s*[+-]\s*\d{1,4})?|[+-]?\d{1,4})\s*\)|[ \t\r\n>+~,]+/y;
  let found = false;
  while (token.lastIndex < value.length) {
    const match = token.exec(value);
    if (!match) return false;
    found ||= /[a-zA-Z]/.test(match[0]);
  }
  return found;
}
const cssText = value => !/[\\&<"'\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value);
const bad = detail => check(false, 'SVG 不支持：' + detail, 422);
const need = (pass, detail) => { if (!pass) bad(detail); };

function declarations(body) {
  need(cssText(body) && !body.includes('>') && body.length <= 22000, 'CSS 声明');
  return body.split(';').filter(part => part.trim()).map(part => {
    const pair = /^([a-z-]+)\s*:\s*(.+)$/s.exec(part.trim());
    need(pair, 'CSS 声明');
    const [, key, raw] = pair;
    const value = raw.replace(/\s*!important$/, '').trim();
    need(cssAnimation.has(key) ? animValue(value) : paint(key, value), 'CSS 属性或值 ' + key);
    return key + ':' + value + (raw.endsWith('!important') ? ' !important' : '') + ';';
  }).join('');
}

function stylesheet(source) {
  need(cssText(source) && !/\/\*/.test(source), 'CSS 字符或注释');
  let offset = 0, rules = 0, animations = 0;
  function read(context, depth) {
    let output = '';
    while (offset < source.length) {
      while (/\s/.test(source[offset] || '')) offset++;
      if (source[offset] === '}' && depth) { offset++; return output; }
      if (offset === source.length && !depth) return output;
      const open = source.indexOf('{', offset);
      need(open >= 0 && ++rules <= 3000, 'CSS 规则');
      const header = source.slice(offset, open).trim();
      offset = open + 1;
      const keyframe = /^@keyframes\s+([a-zA-Z_][a-zA-Z0-9_-]{0,63})$/.exec(header);
      if (context !== 'keyframes' && keyframe) {
        animations++;
        output += '@keyframes ' + keyframe[1] + '{' + read('keyframes', depth + 1) + '}';
      } else if (!depth && /^@media\s+\(\s*prefers-reduced-motion\s*:\s*(?:reduce|no-preference)\s*\)$/.test(header)) {
        output += header + '{' + read('media', 1) + '}';
      } else {
        need(header.length <= 512 && (context === 'keyframes' ?
          header.split(',').every(value => /^(from|to|\d{1,3}(?:\.\d{1,5})?%)$/.test(value.trim())) :
          selector(header)), 'CSS 选择器或 @ 规则');
        const end = source.indexOf('}', offset);
        need(end >= 0, 'CSS 规则未闭合');
        output += header + '{' + declarations(source.slice(offset, end)) + '}';
        offset = end + 1;
      }
    }
    need(!depth, 'CSS 规则未闭合');
    return output;
  }
  const text = read('root', 0);
  return { text, animations };
}

const animatedProperties = new Set([...geometry, ...alpha, 'fill', 'stroke', 'stop-color', 'd', 'points']);
const clock = /^(?:\d{1,3}(?:\.\d{1,6})?(?:ms|s)|indefinite)$/;
const motionFields = words('id from to by values dur begin end repeatDur repeatCount fill calcMode keyTimes keySplines additive accumulate');
const motionSpecific = {
  animate: words('attributeName'),
  animateTransform: words('attributeName type'),
  animateMotion: words('path rotate keyPoints'),
};
function motion(tag, attrs) {
  const target = attrs.get('attributeName');
  if (tag === 'animate') need(animatedProperties.has(target), '动画 attributeName');
  if (tag === 'animateTransform') need(target === 'transform' &&
    /^(translate|scale|rotate|skewX|skewY)$/.test(attrs.get('type')), '动画 transform 类型');
  if (tag === 'animateMotion') need(!target && !attrs.has('type'), 'animateMotion 属性');
  for (const [key, value] of attrs) {
    need(motionFields.has(key) || motionSpecific[tag].has(key), '动画属性 ' + key);
    let valid;
    switch (key) {
      case 'attributeName': case 'type': valid = true; break;
      case 'id': valid = id.test(value); break;
      case 'from': case 'to': case 'by': case 'values':
        valid = (key === 'values' ? value.split(';') : [value]).every(raw => {
          const part = raw.trim();
          if (tag !== 'animate') return numbers(part, 1, 3, 20000);
          if (target === 'd') return pathData(part);
          if (target === 'points') return numbers(part, 2, 2048, 20000);
          return paint(target, part) && !fragment.test(part);
        });
        break;
      case 'path': valid = tag === 'animateMotion' && pathData(value); break;
      case 'rotate': valid = tag === 'animateMotion' && (/^auto(?:-reverse)?$/.test(value) || finite(value, 360)); break;
      case 'dur': case 'begin': case 'end': case 'repeatDur': valid = clock.test(value); break;
      case 'repeatCount': valid = /^(?:indefinite|\d{1,3}(?:\.\d{1,4})?)$/.test(value); break;
      case 'fill': valid = /^(freeze|remove)$/.test(value); break;
      case 'calcMode': valid = /^(linear|discrete|paced|spline)$/.test(value); break;
      case 'keyTimes': case 'keyPoints': case 'keySplines':
        valid = value.split(';').every(part => numbers(part, key === 'keySplines' ? 4 : 1, key === 'keySplines' ? 4 : 1, 1)); break;
      case 'additive': valid = /^(replace|sum)$/.test(value); break;
      case 'accumulate': valid = /^(none|sum)$/.test(value); break;
      default: valid = false;
    }
    need(valid, '动画属性或值 ' + key);
  }
}

function attribute(tag, key, value) {
  switch (key) {
    case 'xmlns': return tag === 'svg' && value === namespace;
    case 'viewBox': return tag === 'svg' && numbers(value, 4, 4, 20000) && list(value).slice(2).every(n => Number(n) > 0);
    case 'preserveAspectRatio': return tag === 'svg' && /^(?:none|x(?:Min|Mid|Max)Y(?:Min|Mid|Max)(?: (?:meet|slice))?)$/.test(value);
    case 'id': return id.test(value);
    case 'class': return list(value).every(part => id.test(part)) && !value.includes(',');
    case 'role': return tag === 'svg' && value === 'img';
    case 'aria-labelledby': case 'aria-describedby': return tag === 'svg' && value.split(/\s+/).every(part => id.test(part));
    case 'd': return tag === 'path' && pathData(value);
    case 'points': return /^(polygon|polyline)$/.test(tag) && numbers(value, 2, 8192, 20000);
    case 'gradientTransform': return /Gradient$/.test(tag) && transform(value);
    case 'gradientUnits': case 'filterUnits': case 'clipPathUnits': case 'maskUnits': case 'maskContentUnits':
      return /^(userSpaceOnUse|objectBoundingBox)$/.test(value);
    case 'spreadMethod': return /Gradient$/.test(tag) && /^(pad|reflect|repeat)$/.test(value);
    case 'offset': return tag === 'stop' && finite(value, 100);
    case 'stdDeviation': return tag === 'feGaussianBlur' && numbers(value, 1, 2, 32);
    case 'href': return tag === 'use' && value[0] === '#' && id.test(value.slice(1));
    default: return paint(key, value);
  }
}

function childAllowed(parent, tag) {
  if (!parent) return tag === 'svg';
  if (tag === 'svg' || !elements.has(tag)) return false;
  if (containers.has(parent)) return tag !== 'stop' && tag !== 'feGaussianBlur';
  if (parent === 'filter') return tag === 'feGaussianBlur' || descriptions.has(tag);
  if (parent === 'linearGradient' || parent === 'radialGradient') {
    return tag === 'stop' || smil.has(tag) || descriptions.has(tag);
  }
  if (primitive.has(parent) || parent === 'stop' || parent === 'use' || parent === 'feGaussianBlur') {
    return smil.has(tag) || descriptions.has(tag);
  }
  return false;
}

function xmlValue(value) {
  need(!/["<>&]/.test(value), 'XML 属性值或文本');
  return value;
}
const serializeAttribute = ([key, value]) => ' ' + key + '="' + xmlValue(value) + '"';
function serializeText(text, css = false) {
  if (!css) return xmlValue(text);
  need(cssText(text) && !text.includes(']]>'), 'CSS 文本');
  return text;
}

// Parse a closed subset of XML. Only validated tokens are re-emitted.
function parseSvg(bytes) {
  check(bytes.length > 0 && bytes.length <= svgLimit, 'SVG 超过 1 MiB', 413);
  let source;
  try { source = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { bad('文件须为 UTF-8'); }
  need(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(source), '控制字符');
  source = source.replace(/^\s*<\?xml version=(?:"1\.0"|'1\.0')(?: encoding=(?:"UTF-8"|'UTF-8'))?\?>/i, '');
  const token = /<!--(?:[^-]|-(?!-))*-->|<\/([A-Za-z][A-Za-z0-9]*)\s*>|<([A-Za-z][A-Za-z0-9]*)((?:\s+[A-Za-z][A-Za-z0-9:-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>|([^<]+)/gy;
  const attrsPattern = /\s+([A-Za-z][A-Za-z0-9:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  const output = [], stack = [], targets = new Map(), uses = [];
  let root = false, offset = 0, nodes = 0, animations = 0;
  while (offset < source.length) {
    token.lastIndex = offset;
    const match = token.exec(source);
    need(match, 'XML 标记');
    offset = token.lastIndex;
    const [raw, close, tag, attributes, selfClosing, characters] = match;
    const parent = stack.at(-1);
    if (raw.startsWith('<!--')) { need(parent !== 'style', 'CSS 注释'); continue; }
    need(!raw.includes('&'), '实体引用');
    if (characters !== undefined) {
      if (parent === 'style') {
        const sheet = stylesheet(characters);
        output.push(serializeText(sheet.text, true));
        animations += sheet.animations;
      } else if (parent === 'title' || parent === 'desc') {
        need(characters.length <= 1024 && !characters.includes(']]>'), '描述文本');
        output.push(serializeText(characters));
      } else need(!characters.trim(), '元素外文本');
    } else if (close) {
      need(stack.pop() === close, '不匹配的闭合标签 ' + close);
      output.push('</' + close + '>');
    } else {
      need(childAllowed(parent, tag), '元素 ' + tag + (parent ? ' 不能置于 ' + parent : ''));
      need(++nodes <= 5000 && stack.length < 48, '节点数量或嵌套深度');
      need(tag === 'svg' ? !root && !parent : !!parent, '根元素');
      const attrs = new Map();
      for (const [, key, double, single] of attributes.matchAll(attrsPattern)) {
        need(attrs.size < 48 && !attrs.has(key), '重复或过多属性');
        attrs.set(key, xmlValue(double ?? single).trim());
      }
      if (tag === 'svg') {
        root = true;
        need(attrs.get('xmlns') === namespace && (attrs.has('viewBox') || attrs.has('width') && attrs.has('height')), '命名空间或画布尺寸');
      }
      if (smil.has(tag)) { animations++; motion(tag, attrs); }
      else for (const [key, value] of attrs) {
        if (key === 'style') attrs.set(key, declarations(value));
        else need(attribute(tag, key, value), tag + ' 的属性或值 ' + key);
      }
      const target = attrs.get('id');
      if (target) {
        need(!targets.has(target), '重复 ID');
        targets.set(target, tag);
      }
      if (tag === 'use') {
        need(attrs.has('href'), 'use 缺少本地 href');
        uses.push(attrs.get('href').slice(1));
      }
      output.push('<' + tag + [...attrs].map(serializeAttribute).join('') +
        (selfClosing ? '/>' : '>'));
      if (!selfClosing) stack.push(tag);
    }
    need(animations <= 400, '动画数量');
  }
  need(root && !stack.length && uses.every(target => primitive.has(targets.get(target))), '文档不完整或 use 未引用基本图形');
  const clean = Buffer.from(output.join(''));
  check(clean.length <= svgLimit, 'SVG 超过 1 MiB', 413);
  return { bytes: clean, animations };
}

export function inspectSvg(bytes) {
  const output = parseSvg(bytes);
  const reparsed = parseSvg(output.bytes);
  need(output.bytes.equals(reparsed.bytes) && output.animations === reparsed.animations, '序列化结果不一致');
  return output;
}

export const sanitizeSvg = bytes => inspectSvg(bytes).bytes;
