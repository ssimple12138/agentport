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

  it('renders CNB multi-tab layout with video chapters, red/green comparisons, native <dialog>, chapter-0 SVGs, unique IDs, and zero AI buzzwords/em-dashes', () => {
    const run = makeSampleEvalRun();
    const html = generateEvidenceReportHtml({
      title: '跨端迁移验收与待决汇报',
      subtitle: 'Windows 11 本机实测 · 2026-12-25',
      summaryBox: {
        lead: '一句话结论',
        tone: 'info',
        text: 'Antigravity 带技能 5 题全过，Codex 目前通过 1 题，还有 2 件事等你拍板。',
      },
      run,
      autoDiagnose: false,
      videos: [
        {
          id: 'live-demo',
          title: '34 秒真机操作录屏',
          src: './agentport-live-walkthrough.mp4',
          durationLabel: '34 秒',
          specsLabel: '1280×800 · H.264',
          chapters: [
            { timeLabel: '0:03', seconds: 3, title: '资产扫描', description: '实时红黄告警' },
            { timeLabel: '0:15', seconds: 15, title: '跨端同步', description: '降级拓扑图与并排对比' },
          ],
        },
        {
          id: 'unsafe-video',
          title: '非法视频外链应被拦截',
          src: 'https://cdn.example.com/evil.mp4',
        },
      ],
      comparisons: [
        {
          id: 'cmp-sync',
          title: '跨端同步页修前与修后',
          before: {
            label: '原来',
            caption: '点击后整页白屏崩溃。',
            dataUri: TINY_PNG_DATA_URI,
          },
          after: {
            label: '现在',
            caption: '11 节点降级拓扑图与并排对比正常展示。',
            dataUri: TINY_PNG_DATA_URI,
          },
        },
      ],
      pendingDecisions: [
        {
          title: '是否立刻给 Codex 补命令拦截钩子',
          context: '只靠文字规则拦不住 Windows 惯性写入命令。',
          recommendation: '优先补齐拦截钩子并重跑 7 道核心题。',
          ifDisagree: '后续切去 Codex 写中文文件时仍可能出现乱码。',
          options: [
            {
              label: '方案 A：补齐拦截钩子并重跑',
              recommended: true,
              whatHappens: '违规命令在执行前即被挡回并自纠。',
              costOrTradeoff: '新增约半天适配与回归时间。',
            },
            {
              label: '方案 B：维持现状暂不动',
              whatHappens: '仅靠文案提示，无法保证硬拦截。',
              costOrTradeoff: '零开发成本，但存在编码回归风险。',
            },
          ],
        },
      ],
      issues: [
        {
          id: '#1',
          title: 'Codex 在两道复杂题上超过 120 秒被中途强杀',
          severity: 'P0',
          evidenceType: '无头运行退出日志',
          coreMetrics: '2 题超时（122.3 秒）',
          recommendation: '把超时上限调回 180 秒并开启项目信任。',
          ifDisagree: '两道多步骤题无法完整跑完。',
          linkedCell: {
            caseId: 'eval-01-sync-no-drift',
            target: 'codex-cli',
            variant: 'with-skill',
          },
        },
      ],
      coverageBoundaries: [
        {
          scope: 'Antigravity 真机 5 核心题',
          level: 'real-run',
          detail: '5/5 全过，完整轨迹与 diff 已存档。',
        },
        {
          scope: 'Claude Code 真机实跑',
          level: 'unverified',
          detail: '本机账号登录已过期，暂未跑真机。',
        },
      ],
      deferredItems: [
        {
          item: '旧版 Gemini 命令行兼容',
          whyUntouched: '本机未安装且已列为旧版兼容。',
          whenToRevisit: '有人明确需要旧版时再看。',
        },
      ],
      autonomousDecisions: [
        {
          tier: 'L2',
          decision: '把 20 次详细交互表收进后置技术明细标签页',
          basis: '保证首屏 10 秒看懂结论与视频。',
          rollbackCost: '改回单页铺开仅需调整 1 个模板函数。',
        },
      ],
      changedFiles: [
        { file: 'packages/eval/src/report-html.ts', summary: '升级为多标签易懂风格单文件 HTML 报告生成器' },
      ],
    });

    // CNB warm aesthetic + multi-tab roles + native <dialog>
    expect(html).toContain('#f4f5f1');
    expect(html).toContain('max-width: 1120px');
    expect(html).toContain('role="tablist"');
    expect(html).toContain('一眼看懂：结果、视频与待决');
    expect(html).toContain('第 0 章 基础概念（多图少字）');
    expect(html).toContain('技术明细（原始运行、轨迹与代码）');
    expect(html).toContain('<dialog id="ap-lightbox"');

    // Video block with safe relative src & chapters; external http video blocked
    expect(html).toContain('<video id="live-demo-player" controls');
    expect(html).toContain('src="./agentport-live-walkthrough.mp4"');
    expect(html).toContain('data-seek-sec="15"');
    expect(html).not.toContain('https://cdn.example.com/evil.mp4');

    // Side-by-side red/green comparisons & honest sections
    expect(html).toContain('cmp-figure cmp-before');
    expect(html).toContain('cmp-figure cmp-after');
    expect(html).toContain('验证到什么程度 / 还没覆盖');
    expect(html).toContain('这次没动，等你以后定');
    expect(html).toContain('本轮自主决策日志（L1 / L2 没打扰你）');
    expect(html).toContain('只需你拍板的 1 件事');

    // Built-in Chapter 0 inline SVGs
    expect(html).toContain('4 层验证证据可信度金字塔');
    expect(html).toContain('录屏、项目自检与跨端对照三件套分工图');

    // Unique DOM id check & zero broken internal #anchors
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    const idSet = new Set(ids);
    const brokenAnchors = [...html.matchAll(/href="#([^"]+)"/g)]
      .map((m) => m[1]!)
      .filter((a) => !idSet.has(a));
    expect(brokenAnchors).toEqual([]);

    // Zero Chinese em-dash and zero AI buzzwords in generated Chinese narrative
    const visibleHtml = html.replace(/<script\b[\s\S]*?<\/script>/gi, '');
    expect(visibleHtml).not.toContain('——');
    expect(visibleHtml).not.toMatch(/赋能|抓手|闭环|底层逻辑|颗粒度|全方位|矩阵|范式/);

    // Inline script parses cleanly
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    expect(scripts.length).toBe(1);
    expect(() => new Function(scripts[0]![1]!)).not.toThrow();
  });

  it('sanitizes custom inline SVG in conceptTab against script injection and inline event handlers', () => {
    const html = generateEvidenceReportHtml({
      title: 'SVG 安全测试',
      conceptTab: {
        diagrams: [
          {
            title: '自定义图',
            svgMarkup:
              '<svg viewBox="0 0 100 100"><script>alert(1)</script><rect width="50" height="50" onclick="alert(2)" /></svg>',
          },
        ],
      },
    });
    expect(html).toContain('<rect width="50" height="50"');
    expect(html).not.toContain('alert(1)');
    expect(html).not.toContain('onclick=');
  });
});
