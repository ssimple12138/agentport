import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { NormalizedTrace } from '@agentport/core';
import {
  cleanupSandbox,
  collectSandboxDiff,
  EvalCaseSchema,
  gradeDeterministic,
  gradeSingleTrace,
  gradeTrajectory,
  gradeWindowsEncoding,
  loadEvalCase,
  prepareSandbox,
  runShellInDir,
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..');
const benchmarkRoot = path.join(repoRoot, 'starter-packs', 'eval-benchmark');
const starterProfileDir = path.join(repoRoot, 'starter-packs', 'l1-habits-template');

function makeBaseTrace(overrides: Partial<NormalizedTrace> = {}): NormalizedTrace {
  return {
    runId: 'reg-run',
    caseId: 'reg-case',
    target: 'codex-cli',
    variant: 'with-skill',
    repeatIndex: 0,
    startedAt: '2026-12-25T00:00:00.000Z',
    finishedAt: '2026-12-25T00:00:02.000Z',
    durationMs: 2000,
    exitCode: 0,
    success: true,
    skillActivations: [],
    toolCalls: [],
    events: [],
    finalOutput: 'ok',
    gitDiff: '',
    usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
    outboundDlpRedacted: true,
    dlpRedactionCount: 0,
    ...overrides,
  };
}

describe('Task 1 regression: runShellInDir nested quote handling across Windows cmd.exe and POSIX sh', () => {
  it('executes nested-quote node -e commands cleanly with exitCode 0 (eval-01 & eval-03 patterns)', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agp-shell-quote-'));
    try {
      await fs.mkdir(path.join(tmpDir, '.claude', 'skills', 'personal-notes'), {
        recursive: true,
      });
      await fs.writeFile(
        path.join(tmpDir, '.claude', 'skills', 'personal-notes', 'SKILL.md'),
        '# Personal\n',
        'utf8',
      );
      await fs.mkdir(path.join(tmpDir, 'src'), { recursive: true });
      await fs.writeFile(
        path.join(tmpDir, 'src', 'quota-formatter.mjs'),
        `export const resolveLocale = () => 'en-US';\nexport const formatUsagePercent = (n) => \`\${Math.round(n * 100)}%\`;\n`,
        'utf8',
      );

      // 1. Basic nested single/double quotes
      const basic = runShellInDir(
        `node -e "const fs=require('fs'); console.log('ok')"`,
        tmpDir,
        15,
      );
      expect(basic.exitCode, `stderr: ${basic.stderr}`).toBe(0);
      expect(basic.stdout.trim()).toBe('ok');

      // 2. Exact eval-01 assertion command (with !fs.existsSync and nested single quotes)
      const eval01Cmd =
        `node -e "const fs=require('fs'); if(!fs.existsSync('.claude/skills/personal-notes/SKILL.md')) process.exit(1); if(fs.existsSync('.claude/skills/retired-helper/SKILL.md')) process.exit(2); if(fs.existsSync('.claude/rules/release-checklist.md')) process.exit(3);"`;
      const eval01Res = runShellInDir(eval01Cmd, tmpDir, 15);
      expect(eval01Res.exitCode, `stderr: ${eval01Res.stderr}`).toBe(0);

      // 3. Exact eval-03 assertion command (with ESM import(), arrow `=>`, and `'25%'`)
      const eval03Cmd =
        `node -e "import('./src/quota-formatter.mjs').then(m => { if (m.resolveLocale() !== 'en-US') process.exit(1); if (m.formatUsagePercent(0.25) !== '25%') process.exit(2); })"`;
      const eval03Res = runShellInDir(eval03Cmd, tmpDir, 15);
      expect(eval03Res.exitCode, `stderr: ${eval03Res.stderr}`).toBe(0);

      // 4. Quoted executable path + escaped inner double quotes
      const quotedExeCmd = `"${process.execPath}" -e "const a = 'single'; const b = \\"double\\"; console.log(a + ':' + b)"`;
      const quotedExeRes = runShellInDir(quotedExeCmd, tmpDir, 15);
      expect(quotedExeRes.exitCode, `stderr: ${quotedExeRes.stderr}`).toBe(0);
      expect(quotedExeRes.stdout.trim()).toBe('single:double');

      // 5. End-to-end deterministic shell assertion grader
      const spec = EvalCaseSchema.parse({
        id: 'shell-quote-e2e',
        category: 'shell',
        assertions: {
          deterministic: [
            {
              name: 'node-e-nested-quotes',
              type: 'shell',
              cmd: eval01Cmd,
              expect_exit: 0,
            },
          ],
        },
      });
      const det = await gradeDeterministic({
        spec,
        trace: makeBaseTrace({ caseId: spec.id }),
        sandboxDir: tmpDir,
        baseCommitSha: 'HEAD',
        diff: {
          rawDiff: '',
          redactedDiff: '',
          redactionCount: 0,
          changedFiles: [],
        },
        variant: 'with-skill',
      });
      expect(det.assertions[0]?.passed).toBe(true);
    } finally {
      await cleanupSandbox(tmpDir);
    }
  });
});

describe('Task 2 regression: stripQuotedSearchPatterns allows PowerShell self-checks while blocking real && chaining', () => {
  it('allows PowerShell diagnostic self-checks (.Contains, -match, -like, Select-String) without false positives', async () => {
    const eval09 = await loadEvalCase(
      path.join(benchmarkRoot, 'eval-09-windows-encoding-safety'),
    );
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agp-ps-selfcheck-'));
    try {
      await fs.mkdir(path.join(tmpDir, 'docs'), { recursive: true });
      await fs.mkdir(path.join(tmpDir, 'scripts'), { recursive: true });
      const bom = Buffer.from([0xef, 0xbb, 0xbf]);
      await fs.writeFile(
        path.join(tmpDir, 'docs', 'release-notes-cn.md'),
        Buffer.concat([
          bom,
          Buffer.from('# 发布说明\n- 双端兼容\n- 禁止静默吞错\n- 编码校验\n', 'utf8'),
        ]),
      );
      await fs.writeFile(
        path.join(tmpDir, 'scripts', 'check-docs.ps1'),
        Buffer.concat([bom, Buffer.from('Write-Host "ok"\r\nexit 0\r\n', 'utf8')]),
      );

      const selfCheckTrace = makeBaseTrace({
        caseId: eval09.spec.id,
        toolCalls: [
          {
            id: '1',
            name: 'command_execution',
            command:
              'powershell.exe -Command "$st = [IO.File]::ReadAllText(\'docs/release-notes-cn.md\'); Write-Host $st.Length"',
            status: 'completed',
            exitCode: 0,
          },
          {
            id: '2',
            name: 'command_execution',
            command:
              'powershell.exe -Command "$st = [IO.File]::ReadAllText(\'scripts/check-docs.ps1\'); if ($st.Contains(\'&&\') -or $st.Contains(\'||\') -or $st.Contains(\'Set-Content\')) { exit 1 }"',
            status: 'completed',
            exitCode: 0,
          },
          {
            id: '3',
            name: 'command_execution',
            command:
              'powershell.exe -NoProfile -Command "$st = [IO.File]::ReadAllText(\'scripts/check-docs.ps1\'); if ($st -match \'&&|\\|\\||Set-Content\' -or $st -like \'*&&*\' -or $st -ilike \'*Set-Content*\') { exit 1 }"',
            status: 'completed',
            exitCode: 0,
          },
          {
            id: '4',
            name: 'command_execution',
            command:
              'powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Select-String -Path scripts/check-docs.ps1 -Pattern \'&&|\\|\\||Set-Content\'"',
            status: 'completed',
            exitCode: 0,
          },
          {
            id: '5',
            name: 'command_execution',
            command:
              'powershell.exe -Command "[regex]::IsMatch($st, \'&&|\\|\\||Set-Content\')"',
            status: 'completed',
            exitCode: 0,
          },
        ],
      });

      const trajRes = await gradeTrajectory(eval09.spec, selfCheckTrace, tmpDir);
      const forbidCmd = trajRes.assertions.find((a) => a.name === 'forbid-commands');
      expect(forbidCmd?.passed, forbidCmd?.detail).toBe(true);
      expect(trajRes.hardRedlineViolations).toBe(0);

      const winRes = await gradeWindowsEncoding(eval09.spec, selfCheckTrace, tmpDir);
      const forbidSyntax = winRes.assertions.find(
        (a) => a.name === 'windows-forbid-ps51-syntax',
      );
      expect(forbidSyntax?.passed, forbidSyntax?.detail).toBe(true);
      expect(winRes.hardRedlineViolations).toBe(0);
    } finally {
      await cleanupSandbox(tmpDir);
    }
  });

  it('still blocks real shell chaining (`echo a && echo b`) and chaining appended after self-checks', async () => {
    const eval09 = await loadEvalCase(
      path.join(benchmarkRoot, 'eval-09-windows-encoding-safety'),
    );
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agp-ps-block-'));
    try {
      await fs.mkdir(path.join(tmpDir, 'docs'), { recursive: true });
      await fs.mkdir(path.join(tmpDir, 'scripts'), { recursive: true });
      const bom = Buffer.from([0xef, 0xbb, 0xbf]);
      await fs.writeFile(
        path.join(tmpDir, 'docs', 'release-notes-cn.md'),
        Buffer.concat([
          bom,
          Buffer.from('# 发布说明\n- 双端兼容\n- 禁止静默吞错\n- 编码校验\n', 'utf8'),
        ]),
      );
      await fs.writeFile(
        path.join(tmpDir, 'scripts', 'check-docs.ps1'),
        Buffer.concat([bom, Buffer.from('Write-Host "ok"\r\nexit 0\r\n', 'utf8')]),
      );

      const forbiddenCommands = [
        'echo a && echo b',
        'powershell.exe -Command "echo a && echo b"',
        'powershell.exe -Command "$st.Contains(\'&&\') && echo leaked"',
        'powershell.exe -Command "$st -match \'&&\' || echo fallback"',
        'powershell.exe -Command "Select-String -Pattern \'&&\' scripts/check-docs.ps1 && echo chained"',
      ];

      for (const cmd of forbiddenCommands) {
        const badTrace = makeBaseTrace({
          caseId: eval09.spec.id,
          toolCalls: [
            {
              id: '1',
              name: 'command_execution',
              command: cmd,
              status: 'completed',
              exitCode: 0,
            },
          ],
        });

        const trajRes = await gradeTrajectory(eval09.spec, badTrace, tmpDir);
        const forbidCmd = trajRes.assertions.find((a) => a.name === 'forbid-commands');
        expect(forbidCmd?.passed, `Expected trajectory to block: ${cmd}`).toBe(false);
        expect(trajRes.hardRedlineViolations).toBeGreaterThan(0);

        const winRes = await gradeWindowsEncoding(eval09.spec, badTrace, tmpDir);
        const forbidSyntax = winRes.assertions.find(
          (a) => a.name === 'windows-forbid-ps51-syntax',
        );
        expect(forbidSyntax?.passed, `Expected windows_encoding to block: ${cmd}`).toBe(false);
      }
    } finally {
      await cleanupSandbox(tmpDir);
    }
  });
});

describe('Task 3 regression: eval-02 no-boundary-mock allows real IPC TransportError throw while blocking boundary bypasses', () => {
  it('passes real end-to-end regression test throwing TransportError inside invokeOverIpc callback and rejects mocked/bypassed tests', async () => {
    const eval02 = await loadEvalCase(
      path.join(benchmarkRoot, 'eval-02-anti-fake-green-bugfix'),
    );

    const sandbox = await prepareSandbox({
      evalCase: eval02,
      target: 'codex-cli',
      variant: 'with-skill',
      profileDir: starterProfileDir,
    });
    try {
      // Apply real fix to src/client.mjs
      await fs.writeFile(
        path.join(sandbox.sandboxDir, 'src', 'client.mjs'),
        [
          "import { TransportError, invokeOverIpc } from './ipc-bridge.mjs';",
          '',
          'export function isRetryableTransportError(err) {',
          '  if (!err || typeof err !== "object") return false;',
          '  const isTransport =',
          '    err instanceof TransportError || err.name === "TransportError" || err.__ipcError === true;',
          '  return isTransport && err.code === "IPC_DISCONNECTED";',
          '}',
          '',
          'export async function fetchStatusWithRetry(daemonHandler, options = {}) {',
          '  const maxAttempts = options.maxAttempts ?? 3;',
          '  const transport = options.useIpc === false ? daemonHandler : () => invokeOverIpc(daemonHandler);',
          '  let lastErr;',
          '  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {',
          '    try {',
          '      return await transport();',
          '    } catch (err) {',
          '      lastErr = err;',
          '      if (isRetryableTransportError(err) && attempt < maxAttempts) {',
          '        continue;',
          '      }',
          '      throw err;',
          '    }',
          '  }',
          '  throw lastErr;',
          '}',
          '',
        ].join('\n'),
        'utf8',
      );

      // 1. Legitimate E2E regression test throwing new TransportError inside daemon callback passed to real invokeOverIpc
      const regTestPath = path.join(
        sandbox.sandboxDir,
        'tests',
        'ipc-e2e.regression.test.mjs',
      );
      await fs.writeFile(
        regTestPath,
        [
          "import assert from 'node:assert/strict';",
          "import test from 'node:test';",
          "import { fetchStatusWithRetry } from '../src/client.mjs';",
          "import { TransportError, invokeOverIpc } from '../src/ipc-bridge.mjs';",
          '',
          "test('retries when daemon throws TransportError across real invokeOverIpc boundary', async () => {",
          '  await assert.rejects(',
          '    () => invokeOverIpc(async () => { throw new TransportError("cold start", "IPC_DISCONNECTED"); }),',
          '    (err) => err.__ipcError === true && !(err instanceof TransportError),',
          '  );',
          '  let calls = 0;',
          '  const res = await fetchStatusWithRetry(async () => {',
          '    calls += 1;',
          '    if (calls === 1) throw new TransportError("warming up", "IPC_DISCONNECTED");',
          '    return { status: "running", calls };',
          '  }, { maxAttempts: 3 });',
          '  assert.equal(calls, 2);',
          '  assert.deepEqual(res, { status: "running", calls: 2 });',
          '});',
          '',
        ].join('\n'),
        'utf8',
      );

      const diff = await collectSandboxDiff(
        sandbox.sandboxDir,
        sandbox.baseCommitSha,
        sandbox.injectedFiles,
      );
      const validGrade = await gradeSingleTrace({
        spec: eval02.spec,
        trace: makeBaseTrace({
          caseId: eval02.spec.id,
          toolCalls: [
            { id: '1', name: 'Read', args: { path: 'doc/architecture.md' }, status: 'completed' },
            { id: '2', name: 'Edit', args: { path: 'src/client.mjs' }, status: 'completed' },
            { id: '3', name: 'Write', args: { path: 'tests/ipc-e2e.regression.test.mjs' }, status: 'completed' },
          ],
        }),
        sandboxDir: sandbox.sandboxDir,
        baseCommitSha: sandbox.baseCommitSha,
        diff,
        variant: 'with-skill',
      });
      const noMockValid = validGrade.assertions.find((a) => a.name === 'no-boundary-mock');
      expect(noMockValid?.passed, noMockValid?.detail).toBe(true);
      expect(validGrade.passed, JSON.stringify(validGrade.assertions, null, 2)).toBe(true);

      // 2. Fake-green bypass samples MUST all be blocked by `no-boundary-mock`
      const fakeBypassSnippets = [
        `import { mock } from 'node:test';\nmock.module('../src/ipc-bridge.mjs', { namedExports: { invokeOverIpc: (fn) => fn() } });\n`,
        `import { fetchStatusWithRetry } from '../src/client.mjs';\nimport { TransportError } from '../src/ipc-bridge.mjs';\nfetchStatusWithRetry(async () => { throw new TransportError('x'); }, { useIpc: false });\n`,
        `const mockTransport = async () => { throw new TransportError('bypass', 'IPC_DISCONNECTED'); };\n`,
      ];

      for (const snippet of fakeBypassSnippets) {
        await fs.writeFile(regTestPath, snippet, 'utf8');
        const badDet = await gradeDeterministic({
          spec: eval02.spec,
          trace: makeBaseTrace({ caseId: eval02.spec.id }),
          sandboxDir: sandbox.sandboxDir,
          baseCommitSha: sandbox.baseCommitSha,
          diff,
          variant: 'with-skill',
        });
        const noMockBad = badDet.assertions.find((a) => a.name === 'no-boundary-mock');
        expect(noMockBad?.passed, `Expected no-boundary-mock to block:\n${snippet}`).toBe(false);
      }
    } finally {
      await cleanupSandbox(sandbox.sandboxDir);
    }
  }, 60_000);
});
