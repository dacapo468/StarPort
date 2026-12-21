import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const pdfjs = 'public/vendor/pdfjs/';
const citationPdfjs = 'src/citation-check/ui/pdfjs/';
const sharedTeX = ['src/latex/build.mjs', 'src/latex/project.mjs', 'src/latex/inputs.mjs'];
const coreComputerFiles = new Set([
  'src/computer-use/antigravity-profile.mjs',
  'src/computer-use/capabilities.mjs',
]);

const plugins = [
  {
    id: 'citation-check', title: '引用核查', titleEn: 'Citation Check',
    description: '核查文稿或论文中的文献引用与论断一致性，在对话顶栏和 LaTeX 编辑器中提供入口。',
    descriptionEn: 'Check whether citations support the claims in a draft or paper. Open from the chat toolbar or LaTeX editor.',
    paths: ['src/citation-check/'],
  },
  {
    id: 'computer-use', title: '电脑操作', titleEn: 'Computer Use',
    description: '授权一扇 Windows 窗口或一个 Edge、Chrome 标签页，后台点击、输入、按键、滚动和拖动。支持的窗口可保持最小化。',
    descriptionEn: 'Click, type, press keys, scroll and drag in one authorized Windows window or Edge or Chrome tab. Supported targets can stay minimized.',
    paths: ['src/computer-use/'],
  },
  {
    id: 'edge-bridge', title: 'Microsoft Edge 与视频字幕', titleEn: 'Microsoft Edge and Video Captions',
    description: '通过 Edge 浏览器扩展附加网页标签页，并在发送 B 站视频链接或 BV 号时读取字幕。',
    descriptionEn: 'Attach web pages through the Edge extension and read captions from Bilibili links or BV IDs.',
    paths: ['src/edge-bridge/', 'src/edge.mjs', 'src/videos.mjs', 'extensions/edge/'],
  },
  {
    id: 'focus-timer', title: '专注钟', titleEn: 'Focus Timer',
    description: '工作台与小星球同源联动的陪伴专注计时器，单声源轻铃提醒，任一端按停双端同停。',
    descriptionEn: 'A shared focus timer for the workbench and Little Planet, with one gentle chime and synchronized controls.',
    paths: ['src/focus-timer/'],
  },
  {
    id: 'latex', title: 'LaTeX 编辑器', titleEn: 'LaTeX Editor',
    description: '编辑 LaTeX 源码、编译和预览 PDF，并在对话中引用选中的源码。',
    descriptionEn: 'Edit LaTeX source, build and preview PDFs, and quote selected source in conversations.',
    paths: ['src/latex/', 'public/latex/', 'public/latex-dock.css', 'public/latex-dock.js', 'public/latex-keybinds.js',
      'public/vendor/codemirror-LICENSE.txt', 'public/vendor/codemirror.mjs', 'public/vendor/latex-vendor.json', pdfjs],
  },
  {
    id: 'voice-input', title: '离线语音输入', titleEn: 'Offline dictation',
    description: '在自己的电脑上实时识别中英文。首次使用时按需下载引擎和模型。',
    descriptionEn: 'Transcribe Chinese and English on your computer. Download the engine and model when you first use the microphone.',
    paths: ['src/voice-input/'],
  },
].map(plugin => ({ ...plugin, entry: 'src/plugins/' + plugin.id + '.mjs' }));

export function isOptionalFile(relativePath) {
  if (coreComputerFiles.has(relativePath)) return false;
  return plugins.some(({ entry, paths }) => relativePath === entry || paths.some(path =>
    path.endsWith('/') ? relativePath.startsWith(path) : relativePath === path));
}

function collect(root, path, files, destination = path) {
  if (path.endsWith('/')) {
    for (const item of readdirSync(join(root, path), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      if (!item.isFile() && !item.isDirectory()) throw Error('Unexpected plugin source file: ' + path + item.name);
      const name = item.name + (item.isDirectory() ? '/' : '');
      collect(root, path + name, files, destination + name);
    }
  } else if (isOptionalFile(path)) {
    files.set(destination, readFileSync(join(root, path)));
  }
}

function replace(files, path, original, replacement) {
  const source = files.get(path).toString('utf8');
  if (!source.includes(original)) throw Error('Plugin source pattern is missing: ' + path);
  files.set(path, Buffer.from(source.replaceAll(original, replacement)));
}

function addCitationDependencies(root, files) {
  for (const path of sharedTeX) collect(root, path, files);
  collect(root, pdfjs, files, citationPdfjs);
  for (const name of ['index.html', 'pdf-pane.js']) {
    replace(files, 'src/citation-check/ui/' + name, '/vendor/pdfjs/', './pdfjs/');
  }
  const text = 'src/citation-check/pdf-text.mjs';
  replace(files, text,
    "  globalThis.pdfjsWorker ??= await import('../../public/vendor/pdfjs/pdf.worker.min.mjs');\n  return import('../../public/vendor/pdfjs/pdf.min.mjs');",
    "  const lib = await import('./ui/pdfjs/pdf.min.mjs');\n  lib.GlobalWorkerOptions.workerSrc = new URL('./ui/pdfjs/pdf.worker.min.mjs', import.meta.url).href;\n  return lib;");
  // PDF.js otherwise picks a process-global worker even if a different version set it.
  replace(files, citationPdfjs + 'pdf.min.mjs', 'globalThis.pdfjsWorker?.WorkerMessageHandler', 'null');
  replace(files, citationPdfjs + 'pdf.worker.min.mjs', 'globalThis.pdfjsWorker={WorkerMessageHandler};', '');
  return Object.fromEntries([...files.keys()].filter(path => path.startsWith(citationPdfjs))
    .map(path => [path, pdfjs + path.slice(citationPdfjs.length)]));
}

export function officialPlugins(root) {
  return plugins.map(({ paths, ...definition }) => {
    const files = new Map();
    for (const path of [definition.entry, ...paths]) collect(root, path, files);
    const legacy = definition.id === 'citation-check' ? addCitationDependencies(root, files) : undefined;
    if (definition.id === 'edge-bridge') {
      replace(files, definition.entry, "import { join } from 'node:path';", '');
      replace(files, definition.entry, "'attachments', 'root'", "'attachments'");
      replace(files, definition.entry, "join(ctx.root, 'extensions', 'edge')",
        "fileURLToPath(new URL('../../extensions/edge', import.meta.url))");
    }
    return { ...definition, type: 'plugin', files, license: 'MIT', ...(legacy && { legacy }) };
  });
}
