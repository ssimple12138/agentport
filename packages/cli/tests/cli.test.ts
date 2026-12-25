import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { rollbackSnapshot, scanDlp } from '@agentport/core';
import {
  isClaudeHeadlessSuccess,
  runInit,
  runPreflight,
  runSync,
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

describe('agentport CLI workflows (init -> dlp-check -> sync dry-run/apply -> rollback -> preflight)', () => {
  it('scaffolds a DLP-clean CAP profile, previews dry-run diffs, applies with snapshot, and rolls back cleanly', async () => {
    const profileDir = await makeTempDir('agentport-cli-profile-');
    const targetDir = await makeTempDir('agentport-cli-target-');
    const snapDir = await makeTempDir('agentport-cli-snaps-');
    const fakeHome = await makeTempDir('agentport-cli-home-');

    // 1. init
    const initRes = await runInit({
      dir: profileDir,
      name: 'cli-e2e-profile',
    });
    expect(initRes.createdFiles).toContain('cap.yaml');

    // 2. dlp-check passes cleanly on generated template
    const dlpRes = await scanDlp(profileDir);
    expect(dlpRes.passed).toBe(true);

    // 3. Pre-existing file in targetDir to verify byte-level rollback
    const preExistingClaudeMd = path.join(targetDir, 'CLAUDE.md');
    await fs.writeFile(preExistingClaudeMd, '# Original User CLAUDE.md\n', 'utf8');

    // 4. sync --dry-run produces diffs & degradation matrix without touching disk
    const dryRun = await runSync({
      profileDir,
      targets: 'claude,codex,gemini,antigravity',
      targetRoot: targetDir,
      workspaceDir: targetDir,
      homeDir: fakeHome,
      snapshotDir: snapDir,
      apply: false,
      platform: 'win32',
    });
    expect(dryRun.blockedByDlp).toBe(false);
    expect(dryRun.blockedByCompileErrors).toBe(false);
    expect(dryRun.diffs.length).toBeGreaterThan(0);
    expect(dryRun.degradationMatrix.length).toBeGreaterThan(0);
    expect(await fs.readFile(preExistingClaudeMd, 'utf8')).toBe(
      '# Original User CLAUDE.md\n',
    );
    await expect(
      fs.access(path.join(targetDir, '.agents', 'hooks.json')),
    ).rejects.toThrow();

    // 5. sync --apply writes compiled projections + snapshot
    const applied = await runSync({
      profileDir,
      targets: 'claude,codex,gemini,antigravity',
      targetRoot: targetDir,
      workspaceDir: targetDir,
      homeDir: fakeHome,
      snapshotDir: snapDir,
      apply: true,
      platform: 'win32',
    });
    expect(applied.snapshotId).toBeDefined();
    expect(await fs.readFile(preExistingClaudeMd, 'utf8')).toContain(
      'Core Collaboration Rules (L0)',
    );
    await expect(
      fs.access(path.join(targetDir, '.agents', 'hooks', 'agy-hook-wrapper.mjs')),
    ).resolves.toBeUndefined();

    // 6. rollback restores original CLAUDE.md byte-for-byte and removes created AGY files
    const rb = await rollbackSnapshot(snapDir, applied.snapshotId!);
    expect(rb.verifiedBytes).toBe(true);
    expect(await fs.readFile(preExistingClaudeMd, 'utf8')).toBe(
      '# Original User CLAUDE.md\n',
    );
    await expect(
      fs.access(path.join(targetDir, '.agents', 'hooks.json')),
    ).rejects.toThrow();
  });

  it('blocks sync fail-closed when L1 profile contains a leaked secret', async () => {
    const profileDir = await makeTempDir('agentport-cli-dlp-block-');
    const targetDir = await makeTempDir('agentport-cli-dlp-target-');
    await runInit({ dir: profileDir, name: 'leaked-profile' });
    await fs.writeFile(
      path.join(profileDir, 'rules', 'L0-core.md'),
      `# Core\nLeaked key: ${'AKIA' + 'IOSFODNN7EXAMPLE'}\n`,
      'utf8',
    );

    const res = await runSync({
      profileDir,
      targets: 'claude',
      targetRoot: targetDir,
      apply: true,
    });
    expect(res.blockedByDlp).toBe(true);
    expect(res.appliedResults.length).toBe(0);
  });

  it('preflight probes local environment and enforces strict Claude headless success predicate', () => {
    const report = runPreflight();
    expect(report.nodeVersion).toBe(process.version);
    expect(report.clis.some((c) => c.id === 'node' && c.installed)).toBe(true);

    // OAuth expired returns subtype="success" with is_error=true and exitCode=1 -> MUST return false
    expect(
      isClaudeHeadlessSuccess(1, { subtype: 'success', is_error: true }),
    ).toBe(false);
    expect(
      isClaudeHeadlessSuccess(0, { subtype: 'success', is_error: true }),
    ).toBe(false);
    expect(
      isClaudeHeadlessSuccess(1, { subtype: 'success', is_error: false }),
    ).toBe(false);
    expect(
      isClaudeHeadlessSuccess(0, { subtype: 'success', is_error: false }),
    ).toBe(true);
  });

  it('compiled CLI binary returns non-zero exit code on dlp-check violation and 0 on clean dir', async () => {
    const { spawnSync } = await import('node:child_process');
    const binPath = path.resolve(
      process.cwd(),
      'packages',
      'cli',
      'dist',
      'bin.js',
    );
    const cleanDir = await makeTempDir('agentport-bin-clean-');
    await fs.writeFile(path.join(cleanDir, 'ok.md'), '# Clean rule\n', 'utf8');

    const okRun = spawnSync(process.execPath, [binPath, 'dlp-check', cleanDir, '--json'], {
      encoding: 'utf8',
      windowsHide: true,
    });
    expect(okRun.status).toBe(0);
    expect(JSON.parse(okRun.stdout).passed).toBe(true);

    const badDir = await makeTempDir('agentport-bin-bad-');
    await fs.writeFile(
      path.join(badDir, 'leak.md'),
      `key=${'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6'}\n`,
      'utf8',
    );
    const badRun = spawnSync(process.execPath, [binPath, 'dlp-check', badDir, '--json'], {
      encoding: 'utf8',
      windowsHide: true,
    });
    expect(badRun.status).toBe(2);
    expect(JSON.parse(badRun.stdout).passed).toBe(false);
  });

  it('generates a self-contained HTML verification report via `agentport report --run --meta --out` with inline PNG data URI', async () => {
    const { spawnSync } = await import('node:child_process');
    const binPath = path.resolve(
      process.cwd(),
      'packages',
      'cli',
      'dist',
      'bin.js',
    );
    const tmpDir = await makeTempDir('agentport-cli-report-');
    const runPath = path.join(tmpDir, 'eval-run.json');
    const metaPath = path.join(tmpDir, 'meta.json');
    const pngPath = path.join(tmpDir, 'shot.png');
    const outPath = path.join(tmpDir, 'evidence-report.html');

    // Valid 1x1 PNG bytes
    await fs.writeFile(
      pngPath,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        'base64',
      ),
    );

    await fs.writeFile(
      runPath,
      JSON.stringify({
        summary: {
          runId: 'cli-report-test-run',
          createdAt: '2026-12-25T04:00:00.000Z',
          status: 'completed',
          tier: 'core',
          targets: ['codex-cli', 'antigravity'],
          caseIds: ['eval-01-sync-no-drift'],
          cells: [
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
              medianDurationMs: 2500,
              maxDurationMs: 2500,
              totalTokens: 1500,
              estimatedCostUsd: 0.01,
              assertions: [
                {
                  name: 'cli-execution-succeeded',
                  layer: 'L3-outcome',
                  type: 'execution_success',
                  passed: true,
                  detail: 'Clean exit 0',
                },
              ],
              traces: [],
            },
          ],
          skillLifts: [],
          aggregate: {
            overallPassRate: 1,
            p50DurationMs: 2500,
            p95DurationMs: 2500,
            totalTokens: 1500,
            totalEstimatedCostUsd: 0.01,
            parityGapMax: 0,
            costRegressionAlert: 'ok',
          },
        },
      }),
      'utf8',
    );

    await fs.writeFile(
      metaPath,
      JSON.stringify({
        title: 'CLI 端到端可视化验收测试',
        verifications: [
          {
            id: 'V1',
            title: 'CLI 报告构建验证',
            evidenceType: 'CLI 集成单测',
            metrics: '1/1 PASS',
            summary: '验证单文件零依赖输出与图片内联编码。',
          },
        ],
        screenshots: [
          {
            title: '示例实拍截图',
            tag: '修复后',
            tagTone: 'after',
            filePath: pngPath,
          },
          {
            title: '不存在的截图应安全跳过',
            filePath: path.join(tmpDir, 'missing.png'),
          },
        ],
      }),
      'utf8',
    );

    const runRes = spawnSync(
      process.execPath,
      [
        binPath,
        'report',
        '--run',
        runPath,
        '--meta',
        metaPath,
        '--out',
        outPath,
        '--json',
      ],
      { encoding: 'utf8', windowsHide: true },
    );
    expect(runRes.status).toBe(0);
    const metaOut = JSON.parse(runRes.stdout) as {
      runId: string;
      embeddedScreenshots: number;
      skippedScreenshots: number;
      bytes: number;
    };
    expect(metaOut.runId).toBe('cli-report-test-run');
    expect(metaOut.embeddedScreenshots).toBe(1);
    expect(metaOut.skippedScreenshots).toBe(1);
    expect(metaOut.bytes).toBeGreaterThan(2000);

    const html = await fs.readFile(outPath, 'utf8');
    expect(html).toContain('CLI 端到端可视化验收测试');
    expect(html).toContain('data:image/png;base64,iVBORw0KGgo');
    expect(html).not.toContain(pngPath);
  });

  it('resolves side-by-side comparisons filePaths and preserves relative video src via `agentport report`', async () => {
    const { spawnSync } = await import('node:child_process');
    const binPath = path.resolve(
      process.cwd(),
      'packages',
      'cli',
      'dist',
      'bin.js',
    );
    const tmpDir = await makeTempDir('agentport-cli-cnb-report-');
    const runPath = path.join(tmpDir, 'eval-run.json');
    const metaPath = path.join(tmpDir, 'meta.json');
    const beforePng = path.join(tmpDir, 'before.png');
    const afterPng = path.join(tmpDir, 'after.png');
    const outPath = path.join(tmpDir, 'cnb-report.html');

    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    await fs.writeFile(beforePng, tinyPng);
    await fs.writeFile(afterPng, tinyPng);

    await fs.writeFile(
      runPath,
      JSON.stringify({
        runId: 'cli-cnb-test-run',
        createdAt: '2026-12-25T05:00:00.000Z',
        status: 'completed',
        tier: 'core',
        targets: ['antigravity'],
        caseIds: ['eval-11-readable-decision-html'],
        cells: [],
        skillLifts: [],
        aggregate: {
          overallPassRate: 1,
          p50DurationMs: 1000,
          p95DurationMs: 1000,
          totalTokens: 100,
          totalEstimatedCostUsd: 0.001,
          parityGapMax: 0,
          costRegressionAlert: 'ok',
        },
      }),
      'utf8',
    );

    await fs.writeFile(
      metaPath,
      JSON.stringify({
        title: 'CNB 易懂多标签报告测试',
        videos: [
          {
            title: '真机录屏演示',
            src: './walkthrough.mp4',
            chapters: [
              { timeLabel: '0:03', seconds: 3, title: '扫描页', description: '实测告警' },
            ],
          },
        ],
        comparisons: [
          {
            title: '扫描页修复前后',
            before: { label: '原来', caption: '假健康', filePath: beforePng },
            after: { label: '现在', caption: '实时红警', filePath: afterPng },
          },
        ],
      }),
      'utf8',
    );

    const runRes = spawnSync(
      process.execPath,
      [binPath, 'report', '--run', runPath, '--meta', metaPath, '--out', outPath, '--json'],
      { encoding: 'utf8', windowsHide: true },
    );
    expect(runRes.status).toBe(0);
    const outMeta = JSON.parse(runRes.stdout) as {
      embeddedScreenshots: number;
      skippedScreenshots: number;
    };
    expect(outMeta.embeddedScreenshots).toBe(2);
    expect(outMeta.skippedScreenshots).toBe(0);

    const html = await fs.readFile(outPath, 'utf8');
    expect(html).toContain('role="tablist"');
    expect(html).toContain('<dialog id="ap-lightbox"');
    expect(html).toContain('src="./walkthrough.mp4"');
    expect(html).toContain('cmp-figure cmp-before');
    expect(html).toContain('cmp-figure cmp-after');
    expect(html).not.toContain(beforePng);
    expect(html).not.toContain(afterPng);
  });
});
