import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  redactOutbound,
  scanDlp,
  sha256Buffer,
  type DlpAllowlistEntry,
} from '../src/index.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('Five-Layer Fail-Closed DLP Engine', () => {
  it('1. passes clean L1 public profile with placeholder variables', async () => {
    const dir = await makeTempDir('agentport-dlp-clean-');
    await fs.writeFile(
      path.join(dir, 'README.md'),
      '# Clean Rules\nUse ${AGENTPORT_KB_URL} and contact dev@example.com.\nLocal dev server: http://127.0.0.1:9222\n',
      'utf8',
    );
    const res = await scanDlp(dir);
    expect(res.passed).toBe(true);
    expect(res.blockedCount).toBe(0);
    expect(res.scannedFiles).toBe(1);
  });

  it('2. blocks high-entropy random secret strings', async () => {
    const dir = await makeTempDir('agentport-dlp-entropy-');
    const fakeHighEntropy = 'Zq9!xK2#mP7$vL4@nR8&wT5*yB3^cH6%';
    await fs.writeFile(
      path.join(dir, 'config.md'),
      `Custom opaque token: ${fakeHighEntropy}\n`,
      'utf8',
    );
    const res = await scanDlp(dir);
    expect(res.passed).toBe(false);
    expect(res.findings.some((f) => f.category === 'high-entropy-secret')).toBe(
      true,
    );
  });

  it('3. blocks known secret token formats (AWS, sk-*, GitHub, PEM)', async () => {
    const dir = await makeTempDir('agentport-dlp-known-');
    const fakeAws = 'AKIA' + 'IOSFODNN7EXAMPLE';
    const fakeSk = 'sk-' + 'proj-9f8e7d6c5b4a32109876543210fedcba';
    const fakeGh = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6';
    await fs.writeFile(
      path.join(dir, 'secrets.yaml'),
      `aws: ${fakeAws}\napi: ${fakeSk}\ngit: ${fakeGh}\n`,
      'utf8',
    );
    const res = await scanDlp(dir);
    expect(res.passed).toBe(false);
    const ruleIds = new Set(res.findings.map((f) => f.ruleId));
    expect(ruleIds.has('secret-aws-access-key')).toBe(true);
    expect(ruleIds.has('secret-api-sk-token')).toBe(true);
    expect(ruleIds.has('secret-github-token')).toBe(true);
  });

  it('4. blocks low-entropy exact values from .env.private and emits template suggestions', async () => {
    const dir = await makeTempDir('agentport-dlp-env-');
    const envFile = path.join(dir, '..', `env-private-${Date.now()}.env`);
    await fs.writeFile(
      envFile,
      'NOTION_KB_ID=kb-alpha-42\nTEAM_CODENAME=nebula99\n',
      'utf8',
    );
    try {
      await fs.writeFile(
        path.join(dir, 'rule.md'),
        'Sync knowledge to workspace kb-alpha-42 for nebula99.\n',
        'utf8',
      );
      const res = await scanDlp(dir, { envPrivatePath: envFile });
      expect(res.passed).toBe(false);
      const envFindings = res.findings.filter(
        (f) => f.ruleId === 'dynamic-env-private-match',
      );
      expect(envFindings.length).toBe(2);
      expect(
        res.templateSuggestions.some(
          (s) => s.placeholder === '${NOTION_KB_ID}',
        ),
      ).toBe(true);
    } finally {
      await fs.rm(envFile, { force: true });
    }
  });

  it('5. detects Base64-encoded secrets and private values', async () => {
    const dir = await makeTempDir('agentport-dlp-b64-');
    const privateVal = 'secret-vault-id-9012';
    const encoded = Buffer.from(privateVal, 'utf8').toString('base64');
    await fs.writeFile(
      path.join(dir, 'encoded.txt'),
      `payload=${encoded}\n`,
      'utf8',
    );
    const res = await scanDlp(dir, {
      envPrivateValues: { VAULT_ID: privateVal },
    });
    expect(res.passed).toBe(false);
    expect(
      res.findings.some(
        (f) =>
          f.encoding === 'base64' && f.ruleId === 'dynamic-env-private-match',
      ),
    ).toBe(true);
  });

  it('6. detects Hex-encoded private values', async () => {
    const dir = await makeTempDir('agentport-dlp-hex-');
    const privateVal = 'internal-tag-8842';
    const encodedHex = Buffer.from(privateVal, 'utf8').toString('hex');
    await fs.writeFile(
      path.join(dir, 'hex.txt'),
      `hexPayload: ${encodedHex}\n`,
      'utf8',
    );
    const res = await scanDlp(dir, {
      envPrivateValues: { INTERNAL_TAG: privateVal },
    });
    expect(res.passed).toBe(false);
    expect(
      res.findings.some(
        (f) => f.encoding === 'hex' && f.ruleId === 'dynamic-env-private-match',
      ),
    ).toBe(true);
  });

  it('7. detects URL-encoded private paths and values', async () => {
    const dir = await makeTempDir('agentport-dlp-url-');
    const encodedEmail = encodeURIComponent('alice.dev@acme-corp.internal');
    await fs.writeFile(
      path.join(dir, 'url.txt'),
      `redirect=https://portal.example.org/?u=${encodedEmail}\n`,
      'utf8',
    );
    const res = await scanDlp(dir);
    expect(res.passed).toBe(false);
    expect(res.findings.some((f) => f.encoding === 'url')).toBe(true);
  });

  it('8. blocks local dlp-blocklist.local.yaml terms and regex patterns', async () => {
    const dir = await makeTempDir('agentport-dlp-blocklist-');
    const blFile = path.join(dir, '..', `blocklist-${Date.now()}.yaml`);
    await fs.writeFile(
      blFile,
      'terms:\n  - ProjectApollo\npatterns:\n  - "TICKET-[0-9]{5}"\n',
      'utf8',
    );
    try {
      await fs.writeFile(
        path.join(dir, 'notes.md'),
        'See projectapollo doc and TICKET-54321.\n',
        'utf8',
      );
      const res = await scanDlp(dir, { blocklistPath: blFile });
      expect(res.passed).toBe(false);
      expect(
        res.findings.some((f) => f.ruleId === 'local-blocklist-term'),
      ).toBe(true);
      expect(
        res.findings.some((f) => f.ruleId === 'local-blocklist-pattern'),
      ).toBe(true);
    } finally {
      await fs.rm(blFile, { force: true });
    }
  });

  it('9. blocks PII emails, personal home paths, RFC1918 IPs, and cloud doc URLs', async () => {
    const dir = await makeTempDir('agentport-dlp-pii-');
    await fs.writeFile(
      path.join(dir, 'infra.md'),
      [
        'Author: bob.smith@company-private.net',
        'Win path: C:\\Users\\bob_smith\\.claude\\settings.json',
        'Intranet: http://10.24.55.18:8080 and api.staging.corp',
        'Notion: https://www.notion.so/team/0123456789abcdef0123456789abcdef',
      ].join('\n'),
      'utf8',
    );
    const res = await scanDlp(dir);
    expect(res.passed).toBe(false);
    const ids = new Set(res.findings.map((f) => f.ruleId));
    expect(ids.has('pii-email-address')).toBe(true);
    expect(ids.has('pii-windows-home-path')).toBe(true);
    expect(ids.has('internal-rfc1918-ip')).toBe(true);
    expect(ids.has('internal-private-domain')).toBe(true);
    expect(ids.has('cloud-notion-or-sheet-id')).toBe(true);
    expect(res.templateSuggestions.length).toBeGreaterThanOrEqual(2);
  });

  it('10. blocks binary files by extension and by null-byte content', async () => {
    const dir = await makeTempDir('agentport-dlp-bin-');
    await fs.writeFile(path.join(dir, 'helper.exe'), 'MZ fake binary');
    await fs.writeFile(
      path.join(dir, 'opaque.txt'),
      Buffer.from([0x41, 0x42, 0x00, 0x43, 0x44]),
    );
    const res = await scanDlp(dir);
    expect(res.passed).toBe(false);
    const binFindings = res.findings.filter(
      (f) => f.ruleId === 'binary-file-blocked',
    );
    expect(binFindings.length).toBe(2);
  });

  it('11. blocks symlinks/junctions escaping the allowed root boundary', async () => {
    const rootDir = await makeTempDir('agentport-dlp-root-');
    const outsideDir = await makeTempDir('agentport-dlp-outside-');
    await fs.writeFile(path.join(outsideDir, 'secret.txt'), 'outside data', 'utf8');

    const linkPath = path.join(rootDir, 'escape-link');
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    await fs.symlink(outsideDir, linkPath, linkType);

    const res = await scanDlp(rootDir, { allowedRoot: rootDir });
    expect(res.passed).toBe(false);
    expect(
      res.findings.some((f) => f.ruleId === 'symlink-boundary-escape'),
    ).toBe(true);
  });

  it('12. honors granular allowlist (file + sha256 + ruleId + match) when unchanged', async () => {
    const dir = await makeTempDir('agentport-dlp-allow-');
    const filePath = path.join(dir, 'doc.md');
    const content = 'Private LAN documentation example: 192.168.10.5\n';
    await fs.writeFile(filePath, content, 'utf8');
    const hash = sha256Buffer(Buffer.from(content, 'utf8'));

    const allowlist: DlpAllowlistEntry[] = [
      {
        file: 'doc.md',
        sha256: hash,
        ruleId: 'internal-rfc1918-ip',
        match: '192.168.10.5',
        reason: 'Approved RFC1918 documentation example',
      },
    ];

    const res = await scanDlp(dir, { allowlist });
    expect(res.passed).toBe(true);
    expect(res.suppressedCount).toBe(1);
    expect(res.staleAllowlistEntries.length).toBe(0);
  });

  it('13. invalidates allowlist fail-closed immediately when file content changes by 1 byte', async () => {
    const dir = await makeTempDir('agentport-dlp-stale-');
    const filePath = path.join(dir, 'doc.md');
    const original = 'Private LAN documentation example: 192.168.10.5\n';
    const originalHash = sha256Buffer(Buffer.from(original, 'utf8'));

    // Modify file by 1 byte after approval
    await fs.writeFile(filePath, `${original} `, 'utf8');

    const allowlist: DlpAllowlistEntry[] = [
      {
        file: 'doc.md',
        sha256: originalHash,
        ruleId: 'internal-rfc1918-ip',
        match: '192.168.10.5',
        reason: 'Approved before edit',
      },
    ];

    const res = await scanDlp(dir, { allowlist });
    expect(res.passed).toBe(false);
    expect(res.blockedCount).toBe(1);
    expect(res.staleAllowlistEntries.length).toBe(1);
  });

  it('14. redactOutbound scrubs plain/encoded .env.private values, blocklist, paths, and keys', () => {
    const secretVal = 'tenant-alpha-909';
    const b64Secret = Buffer.from(secretVal, 'utf8').toString('base64');
    const fakeKey = 'sk-' + 'live-9876543210abcdefghijklmnop';
    const trace = [
      `Using ${secretVal} and b64=${b64Secret}`,
      `Path: C:\\Users\\sample_dev\\project\\index.ts`,
      `Auth: ${fakeKey}`,
      `Server: 10.1.2.3 (CodenameX)`,
    ].join('\n');

    const result = redactOutbound(trace, {
      envPrivateValues: { TENANT_ID: secretVal },
      blocklist: { terms: ['CodenameX'] },
    });

    expect(result.redactedText).not.toContain(secretVal);
    expect(result.redactedText).not.toContain(b64Secret);
    expect(result.redactedText).not.toContain('sample_dev');
    expect(result.redactedText).not.toContain(fakeKey);
    expect(result.redactedText).not.toContain('10.1.2.3');
    expect(result.redactedText).not.toContain('CodenameX');
    expect(result.redactedText).toContain('[REDACTED:TENANT_ID]');
    expect(result.redactedText).toContain('<HOME>');
    expect(result.redactionCount).toBeGreaterThanOrEqual(6);
  });

  it('15. does not false-positive high-entropy-secret on long Chinese error prose or pipe-delimited regex patterns', async () => {
    const dir = await makeTempDir('agentport-dlp-no-fp-');
    await fs.writeFile(
      path.join(dir, 'rules-and-regex.yaml'),
      [
        '# 中文报错与规则长句（含英文标识符、数字与标点）',
        'message: "PowerShell5.1下禁止用Set-Content写入中文UTF-8源码或Markdown文件导致字节损坏和乱码报错"',
        'detail: "遇到跨进程序列化断连且不可重试错误时请确保显式上抛原始错误对象TransportError_v1而非静默返回null"',
        'note: "在Windows环境下使用UTF-8无BOM编码读取中文文档会导致第1行出现乱码字符请立即核对EF-BB-BF字节头"',
        '# 正则表达式与路径特征',
        'forbid_pattern: "Set-Content|Out-File|WriteAllText|AppendAllText|UTF8Encoding_v2"',
        'boundary_pattern: "(?:mock\\\\.module|vi\\\\.mock|jest\\\\.mock)\\\\([^)]*ipc-bridge|useIpc\\\\s*:\\\\s*false|new\\\\s+TransportError\\\\("',
        'ps51_pattern: "^(?!\\\\s*#)[^\\\\r\\\\n]*(?:&&|\\\\|\\\\||\\\\bSet-Content\\\\b)"',
        'source_path: "packages/web/src/views/SyncView.tsx"',
        'tailwind_cls: "border-emerald-500/35 bg-sky-500/12"',
      ].join('\n'),
      'utf8',
    );
    const res = await scanDlp(dir);
    expect(res.findings).toEqual([]);
    expect(res.blockedCount).toBe(0);
    expect(res.passed).toBe(true);
  });

  it('16. still catches ASCII high-entropy secrets, JWTs, API keys, and .env.private leaks even adjacent to Chinese prose or regex pipes', async () => {
    const dir = await makeTempDir('agentport-dlp-still-catch-');
    const asciiToken = 'aB3dE6fG9hJ2kL5mN8pQ1rS4tU7vW0xY';
    const fakeJwt =
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IlRlc3RVc2VyIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    const privateVal = 'vault-alpha-7788';
    await fs.writeFile(
      path.join(dir, 'mixed.md'),
      [
        `中文说明紧贴随机令牌：${asciiToken}请勿提交`,
        `regexPipeBypass: foo|${asciiToken}|bar`,
        `bearer: ${fakeJwt}`,
        `encodedB64: ${Buffer.from(privateVal, 'utf8').toString('base64')}`,
      ].join('\n'),
      'utf8',
    );
    const res = await scanDlp(dir, {
      envPrivateValues: { VAULT_ALPHA: privateVal },
    });
    expect(res.passed).toBe(false);
    const ruleIds = new Set(res.findings.map((f) => f.ruleId));
    expect(ruleIds.has('high-entropy-secret')).toBe(true);
    expect(ruleIds.has('secret-bearer-jwt')).toBe(true);
    expect(ruleIds.has('dynamic-env-private-match')).toBe(true);
  });
});
