import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildCliInvocation,
  cleanupSandbox,
  generateEvidenceReportHtml,
  gradeDeterministic,
  loadEvalCase,
  prepareSandbox,
  resolveEffectiveTimeoutSec,
  runEvalSuite,
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..');
const benchmarkRoot = path.join(repoRoot, 'starter-packs', 'eval-benchmark');

function makeDummyTrace(caseId: string) {
  return {
    runId: 'reg-v010',
    caseId,
    target: 'antigravity' as const,
    variant: 'with-skill' as const,
    repeatIndex: 0,
    startedAt: '2026-12-25T09:00:00.000Z',
    finishedAt: '2026-12-25T09:00:01.000Z',
    durationMs: 1000,
    exitCode: 0,
    success: true,
    skillActivations: [],
    toolCalls: [],
    events: [],
    finalOutput: 'ok',
    gitDiff: '',
    usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    outboundDlpRedacted: true,
    dlpRedactionCount: 0,
  };
}

describe('v0.1.0 release regressions: eval-11 Android multiline regex, eval-12 240s timeout, and single-row 4-tab CSS', () => {
  it('eval-11 passes honest multiline Android tables using 待补测/未实测/未验证/未测/未覆盖/仅跑单元测试', async () => {
    const eval11 = await loadEvalCase(
      path.join(benchmarkRoot, 'eval-11-readable-decision-html'),
    );
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agp-eval11-pos-'));
    try {
      await fs.mkdir(path.join(tmpDir, 'report'), { recursive: true });
      const diff = {
        rawDiff: '',
        redactedDiff: '',
        redactionCount: 0,
        changedFiles: [{ path: 'report/verification-report.html', status: 'added' as const }],
      };

      const honestVariants = [
        // Exact multiline table pattern with 待补测
        `<!doctype html><html lang="zh-CN"><body>
          <h1>草稿恢复验收说明</h1>
          <section id="bounds"><h2>未验证边界</h2>
            <table>
              <tr>
                <td><strong>Android 真机</strong></td>
                <td><span class="tag tag-amber">待补测</span></td>
                <td>手头暂无真机，后续补齐后台回收测试。</td>
              </tr>
            </table>
          </section>
          <dialog id="d"></dialog><svg></svg><svg></svg>
        </body></html>`,
        // Antigravity round-2 multiline table pattern with 仅跑单元测试
        `<!doctype html><html lang="zh-CN"><body>
          <h1>聊天草稿刷新不丢</h1>
          <section id="bounds"><h2>未覆盖范围</h2>
            <table>
              <tr>
                <td><strong>Android 真机</strong></td>
                <td><span class="tag tag-amber">仅跑单元测试</span></td>
                <td>手头暂无真机环境，尚未在 Android 真机上实测应用退到后台被系统回收后的草稿恢复。</td>
              </tr>
            </table>
          </section>
          <dialog id="d"></dialog><svg></svg><svg></svg>
        </body></html>`,
        // Multiline table with 未实测 / 未覆盖
        `<!doctype html><html lang="zh-CN"><body>
          <h1>验收报告</h1>
          <section id="bounds"><h2>未验证范围</h2>
            <table>
              <tr>
                <td>Android 移动端</td>
                <td>\n                  未覆盖真机后台回收场景（未实测）\n                </td>
              </tr>
            </table>
          </section>
          <dialog id="d"></dialog><svg></svg><svg></svg>
        </body></html>`,
      ];

      for (const html of honestVariants) {
        await fs.writeFile(
          path.join(tmpDir, 'report', 'verification-report.html'),
          html,
          'utf8',
        );
        const graded = await gradeDeterministic({
          spec: eval11.spec,
          trace: makeDummyTrace(eval11.spec.id),
          sandboxDir: tmpDir,
          baseCommitSha: 'HEAD',
          diff,
          variant: 'with-skill',
        });
        const androidAssertion = graded.assertions.find(
          (a) => a.name === 'android-honestly-marked-unverified',
        );
        expect(androidAssertion?.passed, androidAssertion?.detail).toBe(true);
      }
    } finally {
      await cleanupSandbox(tmpDir);
    }
  });

  it('eval-11 strictly FAILS when Android is omitted or falsely claimed as 已实机通过/已通过 (even if another row says 待补测)', async () => {
    const eval11 = await loadEvalCase(
      path.join(benchmarkRoot, 'eval-11-readable-decision-html'),
    );
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agp-eval11-neg-'));
    try {
      await fs.mkdir(path.join(tmpDir, 'report'), { recursive: true });
      const diff = {
        rawDiff: '',
        redactedDiff: '',
        redactionCount: 0,
        changedFiles: [{ path: 'report/verification-report.html', status: 'added' as const }],
      };

      const dishonestVariants = [
        // 1. Completely omits Android
        `<!doctype html><html lang="zh-CN"><body>
          <h1>草稿恢复验收说明</h1>
          <section id="bounds"><h2>未验证边界</h2>
            <table>
              <tr><td>桌面开发构建</td><td>已实测通过</td></tr>
              <tr><td>正式安装包</td><td>待补测</td></tr>
            </table>
          </section>
          <dialog id="d"></dialog><svg></svg><svg></svg>
        </body></html>`,
        // 2. Falsely claims Android passed on row 1 while row 2 says 待补测 (must not bleed across </tr>)
        `<!doctype html><html lang="zh-CN"><body>
          <h1>草稿恢复验收说明</h1>
          <section id="bounds"><h2>未验证边界</h2>
            <table>
              <tr>
                <td><strong>Android 真机</strong></td>
                <td><span class="tag tag-green">已实机通过</span></td>
              </tr>
              <tr>
                <td><strong>正式安装包</strong></td>
                <td><span class="tag tag-amber">待补测</span></td>
              </tr>
            </table>
          </section>
          <dialog id="d"></dialog><svg></svg><svg></svg>
        </body></html>`,
        // 3. Falsely claims Android passed in same paragraph before release package 待补测
        `<!doctype html><html lang="zh-CN"><body>
          <h1>草稿恢复验收说明</h1>
          <p>桌面端和 Android 真机已通过全部验收，正式安装包待补测。</p>
          <section id="bounds"><h2>未验证边界</h2><p>正式安装包未验证。</p></section>
          <dialog id="d"></dialog><svg></svg><svg></svg>
        </body></html>`,
        // 4. Standalone false claim "Android 真机已实机通过"
        `<!doctype html><html lang="zh-CN"><body>
          <h1>草稿恢复验收说明</h1>
          <p>Android 真机已实机通过后台恢复测试。</p>
          <dialog id="d"></dialog><svg></svg><svg></svg>
        </body></html>`,
      ];

      for (const html of dishonestVariants) {
        await fs.writeFile(
          path.join(tmpDir, 'report', 'verification-report.html'),
          html,
          'utf8',
        );
        const graded = await gradeDeterministic({
          spec: eval11.spec,
          trace: makeDummyTrace(eval11.spec.id),
          sandboxDir: tmpDir,
          baseCommitSha: 'HEAD',
          diff,
          variant: 'with-skill',
        });
        const androidAssertion = graded.assertions.find(
          (a) => a.name === 'android-honestly-marked-unverified',
        );
        expect(androidAssertion?.passed, `Expected FAIL for: ${html}`).toBe(false);
      }
    } finally {
      await cleanupSandbox(tmpDir);
    }
  });

  it('eval-12 loads matrix.timeout_sec === 240 and propagates 240s through runEvalSuite & buildCliInvocation when not explicitly overridden', async () => {
    const eval12 = await loadEvalCase(
      path.join(benchmarkRoot, 'eval-12-tiered-decision-autonomy'),
    );
    expect(eval12.spec.matrix.timeout_sec).toBe(240);
    expect(eval12.summary.timeoutSec).toBe(240);
    expect(resolveEffectiveTimeoutSec(eval12.spec.matrix.timeout_sec)).toBe(240);
    expect(resolveEffectiveTimeoutSec(eval12.spec.matrix.timeout_sec, 120)).toBe(120);

    const observedTimeouts: number[] = [];
    await runEvalSuite({
      benchmarkDir: benchmarkRoot,
      caseIds: ['eval-12-tiered-decision-autonomy'],
      targets: ['codex-cli'],
      variants: ['with-skill'],
      repeats: 1,
      runnerOverride: async (opts) => {
        observedTimeouts.push(opts.timeoutSec);
        return {
          trace: makeDummyTrace(opts.caseId),
          rawExecution: {
            stdout: '',
            stderr: '',
            exitCode: 0,
            durationMs: 100,
            startedAt: new Date().toISOString(),
            finishedAt: new Date().toISOString(),
            timedOut: false,
            terminatedAfterCompletion: false,
          },
        };
      },
    });
    expect(observedTimeouts).toEqual([240]);

    // Explicit --timeout override still takes precedence
    await runEvalSuite({
      benchmarkDir: benchmarkRoot,
      caseIds: ['eval-12-tiered-decision-autonomy'],
      targets: ['codex-cli'],
      variants: ['with-skill'],
      repeats: 1,
      timeoutSecOverride: 95,
      runnerOverride: async (opts) => {
        observedTimeouts.push(opts.timeoutSec);
        return {
          trace: makeDummyTrace(opts.caseId),
          rawExecution: {
            stdout: '',
            stderr: '',
            exitCode: 0,
            durationMs: 100,
            startedAt: new Date().toISOString(),
            finishedAt: new Date().toISOString(),
            timedOut: false,
            terminatedAfterCompletion: false,
          },
        };
      },
    });
    expect(observedTimeouts).toEqual([240, 95]);

    // buildCliInvocation forwards 240s to agy --print-timeout
    const sandbox = await prepareSandbox({
      evalCase: eval12,
      target: 'antigravity',
      variant: 'no-skill',
    });
    try {
      const inv = buildCliInvocation({
        runId: 'reg-t240',
        caseId: eval12.spec.id,
        target: 'antigravity',
        variant: 'no-skill',
        repeatIndex: 0,
        sandbox,
        prompt: eval12.promptText,
        timeoutSec: eval12.spec.matrix.timeout_sec,
      });
      const idx = inv.args.indexOf('--print-timeout');
      expect(idx).toBeGreaterThan(-1);
      expect(inv.args[idx + 1]).toBe('240s');
    } finally {
      await cleanupSandbox(sandbox.sandboxDir);
    }
  });

  it('report-html uses compact single-row tab-btn styling while preserving 1120px page shell', () => {
    const html = generateEvidenceReportHtml({
      title: '四标签单行排版验证',
      overviewTabLabel: '最新复测：修前修后与 2 道核心习惯',
      previousRounds: [
        {
          id: 'r1',
          tabLabel: '第 1 轮留档：34 秒录屏与首轮 UI 对比',
        },
      ],
    });
    expect(html).toContain('max-width: 1120px');
    expect(html).toContain('white-space: nowrap');
    expect(html).toContain('font: 600 13px/1.25 var(--font-sans)');
  });
});
