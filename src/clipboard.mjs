import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const helper = fileURLToPath(new URL('../scripts/windows-clipboard.ps1', import.meta.url));
const fail = (message, status = 503) => Object.assign(new Error(message), {status});

export function clipboardIds(ids) {
  if (!Array.isArray(ids) || ids.length > 16 ||
      ids.some(id => typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))) {
    throw fail('附件格式无效', 400);
  }
  return [...new Set(ids)];
}

export async function copyAttachments(attachments, ids, actions) {
  const rows = attachments.rows(ids);
  const fallbackText = rows.map(row => row.kind === 'web' ? row.path : row.name).join('\n');
  const local = rows.filter(row => ['image', 'sketch', 'file', 'folder'].includes(row.kind));
  const available = (await Promise.all(local.map(async row => {
    try {
      await attachments.resolve([row.id]);
      const info = await stat(row.path);
      return (row.kind === 'folder' ? info.isDirectory() : info.isFile()) ? row : null;
    } catch (error) {
      if (['ENOENT', 'ENOTDIR', 'EISDIR', 'EACCES', 'EPERM'].includes(error.code)) return null;
      throw error;
    }
  }))).filter(Boolean);
  const result = {ok:true, mode:local.length ? 'missing' : 'web-only', sequence:null,
    fileCount:available.length, hasImage:false, skippedCount:rows.length - available.length, fallbackText};
  if (!available.length) return result;
  const image = available.length === 1 && ['image', 'sketch'].includes(available[0].kind) ? available[0] : null;
  const native = await actions.writeFiles(available.map(row => row.path), image && {path:image.path, mime:image.mime});
  return {...result, mode:'windows', sequence:native.sequence, hasImage:!!native.hasImage};
}

export class ClipboardActions {
  writeFiles(paths, image) { return runWindowsClipboard({action:'write', paths, image}); }
  async sequence() { return (await runWindowsClipboard({action:'sequence'})).sequence; }
}

function runWindowsClipboard(request) {
  if (process.platform !== 'win32') throw fail('系统剪贴板文件复制仅支持 Windows', 501);
  const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((resolve, reject) => {
    const child = spawn(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA',
      '-ExecutionPolicy', 'Bypass', '-File', helper], {
      cwd:dirname(helper), windowsHide:true, shell:false, stdio:['pipe', 'pipe', 'ignore']
    });
    let output = '';
    const timer = setTimeout(() => {
      reject(fail('Windows 剪贴板操作超时'));
      child.kill();
    }, 8000);
    const failed = () => fail('Windows 剪贴板操作失败');
    child.stdout.setEncoding('utf8').on('data', chunk => { output = (output + chunk).slice(-2048); });
    child.stdin.on('error', () => {});
    child.once('error', () => reject(failed()));
    child.once('close', code => {
      clearTimeout(timer);
      if (code !== 0) return reject(failed());
      try {
        const result = JSON.parse(output);
        if (!Number.isInteger(result.sequence) || result.sequence < 0 || result.sequence > 0xffffffff) throw failed();
        resolve(result);
      } catch { reject(failed()); }
    });
    child.stdin.end(Buffer.from(JSON.stringify(request), 'utf8').toString('base64'));
  });
}
