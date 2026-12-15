import { spawn } from 'node:child_process';

// StarPort's window runs in its own Edge profile (window-launcher.mjs). Two things follow from that:
// the page's browser storage (theme, language, drafts, layout) is kept on the server so a profile that
// has never opened StarPort starts where the last one left off, and outside links open in the
// everyday browser, where the user's sign-ins are, instead of a bare window of StarPort's profile.

export const STORAGE_SETTING = 'window.storage';
export const STORAGE_LIMIT = 8 * 1024 * 1024;
const invalid = message => Object.assign(new Error(message), { status: 400 });

export function storageEntries(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid('浏览器存储格式无效');
  const entries = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== 'string' || key.length > 512) throw invalid('浏览器存储格式无效');
    entries[key] = item;
  }
  return entries;
}

// A JSON data block for public/window-profile.js; `<` is escaped so the text cannot close the element.
export function storageSeed(entries) {
  if (!entries || typeof entries !== 'object' || !Object.keys(entries).length) return '';
  return '<script type="application/json" id="hub-storage-seed">' + JSON.stringify(entries).replace(/</g, '\\u003c') + '</script>';
}

export function externalUrl(value) {
  const text = String(value ?? '');
  let url;
  try { url = new URL(text); } catch { throw invalid('链接无效'); }
  if (!['http:', 'https:'].includes(url.protocol) || text.length > 8192) throw invalid('只能打开网页链接');
  return url.href;
}

// The system's handler for web links: the default browser, with its own profile and sign-ins.
export async function openExternal(value, { platform = process.platform, spawnProcess = spawn } = {}) {
  const href = externalUrl(value);
  const [command, args] = platform === 'win32'
    ? ['rundll32.exe', ['url.dll,FileProtocolHandler', href]]
    : [platform === 'darwin' ? 'open' : 'xdg-open', [href]];
  const child = spawnProcess(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  child.unref();
  return { opened: true };
}
