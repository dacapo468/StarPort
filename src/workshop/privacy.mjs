import { redact } from '../process.mjs';
import { failure as fail } from './archive.mjs';

const invalid = () => fail('工坊数据包包含无效或不支持的字段');
const localPathPatterns = [
  /\b[a-z]:[\\/]|\\\\/iu,
  /[\\/](?:Users|home|root|Volumes|private|mnt|media|tmp|var|etc|srv|opt|run|proc|sys|dev)[\\/]/iu,
  /(?:^|[\s\p{P}\p{S}]|路径|目录|文件|读取|打开|保存到)(?:~[\p{L}\p{N}_.-]*[\\/]|\.\.?[\\/]|\/[\p{L}\p{N}_.@-]+[\\/])/u,
];
const privateAccountPatterns = [
  /[\p{L}\p{N}_.+-]{1,64}@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/u,
  /\b(?:api[_ -]?key|password|secret|credential|account|username|access[_ -]?token|refresh[_ -]?token|token)\s*[:=]\s*\S/iu,
  /(?:账号|帐号|账户|帐户|用户名|邮箱|口令|密码|凭据|密钥|令牌)\s*[:=]\s*\S/u,
  /\b(?:gh[pousr]_|github_pat_|sk-)[\w-]{10,}/iu,
];

export function publicText(value, max, required = false, { creditLinks = false } = {}) {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) throw invalid();
  // Normalize only for detection so typography and emoji in public text are preserved.
  const scan = value.normalize('NFKC').replace(/[\u200b-\u200d\u2060\ufeff]/gu, '');
  const paths = creditLinks ? scan.replace(/https?:\/\/[^\s<>()\[\]]+/giu, link => {
    try {
      const url = new URL(link);
      if (!url.username && !url.password && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname)) return ' ';
    } catch { /* The URL check below rejects malformed links. */ }
    return link;
  }) : scan;
  if (redact(scan) !== scan || privateAccountPatterns.some(pattern => pattern.test(scan)) ||
      localPathPatterns.some(pattern => pattern.test(paths)) ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(scan) ||
      /<\/?[a-z][^>]*>|(?:https?|file|smb|ssh|ftp):\/\//iu.test(paths)) {
    throw fail('工坊文本包含路径、账号、凭据或标记，请改用公开文本');
  }
  return value.trim();
}

export function validateWorkshopListingPrivacy(item) {
  if (item.source !== 'community') return;
  for (const field of ['title', 'titleEn', 'description', 'descriptionEn', 'author', 'license']) {
    publicText(item[field], field.startsWith('description') ? 800 : 240, true);
  }
  for (const value of item.capabilities || []) publicText(value, 64, true);
  for (const value of Object.values(item.target || {})) {
    if (typeof value === 'string') publicText(value, 240, true);
  }
}
