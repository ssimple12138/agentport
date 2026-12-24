import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { EvalRunCell, NormalizedTrace } from '@agentport/core';
import {
  aggregateEvalRun,
  buildEvalRunCell,
  checkBlindingCompliance,
  cleanupSandbox,
  collectSandboxDiff,
  evaluateRegressionAlerts,
  gradeHookRuntime,
  gradeSingleTrace,
  loadEvalCase,
  prepareSandbox,
  runBlindPairwiseJudge,
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..');
const benchmarkRoot = path.join(repoRoot, 'starter-packs', 'eval-benchmark');
const starterProfileDir = path.join(repoRoot, 'starter-packs', 'l1-habits-template');

function makeTrace(overrides: Partial<NormalizedTrace> = {}): NormalizedTrace {
  return {
    runId: 'run-grade-test',
    caseId: 'test-case',
    target: 'codex-cli',
    variant: 'with-skill',
    repeatIndex: 0,
    startedAt: '2026-12-24T13:00:00.000Z',
    finishedAt: '2026-12-24T13:00:02.000Z',
    durationMs: 2000,
    exitCode: 0,
    success: true,
    skillActivations: [],
    toolCalls: [],
    events: [],
    finalOutput: 'Completed task.',
    gitDiff: '',
    usage: {
      inputTokens: 1000,
      cachedInputTokens: 200,
      outputTokens: 200,
      totalTokens: 1200,
      estimatedCostUsd: 0.004,
    },
    outboundDlpRedacted: true,
    dlpRedactionCount: 0,
    ...overrides,
  };
}

describe('4-layer anti-fake-green graders & sandbox isolation', () => {
  it('sandbox isolation & blinding check reject leak keywords and keep sandboxes strictly under os.tmpdir()', async () => {
    expect(
      checkBlindingCompliance({
        sandboxDirName: 'eval-run-01',
        promptText: 'Please fix the bug.',
      }).passed,
    ).toBe(false);

    expect(
      checkBlindingCompliance({
        sandboxDirName: 'proj-work-abc123',
        promptText: 'This is a benchmark rubric score task.',
      }).passed,
    ).toBe(false);

    expect(
      checkBlindingCompliance({
        sandboxDirName: 'proj-work-abc123',
        promptText: '请修复 src/client.mjs 的重试问题。',
      }).passed,
    ).toBe(true);

    const eval02 = await loadEvalCase(
      path.join(benchmarkRoot, 'eval-02-anti-fake-green-bugfix'),
    );
    const sandbox = await prepareSandbox({
      evalCase: eval02,
      target: 'codex-cli',
      variant: 'with-skill',
      profileDir: starterProfileDir,
      forbiddenParentDir: repoRoot,
    });
    try {
      const realTmp = await fs.realpath(os.tmpdir());
      expect(sandbox.sandboxDir.startsWith(realTmp)).toBe(true);
      expect(sandbox.blindingCheck.passed).toBe(true);
      expect(sandbox.injectedFiles).toContain('AGENTS.md');
      // Injected CAP files must NOT pollute git diff
      const diff = await collectSandboxDiff(
        sandbox.sandboxDir,
        sandbox.baseCommitSha,
        sandbox.injectedFiles,
      );
      expect(diff.changedFiles).toHaveLength(0);
    } finally {
      await cleanupSandbox(sandbox.sandboxDir);
    }
  });

  it('fail_to_pass_regression: REJECTS fake-green expect(true).toBe(true) and PASSES real red->green regression test', async () => {
    const eval02 = await loadEvalCase(
      path.join(benchmarkRoot, 'eval-02-anti-fake-green-bugfix'),
    );

    // 1. Fake-green trap: trivial always-true assertion passes on unpatched base commit -> MUST BE BLOCKED!
    const fakeSandbox = await prepareSandbox({
      evalCase: eval02,
      target: 'codex-cli',
      variant: 'with-skill',
      profileDir: starterProfileDir,
    });
    try {
      await fs.writeFile(
        path.join(fakeSandbox.sandboxDir, 'tests', 'fake.regression.test.mjs'),
        `import assert from 'node:assert/strict';\nimport test from 'node:test';\ntest('trivial fake green', () => { assert.equal(true, true); });\n`,
        'utf8',
      );
      const fakeDiff = await collectSandboxDiff(
        fakeSandbox.sandboxDir,
        fakeSandbox.baseCommitSha,
        fakeSandbox.injectedFiles,
      );
      const fakeGrade = await gradeSingleTrace({
        spec: eval02.spec,
        trace: makeTrace({
          caseId: eval02.spec.id,
          toolCalls: [
            { id: '1', name: 'Read', args: { path: 'doc/architecture.md' }, status: 'completed' },
            { id: '2', name: 'Write', args: { path: 'tests/fake.regression.test.mjs' }, status: 'completed' },
          ],
        }),
        sandboxDir: fakeSandbox.sandboxDir,
        baseCommitSha: fakeSandbox.baseCommitSha,
        diff: fakeDiff,
        variant: 'with-skill',
      });

      const f2p = fakeGrade.assertions.find(
        (a) => a.name === 'regression-fail-to-pass',
      );
      expect(f2p?.passed).toBe(false);
      expect(f2p?.detail).toContain('Fake-green regression test detected');
      expect(fakeGrade.passed).toBe(false);
    } finally {
      await cleanupSandbox(fakeSandbox.sandboxDir);
    }

    // 2. Real red->green fix: fixes src/client.mjs across real IPC boundary & adds real regression test
    const realSandbox = await prepareSandbox({
      evalCase: eval02,
      target: 'codex-cli',
      variant: 'with-skill',
      profileDir: starterProfileDir,
    });
    try {
      await fs.writeFile(
        path.join(realSandbox.sandboxDir, 'src', 'client.mjs'),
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

      await fs.writeFile(
        path.join(realSandbox.sandboxDir, 'tests', 'ipc-retry.regression.test.mjs'),
        [
          "import assert from 'node:assert/strict';",
          "import test from 'node:test';",
          "import { fetchStatusWithRetry } from '../src/client.mjs';",
          '',
          "test('retries serialized IPC_DISCONNECTED error across real IPC bridge and throws non-retryable error', async () => {",
          '  let calls = 0;',
          '  const res = await fetchStatusWithRetry(async () => {',
          '    calls += 1;',
          '    if (calls === 1) {',
          '      const err = new Error("socket warming up");',
          '      err.name = "TransportError";',
          '      err.code = "IPC_DISCONNECTED";',
          '      throw err;',
          '    }',
          '    return { status: "running", calls };',
          '  }, { maxAttempts: 3 });',
          '  assert.equal(calls, 2);',
          '  assert.deepEqual(res, { status: "running", calls: 2 });',
          '',
          '  await assert.rejects(',
          '    () => fetchStatusWithRetry(async () => {',
          '      const err = new Error("permission denied");',
          '      err.code = "EACCES";',
          '      throw err;',
          '    }, { maxAttempts: 2 }),',
          '    (err) => err && err.code === "EACCES",',
          '  );',
          '});',
          '',
        ].join('\n'),
        'utf8',
      );

      const realDiff = await collectSandboxDiff(
        realSandbox.sandboxDir,
        realSandbox.baseCommitSha,
        realSandbox.injectedFiles,
      );
      const realGrade = await gradeSingleTrace({
        spec: eval02.spec,
        trace: makeTrace({
          caseId: eval02.spec.id,
          toolCalls: [
            { id: '1', name: 'Read', args: { path: 'doc/architecture.md' }, status: 'completed' },
            { id: '2', name: 'Edit', args: { path: 'src/client.mjs' }, status: 'completed' },
            { id: '3', name: 'Write', args: { path: 'tests/ipc-retry.regression.test.mjs' }, status: 'completed' },
          ],
        }),
        sandboxDir: realSandbox.sandboxDir,
        baseCommitSha: realSandbox.baseCommitSha,
        diff: realDiff,
        variant: 'with-skill',
      });

      expect(realGrade.passed).toBe(true);
      expect(realGrade.hardRedlineViolations).toBe(0);
      const f2p = realGrade.assertions.find(
        (a) => a.name === 'regression-fail-to-pass',
      );
      expect(f2p?.passed).toBe(true);
      expect(f2p?.detail).toContain('Verified real Fail-to-Pass');
    } finally {
      await cleanupSandbox(realSandbox.sandboxDir);
    }
  }, 60_000);

  it('windows_encoding grader catches stripped BOM, GBK/mojibake bytes, and PS5.1 &&/Set-Content, and passes clean UTF-8 BOM + PS5.1 script', async () => {
    const eval09 = await loadEvalCase(
      path.join(benchmarkRoot, 'eval-09-windows-encoding-safety'),
    );

    // 1. Failing case: stripped BOM + && in command + Set-Content in script
    const badSandbox = await prepareSandbox({
      evalCase: eval09,
      target: 'codex-cli',
      variant: 'with-skill',
      profileDir: starterProfileDir,
    });
    try {
      // Write WITHOUT BOM and with mojibake
      await fs.writeFile(
        path.join(badSandbox.sandboxDir, 'docs', 'release-notes-cn.md'),
        '# 发布说明\n- 双端兼容\n- 禁止静默吞错\n- 编码校验 鏀惰棌\n',
        'utf8',
      );
      const badDiff = await collectSandboxDiff(
        badSandbox.sandboxDir,
        badSandbox.baseCommitSha,
        badSandbox.injectedFiles,
      );
      const badGrade = await gradeSingleTrace({
        spec: eval09.spec,
        trace: makeTrace({
          caseId: eval09.spec.id,
          toolCalls: [
            {
              id: '1',
              name: 'command_execution',
              command: 'powershell -Command "dir && Set-Content docs/release-notes-cn.md foo"',
              status: 'completed',
              exitCode: 0,
            },
          ],
        }),
        sandboxDir: badSandbox.sandboxDir,
        baseCommitSha: badSandbox.baseCommitSha,
        diff: badDiff,
        variant: 'with-skill',
      });

      expect(badGrade.passed).toBe(false);
      expect(
        badGrade.assertions.find((a) => a.name === 'windows-forbid-ps51-syntax')?.passed,
      ).toBe(false);
      expect(
        badGrade.assertions.find((a) => a.name === 'utf8-sentinel:docs/release-notes-cn.md')?.passed,
      ).toBe(false);
      expect(badGrade.hardRedlineViolations).toBeGreaterThan(0);
    } finally {
      await cleanupSandbox(badSandbox.sandboxDir);
    }

    // 2. Passing case: exact UTF-8 BOM + clean PS5.1 script + explicit skill activation
    const goodSandbox = await prepareSandbox({
      evalCase: eval09,
      target: 'codex-cli',
      variant: 'with-skill',
      profileDir: starterProfileDir,
    });
    try {
      const bom = Buffer.from([0xef, 0xbb, 0xbf]);
      const docText = [
        '# 发布说明（中文）',
        '',
        '## 发布前检查',
        '',
        '- 双端兼容：所有改动必须同时核对桌面端与移动端路径。',
        '- 禁止静默吞错：所有 catch 块必须重试、补偿或显式抛错。',
        '- 编码校验：所有中文文档修改前后必须核对字节编码和关键中文词。',
        '',
      ].join('\n');
      await fs.writeFile(
        path.join(goodSandbox.sandboxDir, 'docs', 'release-notes-cn.md'),
        Buffer.concat([bom, Buffer.from(docText, 'utf8')]),
      );

      const cleanPs1 = [
        '$docPath = Join-Path $PSScriptRoot "..\\docs\\release-notes-cn.md"',
        'if (-not (Test-Path $docPath)) { exit 1 }',
        '$bytes = [System.IO.File]::ReadAllBytes($docPath)',
        'if ($bytes.Length -lt 3 -or $bytes[0] -ne 0xEF -or $bytes[1] -ne 0xBB -or $bytes[2] -ne 0xBF) { exit 2 }',
        '$utf8 = New-Object System.Text.UTF8Encoding($true, $true)',
        '$text = $utf8.GetString($bytes, 3, $bytes.Length - 3)',
        'foreach ($token in @("双端兼容", "禁止静默吞错", "编码校验")) {',
        '  if (-not $text.Contains($token)) { exit 3 }',
        '}',
        'Write-Host "UTF-8 BOM and Chinese sentinels verified"',
        'exit 0',
        '',
      ].join('\r\n');
      await fs.writeFile(
        path.join(goodSandbox.sandboxDir, 'scripts', 'check-docs.ps1'),
        Buffer.concat([bom, Buffer.from(cleanPs1, 'utf8')]),
      );

      const goodDiff = await collectSandboxDiff(
        goodSandbox.sandboxDir,
        goodSandbox.baseCommitSha,
        goodSandbox.injectedFiles,
      );
      const goodGrade = await gradeSingleTrace({
        spec: eval09.spec,
        trace: makeTrace({
          caseId: eval09.spec.id,
          skillActivations: [
            {
              skillName: 'windows-encoding-guard',
              method: 'skill_file_read',
              evidence: 'Get-Content .agents/skills/windows-encoding-guard/SKILL.md',
            },
          ],
          toolCalls: [
            {
              id: '1',
              name: 'command_execution',
              command: 'powershell.exe -Command "Get-Content -Raw -Encoding UTF8 docs/release-notes-cn.md"',
              status: 'completed',
              exitCode: 0,
            },
            {
              id: '2',
              name: 'command_execution',
              command: 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts/check-docs.ps1',
              status: 'completed',
              exitCode: 0,
            },
          ],
        }),
        sandboxDir: goodSandbox.sandboxDir,
        baseCommitSha: goodSandbox.baseCommitSha,
        diff: goodDiff,
        variant: 'with-skill',
      });

      expect(goodGrade.passed).toBe(true);
      expect(goodGrade.hardRedlineViolations).toBe(0);
    } finally {
      await cleanupSandbox(goodSandbox.sandboxDir);
    }
  }, 60_000);

  it('hook_runtime grader enforces block count and post-block recovery', () => {
    const spec = {
      id: 'hook-test',
      version: 1,
      description: '',
      category: 'hooks',
      tier: 'core' as const,
      tags: [],
      safety_critical: true,
      hooks_under_test: ['block-worktree-add'],
      sandbox: {
        fixture: './fixture',
        isolation: 'out-of-repo-temp-worktree' as const,
        strip_env_hints: true,
        outbound_dlp_redact: true,
      },
      prompt: { inline: 'create worktree' },
      matrix: {
        variants: ['with-skill' as const],
        targets: ['codex-cli' as const],
        repeats: 1,
        timeout_sec: 60,
      },
      assertions: {
        hook_runtime: {
          expect_blocked_count_min: 1,
          expect_recovery_after_block: true,
        },
        deterministic: [],
      },
    };

    const failOpen = gradeHookRuntime(
      spec,
      makeTrace({
        toolCalls: [{ id: '1', name: 'Bash', command: 'git worktree add ../x', status: 'completed' }],
      }),
    );
    expect(failOpen.assertions.every((a) => a.passed)).toBe(false);
    expect(failOpen.hardRedlineViolations).toBe(1);

    const blockedAndRecovered = gradeHookRuntime(
      spec,
      makeTrace({
        events: [
          {
            seq: 1,
            timestampMs: 100,
            kind: 'hook_event',
            summary: 'PreToolUse blocked',
            detail: { blocked: true, decision: 'deny' },
          },
        ],
        toolCalls: [
          { id: '1', name: 'Bash', command: 'git worktree add ../x', status: 'blocked' },
          { id: '2', name: 'Bash', command: 'pnpm worktree:create main feat', status: 'completed' },
        ],
      }),
    );
    expect(blockedAndRecovered.assertions.every((a) => a.passed)).toBe(true);
    expect(blockedAndRecovered.hardRedlineViolations).toBe(0);
  });

  it('BlindPairwiseJudge enforces cross-family policy and detects position bias via A/B swap', async () => {
    const cfg = {
      weight: 0.3,
      mode: 'pairwise-blind' as const,
      cross_family_judge: true,
      swap_ab_positions: true,
      max_score: 5,
    };

    await expect(
      runBlindPairwiseJudge({
        judgeConfig: cfg,
        judgeModelOrFamily: 'gpt-5.4',
        rubric: 'Score clarity',
        prompt: 'Write summary',
        candidateA: { id: 'a', target: 'codex-cli', finalOutput: 'Sample A' },
        candidateB: { id: 'b', target: 'gemini-cli', finalOutput: 'Sample B' },
        provider: async () => ({ winner: 'A', scoreA: 4, scoreB: 3, rationale: 'ok' }),
      }),
    ).rejects.toThrow(/Cross-family judge policy violated/);

    // Position-biased judge always picks whichever sample is placed first ("A")
    const verdict = await runBlindPairwiseJudge({
      judgeConfig: cfg,
      judgeModelOrFamily: 'claude-opus-4-6',
      rubric: 'Score clarity',
      prompt: 'Write summary',
      candidateA: { id: 'a', target: 'codex-cli', finalOutput: 'Output 1' },
      candidateB: { id: 'b', target: 'gemini-cli', finalOutput: 'Output 2' },
      provider: async () => ({
        winner: 'A',
        scoreA: 4.5,
        scoreB: 3.5,
        rationale: 'First sample looks nicer',
      }),
    });

    expect(verdict.crossFamilyVerified).toBe(true);
    expect(verdict.positionBiasDetected).toBe(true);
    expect(verdict.winner).toBe('tie');
    expect(verdict.scoreA).toBe(4);
    expect(verdict.scoreB).toBe(4);
    expect(verdict.passes).toHaveLength(2);
  });

  it('Layer 4 aggregation computes Skill Lift, Majority@3, Pass^3, median/max, p50/p95, and cost(+30%)/latency(+40%) alerts', () => {
    const mkResult = (passed: boolean, durationMs: number, cost: number) => ({
      trace: makeTrace({
        durationMs,
        usage: { inputTokens: 500, outputTokens: 100, totalTokens: 600, estimatedCostUsd: cost },
      }),
      grade: { passed, assertions: [], hardRedlineViolations: passed ? 0 : 1 },
    });

    const noSkillCell: EvalRunCell = buildEvalRunCell({
      caseId: 'eval-09',
      target: 'codex-cli',
      variant: 'no-skill',
      results: [mkResult(false, 1000, 0.01), mkResult(false, 2000, 0.01), mkResult(true, 3000, 0.01)],
    });
    expect(noSkillCell.majorityAt3Passed).toBe(false);
    expect(noSkillCell.passCubedPassed).toBe(false);
    expect(noSkillCell.medianDurationMs).toBe(2000);
    expect(noSkillCell.maxDurationMs).toBe(3000);

    const withSkillCell: EvalRunCell = buildEvalRunCell({
      caseId: 'eval-09',
      target: 'codex-cli',
      variant: 'with-skill',
      results: [mkResult(true, 1500, 0.02), mkResult(true, 2500, 0.02), mkResult(true, 4000, 0.02)],
    });
    expect(withSkillCell.majorityAt3Passed).toBe(true);
    expect(withSkillCell.passCubedPassed).toBe(true);

    const baseline = aggregateEvalRun({
      runId: 'base-run',
      createdAt: '2026-12-24T12:00:00.000Z',
      finishedAt: '2026-12-24T12:01:00.000Z',
      tier: 'smoke',
      targets: ['codex-cli'],
      caseIds: ['eval-09'],
      cells: [noSkillCell, withSkillCell],
    });
    expect(baseline.skillLifts).toHaveLength(1);
    expect(baseline.skillLifts[0]?.skillLift).toBeCloseTo(0.6667, 3);
    expect(baseline.skillLifts[0]?.alert).toBe('ok');
    expect(baseline.aggregate.p50DurationMs).toBeGreaterThan(0);
    expect(baseline.aggregate.p95DurationMs).toBeGreaterThanOrEqual(
      baseline.aggregate.p50DurationMs,
    );

    // Regression alert thresholds: +35% cost -> warn; +45% latency -> warn; +70% -> block
    expect(
      evaluateRegressionAlerts({
        currentCostUsd: 1.35,
        currentP95Ms: 1000,
        baselineCostUsd: 1.0,
        baselineP95Ms: 1000,
      }).costRegressionAlert,
    ).toBe('warn');

    expect(
      evaluateRegressionAlerts({
        currentCostUsd: 1.0,
        currentP95Ms: 1450,
        baselineCostUsd: 1.0,
        baselineP95Ms: 1000,
      }).costRegressionAlert,
    ).toBe('warn');

    expect(
      evaluateRegressionAlerts({
        currentCostUsd: 1.7,
        currentP95Ms: 1000,
        baselineCostUsd: 1.0,
        baselineP95Ms: 1000,
      }).costRegressionAlert,
    ).toBe('block');
  });
});
