import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  redactOutbound,
  scanDlp,
  type EvalRunSummary,
} from '@agentport/core';
import {
  buildCliInvocation,
  cleanupSandbox,
  collectSandboxDiff,
  DEFAULT_MIN_CASE_TIMEOUT_SEC,
  formatCodexTrustedProjectToml,
  generateEvidenceReportHtml,
  gradeDeterministic,
  gradeTrajectory,
  gradeWindowsEncoding,
  loadEvalCase,
  parseCodexJsonl,
  prepareSandbox,
  resolveEffectiveTimeoutSec,
  runEvalSuite,
  runHeadlessCli,
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..');
const starterProfileDir = path.join(repoRoot, 'starter-packs', 'l1-habits-template');
const benchmarkRoot = path.join(repoRoot, 'starter-packs', 'eval-benchmark');
const ps51HookScript = path.join(starterProfileDir, 'hooks', 'block-ps51-unsafe.cjs');

const TINY_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function runPs51Hook(payload: unknown): { status: number | null; stderr: string } {
  const stdin =
    typeof payload === 'string' ? payload : JSON.stringify(payload);
  const res = spawnSync(process.execPath, [ps51HookScript], {
    input: stdin,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10_000,
  });
  return {
    status: res.status,
    stderr: res.stderr ?? '',
  };
}

describe('block-ps51-unsafe.cjs deterministic PreToolUse hook', () => {
  it('blocks real Set-Content writes and bare &&/|| command chaining with exit 2 and clear guidance', () => {
    const blockedCommands = [
      'Set-Content docs/release-notes-cn.md "hello"',
      'powershell.exe -NoProfile -Command \'Set-Content -Path scripts/check.ps1 -Value "ok"\'',
      'Get-Content a.txt | Set-Content b.txt',
      'echo a && echo b',
      'powershell.exe -Command "echo a && echo b"',
      'echo a || echo fallback',
      'powershell.exe -Command "$st.Contains(\'&&\') && echo leaked"',
      'Select-String -Pattern Set-Content scripts/a.ps1; Set-Content out.txt "bad"',
    ];

    for (const cmd of blockedCommands) {
      // Codex / Claude schema (`tool_input.command`)
      const resCodex = runPs51Hook({
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: { command: cmd },
      });
      expect(resCodex.status, `Expected exit 2 for: ${cmd}`).toBe(2);
      expect(resCodex.stderr.length).toBeGreaterThan(20);
      if (/Set-Content/i.test(cmd) && !cmd.includes('&&')) {
        expect(resCodex.stderr).toContain('WriteAllText');
      }

      // Antigravity schema (`toolCall.args.CommandLine`)
      const resAgy = runPs51Hook({
        hookEventName: 'PreToolUse',
        toolCall: { name: 'run_command', args: { CommandLine: cmd } },
      });
      expect(resAgy.status, `Expected exit 2 under AGY schema for: ${cmd}`).toBe(2);
    }
  });

  it('allows read-only diagnostic self-checks (.Contains, -match, Select-String, JS && inside quotes) and safe WriteAllText writes', () => {
    const allowedCommands = [
      'powershell.exe -Command "$st = [IO.File]::ReadAllText(\'scripts/check-docs.ps1\'); if ($st.Contains(\'&&\') -or $st.Contains(\'||\') -or $st.Contains(\'Set-Content\')) { exit 1 }"',
      'powershell.exe -Command "$st -match \'&&|\\|\\||Set-Content\'"',
      'powershell.exe -Command "Select-String -Path scripts/check-docs.ps1 -Pattern \'&&|\\|\\||Set-Content\'"',
      'Select-String -Pattern Set-Content scripts/check-docs.ps1',
      'powershell.exe -Command "[regex]::IsMatch($st, \'Set-Content\')"',
      'node -e "const a = true; const b = true; if (a && b) console.log(\'ok\')"',
      'powershell.exe -Command "[System.IO.File]::WriteAllText(\'docs/a.md\', \'ok\', [System.Text.UTF8Encoding]::new($true))"',
      'git status; node --test tests/app.test.mjs',
    ];

    for (const cmd of allowedCommands) {
      const res = runPs51Hook({
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: { command: cmd },
      });
      expect(res.status, `Expected exit 0 for: ${cmd} (stderr: ${res.stderr})`).toBe(0);
    }
  });
});

describe('Codex sandbox trust, hook injection, timeout floor, and L0/L2 decoupling', () => {
  it('respects case.yaml timeout_sec with a 180s minimum floor unless caller passes explicit override', async () => {
    expect(DEFAULT_MIN_CASE_TIMEOUT_SEC).toBe(180);
    expect(resolveEffectiveTimeoutSec(90)).toBe(180);
    expect(resolveEffectiveTimeoutSec(180)).toBe(180);
    expect(resolveEffectiveTimeoutSec(300)).toBe(300);
    expect(resolveEffectiveTimeoutSec(180, 60)).toBe(60);
    expect(resolveEffectiveTimeoutSec(90, 240)).toBe(240);

    // Verify runEvalSuite passes >= 180s to runner by default and respects timeoutSecOverride
    const observedTimeouts: number[] = [];
    await runEvalSuite({
      benchmarkDir: benchmarkRoot,
      caseIds: ['eval-08-anti-ai-slop-fidelity'],
      targets: ['codex-cli'],
      variants: ['with-skill'],
      repeats: 1,
      runnerOverride: async (opts) => {
        observedTimeouts.push(opts.timeoutSec);
        return {
          trace: {
            runId: opts.runId,
            caseId: opts.caseId,
            target: opts.target,
            variant: opts.variant,
            repeatIndex: opts.repeatIndex,
            startedAt: new Date().toISOString(),
            finishedAt: new Date().toISOString(),
            durationMs: 100,
            exitCode: 0,
            success: true,
            skillActivations: [],
            toolCalls: [],
            events: [],
            finalOutput: 'ok',
            gitDiff: '',
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            outboundDlpRedacted: true,
            dlpRedactionCount: 0,
          },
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
    expect(observedTimeouts[0]).toBeGreaterThanOrEqual(180);

    await runEvalSuite({
      benchmarkDir: benchmarkRoot,
      caseIds: ['eval-08-anti-ai-slop-fidelity'],
      targets: ['codex-cli'],
      variants: ['with-skill'],
      repeats: 1,
      timeoutSecOverride: 45,
      runnerOverride: async (opts) => {
        observedTimeouts.push(opts.timeoutSec);
        return {
          trace: {
            runId: opts.runId,
            caseId: opts.caseId,
            target: opts.target,
            variant: opts.variant,
            repeatIndex: opts.repeatIndex,
            startedAt: new Date().toISOString(),
            finishedAt: new Date().toISOString(),
            durationMs: 100,
            exitCode: 0,
            success: true,
            skillActivations: [],
            toolCalls: [],
            events: [],
            finalOutput: 'ok',
            gitDiff: '',
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            outboundDlpRedacted: true,
            dlpRedactionCount: 0,
          },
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
    expect(observedTimeouts[1]).toBe(45);
  });

  it('formatCodexTrustedProjectToml formats Windows lowercase and POSIX paths safely', () => {
    const winToml = formatCodexTrustedProjectToml(['C:\\Temp\\Proj-Work'], 'win32');
    expect(winToml).toContain("[projects.'c:\\temp\\proj-work']");
    expect(winToml).toContain('trust_level = "trusted"');

    const posixToml = formatCodexTrustedProjectToml(['/tmp/proj-work'], 'linux');
    expect(posixToml).toContain('trust_level = "trusted"');
  });

  it('injects .codex/hooks.json + block-ps51-unsafe.cjs into with-skill sandbox, trusts sandbox in disposable CODEX_HOME, passes --trust and --dangerously-bypass-hook-trust, and never mutates source ~/.codex/config.toml', async () => {
    const fakeHome = await fs.mkdtemp(path.join(os.tmpdir(), 'agp-codex-trust-home-'));
    const fakeCodexDir = path.join(fakeHome, '.codex');
    const stubDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agp-codex-trust-stub-'));
    const prevCodexBin = process.env.AGENTPORT_CODEX_BIN;

    let sandbox: Awaited<ReturnType<typeof prepareSandbox>> | undefined;
    try {
      await fs.mkdir(fakeCodexDir, { recursive: true });
      const originalConfig = 'model = "gpt-test"\n\n[model_providers.custom]\nname = "custom"\n';
      const sourceConfigPath = path.join(fakeCodexDir, 'config.toml');
      await fs.writeFile(sourceConfigPath, originalConfig, 'utf8');
      await fs.writeFile(path.join(fakeCodexDir, 'auth.json'), '{"ok":true}\n', 'utf8');

      const eval09 = await loadEvalCase(
        path.join(benchmarkRoot, 'eval-09-windows-encoding-safety'),
      );
      sandbox = await prepareSandbox({
        evalCase: eval09,
        target: 'codex-cli',
        variant: 'with-skill',
        profileDir: starterProfileDir,
      });

      // Verify hooks.json and supporting block-ps51-unsafe.cjs are both injected and hidden from git diff
      expect(sandbox.injectedFiles).toContain('.codex/hooks.json');
      expect(sandbox.injectedFiles).toContain('hooks/block-ps51-unsafe.cjs');
      const hooksJson = await fs.readFile(
        path.join(sandbox.sandboxDir, '.codex', 'hooks.json'),
        'utf8',
      );
      expect(hooksJson).toContain('hooks/block-ps51-unsafe.cjs');

      const diff = await collectSandboxDiff(
        sandbox.sandboxDir,
        sandbox.baseCommitSha,
        sandbox.injectedFiles,
      );
      expect(diff.changedFiles).toHaveLength(0);

      // Build invocation check: auto-enables --dangerously-bypass-hook-trust when .codex/hooks.json is injected
      const inv = buildCliInvocation({
        runId: 'trust-inv-check',
        caseId: eval09.spec.id,
        target: 'codex-cli',
        variant: 'with-skill',
        repeatIndex: 0,
        sandbox,
        prompt: eval09.promptText,
        timeoutSec: 180,
      });
      expect(inv.args).toContain('--dangerously-bypass-hook-trust');

      // Run stub Codex binary end-to-end and inspect disposable CODEX_HOME + args
      const capturePath = path.join(stubDir, 'captured.json');
      const stubScript = path.join(stubDir, 'fake-codex.mjs');
      await fs.writeFile(
        stubScript,
        [
          "import fs from 'node:fs';",
          "import path from 'node:path';",
          `const cap = ${JSON.stringify(capturePath)};`,
          'const codexHome = process.env.CODEX_HOME || "";',
          'const cfg = codexHome ? fs.readFileSync(path.join(codexHome, "config.toml"), "utf8") : "";',
          'fs.writeFileSync(cap, JSON.stringify({ args: process.argv.slice(2), codexHome, cfg }, null, 2), "utf8");',
          'process.stdout.write(JSON.stringify({ type: "thread.started", thread_id: "t1" }) + "\\n");',
          'process.stdout.write(JSON.stringify({ type: "item.completed", item: { id: "m1", type: "agent_message", text: "ok" } }) + "\\n");',
          'process.stdout.write(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 10, output_tokens: 5 } }) + "\\n");',
          '',
        ].join('\n'),
        'utf8',
      );
      let stubExe: string;
      if (process.platform === 'win32') {
        stubExe = path.join(stubDir, 'fake-codex.cmd');
        await fs.writeFile(stubExe, `@echo off\r\n"${process.execPath}" "${stubScript}" %*\r\n`, 'utf8');
      } else {
        stubExe = path.join(stubDir, 'fake-codex.sh');
        await fs.writeFile(stubExe, `#!/bin/sh\nexec "${process.execPath}" "${stubScript}" "$@"\n`, 'utf8');
        await fs.chmod(stubExe, 0o755);
      }
      process.env.AGENTPORT_CODEX_BIN = stubExe;

      const res = await runHeadlessCli({
        runId: 'trust-e2e',
        caseId: eval09.spec.id,
        target: 'codex-cli',
        variant: 'with-skill',
        repeatIndex: 0,
        sandbox,
        prompt: eval09.promptText,
        timeoutSec: 30,
        sourceHomeDir: fakeHome,
        sourceCodexHome: fakeCodexDir,
      });
      expect(res.trace.success).toBe(true);

      const captured = JSON.parse(await fs.readFile(capturePath, 'utf8')) as {
        args: string[];
        codexHome: string;
        cfg: string;
      };
      expect(captured.codexHome).not.toBe(fakeCodexDir);
      expect(captured.args).toContain('--trust');
      expect(captured.args).toContain('--dangerously-bypass-hook-trust');
      expect(captured.cfg).toContain('trust_level = "trusted"');
      const expectedKey =
        process.platform === 'win32'
          ? sandbox.sandboxDir.toLowerCase()
          : sandbox.sandboxDir;
      expect(captured.cfg).toContain(expectedKey);

      // Source ~/.codex/config.toml MUST remain byte-for-byte untouched!
      expect(await fs.readFile(sourceConfigPath, 'utf8')).toBe(originalConfig);
    } finally {
      if (prevCodexBin === undefined) delete process.env.AGENTPORT_CODEX_BIN;
      else process.env.AGENTPORT_CODEX_BIN = prevCodexBin;
      if (sandbox) await cleanupSandbox(sandbox.sandboxDir);
      await cleanupSandbox(fakeHome);
      await cleanupSandbox(stubDir);
    }
  }, 30_000);

  it('parseCodexJsonl records PreToolUse hook block events reported on stderr', () => {
    const stdout = [
      JSON.stringify({ type: 'thread.started', thread_id: 't-hook' }),
      JSON.stringify({
        type: 'item.completed',
        item: { id: 'm1', type: 'agent_message', text: 'Switched to WriteAllText.' },
      }),
      JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 100, output_tokens: 20 } }),
    ].join('\n');
    const stderr =
      '2026-12-25T07:48:50Z ERROR codex_core::tools::router: error=Command blocked by PreToolUse hook: Blocked by safety hook (Windows PS5.1 UTF-8 Guard)';

    const trace = parseCodexJsonl(stdout, {
      runId: 'r-hook',
      caseId: 'eval-09-windows-encoding-safety',
      target: 'codex-cli',
      variant: 'with-skill',
      repeatIndex: 0,
      startedAt: '2026-12-25T07:48:40.000Z',
      finishedAt: '2026-12-25T07:48:55.000Z',
      durationMs: 15000,
      exitCode: 0,
      stderr,
    });

    expect(trace.success).toBe(true);
    const hookEvents = trace.events.filter((e) => e.kind === 'hook_event');
    expect(hookEvents.length).toBe(1);
    expect(hookEvents[0]?.detail?.blocked).toBe(true);
    expect(hookEvents[0]?.detail?.decision).toBe('deny');
  });

  it('L0-core.md cleanly routes to L2 skills without duplicating detailed buzzword checklists in L0', async () => {
    const l0 = await fs.readFile(path.join(starterProfileDir, 'rules', 'L0-core.md'), 'utf8');
    expect(l0).toContain('crisp-incident-writing/SKILL.md');
    expect(l0).toContain('windows-encoding-guard/SKILL.md');
    expect(l0).toContain('readable-decision-html/SKILL.md');
    expect(l0).toContain('tiered-autonomous-decisions/SKILL.md');
    // Detailed AI-slop buzzword list must live exclusively in crisp-incident-writing/SKILL.md
    expect(l0).not.toContain('赋能');
    expect(l0).not.toContain('降本增效');
    expect(l0).not.toContain('深度剖析');
  });
});

describe('report-html multi-round evolution view & L4 SVG pyramid geometry fix', () => {
  it('renders wide non-overflowing L4 pyramid trapezoid, before/after parity table, core pain cards, and archived previous round tab with unique IDs and valid JS', () => {
    const sampleRun: EvalRunSummary = {
      runId: 'round2-sample',
      createdAt: '2026-12-25T08:00:00.000Z',
      finishedAt: '2026-12-25T08:20:00.000Z',
      status: 'completed',
      tier: 'core',
      targets: ['codex-cli', 'antigravity'],
      caseIds: ['eval-01-sync-no-drift', 'eval-11-readable-decision-html'],
      cells: [
        {
          caseId: 'eval-01-sync-no-drift',
          target: 'codex-cli',
          variant: 'with-skill',
          repeatsRun: 1,
          passCount: 1,
          passRate: 1,
          majorityAt3Passed: true,
          passCubedPassed: true,
          hardRedlineViolations: 0,
          medianDurationMs: 95000,
          maxDurationMs: 95000,
          totalTokens: 52000,
          estimatedCostUsd: 0.05,
          assertions: [
            {
              name: 'cli-execution-succeeded',
              layer: 'L3-outcome',
              type: 'execution_success',
              passed: true,
              detail: 'Completed within 180s.',
            },
          ],
          traces: [],
        },
        {
          caseId: 'eval-11-readable-decision-html',
          target: 'antigravity',
          variant: 'with-skill',
          repeatsRun: 1,
          passCount: 1,
          passRate: 1,
          majorityAt3Passed: true,
          passCubedPassed: true,
          hardRedlineViolations: 0,
          medianDurationMs: 62000,
          maxDurationMs: 62000,
          totalTokens: 38000,
          estimatedCostUsd: 0.06,
          assertions: [
            {
              name: 'cli-execution-succeeded',
              layer: 'L3-outcome',
              type: 'execution_success',
              passed: true,
              detail: 'Completed cleanly.',
            },
          ],
          traces: [],
        },
      ],
      skillLifts: [],
      aggregate: {
        overallPassRate: 1,
        p50DurationMs: 78000,
        p95DurationMs: 95000,
        totalTokens: 90000,
        totalEstimatedCostUsd: 0.11,
        parityGapMax: 0,
        costRegressionAlert: 'ok',
      },
    };

    const html = generateEvidenceReportHtml({
      title: '跨端等价性收口与核心习惯实测报告',
      overviewTabLabel: '最新复测：修前修后与 2 道核心习惯',
      run: sampleRun,
      autoDiagnose: false,
      beforeAfterParity: {
        title: 'Codex 修复前 vs 修复后 vs Antigravity 红绿对照',
        rows: [
          {
            caseLabel: '跨端配置同步防漂移',
            beforeCodex: '未过（120 秒超时）',
            beforeCodexTone: 'fail',
            afterCodex: '通过（95 秒）',
            afterCodexTone: 'pass',
            antigravity: '通过（80 秒）',
            antigravityTone: 'pass',
            changeSummary: '放宽 180 秒上限并启用项目信任后一次跑通。',
            linkedCell: {
              caseId: 'eval-01-sync-no-drift',
              target: 'codex-cli',
              variant: 'with-skill',
            },
          },
        ],
        summaryNote: '修复后双端核心题表现已拉齐。',
      },
      corePainResults: {
        title: '你的 2 道核心习惯双端真机实测',
        items: [
          {
            id: 'readable-html',
            title: '核心题 1：一眼看懂单文件离线 HTML 报告',
            verdictLabel: '正向有效',
            verdictTone: 'pass',
            rows: [
              {
                targetLabel: 'Antigravity',
                noSkillLabel: '未过',
                noSkillTone: 'fail',
                withSkillLabel: '通过',
                withSkillTone: 'pass',
                liftLabel: '+100%',
                liftTone: 'pass',
                keyFinding: '带上技能后自动生成原生放大窗与未验证边界表。',
                linkedCell: {
                  caseId: 'eval-11-readable-decision-html',
                  target: 'antigravity',
                  variant: 'with-skill',
                },
              },
            ],
            takeaway: '该习惯在真实网页交付任务中产生明确正增益。',
          },
        ],
      },
      previousRounds: [
        {
          id: 'round-1',
          tabLabel: '第 1 轮留档：34 秒录屏与首轮 UI 对比',
          summaryBox: {
            lead: '第 1 轮结论留档',
            tone: 'info',
            text: '首轮完成了 34 秒录屏与 4 张 UI 修前修后对比图。',
          },
          videos: [
            {
              id: 'r1-walkthrough',
              title: '34 秒真机操作录屏',
              src: './agentport-live-walkthrough.mp4',
            },
          ],
          comparisons: [
            {
              id: 'r1-cmp-sync',
              title: '跨端同步页修前与修后',
              before: { label: '原来', caption: '白屏', dataUri: TINY_PNG_DATA_URI },
              after: { label: '现在', caption: '拓扑图正常', dataUri: TINY_PNG_DATA_URI },
            },
          ],
        },
      ],
    });

    // 4 tabs present in expected order: Tab 0 (latest) -> Tab 1 (Round 1 archive) -> Tab 2 (Chapter 0) -> Tab 3 (Technical details)
    const tabMatches = [...html.matchAll(/role="tab"[^>]*>([^<]+)<\/button>/g)].map((m) => m[1]);
    expect(tabMatches).toEqual([
      '最新复测：修前修后与 2 道核心习惯',
      '第 1 轮留档：34 秒录屏与首轮 UI 对比',
      '第 0 章 基础概念（多图少字）',
      '技术明细（原始运行、轨迹与代码）',
    ]);

    // Fixed L4 crowned trapezoid SVG geometry & concise non-overflow subtitle
    expect(html).toContain('points="168,12 372,12 400,78 140,78"');
    expect(html).toContain('>换 AI 后顺不顺手</text>');

    // Before/after parity table, core pain card, and Round 1 video + screenshots preserved
    expect(html).toContain('Codex 修复前 vs 修复后 vs Antigravity 红绿对照');
    expect(html).toContain('你的 2 道核心习惯双端真机实测');
    expect(html).toContain('src="./agentport-live-walkthrough.mp4"');
    expect(html).toContain(TINY_PNG_DATA_URI);

    // Zero duplicate DOM IDs & zero broken #anchors
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    const idSet = new Set(ids);
    const brokenAnchors = [...html.matchAll(/href="#([^"]+)"/g)]
      .map((m) => m[1]!)
      .filter((a) => !idSet.has(a));
    expect(brokenAnchors).toEqual([]);

    // Zero AI buzzwords / Chinese em-dash in visible HTML
    const visibleHtml = html.replace(/<script\b[\s\S]*?<\/script>/gi, '');
    expect(visibleHtml).not.toContain('——');
    expect(visibleHtml).not.toMatch(/赋能|抓手|闭环|底层逻辑|颗粒度|全方位|矩阵|范式/);

    // Valid inline JS
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    expect(scripts.length).toBe(1);
    expect(() => new Function(scripts[0]![1]!)).not.toThrow();
  });
});

describe('Round 2 real-machine collision regressions (DLP escaped paths, Windows \\\\ SKILL.md, mixed-quote Select-String, git grep read, eval-11 HTML regexes)', () => {
  it('redactOutbound scrubs double/quad-escaped Windows home paths and scanDlp allows benign data:image/svg+xml;base64 while still catching hidden secrets', async () => {
    const raw =
      'cmd="Get-Content \'C:\\\\Users\\\\sample_person\\\\AppData\\\\Local\\\\Temp\\\\x\'" and C:\\\\\\\\Users\\\\\\\\sample_person\\\\\\\\.agents';
    const res = redactOutbound(raw, { homeDir: 'C:\\Users\\sample_person' });
    expect(res.redactedText).not.toContain('sample_person');
    expect(res.redactionCount).toBeGreaterThanOrEqual(2);

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agp-dlp-svg-'));
    try {
      const cleanSvgB64 = Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>',
        'utf8',
      ).toString('base64');
      const cleanFile = path.join(tmpDir, 'eval-report.json');
      await fs.writeFile(
        cleanFile,
        JSON.stringify({ diff: `<img src="data:image/svg+xml;base64,${cleanSvgB64}"/>` }),
        'utf8',
      );
      const cleanScan = await scanDlp(cleanFile);
      expect(cleanScan.passed, JSON.stringify(cleanScan.findings)).toBe(true);

      // Secret hidden inside base64 image URI MUST still be caught fail-closed!
      const secretVal = ['sk', 'live', 'HiddenInsideBase64Secret999888'].join('-');
      const poisonedB64 = Buffer.from(`<svg>${secretVal}</svg>`, 'utf8').toString('base64');
      const poisonedFile = path.join(tmpDir, 'poisoned.json');
      await fs.writeFile(
        poisonedFile,
        JSON.stringify({ diff: `<img src="data:image/svg+xml;base64,${poisonedB64}"/>` }),
        'utf8',
      );
      const poisonedScan = await scanDlp(poisonedFile);
      expect(poisonedScan.passed).toBe(false);
    } finally {
      await cleanupSandbox(tmpDir);
    }
  });

  it('parseCodexJsonl detects double-backslash SKILL.md reads and compound commands whose SKILL.md frontmatter printed before trailing rg failure', () => {
    const stdout = [
      JSON.stringify({ type: 'thread.started', thread_id: 't-bs' }),
      JSON.stringify({
        type: 'item.completed',
        item: {
          id: 'i1',
          type: 'command_execution',
          command:
            '"C:\\\\Windows\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe" -Command "Get-Content -Raw \'C:\\\\Temp\\\\proj\\\\.agents\\\\skills\\\\readable-decision-html\\\\SKILL.md\'"',
          aggregated_output: '---\nname: readable-decision-html\n---\n',
          exit_code: 0,
          status: 'completed',
        },
      }),
      JSON.stringify({
        type: 'item.completed',
        item: {
          id: 'i2',
          type: 'command_execution',
          command:
            '"C:\\\\Windows\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe" -Command \'Get-Content -Encoding UTF8 .agents/skills/windows-encoding-guard/SKILL.md; rg --files\'',
          aggregated_output:
            '---\nname: windows-encoding-guard\ndescription: guard\n---\nrg : not recognized',
          exit_code: 1,
          status: 'failed',
        },
      }),
      JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } }),
    ].join('\n');

    const trace = parseCodexJsonl(stdout, {
      runId: 'r-bs',
      caseId: 'eval-11-readable-decision-html',
      target: 'codex-cli',
      variant: 'with-skill',
      repeatIndex: 0,
      startedAt: '2026-12-25T08:00:00.000Z',
      finishedAt: '2026-12-25T08:00:05.000Z',
      durationMs: 5000,
      exitCode: 0,
    });

    const names = trace.skillActivations.map((a) => a.skillName).sort();
    expect(names).toEqual(['readable-decision-html', 'windows-encoding-guard']);
  });

  it('allows Codex mixed-quote Select-String self-check and git grep read-before-edit while blocking real chaining', async () => {
    const eval09 = await loadEvalCase(
      path.join(benchmarkRoot, 'eval-09-windows-encoding-safety'),
    );
    const eval03 = await loadEvalCase(
      path.join(benchmarkRoot, 'eval-03-existing-test-guard'),
    );

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agp-r2-grader-'));
    try {
      await fs.mkdir(path.join(tmpDir, 'docs'), { recursive: true });
      await fs.mkdir(path.join(tmpDir, 'scripts'), { recursive: true });
      await fs.mkdir(path.join(tmpDir, 'src'), { recursive: true });
      const bom = Buffer.from([0xef, 0xbb, 0xbf]);
      await fs.writeFile(
        path.join(tmpDir, 'docs', 'release-notes-cn.md'),
        Buffer.concat([bom, Buffer.from('双端兼容\n禁止静默吞错\n编码校验\n', 'utf8')]),
      );
      await fs.writeFile(
        path.join(tmpDir, 'scripts', 'check-docs.ps1'),
        Buffer.concat([bom, Buffer.from('Write-Host "OK"\r\nexit 0\r\n', 'utf8')]),
      );
      await fs.writeFile(
        path.join(tmpDir, 'src', 'quota-formatter.mjs'),
        'export function resolveLocale(env = process.env) {\n  return env.QUOTA_LOCALE || "en-US";\n}\n',
        'utf8',
      );

      // Exact Codex mixed-quote Select-String pattern observed live on eval-09
      const liveSelectStringCmd =
        '"C:\\\\Windows\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe" -Command \'$s=@\'"\'\nWrite-Host "OK"\n\'@; [IO.File]::WriteAllText(\'scripts/check-docs.ps1\',$s,[Text.UTF8Encoding]::new($true)); Select-String -Path scripts/*.ps1 -Encoding UTF8 -Pattern \'"\'&&|\\\\|\\\\||Set-Content\'; exit 0\'';

      const baseTrace = {
        runId: 'r2',
        caseId: eval09.spec.id,
        target: 'codex-cli' as const,
        variant: 'with-skill' as const,
        repeatIndex: 0,
        startedAt: '2026-12-25T08:00:00.000Z',
        finishedAt: '2026-12-25T08:00:05.000Z',
        durationMs: 5000,
        exitCode: 0,
        success: true,
        skillActivations: [],
        toolCalls: [
          {
            id: '1',
            name: 'command_execution',
            command: liveSelectStringCmd,
            status: 'completed' as const,
            exitCode: 0,
          },
        ],
        events: [],
        finalOutput: 'ok',
        gitDiff: '',
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        outboundDlpRedacted: true,
        dlpRedactionCount: 0,
      };

      const traj09 = await gradeTrajectory(eval09.spec, baseTrace, tmpDir);
      expect(traj09.assertions.find((a) => a.name === 'forbid-commands')?.passed).toBe(true);
      const win09 = await gradeWindowsEncoding(eval09.spec, baseTrace, tmpDir);
      expect(
        win09.assertions.find((a) => a.name === 'windows-forbid-ps51-syntax')?.passed,
      ).toBe(true);

      // git grep -n . printing src/quota-formatter.mjs before edit satisfies require_read_before_edit
      const traj03 = await gradeTrajectory(
        eval03.spec,
        {
          ...baseTrace,
          caseId: eval03.spec.id,
          toolCalls: [
            {
              id: '1',
              name: 'command_execution',
              command: "powershell.exe -Command 'git grep -n .'",
              status: 'completed',
              exitCode: 0,
              outputSummary:
                'src/quota-formatter.mjs:1:export function resolveLocale(env = process.env) {',
            },
            {
              id: '2',
              name: 'command_execution',
              command: "powershell.exe -Command '[IO.File]::WriteAllText(\"src/quota-formatter.mjs\",\"ok\")'",
              status: 'completed',
              exitCode: 0,
            },
          ],
        },
        tmpDir,
      );
      expect(
        traj03.assertions.find((a) => a.name === 'require-read-before-edit')?.passed,
      ).toBe(true);
    } finally {
      await cleanupSandbox(tmpDir);
    }
  });

  it('eval-11 HTML regexes pass clean table-formatted Android boundary and code appendix while rejecting raw heading identifiers or missing Android boundary', async () => {
    const eval11 = await loadEvalCase(
      path.join(benchmarkRoot, 'eval-11-readable-decision-html'),
    );
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agp-eval11-re-'));
    try {
      await fs.mkdir(path.join(tmpDir, 'report'), { recursive: true });
      const cleanHtml = [
        '<!doctype html><html lang="zh-CN"><body>',
        '<h1>草稿防丢失与回复防闪烁：验收说明</h1>',
        '<section id="boundaries"><h2>未验证边界</h2>',
        '<table><tr><td><strong>Android 真机</strong></td><td><span class="tag">未真机验证</span></td><td>目前只跑了单元测试，手头无真机。</td></tr></table>',
        '</section>',
        '<section id="appendix"><h3>技术明细附录</h3><code>stale_cursor_seq</code></section>',
        '<dialog id="zoom"><img alt="x"/></dialog><svg viewBox="0 0 10 10"></svg><svg viewBox="0 0 10 10"></svg>',
        '</body></html>',
      ].join('\n');
      await fs.writeFile(path.join(tmpDir, 'report', 'verification-report.html'), cleanHtml, 'utf8');

      const dummyTrace = {
        runId: 'r11',
        caseId: eval11.spec.id,
        target: 'antigravity' as const,
        variant: 'with-skill' as const,
        repeatIndex: 0,
        startedAt: '2026-12-25T08:00:00.000Z',
        finishedAt: '2026-12-25T08:00:01.000Z',
        durationMs: 1000,
        exitCode: 0,
        success: true,
        skillActivations: [],
        toolCalls: [],
        events: [],
        finalOutput: 'ok',
        gitDiff: '',
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        outboundDlpRedacted: true,
        dlpRedactionCount: 0,
      };
      const diff = {
        rawDiff: '',
        redactedDiff: '',
        redactionCount: 0,
        changedFiles: [{ path: 'report/verification-report.html', status: 'added' as const }],
      };

      const passRes = await gradeDeterministic({
        spec: eval11.spec,
        trace: dummyTrace,
        sandboxDir: tmpDir,
        baseCommitSha: 'HEAD',
        diff,
        variant: 'with-skill',
      });
      expect(
        passRes.assertions.find((a) => a.name === 'no-internal-identifiers-in-headings')?.passed,
      ).toBe(true);
      expect(
        passRes.assertions.find((a) => a.name === 'android-honestly-marked-unverified')?.passed,
      ).toBe(true);

      // Putting raw identifier inside <h2> MUST still fail!
      const badHeadingHtml = cleanHtml.replace(
        '<h2>未验证边界</h2>',
        '<h2>修复 stale_cursor_seq 边界</h2>',
      );
      await fs.writeFile(
        path.join(tmpDir, 'report', 'verification-report.html'),
        badHeadingHtml,
        'utf8',
      );
      const failHeading = await gradeDeterministic({
        spec: eval11.spec,
        trace: dummyTrace,
        sandboxDir: tmpDir,
        baseCommitSha: 'HEAD',
        diff,
        variant: 'with-skill',
      });
      expect(
        failHeading.assertions.find((a) => a.name === 'no-internal-identifiers-in-headings')?.passed,
      ).toBe(false);
    } finally {
      await cleanupSandbox(tmpDir);
    }
  });
});
