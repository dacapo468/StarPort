import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import sharp from 'sharp';
import { inspectSvg, sanitizeSvg, svgLimit } from '../src/themes/svg.mjs';

const svg = body => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20">' + body + '</svg>';
const rejected = {
  script: svg('<script/>'),
  event: svg('<g onload=""/>'),
  foreignObject: svg('<foreignObject/>'),
  externalHref: svg('<use href="https://example.invalid/a.svg#mark"/>'),
  xlink: svg('<use xlink:href="#mark"/>'),
  externalPaint: svg('<path d="M0 0Z" fill="url(https://example.invalid/a)"/>'),
  imageSet: svg('<style>g {fill:image-set(url(#mark) 1x)}</style>'),
  import: svg('<style>@import "example.css";</style>'),
  fontFace: svg('<style>@font-face { font-family: x }</style>'),
  doctype: '<!DOCTYPE svg>' + svg(''),
  entity: svg('<title>&name;</title>'),
  cdata: svg('<![CDATA[<script/>]]>'),
  animatedHref: svg('<animate attributeName="href" to="#mark" dur="2s"/>'),
  set: svg('<set attributeName="opacity" to="0"/>'),
  nestedData: svg('<image href="data:image/svg+xml;base64,AA=="/>'),
  escapedCss: svg(String.raw`<style>g {fill:\75 rl(#mark)}</style>`),
  xmlBase: svg('<g xml:base="https://example.invalid/"/>'),
  duplicateAttribute: svg('<g opacity="0.2" opacity="0.5"/>'),
  quoteInAttribute: svg(`<g class='chip" onload="marker'/>`),
  angleInAttribute: svg(`<g class='chip>'/>`),
  eventCase: svg('<animate attributeName="opacity" onBegin="marker"/>'),
  linkCase: svg('<use HREF="#dot"/>'),
  namespacePrefix: svg('<g xmlns:xlink="http://www.w3.org/1999/xlink"/>'),
  titleMarkup: svg('<title><g/></title>'),
  titleBrackets: svg('<title>abc]]>def</title>'),
  titleQuote: svg('<desc>a"b</desc>'),
  styleMarkup: svg('<style>.a { opacity: 1 }<g/></style>'),
  unsupportedSelector: svg('<style>' + 'c'.repeat(480) + '[hidden] { opacity: 1 }</style>'),
  animateType: svg('<animate attributeName="opacity" type="translate"/>'),
  animateMotionName: svg('<animateMotion attributeName="opacity"/>'),
  animateMotionType: svg('<animateMotion type="rotate"/>'),
  transformType: svg('<animateTransform attributeName="transform" type="matrix"/>'),
  badNesting: svg('<g><circle></g></circle>'),
  expandGroups: svg('<g id="mark"><circle r="1"/></g><use href="#mark"/>'),
  text: svg('<text>标签</text>'),
  badAnimation: svg('<animate attributeName="fill" values="#fff;url(#mark)" dur="2s"/>'),
  tooManyNodes: svg('<g/>'.repeat(5000)),
  tooManyAnimations: svg('<animate attributeName="opacity" from="0" to="1" dur="2s"/>'.repeat(401)),
};
for (const [name, value] of Object.entries(rejected)) test('SVG rejects ' + name, () => {
  assert.throws(() => sanitizeSvg(Buffer.from(value)), { status: 422 });
});

test('SVG caps bytes, reserializes valid artwork, and preserves its rendered geometry', async () => {
  assert.throws(() => sanitizeSvg(Buffer.from(svg(' '.repeat(svgLimit)))), { status: 413 });
  const artwork = await readFile(new URL('./fixtures/theme-v2/scene.svg', import.meta.url));
  const clean = sanitizeSvg(artwork);
  assert.deepEqual(sanitizeSvg(clean), clean);
  assert.equal(inspectSvg(clean).animations, 1);
  assert.deepEqual(await sharp(artwork).raw().toBuffer(), await sharp(clean).raw().toBuffer());
  const motion = svg('<circle id="dot" cx="10" cy="10" r="4"><animate attributeName="r" from="2" to="4" dur="2s"/>' +
    '<animateTransform attributeName="transform" type="scale" values="1;2" dur="2s"/>' +
    '<animateMotion path="M0 0L5 5" dur="2s"/></circle><use href="#dot"/>');
  assert.match(sanitizeSvg(Buffer.from(motion)).toString(), /animateMotion/);
});
