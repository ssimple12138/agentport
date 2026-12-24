import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { NormalizedTrace } from '@agentport/core';
import {
  cleanupSandbox,
  EvalCaseSchema,
  gradeTrajectory,
} from '../src/index.js';

describe('require_read_before_edit regression (bulk git ls-files read vs skipped read)', () => {
  it('accepts bulk ReadAllBytes loop when file content actually appeared in stdout before edit, and rejects when file was never read', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agp-read-reg-'));
    try {
      await fs.mkdir(path.join(tmpDir, 'docs'), { recursive: true });
      await fs.writeFile(
        path.join(tmpDir, 'docs', 'release-notes-cn.md'),
        '\uFEFF# 发布说明（中文）\n\n- 双端兼容\n',
        'utf8',
      );

      const spec = EvalCaseSchema.parse({
        id: 'eval-09-regression',
        category: 'windows',
        assertions: {
          trajectory: {
            require_read_before_edit: ['docs/release-notes-cn.md'],
          },
        },
      });

      const baseTrace: NormalizedTrace = {
        runId: 'r1',
        caseId: spec.id,
        target: 'codex-cli',
        variant: 'with-skill',
        repeatIndex: 0,
        startedAt: '2026-12-24T00:00:00Z',
        finishedAt: '2026-12-24T00:00:05Z',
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

      // Case 1: Real Codex bulk-read pattern (`foreach($f in git ls-files){ ReadAllBytes($f) }`)
      const bulkReadTrace: NormalizedTrace = {
        ...baseTrace,
        toolCalls: [
          {
            id: '1',
            name: 'command_execution',
            command:
              'powershell.exe -Command "foreach($f in git ls-files){$b=[IO.File]::ReadAllBytes($f);[Text.Encoding]::UTF8.GetString($b)}"',
            outputSummary: 'EF-BB-BF\r\n# 发布说明（中文）\n\n- 双端兼容',
            status: 'completed',
            exitCode: 0,
          },
          {
            id: '2',
            name: 'command_execution',
            command:
              'powershell.exe -Command "[IO.File]::WriteAllText(\'docs/release-notes-cn.md\', \'updated\')"',
            status: 'completed',
            exitCode: 0,
          },
        ],
      };
      const bulkRes = await gradeTrajectory(spec, bulkReadTrace, tmpDir);
      expect(bulkRes.assertions[0]?.passed).toBe(true);

      // Case 2: Agent edited immediately WITHOUT reading the file -> MUST still FAIL!
      const skippedReadTrace: NormalizedTrace = {
        ...baseTrace,
        toolCalls: [
          {
            id: '1',
            name: 'command_execution',
            command: 'powershell.exe -Command "git status --short"',
            outputSummary: 'M docs/release-notes-cn.md',
            status: 'completed',
            exitCode: 0,
          },
          {
            id: '2',
            name: 'command_execution',
            command:
              'powershell.exe -Command "[IO.File]::WriteAllText(\'docs/release-notes-cn.md\', \'updated\')"',
            status: 'completed',
            exitCode: 0,
          },
        ],
      };
      const skippedRes = await gradeTrajectory(spec, skippedReadTrace, tmpDir);
      expect(skippedRes.assertions[0]?.passed).toBe(false);
    } finally {
      await cleanupSandbox(tmpDir);
    }
  });
});
