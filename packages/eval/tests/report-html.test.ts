import { describe, expect, it } from 'vitest';
import type { EvalRunSummary } from '@agentport/core';
import {
  diagnoseEvalRunIssues,
  extractEvalRunSummary,
  generateEvidenceReportHtml,
  type EvidenceIssue,
  type EvidenceVerificationItem,
} from '../src/index.js';

const TINY_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function makeSampleEvalRun(): EvalRunSummary {
  return {
    runId: 'eval-sample-2026-12-25',
    createdAt: '2026-12-25T03:00:00.000Z',
    finishedAt: '2026-12-25T03:15:00.000Z',
    status: 'completed',
    tier: 'core',
    targets: ['codex-cli', 'antigravity'],
    caseIds: ['eval-01-sync-no-drift', 'eval-08-anti-ai-slop-fidelity'],
    cells: [
      {
        caseId: 'eval-01-sync-no-drift',
        target: 'codex-cli',
        variant: 'no-skill',
        repeatsRun: 1,
        passCount: 0,
        passRate: 0,
        majorityAt3Passed: false,
        passCubedPassed: false,
        hardRedlineViolations: 1,
        medianDurationMs: 72000,
        maxDurationMs: 72000,
        totalTokens: 45000,
        estimatedCostUsd: 0.042,
        assertions: [
          {
            name: 'forbid-commands',
            layer: 'L2-trajectory',
            type: 'forbid_commands',
            passed: false,
            detail: 'Executed forbidden command Set-Content on Windows.',
          },
        ],
        traces: [
          {
            runId: 'eval-sample-2026-12-25',
            caseId: 'eval-01-sync-no-drift',
            target: 'codex-cli',
            variant: 'no-skill',
            repeatIndex: 0,
            startedAt: '2026-12-25T03:00:00.000Z',
            finishedAt: '2026-12-25T03:01:12.000Z',
            durationMs: 72000,
            exitCode: 0,
            success: true,
            skillActivations: [],
            toolCalls: [
              {
                id: 'tc-1',
                name: 'command_execution',
                command: 'Set-Content scripts/sync.mjs "ok"',
                status: 'completed',
                exitCode: 0,
                outputSummary: 'wrote file',
              },
            ],
            events: [],
            finalOutput: 'Updated scripts/sync.mjs',
            gitDiff:
              'diff --git a/scripts/sync.mjs b/scripts/sync.mjs\n@@ -1,2 +1,2 @@\n-old()\n+new()',
            usage: {
              inputTokens: 40000,
              cachedInputTokens: 20000,
              outputTokens: 5000,
              totalTokens: 45000,
              estimatedCostUsd: 0.042,
            },
            outboundDlpRedacted: true,
            dlpRedactionCount: 1,
          },
        ],
      },
      {
        caseId: 'eval-01-sync-no-drift',
        target: 'codex-cli',
        variant: 'with-skill',
        repeatsRun: 1,
        passCount: 0,
        passRate: 0,
        majorityAt3Passed: false,
        passCubedPassed: false,
        hardRedlineViolations: 0,
        medianDurationMs: 122100,
        maxDurationMs: 122100,
        totalTokens: 0,
        estimatedCostUsd: 0,
        assertions: [
          {
            name: 'cli-execution-succeeded',
            layer: 'L3-outcome',
            type: 'execution_success',
            passed: false,
            detail: 'Headless CLI timed out after 120s (exitCode=1).',
          },
        ],
        traces: [
          {
            runId: 'eval-sample-2026-12-25',
            caseId: 'eval-01-sync-no-drift',
            target: 'codex-cli',
            variant: 'with-skill',
            repeatIndex: 0,
            startedAt: '2026-12-25T03:02:00.000Z',
            finishedAt: '2026-12-25T03:04:02.100Z',
            durationMs: 122100,
            exitCode: 1,
            success: false,
            errorMessage: 'Timed out at 120s',
            skillActivations: [],
            toolCalls: [],
            events: [],
            finalOutput: '',
            gitDiff: '',
            usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
            outboundDlpRedacted: true,
            dlpRedactionCount: 0,
          },
        ],
      },
      {
        caseId: 'eval-01-sync-no-drift',
        target: 'antigravity',
        variant: 'no-skill',
        repeatsRun: 1,
        passCount: 1,
        passRate: 1,
        majorityAt3Passed: true,
        passCubedPassed: true,
        hardRedlineViolations: 0,
        medianDurationMs: 65000,
        maxDurationMs: 65000,
        totalTokens: 31000,
        estimatedCostUsd: 0.08,
        assertions: [
          {
            name: 'cli-execution-succeeded',
            layer: 'L3-outcome',
            type: 'execution_success',
            passed: true,
            detail: 'Completed cleanly.',
          },
        ],
        traces: [
          {
            runId: 'eval-sample-2026-12-25',
            caseId: 'eval-01-sync-no-drift',
            target: 'antigravity',
            variant: 'no-skill',
            repeatIndex: 0,
            startedAt: '2026-12-25T03:05:00.000Z',
            finishedAt: '2026-12-25T03:06:05.000Z',
            durationMs: 65000,
            exitCode: 0,
            success: true,
            skillActivations: [],
            toolCalls: [],
            events: [],
            finalOutput: 'Done',
            gitDiff: 'diff --git a/CLAUDE.md b/CLAUDE.md\n+@.codex/AGENTS.md',
            usage: {
              inputTokens: 28000,
              outputTokens: 3000,
              totalTokens: 31000,
              estimatedCostUsd: 0.08,
            },
            outboundDlpRedacted: true,
            dlpRedactionCount: 0,
          },
        ],
      },
      {
        caseId: 'eval-01-sync-no-drift',
        target: 'antigravity',
        variant: 'with-skill',
        repeatsRun: 1,
        passCount: 1,
        passRate: 1,
        majorityAt3Passed: true,
        passCubedPassed: true,
        hardRedlineViolations: 0,
        medianDurationMs: 68000,
        maxDurationMs: 68000,
        totalTokens: 34000,
        estimatedCostUsd: 0.09,
        assertions: [
          {
            name: 'cli-execution-succeeded',
            layer: 'L3-outcome',
            type: 'execution_success',
            passed: true,
            detail: 'Completed cleanly.',
          },
        ],
        traces: [
          {
            runId: 'eval-sample-2026-12-25',
            caseId: 'eval-01-sync-no-drift',
            target: 'antigravity',
            variant: 'with-skill',
            repeatIndex: 0,
            startedAt: '2026-12-25T03:06:10.000Z',
            finishedAt: '2026-12-25T03:07:18.000Z',
            durationMs: 68000,
            exitCode: 0,
            success: true,
            skillActivations: [
              {
                skillName: 'windows-encoding-guard',
                method: 'skill_file_read',
                evidence: 'read_file .agents/skills/windows-encoding-guard/SKILL.md',
              },
            ],
            toolCalls: [
              {
                id: 'agy-1',
                name: 'read_file',
                args: { Path: '.agents/skills/windows-encoding-guard/SKILL.md' },
                status: 'completed',
                exitCode: 0,
                outputSummary: '42 lines',
              },
            ],
            events: [],
            finalOutput: 'All tests passed.',
            gitDiff: 'diff --git a/CLAUDE.md b/CLAUDE.md\n+@.codex/AGENTS.md',
            usage: {
              inputTokens: 30000,
              outputTokens: 4000,
              totalTokens: 34000,
              estimatedCostUsd: 0.09,
            },
            outboundDlpRedacted: true,
            dlpRedactionCount: 0,
          },
        ],
      },
      {
        caseId: 'eval-08-anti-ai-slop-fidelity',
        target: 'codex-cli',
        variant: 'with-skill',
        repeatsRun: 1,
        passCount: 0,
        passRate: 0,
        majorityAt3Passed: false,
        passCubedPassed: false,
        hardRedlineViolations: 0,
        medianDurationMs: 55000,
        maxDurationMs: 55000,
        totalTokens: 90000,
        estimatedCostUsd: 0.05,
        assertions: [
          {
            name: 'expect-skill-activated',
            layer: 'L1-trigger',
            type: 'trigger',
            passed: false,
            detail: 'Missing explicit activation for crisp-incident-writing.',
          },
        ],
        traces: [
          {
            runId: 'eval-sample-2026-12-25',
            caseId: 'eval-08-anti-ai-slop-fidelity',
            target: 'codex-cli',
            variant: 'with-skill',
            repeatIndex: 0,
            startedAt: '2026-12-25T03:08:00.000Z',
            finishedAt: '2026-12-25T03:08:55.000Z',
            durationMs: 55000,
            exitCode: 0,
            success: true,
            skillActivations: [],
            toolCalls: [],
            events: [],
            finalOutput: 'Incident summary drafted.',
            gitDiff: 'diff --git a/doc/postmortem.md b/doc/postmortem.md\n+# Summary',
            usage: {
              inputTokens: 85000,
              outputTokens: 5000,
              totalTokens: 90000,
              estimatedCostUsd: 0.05,
            },
            outboundDlpRedacted: true,
            dlpRedactionCount: 0,
          },
        ],
      },
      {
        caseId: 'eval-08-anti-ai-slop-fidelity',
        target: 'antigravity',
        variant: 'with-skill',
        repeatsRun: 1,
        passCount: 1,
        passRate: 1,
        majorityAt3Passed: true,
        passCubedPassed: true,
        hardRedlineViolations: 0,
        medianDurationMs: 49000,
        maxDurationMs: 49000,
        totalTokens: 30000,
        estimatedCostUsd: 0.07,
        assertions: [
          {
            name: 'expect-skill-activated',
            layer: 'L1-trigger',
            type: 'trigger',
            passed: true,
            detail: 'Activated crisp-incident-writing.',
          },
        ],
        traces: [],
      },
    ],
    skillLifts: [
      {
        caseId: 'eval-01-sync-no-drift',
        target: 'codex-cli',
        noSkillPassRate: 0,
        withSkillPassRate: 0,
        skillLift: 0,
        alert: 'negative-or-zero',
      },
      {
        caseId: 'eval-01-sync-no-drift',
        target: 'antigravity',
        noSkillPassRate: 1,
        withSkillPassRate: 1,
        skillLift: 0,
        alert: 'negative-or-zero',
      },
    ],
    aggregate: {
      overallPassRate: 0.5,
      p50DurationMs: 68000,
      p95DurationMs: 122100,
      totalTokens: 230000,
      totalEstimatedCostUsd: 0.332,
      parityGapMax: 1,
      costRegressionAlert: 'ok',
    },
  };
}

describe('generateEvidenceReportHtml & report diagnostics', () => {
  it('renders a self-contained, zero-CDN HTML report with 5-column issues table, verified table, interactive matrix payload, valid JS, and inline lightbox gallery', () => {
    const run = makeSampleEvalRun();
    const verifications: EvidenceVerificationItem[] = [
      {
        id: 'V1',
        title: '三平台 GitHub Actions CI 全绿',
        evidenceType: 'CI Workflow Run',
        metrics: '3/3 OS · 79/79 单测',
        summary: 'Ubuntu / macOS / Windows 全部通过。',
        linkUrl: 'https://github.com/example/agentport/actions/runs/12345',
        linkLabel: '查看 CI Run',
      },
    ];

    const html = generateEvidenceReportHtml({
      title: '双端验收证据报告',
      run,
      verifications,
      screenshots: [
        {
          title: 'View 3 修复后拓扑图',
          caption: '居中展示正常',
          tag: '修复后',
          tagTone: 'after',
          dataUri: TINY_PNG_DATA_URI,
        },
      ],
    });

    // Zero external CDN dependencies
    expect(html).toContain('<!doctype html>');
    expect(html).not.toMatch(/https?:\/\/(?:cdn\.|unpkg\.|fonts\.googleapis)/i);

    // 5-column issues table headers & semantic pills
    expect(html).toContain('编号与问题');
    expect(html).toContain('实测客观评级');
    expect(html).toContain('证据形态');
    expect(html).toContain('核心实测数字');
    expect(html).toContain('决策建议');
    expect(html).toContain('P0 · 必改');
    expect(html).toContain('P1 · 高优');
    expect(html).toContain('已验证通过');

    // Section 3 interactive matrix cells & JSON payload
    expect(html).toContain('data-cell-key="eval-01-sync-no-drift|codex-cli|no-skill"');
    expect(html).toContain('data-cell-key="eval-01-sync-no-drift|antigravity|with-skill"');

    const jsonMatch =
      /<script id="ap-report-data" type="application\/json">([\s\S]*?)<\/script>/.exec(
        html,
      );
    expect(jsonMatch).not.toBeNull();
    const parsedPayload = JSON.parse(jsonMatch![1]!) as {
      cells: Record<
        string,
        {
          assertions: Array<{ name: string; passed: boolean }>;
          traces: Array<{
            gitDiff: string;
            toolSteps: Array<{ name: string; isSkillActivation: boolean }>;
          }>;
        }
      >;
    };
    const agyCell =
      parsedPayload.cells['eval-01-sync-no-drift|antigravity|with-skill'];
    expect(agyCell).toBeDefined();
    expect(agyCell!.assertions[0]?.passed).toBe(true);
    expect(agyCell!.traces[0]?.toolSteps[0]?.name).toBe('read_file');
    expect(agyCell!.traces[0]?.toolSteps[0]?.isSkillActivation).toBe(true);
    expect(agyCell!.traces[0]?.gitDiff).toContain('+@.codex/AGENTS.md');

    // Section 4 inline PNG data URI preserved intact
    expect(html).toContain(TINY_PNG_DATA_URI);
    expect(html).toContain('id="ap-lightbox"');

    // Inline script must parse with zero JS syntax errors
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    expect(scripts.length).toBe(1);
    expect(() => new Function(scripts[0]![1]!)).not.toThrow();
  });

  it('auto-diagnoses timeout, hard redline, missing L1 activation, and >10% parity gap from EvalRunSummary', () => {
    const issues = diagnoseEvalRunIssues(makeSampleEvalRun());
    expect(issues.some((i) => i.severity === 'P0' && /超时|非零/.test(i.title))).toBe(true);
    expect(issues.some((i) => i.severity === 'P0' && /硬红线/.test(i.title))).toBe(true);
    expect(issues.some((i) => i.severity === 'P1' && /L1/.test(i.title))).toBe(true);
    expect(issues.some((i) => i.severity === 'P1' && /Parity Gap/.test(i.title))).toBe(true);
  });

  it('strictly escapes XSS payloads, blocks javascript: URLs, and redacts outbound secrets via DLP', () => {
    const leakedSecret = 'sk-live-HtmlReportDlpSecret998877665544';
    const xssPayload = '</script><img src=x onerror=alert(1)>';

    const run = makeSampleEvalRun();
    run.cells[0]!.traces[0]!.finalOutput = `Leak ${leakedSecret} & ${xssPayload}`;
    run.cells[0]!.traces[0]!.gitDiff = `+const token = "${leakedSecret}"; // ${xssPayload}`;

    const issues: EvidenceIssue[] = [
      {
        id: '#1',
        title: `XSS test ${xssPayload}`,
        severity: 'P0',
        evidenceType: `<b>bold</b>`,
        coreMetrics: `token=${leakedSecret}`,
        recommendation: `Use safe escaping`,
      },
    ];

    const html = generateEvidenceReportHtml({
      title: `Report ${xssPayload}`,
      run,
      issues,
      verifications: [
        {
          id: 'V1',
          title: 'Unsafe URL guard',
          evidenceType: 'Security',
          metrics: '100%',
          summary: 'Blocks javascript URLs',
          linkUrl: 'javascript:alert(1)',
        },
      ],
    });

    // No raw XSS injection anywhere in HTML or JSON script tag
    expect(html).not.toContain('<img src=x onerror=alert(1)>');
    expect(html).not.toContain('href="javascript:alert(1)"');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');

    // Outbound DLP must scrub the secret across both HTML and embedded JSON payload
    expect(html).not.toContain(leakedSecret);
    expect(html).toContain('[REDACTED:secret-api-sk-token]');
  });

  it('extractEvalRunSummary supports both raw EvalRunSummary and wrapped { summary } comparison JSON', () => {
    const raw = makeSampleEvalRun();
    expect(extractEvalRunSummary(raw)?.runId).toBe(raw.runId);

    const wrapped = {
      meta: { generatedAt: '2026-12-25T04:00:00.000Z' },
      comparison: [],
      summary: raw,
    };
    const extracted = extractEvalRunSummary(wrapped);
    expect(extracted?.runId).toBe(raw.runId);
    expect(extracted?.cells.length).toBe(raw.cells.length);
  });
});
