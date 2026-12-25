import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';

export type DlpEncodingSource = 'plain' | 'base64' | 'hex' | 'url';

export interface DlpFinding {
  ruleId: string;
  category:
    | 'symlink-escape'
    | 'binary-file'
    | 'high-entropy-secret'
    | 'known-secret'
    | 'pii-or-path'
    | 'internal-network'
    | 'cloud-id'
    | 'dynamic-env-secret'
    | 'blocklist-term';
  severity: 'error';
  file: string;
  fileSha256: string;
  line?: number;
  match: string;
  maskedMatch: string;
  encoding: DlpEncodingSource;
  message: string;
  envKey?: string;
}

export interface DlpAllowlistEntry {
  file: string;
  sha256: string;
  ruleId: string;
  match: string;
  reason: string;
  approvedAt?: string;
}

export interface StaleAllowlistEntry {
  entry: DlpAllowlistEntry;
  actualSha256: string | null;
  reason: string;
}

export interface TemplateSuggestion {
  file: string;
  originalMasked: string;
  envKey: string;
  placeholder: string;
  reason: string;
}

export interface DlpBlocklistConfig {
  terms?: string[];
  patterns?: string[];
}

export interface DlpScanOptions {
  /** Root boundary; symlinks resolving outside this directory are blocked. Defaults to targetPath (or its parent dir if targetPath is a file). */
  allowedRoot?: string;
  /** Path to L2 .env.private file containing exact secret values to block. */
  envPrivatePath?: string;
  /** In-memory private env map (merged with envPrivatePath if both provided). */
  envPrivateValues?: Record<string, string>;
  /** Path to local dlp-blocklist.local.yaml file. */
  blocklistPath?: string;
  /** In-memory blocklist terms/patterns. */
  blocklist?: DlpBlocklistConfig;
  /** Granular allowlist entries bound to (file + sha256 + ruleId + match). */
  allowlist?: DlpAllowlistEntry[];
  /** Path to JSON/YAML allowlist file. */
  allowlistPath?: string;
  /** Max file size in bytes before flagging binary/oversized (default 5 MB). */
  maxFileBytes?: number;
  /** Ignore directory names (defaults to .git, node_modules). */
  ignoreDirs?: string[];
}

export interface DlpScanResult {
  passed: boolean;
  scannedFiles: number;
  blockedCount: number;
  suppressedCount: number;
  findings: DlpFinding[];
  suppressedFindings: DlpFinding[];
  staleAllowlistEntries: StaleAllowlistEntry[];
  templateSuggestions: TemplateSuggestion[];
}

export interface RedactOutboundOptions {
  envPrivateValues?: Record<string, string>;
  blocklist?: DlpBlocklistConfig;
  homeDir?: string;
}

export interface RedactOutboundResult {
  redactedText: string;
  redactionCount: number;
  appliedRules: string[];
}

const BINARY_EXTENSIONS = new Set([
  '.exe',
  '.dll',
  '.node',
  '.so',
  '.dylib',
  '.pfx',
  '.p12',
  '.jks',
  '.keystore',
  '.zip',
  '.tar',
  '.gz',
  '.tgz',
  '.7z',
  '.rar',
  '.jar',
  '.war',
  '.bin',
  '.dat',
  '.sqlite',
  '.sqlite3',
  '.db',
  '.wasm',
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.ico',
  '.webp',
  '.mp4',
  '.mov',
]);

const KNOWN_SECRET_RULES: Array<{
  ruleId: string;
  category: DlpFinding['category'];
  regex: RegExp;
  message: string;
}> = [
  {
    ruleId: 'secret-private-key-block',
    category: 'known-secret',
    regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g,
    message: 'Private key material detected.',
  },
  {
    ruleId: 'secret-aws-access-key',
    category: 'known-secret',
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    message: 'AWS access key ID detected.',
  },
  {
    ruleId: 'secret-github-token',
    category: 'known-secret',
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{30,}\b/g,
    message: 'GitHub personal access token detected.',
  },
  {
    ruleId: 'secret-api-sk-token',
    category: 'known-secret',
    regex: /\bsk-(?:proj-|ant-api\d*-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g,
    message: 'API secret key (sk-*) detected.',
  },
  {
    ruleId: 'secret-google-api-key',
    category: 'known-secret',
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    message: 'Google API key detected.',
  },
  {
    ruleId: 'secret-slack-token',
    category: 'known-secret',
    regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
    message: 'Slack token detected.',
  },
  {
    ruleId: 'secret-bearer-jwt',
    category: 'known-secret',
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    message: 'JWT token detected.',
  },
  {
    ruleId: 'secret-generic-assignment',
    category: 'known-secret',
    regex:
      /\b(?:api[_-]?key|auth[_-]?token|access[_-]?token|client[_-]?secret|private[_-]?key|secret[_-]?key|password|passwd)\s*[:=]\s*["']?([A-Za-z0-9_/+=-]{12,})["']?/gi,
    message: 'Hardcoded secret or credential assignment detected.',
  },
];

const PII_AND_INFRA_RULES: Array<{
  ruleId: string;
  category: DlpFinding['category'];
  regex: RegExp;
  message: string;
  filter?: (match: string) => boolean;
}> = [
  {
    ruleId: 'pii-email-address',
    category: 'pii-or-path',
    regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    message: 'Email address detected.',
    filter: (m) => {
      const lower = m.toLowerCase();
      return !(
        lower.endsWith('@example.com') ||
        lower.endsWith('@example.org') ||
        lower.endsWith('@example.net') ||
        lower.endsWith('@agentport.dev') ||
        lower.endsWith('@localhost')
      );
    },
  },
  {
    ruleId: 'pii-windows-home-path',
    category: 'pii-or-path',
    regex: /[A-Za-z]:(?:\\+|\/)Users(?:\\+|\/)([A-Za-z0-9._-]+)/g,
    message: 'Personal Windows home directory path detected.',
    filter: (m) =>
      !/^(?:.*(?:\\+|\/))?(?:<USER>|YOUR_USER|user|username|example|runner|ci)$/i.test(
        m,
      ),
  },
  {
    ruleId: 'pii-posix-home-path',
    category: 'pii-or-path',
    regex: /(?:^|[\s"'(=])(\/(?:Users|home)\/([A-Za-z0-9._-]+))/g,
    message: 'Personal POSIX home directory path detected.',
    filter: (m) => !/\/(?:<USER>|YOUR_USER|user|username|example|runner|ci)$/i.test(m.trim()),
  },
  {
    ruleId: 'pii-employee-id',
    category: 'pii-or-path',
    regex: /\b(?:emp(?:loyee)?[_-]?id|staff[_-]?id|工号)\s*[:=#]?\s*([A-Za-z]?\d{6,10})\b/gi,
    message: 'Employee ID pattern detected.',
  },
  {
    ruleId: 'internal-rfc1918-ip',
    category: 'internal-network',
    regex:
      /\b(?:10\.(?:\d{1,3}\.){2}\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})\b/g,
    message: 'Private/internal RFC1918 IP address detected.',
  },
  {
    ruleId: 'internal-private-domain',
    category: 'internal-network',
    regex: /\b[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*\.(?:internal|corp|intranet|lan|localdomain)\b/gi,
    message: 'Internal corporate/private domain detected.',
  },
  {
    ruleId: 'cloud-notion-or-sheet-id',
    category: 'cloud-id',
    regex:
      /https?:\/\/(?:www\.)?(?:notion\.so\/[^\s"'`]*[0-9a-f]{32}|docs\.google\.com\/(?:spreadsheets|document)\/d\/[A-Za-z0-9_-]{20,})/gi,
    message: 'Direct cloud document/database URL with embedded ID detected.',
  },
];

export function sha256Buffer(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function maskSecret(value: string): string {
  if (value.length <= 6) {
    return '***';
  }
  if (value.length <= 12) {
    return `${value.slice(0, 2)}***${value.slice(-2)}`;
  }
  return `${value.slice(0, 4)}***${value.slice(-4)}`;
}

export function shannonEntropy(input: string): number {
  if (!input) return 0;
  const freq = new Map<string, number>();
  for (const ch of input) {
    freq.set(ch, (freq.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  const len = input.length;
  for (const count of freq.values()) {
    const p = count / len;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

export function parseEnvPrivateContent(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (key && val.length >= 4) {
      result[key] = val;
    }
  }
  return result;
}

function normalizeRelPath(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

function isSubPath(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(parentDir, candidatePath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function isLikelyPlaceholder(value: string): boolean {
  return (
    value.startsWith('${') ||
    value.startsWith('{{') ||
    /^(?:YOUR_|REPLACE_|EXAMPLE_|DUMMY_|FAKE_?PLACEHOLDER)/i.test(value)
  );
}

function hasMixedCharClasses(token: string): boolean {
  let classes = 0;
  if (/[a-z]/.test(token)) classes += 1;
  if (/[A-Z]/.test(token)) classes += 1;
  if (/[0-9]/.test(token)) classes += 1;
  if (/[-_/+=$@#!%^&*~]/.test(token)) classes += 1;
  return classes >= 3;
}

function isLikelyNonSecretAsciiToken(token: string): boolean {
  // Ignore pure 40-char git SHA or 64-char SHA-256 hex digests
  if (/^[0-9a-f]{40}$|^[0-9a-f]{64}$/i.test(token)) return true;
  // Ignore obvious kebab-case, SCREAMING_SNAKE, lower_snake, or plain ASCII words
  if (
    /^[a-z0-9-]+$/.test(token) ||
    /^[A-Z0-9_]+$/.test(token) ||
    /^[a-z0-9_]+$/.test(token) ||
    /^[A-Za-z]+$/.test(token)
  ) {
    return true;
  }
  // Ignore URLs, multi-segment filesystem paths, scoped packages / single-slash path identifiers,
  // and Tailwind opacity utility classes (e.g. border-emerald-500/35)
  if (
    /^https?:\/\//i.test(token) ||
    /[\\/].*[\\/]/.test(token) ||
    /^@?[a-z][a-z0-9_-]*\/[A-Za-z][A-Za-z0-9_-]*$/.test(token) ||
    /^[a-z][a-z0-9-]*\/[0-9]{1,3}$/.test(token)
  ) {
    return true;
  }
  // Ignore query strings (a=1&b=2) and multi-escape URL-encoded runs (decoded in step 6)
  if (/[A-Za-z0-9_-]+=[^&]*&[A-Za-z0-9_-]+=/.test(token)) return true;
  if (/(?:%[0-9A-Fa-f]{2}){2,}/.test(token)) return true;
  // Ignore anchored regex identifiers (^...$) and code/regex operator sequences
  if (/^\^[A-Za-z0-9_-]+\$$/.test(token)) return true;
  if (/(?:&&|===|!==|==|!=|<=|>=|=>|->|\+\+|--|\/\/|\/\*|\*\/)/.test(token)) {
    return true;
  }
  return false;
}

function isMostlyPrintableText(text: string): boolean {
  if (!text || text.length < 4) return false;
  let printable = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      code === 9 ||
      code === 10 ||
      code === 13 ||
      (code >= 32 && code <= 126) ||
      code >= 0x4e00
    ) {
      printable += 1;
    }
  }
  return printable / text.length >= 0.85;
}

interface TextScanContext {
  relFile: string;
  fileSha256: string;
  envPrivateValues: Record<string, string>;
  blocklistTerms: string[];
  blocklistRegexes: RegExp[];
  findings: DlpFinding[];
  templateSuggestions: TemplateSuggestion[];
  seenFindingKeys: Set<string>;
}

function addFinding(ctx: TextScanContext, finding: DlpFinding): void {
  const key = `${finding.file}|${finding.ruleId}|${finding.encoding}|${finding.match}|${finding.line ?? 0}`;
  if (ctx.seenFindingKeys.has(key)) return;
  ctx.seenFindingKeys.add(key);
  ctx.findings.push(finding);
}

function suggestEnvKey(prefix: string, hint: string): string {
  const cleaned = hint
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 28);
  return `AGENTPORT_${prefix}${cleaned ? `_${cleaned}` : ''}`;
}

function scanTextPayload(
  text: string,
  encoding: DlpEncodingSource,
  ctx: TextScanContext,
  overrideLine?: number,
): void {
  const lines = text.split(/\r?\n/);

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const lineText = lines[lineIdx] ?? '';
    const lineNo = overrideLine ?? lineIdx + 1;

    // 1. Known secret patterns
    for (const rule of KNOWN_SECRET_RULES) {
      rule.regex.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = rule.regex.exec(lineText)) !== null) {
        const matchedVal = match[1] ?? match[0];
        if (!matchedVal || isLikelyPlaceholder(matchedVal)) continue;
        addFinding(ctx, {
          ruleId: rule.ruleId,
          category: rule.category,
          severity: 'error',
          file: ctx.relFile,
          fileSha256: ctx.fileSha256,
          line: lineNo,
          match: matchedVal,
          maskedMatch: maskSecret(matchedVal),
          encoding,
          message:
            encoding === 'plain'
              ? rule.message
              : `${rule.message} (detected inside ${encoding}-encoded payload)`,
        });
      }
    }

    // 2. Structured PII, home paths, internal networks, cloud document IDs
    for (const rule of PII_AND_INFRA_RULES) {
      rule.regex.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = rule.regex.exec(lineText)) !== null) {
        const matchedVal = (match[1] ?? match[0]).trim();
        if (!matchedVal || isLikelyPlaceholder(matchedVal)) continue;
        if (rule.filter && !rule.filter(matchedVal)) continue;
        addFinding(ctx, {
          ruleId: rule.ruleId,
          category: rule.category,
          severity: 'error',
          file: ctx.relFile,
          fileSha256: ctx.fileSha256,
          line: lineNo,
          match: matchedVal,
          maskedMatch: maskSecret(matchedVal),
          encoding,
          message:
            encoding === 'plain'
              ? rule.message
              : `${rule.message} (detected inside ${encoding}-encoded payload)`,
        });

        if (
          encoding === 'plain' &&
          (rule.category === 'cloud-id' ||
            rule.ruleId === 'pii-windows-home-path' ||
            rule.ruleId === 'pii-posix-home-path' ||
            rule.category === 'internal-network')
        ) {
          const envKey = suggestEnvKey(
            rule.category === 'cloud-id'
              ? 'CLOUD_URL'
              : rule.category === 'internal-network'
                ? 'INTERNAL_HOST'
                : 'LOCAL_PATH',
            String(ctx.templateSuggestions.length + 1),
          );
          ctx.templateSuggestions.push({
            file: ctx.relFile,
            originalMasked: maskSecret(matchedVal),
            envKey,
            placeholder: `\${${envKey}}`,
            reason: `Move machine/account-specific value to L2 .env.private and reference \${${envKey}} in L1.`,
          });
        }
      }
    }

    // 3. Dynamic .env.private exact-value blacklist (catches low-entropy private IDs & short codenames)
    for (const [envKey, envValue] of Object.entries(ctx.envPrivateValues)) {
      if (envValue.length < 4) continue;
      if (lineText.includes(envValue)) {
        addFinding(ctx, {
          ruleId: 'dynamic-env-private-match',
          category: 'dynamic-env-secret',
          severity: 'error',
          file: ctx.relFile,
          fileSha256: ctx.fileSha256,
          line: lineNo,
          match: envValue,
          maskedMatch: maskSecret(envValue),
          encoding,
          envKey,
          message:
            encoding === 'plain'
              ? `Exact value from .env.private (${envKey}) leaked into file.`
              : `Exact value from .env.private (${envKey}) leaked inside ${encoding}-encoded payload.`,
        });
        if (encoding === 'plain') {
          ctx.templateSuggestions.push({
            file: ctx.relFile,
            originalMasked: maskSecret(envValue),
            envKey,
            placeholder: `\${${envKey}}`,
            reason: `Replace raw value of ${envKey} with template placeholder \${${envKey}}.`,
          });
        }
      }
    }

    // 4. Local dlp-blocklist exact terms (case-insensitive) & custom regex patterns
    const lowerLine = lineText.toLowerCase();
    for (const term of ctx.blocklistTerms) {
      if (term.length < 2) continue;
      if (lowerLine.includes(term.toLowerCase())) {
        addFinding(ctx, {
          ruleId: 'local-blocklist-term',
          category: 'blocklist-term',
          severity: 'error',
          file: ctx.relFile,
          fileSha256: ctx.fileSha256,
          line: lineNo,
          match: term,
          maskedMatch: maskSecret(term),
          encoding,
          message:
            encoding === 'plain'
              ? `Blocked term from local dlp-blocklist detected.`
              : `Blocked term from local dlp-blocklist detected inside ${encoding}-encoded payload.`,
        });
      }
    }

    for (const pattern of ctx.blocklistRegexes) {
      pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(lineText)) !== null) {
        const val = match[0];
        if (!val) break;
        addFinding(ctx, {
          ruleId: 'local-blocklist-pattern',
          category: 'blocklist-term',
          severity: 'error',
          file: ctx.relFile,
          fileSha256: ctx.fileSha256,
          line: lineNo,
          match: val,
          maskedMatch: maskSecret(val),
          encoding,
          message:
            encoding === 'plain'
              ? `Matched custom regex from local dlp-blocklist.`
              : `Matched custom regex from local dlp-blocklist inside ${encoding}-encoded payload.`,
        });
      }
    }

    // 5. High-entropy standalone ASCII secret candidate detection
    // Restricted strictly to contiguous ASCII key-like segments so non-ASCII/CJK prose,
    // `|`-delimited regex alternations, backslash escapes, and dotted code chains never false-positive.
    const tokenRegex =
      /(?<![A-Za-z0-9+/=_~!@#$%^&*-])[A-Za-z0-9+/=_~!@#$%^&*-]{20,128}(?![A-Za-z0-9+/=_~!@#$%^&*-])/g;
    let tokMatch: RegExpExecArray | null;
    while ((tokMatch = tokenRegex.exec(lineText)) !== null) {
      let token = tokMatch[0];
      if (!token) continue;
      const prefix2 = lineText.slice(
        Math.max(0, tokMatch.index - 2),
        tokMatch.index,
      );
      if (prefix2 === '${' || prefix2 === '{{') continue;
      // Skip inline image data URI base64 payloads (e.g. data:image/svg+xml;base64,...);
      // Step 6 still decodes and scans base64 payloads for any embedded secrets or PII.
      const prefix64 = lineText.slice(
        Math.max(0, tokMatch.index - 64),
        tokMatch.index,
      );
      if (/data:image\/[a-z0-9.+-]+;base64,$/i.test(prefix64)) continue;
      // Strip common surrounding key= prefix if present (inspect RHS)
      const eqPos = token.indexOf('=');
      if (
        eqPos > 0 &&
        eqPos < token.length - 12 &&
        /^[A-Za-z_][A-Za-z0-9_-]*$/.test(token.slice(0, eqPos))
      ) {
        token = token.slice(eqPos + 1);
      }
      if (token.length < 20) continue;
      if (/[^\x21-\x7e]/.test(token)) continue;
      if (isLikelyPlaceholder(token)) continue;
      if (isLikelyNonSecretAsciiToken(token)) continue;
      if (!hasMixedCharClasses(token)) continue;

      const entropy = shannonEntropy(token);
      if (entropy >= 4.2) {
        addFinding(ctx, {
          ruleId: 'high-entropy-secret',
          category: 'high-entropy-secret',
          severity: 'error',
          file: ctx.relFile,
          fileSha256: ctx.fileSha256,
          line: lineNo,
          match: token,
          maskedMatch: maskSecret(token),
          encoding,
          message:
            encoding === 'plain'
              ? `High-entropy string detected (Shannon entropy ${entropy.toFixed(2)}).`
              : `High-entropy string detected inside ${encoding}-encoded payload (entropy ${entropy.toFixed(2)}).`,
        });
      }
    }

    // 6. Encoded payload re-inspection (only when currently scanning plain text to avoid recursion loops)
    if (encoding === 'plain') {
      inspectEncodedPayloads(lineText, lineNo, ctx);
    }
  }
}

function inspectEncodedPayloads(
  lineText: string,
  lineNo: number,
  ctx: TextScanContext,
): void {
  // Base64 candidates (min 16 chars, allow preceding '=' from key=value assignments)
  const b64Regex = /(?<![A-Za-z0-9+/])([A-Za-z0-9+/]{16,}={0,2})(?![A-Za-z0-9+/=])/g;
  let m: RegExpExecArray | null;
  while ((m = b64Regex.exec(lineText)) !== null) {
    const candidate = m[1]!;
    if (candidate.length % 4 !== 0 && !candidate.endsWith('=')) continue;
    // Skip pure hex (handled separately) or short plain English words
    if (/^[A-Za-z]+$/.test(candidate) && candidate.length < 24) continue;
    try {
      const decoded = Buffer.from(candidate, 'base64').toString('utf8');
      if (decoded && decoded !== candidate && isMostlyPrintableText(decoded)) {
        scanTextPayload(decoded, 'base64', ctx, lineNo);
      }
    } catch {
      // Invalid base64 sequence; safe to skip because raw token is still checked in plain pass
    }
  }

  // Hex candidates (even length >= 16 hex digits)
  const hexRegex = /(?<![0-9a-fA-F])((?:[0-9a-fA-F]{2}){8,})(?![0-9a-fA-F])/g;
  while ((m = hexRegex.exec(lineText)) !== null) {
    const candidate = m[1]!;
    try {
      const decoded = Buffer.from(candidate, 'hex').toString('utf8');
      if (decoded && isMostlyPrintableText(decoded)) {
        scanTextPayload(decoded, 'hex', ctx, lineNo);
      }
    } catch {
      // Invalid hex UTF-8 sequence; raw token already checked
    }
  }

  // URL-encoded candidates (any token containing one or more %XX escapes)
  const urlEncodedRegex = /[^\s"'`]*%[0-9A-Fa-f]{2}[^\s"'`]*/g;
  while ((m = urlEncodedRegex.exec(lineText)) !== null) {
    const candidate = m[0];
    try {
      const decoded = decodeURIComponent(candidate.replace(/\+/g, ' '));
      if (decoded && decoded !== candidate && isMostlyPrintableText(decoded)) {
        scanTextPayload(decoded, 'url', ctx, lineNo);
      }
    } catch {
      // Malformed percent encoding; raw string already scanned
    }
  }
}

async function loadOptionalBlocklist(
  blocklistPath?: string,
  inline?: DlpBlocklistConfig,
): Promise<{ terms: string[]; regexes: RegExp[] }> {
  const terms = new Set<string>(inline?.terms ?? []);
  const patternStrs = new Set<string>(inline?.patterns ?? []);

  if (blocklistPath) {
    const raw = await fs.readFile(blocklistPath, 'utf8');
    const parsed = YAML.parse(raw) as DlpBlocklistConfig | null;
    if (parsed && typeof parsed === 'object') {
      for (const t of parsed.terms ?? []) {
        if (typeof t === 'string' && t.trim()) terms.add(t.trim());
      }
      for (const p of parsed.patterns ?? []) {
        if (typeof p === 'string' && p.trim()) patternStrs.add(p.trim());
      }
    }
  }

  const regexes: RegExp[] = [];
  for (const p of patternStrs) {
    regexes.push(new RegExp(p, 'gi'));
  }

  return { terms: [...terms], regexes };
}

async function loadOptionalAllowlist(
  allowlistPath?: string,
  inline?: DlpAllowlistEntry[],
): Promise<DlpAllowlistEntry[]> {
  const entries: DlpAllowlistEntry[] = [...(inline ?? [])];
  if (allowlistPath) {
    const raw = await fs.readFile(allowlistPath, 'utf8');
    const parsed = YAML.parse(raw) as
      | DlpAllowlistEntry[]
      | { allowlist?: DlpAllowlistEntry[] }
      | null;
    if (Array.isArray(parsed)) {
      entries.push(...parsed);
    } else if (parsed && Array.isArray(parsed.allowlist)) {
      entries.push(...parsed.allowlist);
    }
  }
  return entries.map((e) => ({
    ...e,
    file: normalizeRelPath(e.file),
  }));
}

export async function scanDlp(
  targetPath: string,
  options: DlpScanOptions = {},
): Promise<DlpScanResult> {
  const absTarget = path.resolve(targetPath);
  const targetStat = await fs.lstat(absTarget);
  const startTarget = targetStat.isSymbolicLink()
    ? absTarget
    : await fs.realpath(absTarget);
  const defaultRoot = targetStat.isDirectory()
    ? startTarget
    : path.dirname(startTarget);
  const allowedRoot = await fs.realpath(
    path.resolve(options.allowedRoot ?? defaultRoot),
  );
  const ignoreDirs = new Set(options.ignoreDirs ?? ['.git', 'node_modules']);
  const maxFileBytes = options.maxFileBytes ?? 5 * 1024 * 1024;

  // Load dynamic .env.private exact values
  const envPrivateValues: Record<string, string> = {
    ...(options.envPrivateValues ?? {}),
  };
  if (options.envPrivatePath) {
    const envRaw = await fs.readFile(options.envPrivatePath, 'utf8');
    Object.assign(envPrivateValues, parseEnvPrivateContent(envRaw));
  }

  const { terms: blocklistTerms, regexes: blocklistRegexes } =
    await loadOptionalBlocklist(options.blocklistPath, options.blocklist);
  const allowlist = await loadOptionalAllowlist(
    options.allowlistPath,
    options.allowlist,
  );

  const rawFindings: DlpFinding[] = [];
  const templateSuggestions: TemplateSuggestion[] = [];
  const seenFindingKeys = new Set<string>();
  const fileHashes = new Map<string, string>();
  let scannedFiles = 0;

  async function visitPath(currentPath: string): Promise<void> {
    const lstat = await fs.lstat(currentPath);
    const relFile = normalizeRelPath(
      path.relative(allowedRoot, currentPath) || path.basename(currentPath),
    );

    if (lstat.isSymbolicLink()) {
      let resolvedTarget: string;
      try {
        resolvedTarget = await fs.realpath(currentPath);
      } catch {
        rawFindings.push({
          ruleId: 'symlink-broken-or-escape',
          category: 'symlink-escape',
          severity: 'error',
          file: relFile,
          fileSha256: 'symlink-unresolved',
          match: currentPath,
          maskedMatch: relFile,
          encoding: 'plain',
          message: `Broken or unreadable symlink "${relFile}" blocked under fail-closed policy.`,
        });
        return;
      }

      if (!isSubPath(allowedRoot, resolvedTarget)) {
        rawFindings.push({
          ruleId: 'symlink-boundary-escape',
          category: 'symlink-escape',
          severity: 'error',
          file: relFile,
          fileSha256: 'symlink-escape',
          match: resolvedTarget,
          maskedMatch: relFile,
          encoding: 'plain',
          message: `Symlink "${relFile}" resolves outside allowed root boundary (blocked fail-closed).`,
        });
        return;
      }

      const realStat = await fs.stat(resolvedTarget);
      if (realStat.isDirectory()) {
        const entries = await fs.readdir(resolvedTarget);
        for (const entry of entries) {
          if (ignoreDirs.has(entry)) continue;
          await visitPath(path.join(currentPath, entry));
        }
        return;
      }
      // Symlink points inside allowed root to a regular file: scan it
      await scanSingleFile(currentPath, relFile);
      return;
    }

    if (lstat.isDirectory()) {
      const entries = await fs.readdir(currentPath);
      for (const entry of entries) {
        if (ignoreDirs.has(entry)) continue;
        await visitPath(path.join(currentPath, entry));
      }
      return;
    }

    if (lstat.isFile()) {
      await scanSingleFile(currentPath, relFile);
    }
  }

  async function scanSingleFile(
    fullPath: string,
    relFile: string,
  ): Promise<void> {
    scannedFiles += 1;
    const buf = await fs.readFile(fullPath);
    const fileSha256 = sha256Buffer(buf);
    fileHashes.set(relFile, fileSha256);

    const ext = path.extname(fullPath).toLowerCase();
    const sample = buf.subarray(0, Math.min(buf.length, 8192));
    const hasNullByte = sample.includes(0);

    if (BINARY_EXTENSIONS.has(ext) || hasNullByte) {
      rawFindings.push({
        ruleId: 'binary-file-blocked',
        category: 'binary-file',
        severity: 'error',
        file: relFile,
        fileSha256,
        match: ext || 'binary-content',
        maskedMatch: relFile,
        encoding: 'plain',
        message: `Binary file "${relFile}" is blocked from public L1 export (extension=${ext || 'none'}, nullBytes=${hasNullByte}).`,
      });
      return;
    }

    if (buf.length > maxFileBytes) {
      rawFindings.push({
        ruleId: 'oversized-file-blocked',
        category: 'binary-file',
        severity: 'error',
        file: relFile,
        fileSha256,
        match: `${buf.length} bytes`,
        maskedMatch: relFile,
        encoding: 'plain',
        message: `File "${relFile}" (${buf.length} bytes) exceeds max allowed size (${maxFileBytes} bytes).`,
      });
      return;
    }

    const text = buf.toString('utf8');
    scanTextPayload(text, 'plain', {
      relFile,
      fileSha256,
      envPrivateValues,
      blocklistTerms,
      blocklistRegexes,
      findings: rawFindings,
      templateSuggestions,
      seenFindingKeys,
    });
  }

  await visitPath(startTarget);

  // Layer 5: Evaluate granular allowlist (file + sha256 + ruleId + match)
  const staleAllowlistEntries: StaleAllowlistEntry[] = [];
  for (const entry of allowlist) {
    const actualSha = fileHashes.get(entry.file) ?? null;
    if (actualSha === null) {
      staleAllowlistEntries.push({
        entry,
        actualSha256: null,
        reason: `Allowlisted file "${entry.file}" was not found in scanned scope.`,
      });
    } else if (actualSha !== entry.sha256) {
      staleAllowlistEntries.push({
        entry,
        actualSha256: actualSha,
        reason: `File "${entry.file}" changed (expected sha256 ${entry.sha256.slice(0, 12)}, got ${actualSha.slice(0, 12)}); allowlist entry invalidated (fail-closed).`,
      });
    }
  }

  const blockedFindings: DlpFinding[] = [];
  const suppressedFindings: DlpFinding[] = [];

  for (const finding of rawFindings) {
    const matchingAllow = allowlist.find(
      (entry) =>
        entry.file === finding.file &&
        entry.sha256 === finding.fileSha256 &&
        entry.ruleId === finding.ruleId &&
        entry.match === finding.match,
    );
    if (matchingAllow) {
      suppressedFindings.push(finding);
    } else {
      blockedFindings.push(finding);
    }
  }

  return {
    passed: blockedFindings.length === 0,
    scannedFiles,
    blockedCount: blockedFindings.length,
    suppressedCount: suppressedFindings.length,
    findings: blockedFindings,
    suppressedFindings,
    staleAllowlistEntries,
    templateSuggestions,
  };
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Layer 4: Outbound secondary redaction utility shared across Eval traces,
 * git diffs, SQLite snapshots, and Promptfoo exports.
 */
export function redactOutbound(
  text: string,
  options: RedactOutboundOptions = {},
): RedactOutboundResult {
  let output = text;
  let redactionCount = 0;
  const appliedRules = new Set<string>();

  const replaceAllLiteral = (needle: string, replacement: string, ruleName: string): void => {
    if (!needle || needle.length < 3) return;
    const regex = new RegExp(escapeRegExp(needle), 'g');
    const matches = output.match(regex);
    if (matches && matches.length > 0) {
      output = output.replace(regex, replacement);
      redactionCount += matches.length;
      appliedRules.add(ruleName);
    }
  };

  // 1. Scrub explicit homeDir if provided (including JSON/PowerShell escaped backslashes)
  if (options.homeDir) {
    const rawHome = options.homeDir;
    const homeVariants = [
      rawHome.replace(/\\/g, '\\\\\\\\'),
      rawHome.replace(/\\/g, '\\\\'),
      rawHome,
      rawHome.replace(/\\/g, '/'),
    ];
    const seen = new Set<string>();
    for (const variant of homeVariants) {
      if (!variant || seen.has(variant)) continue;
      seen.add(variant);
      const regex = new RegExp(
        escapeRegExp(variant),
        process.platform === 'win32' ? 'gi' : 'g',
      );
      const matches = output.match(regex);
      if (matches && matches.length > 0) {
        output = output.replace(regex, '<HOME>');
        redactionCount += matches.length;
        appliedRules.add('home-dir');
      }
    }
  }

  // 2. Scrub dynamic .env.private values AND their Base64 / Hex / URL encodings
  const envEntries = Object.entries(options.envPrivateValues ?? {}).sort(
    (a, b) => b[1].length - a[1].length,
  );
  for (const [key, value] of envEntries) {
    if (value.length < 4) continue;
    const placeholder = `[REDACTED:${key}]`;
    replaceAllLiteral(value, placeholder, 'dynamic-env-secret');
    replaceAllLiteral(
      Buffer.from(value, 'utf8').toString('base64'),
      `[REDACTED_B64:${key}]`,
      'dynamic-env-secret-base64',
    );
    replaceAllLiteral(
      Buffer.from(value, 'utf8').toString('hex'),
      `[REDACTED_HEX:${key}]`,
      'dynamic-env-secret-hex',
    );
    const urlEncoded = encodeURIComponent(value);
    if (urlEncoded !== value) {
      replaceAllLiteral(urlEncoded, `[REDACTED_URL:${key}]`, 'dynamic-env-secret-url');
    }
  }

  // 3. Scrub local blocklist terms & patterns
  for (const term of options.blocklist?.terms ?? []) {
    if (term.length < 2) continue;
    const regex = new RegExp(escapeRegExp(term), 'gi');
    const matches = output.match(regex);
    if (matches && matches.length > 0) {
      output = output.replace(regex, '[REDACTED:BLOCKLIST]');
      redactionCount += matches.length;
      appliedRules.add('blocklist-term');
    }
  }
  for (const patternStr of options.blocklist?.patterns ?? []) {
    const regex = new RegExp(patternStr, 'gi');
    const matches = output.match(regex);
    if (matches && matches.length > 0) {
      output = output.replace(regex, '[REDACTED:BLOCKLIST]');
      redactionCount += matches.length;
      appliedRules.add('blocklist-pattern');
    }
  }

  // 4. Scrub known secret patterns
  for (const rule of KNOWN_SECRET_RULES) {
    rule.regex.lastIndex = 0;
    const matches = output.match(rule.regex);
    if (matches && matches.length > 0) {
      output = output.replace(rule.regex, `[REDACTED:${rule.ruleId}]`);
      redactionCount += matches.length;
      appliedRules.add(rule.ruleId);
    }
  }

  // 5. Scrub personal home paths, emails, private IPs, and cloud URLs
  for (const rule of PII_AND_INFRA_RULES) {
    rule.regex.lastIndex = 0;
    output = output.replace(rule.regex, (full: string, ...args: unknown[]) => {
      const firstGroup = typeof args[0] === 'string' ? args[0] : full;
      const val = firstGroup.trim();
      if (rule.filter && !rule.filter(val)) {
        return full;
      }
      redactionCount += 1;
      appliedRules.add(rule.ruleId);
      if (rule.ruleId === 'pii-windows-home-path') return '<HOME>';
      if (rule.ruleId === 'pii-posix-home-path') {
        return full.replace(val, '<HOME>');
      }
      return `[REDACTED:${rule.ruleId}]`;
    });
  }

  return {
    redactedText: output,
    redactionCount,
    appliedRules: [...appliedRules],
  };
}
