// The operator import and private editor share these limits. Never render a
// rule as HTML, fetch a URL from its contents or interpret executable hooks.
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';

export const ruleHash = value => createHash('sha256').update(value, 'utf8').digest('hex');

const sensitive = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i,
  /\b(?:github_pat_|gh[oprsu]_|sk-(?:proj-)?|pcp(?:i|c|s|m)_|xox[baprs]-)[A-Za-z0-9_-]{20,}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}/,
  /(?:https?|ssh|postgres(?:ql)?|mysql|redis):\/\/[^\s/@]+:[^\s/@]+@/i,
  /\b(?:authorization\s*:\s*)?(?:Bearer|Basic)\s+[A-Za-z0-9_/.+=-]{14,}/i,
  /(?:^|[\s{,"'])(?:[\w-]*_)?(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret)["']?\s*[:=]\s*["']?[A-Za-z0-9_/.+=-]{12,}/im,
];
export function ruleTextIssue(value) {
  if (typeof value !== 'string' || !value.trim() || !value.isWellFormed() ||
      Buffer.byteLength(value) > 65536 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(value)) {
    return 'INVALID_TEXT';
  }
  if (sensitive.some(re => re.test(value))) return 'SECRET_DETECTED';
  if (/^(?:#!|---\r?\n[\s\S]{0,4096}?\n(?:hooks?|command|exec):)|<(?:script|iframe|object|embed)[\s>]/i.test(value)) {
    return 'EXECUTABLE_CONTENT';
  }
  return null;
}

export function validFile(value, pattern = false) {
  if (typeof value !== 'string' || value.length > 512 || !value.isWellFormed() || value !== value.trim()) return false;
  const name = pattern && value.endsWith('/**') ? value.slice(0, -3) : value;
  return !/[\u0000-\u001f\u007f\\:*?\[\]{}]/u.test(name) &&
    name.split('/').every(segment => segment && segment !== '.' && segment !== '..');
}
