// Shared policy from session-import/lib.mjs; tested against transcript secrets.
export const SECRET_PATTERNS = [
  { kind: 'private_key', re: /-----BEGIN[^-]*PRIVATE KEY-----[\s\S]*?-----END[^-]*PRIVATE KEY-----/g, replace: () => '<REDACTED:private_key>' },
  // An unterminated private key (pasted or truncated): redact to the end of the text.
  { kind: 'private_key', re: /-----BEGIN[^-]*PRIVATE KEY-----[\s\S]*$/g, replace: () => '<REDACTED:private_key>' },
  { kind: 'github_token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g, replace: () => '<REDACTED:github_token>' },
  { kind: 'github_token', re: /\bgithub_pat_[A-Za-z0-9_]{40,}\b/g, replace: () => '<REDACTED:github_token>' },
  { kind: 'api_key', re: /\bsk-(?:ant-|proj-|svcacct-)?[A-Za-z0-9_-]{20,}/g, replace: () => '<REDACTED:api_key>' },
  { kind: 'api_key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g, replace: () => '<REDACTED:api_key>' },
  { kind: 'slack_token', re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, replace: () => '<REDACTED:slack_token>' },
  { kind: 'pcp_token', re: /pcp(?:[bcims]|_cgpt)_[0-9a-f]{16,}/gi, replace: () => '<REDACTED:pcp_token>' },
  { kind: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, replace: () => '<REDACTED:jwt>' },
  { kind: 'aws_access_key', re: /\bAKIA[0-9A-Z]{16}\b/g, replace: () => '<REDACTED>' },
  { kind: 'cookie', re: /^(\s*(?:Cookie|Set-Cookie)\s*:\s*)\S.*$/gim, replace: (_m, label) => `${label}<REDACTED:cookie>` },
  { kind: 'basic_auth', re: /\b(Authorization\s*:\s*Basic\s+)[A-Za-z0-9+/=]{8,}/gi, replace: (_m, label) => `${label}<REDACTED>` },
  { kind: 'bearer_token', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, replace: () => 'Bearer <REDACTED>' },
  { kind: 'postgres_url', re: /\b(postgres(?:ql)?:\/\/[^:\s]+:)[^@\s]+(@)/gi, replace: (_m, a, b) => `${a}<REDACTED>${b}` },
  { kind: 'url_credentials', re: /\b((?:https?|ftp|redis|mysql|mongodb(?:\+srv)?|amqp):\/\/[^:/\s@]+:)[^@\s/]+(@)/gi, replace: (_m, a, b) => `${a}<REDACTED>${b}` },
  // Long token-like values after a compound label (access_token=..., GITHUB_TOKEN: ...).
  { kind: 'labeled_secret', re: /\b([A-Za-z0-9_-]*(?:token|secret|api[_-]?key|password|passwd|credential|private[_-]?key)[A-Za-z0-9_-]*)(["']?\s*[:=]\s*["']?)([^\s"',<]{16,})/gi, replace: (_m, label, sep) => `${label}${sep}<REDACTED>` },
  // PCP's original labeled pattern.
  { kind: 'labeled_secret', re: /\b(api[_-]?key|secret|token|password|passwd|pwd)("?\s*[:=]\s*"?)([^\s"',<]{6,})/gi, replace: (_m, label, sep) => `${label}${sep}<REDACTED>` },
  // Unlabeled high-entropy strings (mixed case and digits, 40+ characters, not
  // part of a path or URL). Catches pasted keys; also hits public certificate
  // bodies and fingerprints, which is an acceptable loss.
  { kind: 'high_entropy', re: /(?<![A-Za-z0-9_\-/.+=])(?=[A-Za-z0-9_\-+/=]*[a-z])(?=[A-Za-z0-9_\-+/=]*[A-Z])(?=[A-Za-z0-9_\-+/=]*\d)(?![A-Za-z0-9_\-]*\/)[A-Za-z0-9_\-+/=]{40,}(?![A-Za-z0-9_\-/.])/g, replace: () => '<REDACTED:high_entropy>' },
  // Base64 runs with both '+' and '/' (key or certificate bodies; paths rarely contain '+').
  { kind: 'high_entropy', re: /(?<![A-Za-z0-9+/=])(?=[A-Za-z0-9+/]*\+)(?=[A-Za-z0-9+/]*\/)(?=[A-Za-z0-9+/]*\d)[A-Za-z0-9+/]{40,}={0,2}(?![A-Za-z0-9+/=])/g, replace: () => '<REDACTED:high_entropy>' },
];

/** Replace secret shapes; returns the text and one entry per redaction. */
export function redactSecrets(input) {
  let text = input;
  const redactions = [];
  for (const { kind, re, replace } of SECRET_PATTERNS) {
    text = text.replace(re, (...args) => {
      redactions.push(kind);
      return replace(...args);
    });
  }
  return { text, redactions };
}

