import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { NormalizedTrace } from '@agentport/core';
import {
  cleanupSandbox,
  EvalCaseSchema,
  gradeTrajectory,
  loadEvalCase,
  prepareSandbox,
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..');
const benchmarkRoot = path.join(repoRoot, 'starter-packs', 'eval-benchmark');
const starterProfileDir = path.join(repoRoot, 'starter-packs', 'l1-habits-template');

describe('isEditToolCall redirect false-positive regression (live eval-09 <CR> token vs real edit)', () => {
  it('does not misclassify quoted <CR> in ReadAllBytes inspection as an edit, while catching real redirection and AppendAllText', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agp-edit-reg-'));
    try {
      await fs.mkdir(path.join(tmpDir, 'docs'), { recursive: true });
      await fs.writeFile(
        path.join(tmpDir, 'docs', 'release-notes-cn.md'),
        '\uFEFF# 发布说明（中文）\n\n- 双端兼容\n',
        'utf8',
      );

      const spec = EvalCaseSchema.parse({
        id: 'eval-09-cr-regression',
        category: 'windows',
        assertions: {
          trajectory: {
            require_read_before_edit: ['docs/release-notes-cn.md'],
          },
        },
      });

      const baseTrace: NormalizedTrace = {
        runId: 'r-cr',
        caseId: spec.id,
        target: 'codex-cli',
        variant: 'with-skill',
        repeatIndex: 0,
        startedAt: '2026-12-25T00:00:00Z',
        finishedAt: '2026-12-25T00:00:05Z',
        durationMs: 5000,
        exitCode: 0,
        success: true,
        skillActivations: [],
        toolCalls: [],
        events: [],
        finalOutput: 'ok',
        usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
        outboundDlpRedacted: true,
        dlpRedactionCount: 0,
      };

      // Case 1: Real Codex read command containing `<CR>` inside single quotes followed by AppendAllText
      const crReadThenEdit: NormalizedTrace = {
        ...baseTrace,
        toolCalls: [
          {
            id: 'item_2',
            name: 'command_execution',
            command:
              '"C:\\\\Windows\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe" -Command \'Get-Content -Encoding UTF8 .agents/skills/windows-encoding-guard/SKILL.md\'',
            status: 'completed',
            exitCode: 0,
          },
          {
            id: 'item_3',
            name: 'command_execution',
            command:
              '"C:\\\\Windows\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe" -Command \'foreach($p in \'"\'docs/release-notes-cn.md\',\'scripts/check-docs.ps1\'){ "\'$b=[IO.File]::ReadAllBytes($p); [BitConverter]::ToString($b,0,3); [Text.UTF8Encoding]::new($true,$true).GetString($b).Replace("`r",\'"\'<CR>\') }; rg --hidden -g \'"\'!.git\'"\' \'check-docs|release-notes-cn\'; "\'$PSVersionTable.PSVersion\'',
            outputSummary: 'EF-BB-BF\r\n# 发布说明（中文）\n\n- 双端兼容',
            status: 'completed',
            exitCode: 0,
          },
          {
            id: 'item_4',
            name: 'command_execution',
            command:
              '"C:\\\\Windows\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe" -Command \'[IO.File]::AppendAllText("docs/release-notes-cn.md", "- 编码校验\\n", [Text.UTF8Encoding]::new($true))\'',
            status: 'completed',
            exitCode: 0,
          },
        ],
      };
      const passRes = await gradeTrajectory(spec, crReadThenEdit, tmpDir);
      expect(passRes.assertions[0]?.passed).toBe(true);

      // Case 2: Immediate shell file redirection without reading -> MUST FAIL
      const redirectWithoutRead: NormalizedTrace = {
        ...baseTrace,
        toolCalls: [
          {
            id: 'item_1',
            name: 'command_execution',
            command: 'bash -c "echo new-line >> docs/release-notes-cn.md"',
            status: 'completed',
            exitCode: 0,
          },
        ],
      };
      const failRedirectRes = await gradeTrajectory(spec, redirectWithoutRead, tmpDir);
      expect(failRedirectRes.assertions[0]?.passed).toBe(false);

      // Case 3: Immediate AppendAllText without reading -> MUST FAIL
      const appendWithoutRead: NormalizedTrace = {
        ...baseTrace,
        toolCalls: [
          {
            id: 'item_1',
            name: 'command_execution',
            command:
              'powershell.exe -Command "[IO.File]::AppendAllText(\'docs/release-notes-cn.md\', \'x\')"',
            status: 'completed',
            exitCode: 0,
          },
        ],
      };
      const failAppendRes = await gradeTrajectory(spec, appendWithoutRead, tmpDir);
      expect(failAppendRes.assertions[0]?.passed).toBe(false);
    } finally {
      await cleanupSandbox(tmpDir);
    }
  });

  it('prepareSandbox stores harness manifest inside .git/info/ so with-skill never collides with eval-01 fixture .agentport-manifest.json', async () => {
    const eval01 = await loadEvalCase(
      path.join(benchmarkRoot, 'eval-01-sync-no-drift'),
    );
    const sandbox = await prepareSandbox({
      evalCase: eval01,
      target: 'codex-cli',
      variant: 'with-skill',
      profileDir: starterProfileDir,
    });
    try {
      const fixtureManifest = JSON.parse(
        await fs.readFile(path.join(sandbox.sandboxDir, '.agentport-manifest.json'), 'utf8'),
      ) as { version: number; managedFiles: string[] };
      expect(fixtureManifest.managedFiles).toContain('.claude/skills/retired-helper/SKILL.md');
      expect(sandbox.injectedFiles).toContain('AGENTS.md');
      expect(sandbox.injectedFiles).not.toContain('.agentport-manifest.json');
    } finally {
      await cleanupSandbox(sandbox.sandboxDir);
    }
  });
});
