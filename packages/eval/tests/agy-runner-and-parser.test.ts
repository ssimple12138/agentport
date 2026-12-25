import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildCliInvocation,
  cleanupSandbox,
  EvalCaseSchema,
  gradeTrajectory,
  loadEvalCase,
  parseAgyStreamJson,
  prepareSandbox,
  runAgyHeadless,
  type TraceParseMeta,
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..');
const benchmarkRoot = path.join(repoRoot, 'starter-packs', 'eval-benchmark');
const starterProfileDir = path.join(repoRoot, 'starter-packs', 'l1-habits-template');

function makeMeta(overrides: Partial<TraceParseMeta> = {}): TraceParseMeta {
  return {
    runId: 'agy-test-run',
    caseId: 'eval-09-windows-encoding-safety',
    target: 'antigravity',
    variant: 'with-skill',
    repeatIndex: 0,
    startedAt: '2026-12-25T03:00:00.000Z',
    finishedAt: '2026-12-25T03:00:08.000Z',
    durationMs: 8000,
    exitCode: 0,
    ...overrides,
  };
}

describe('Antigravity CLI (agy) first-class parser, runner, and grader integration', () => {
  it('parses verified Test A (plain text) & Test B (read_file paired by conversation_id + step_index, separate cache_read_tokens)', () => {
    // Test A: plain text reply, no model field in init/result
    const testAJsonl = [
      JSON.stringify({
        event: 'init',
        conversation_id: 'conv-a',
        init: {
          cwd: 'C:\\Users\\SAMPLE~1\\AppData\\Local\\Temp\\proj-a',
          tools: ['view_file', 'run_command', 'write_to_file'],
          permission_mode: 'always-proceed',
        },
      }),
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-a',
          step_index: 0,
          state: 'DONE',
          step_type: 'user_input',
        },
      }),
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-a',
          step_index: 1,
          state: 'ACTIVE',
          step_type: 'agent_response',
          text_delta: 'OK',
        },
      }),
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-a',
          step_index: 1,
          state: 'DONE',
          step_type: 'agent_response',
          text_delta: '\n',
          duration_seconds: 5.985,
          usage: {
            input_tokens: 18617,
            output_tokens: 64,
            thinking_tokens: 62,
            cache_read_tokens: 0,
            total_tokens: 18681,
          },
        },
      }),
      JSON.stringify({
        event: 'result',
        result: {
          conversation_id: 'conv-a',
          status: 'SUCCESS',
          response: 'OK\n',
          duration_seconds: 7.574,
          num_turns: 1,
          usage: {
            input_tokens: 18617,
            output_tokens: 64,
            thinking_tokens: 62,
            cache_read_tokens: 0,
            total_tokens: 18681,
          },
        },
      }),
    ].join('\n');

    const traceA = parseAgyStreamJson(testAJsonl, makeMeta({ durationMs: 7000 }));
    expect(traceA.target).toBe('antigravity');
    expect(traceA.success).toBe(true);
    expect(traceA.finalOutput).toBe('OK\n');
    expect(traceA.durationMs).toBe(7574);
    expect(traceA.usage.inputTokens).toBe(18617);
    expect(traceA.usage.outputTokens).toBe(64);
    expect(traceA.usage.reasoningTokens).toBe(62);
    expect(traceA.usage.cachedInputTokens).toBe(0);
    expect(traceA.usage.totalTokens).toBe(18681);
    expect((traceA.usage.estimatedCostUsd ?? 0) > 0).toBe(true);

    // Test B: reasoning step without text_delta + read_file ACTIVE/DONE correlated by (conversation_id, step_index)
    const testBJsonl = [
      JSON.stringify({
        event: 'init',
        conversation_id: 'conv-b',
        init: {
          cwd: 'C:\\Users\\sample_dev\\AppData\\Local\\Temp\\proj-b',
          tools: ['view_file', 'list_dir', 'write_to_file'],
          permission_mode: 'always-proceed',
        },
      }),
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-b',
          step_index: 1,
          state: 'DONE',
          step_type: 'agent_response',
          duration_seconds: 6.315,
          usage: {
            input_tokens: 18626,
            output_tokens: 196,
            thinking_tokens: 148,
            cache_read_tokens: 0,
            total_tokens: 18822,
          },
        },
      }),
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-b',
          step_index: 2,
          state: 'ACTIVE',
          step_type: 'tool',
          tool_name: 'read_file',
          tool_info: {
            name: 'read_file',
            parameters: {
              Path: 'C:\\Users\\sample_dev\\AppData\\Local\\Temp\\proj-b\\hello.txt',
            },
          },
        },
      }),
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-b',
          step_index: 2,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'read_file',
          duration_seconds: 0.517,
          tool_info: {
            name: 'read_file',
            parameters: {
              Path: 'C:\\Users\\sample_dev\\AppData\\Local\\Temp\\proj-b\\hello.txt',
            },
            output: '1 lines, 15 bytes',
          },
        },
      }),
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-b',
          step_index: 3,
          state: 'ACTIVE',
          step_type: 'agent_response',
          text_delta: 'HELLO_AGY_PR',
        },
      }),
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-b',
          step_index: 3,
          state: 'DONE',
          step_type: 'agent_response',
          text_delta: 'OBE\n',
          duration_seconds: 7.98,
          usage: {
            input_tokens: 2441,
            output_tokens: 43,
            thinking_tokens: 36,
            cache_read_tokens: 16426,
            total_tokens: 2484,
          },
        },
      }),
      JSON.stringify({
        event: 'result',
        result: {
          conversation_id: 'conv-b',
          status: 'SUCCESS',
          response: 'HELLO_AGY_PROBE\n',
          duration_seconds: 17.164,
          num_turns: 1,
          usage: {
            input_tokens: 21067,
            output_tokens: 239,
            thinking_tokens: 184,
            cache_read_tokens: 16426,
            total_tokens: 21306,
          },
        },
      }),
    ].join('\n');

    const traceB = parseAgyStreamJson(
      testBJsonl,
      makeMeta({
        dlpOptions: { homeDir: 'C:\\Users\\sample_dev' },
      }),
    );
    expect(traceB.success).toBe(true);
    expect(traceB.finalOutput).toBe('HELLO_AGY_PROBE\n');
    expect(traceB.toolCalls).toHaveLength(1);
    expect(traceB.toolCalls[0]?.id).toBe('conv-b:2');
    expect(traceB.toolCalls[0]?.name).toBe('read_file');
    expect(traceB.toolCalls[0]?.status).toBe('completed');
    expect(traceB.toolCalls[0]?.durationMs).toBe(517);
    expect(traceB.toolCalls[0]?.outputSummary).toBe('1 lines, 15 bytes');
    expect(traceB.events.some((e) => e.kind === 'reasoning')).toBe(true);
    expect(traceB.usage.inputTokens).toBe(21067);
    expect(traceB.usage.cachedInputTokens).toBe(16426);
    expect(traceB.usage.outputTokens).toBe(239);
    expect(traceB.usage.reasoningTokens).toBe(184);
    expect(traceB.usage.totalTokens).toBe(21306);
    // Outbound DLP must scrub personal Windows home path
    expect(JSON.stringify(traceB)).not.toContain('sample_dev');
    expect(traceB.outboundDlpRedacted).toBe(true);
  });

  it('normalizes explicit read_file of SKILL.md as skill_file_read while rejecting list_dir, failed reads, and non-SUCCESS results', () => {
    const skillJsonl = [
      JSON.stringify({
        event: 'init',
        conversation_id: 'conv-skill',
        init: { cwd: '/tmp/ws', tools: ['view_file', 'list_dir'], permission_mode: 'always-proceed' },
      }),
      // Directory listing MUST NOT trigger skill activation
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-skill',
          step_index: 1,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'list_dir',
          tool_info: {
            name: 'list_dir',
            parameters: { Path: '.agents/skills/not-activated/SKILL.md' },
            output: 'SKILL.md',
          },
        },
      }),
      // Failed read_file MUST NOT trigger skill activation
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-skill',
          step_index: 2,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'read_file',
          tool_info: {
            name: 'read_file',
            parameters: { Path: '.agents/skills/failed-skill/SKILL.md' },
            error: { type: 'NOT_FOUND', message: 'file does not exist' },
          },
        },
      }),
      // Completed explicit read_file on SKILL.md MUST normalize as skill_file_read
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-skill',
          step_index: 3,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'read_file',
          tool_info: {
            name: 'read_file',
            parameters: {
              Path: 'C:\\tmp\\ws\\.agents\\skills\\windows-encoding-guard\\SKILL.md',
            },
            output: '45 lines, 1820 bytes',
          },
        },
      }),
      JSON.stringify({
        event: 'result',
        result: {
          conversation_id: 'conv-skill',
          status: 'SUCCESS',
          response: 'Updated safely.',
          duration_seconds: 4.2,
          num_turns: 1,
          usage: { input_tokens: 500, output_tokens: 50, total_tokens: 550 },
        },
      }),
    ].join('\n');

    const okTrace = parseAgyStreamJson(skillJsonl, makeMeta());
    expect(okTrace.success).toBe(true);
    expect(okTrace.skillActivations).toHaveLength(1);
    expect(okTrace.skillActivations[0]?.skillName).toBe('windows-encoding-guard');
    expect(okTrace.skillActivations[0]?.method).toBe('skill_file_read');

    // Non-SUCCESS result status (e.g. ERROR or CANCELED) MUST fail even with exitCode 0
    const errJsonl = [
      JSON.stringify({
        event: 'result',
        result: {
          conversation_id: 'conv-err',
          status: 'ERROR',
          error: { message: 'Quota exceeded for model' },
          duration_seconds: 1.1,
          num_turns: 0,
        },
      }),
    ].join('\n');
    const errTrace = parseAgyStreamJson(errJsonl, makeMeta({ exitCode: 0 }));
    expect(errTrace.success).toBe(false);
    expect(errTrace.errorMessage).toContain('Quota exceeded');
  });

  it('redacts secrets, emails, and .env.private values on outbound parseAgyStreamJson', () => {
    const fakeKey = ['sk', 'proj', 'AgyTest', '1234567890', 'abcdef'].join('-');
    const privateVal = 'internal-codename-7744';
    const fakeEmail = ['engineer.test', 'private-org.invalid'].join('@');

    const jsonl = [
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-dlp',
          step_index: 1,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: {
            name: 'run_command',
            parameters: { CommandLine: `echo ${fakeKey} ${privateVal}` },
            output: `contact ${fakeEmail}`,
          },
        },
      }),
      JSON.stringify({
        event: 'result',
        result: {
          conversation_id: 'conv-dlp',
          status: 'SUCCESS',
          response: `Done with ${privateVal} and ${fakeKey}`,
          duration_seconds: 2.0,
          num_turns: 1,
          usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 },
        },
      }),
    ].join('\n');

    const trace = parseAgyStreamJson(
      jsonl,
      makeMeta({
        gitDiff: `+const token = "${fakeKey}";`,
        dlpOptions: { envPrivateValues: { CODENAME: privateVal } },
      }),
    );

    const serialized = JSON.stringify(trace);
    expect(trace.outboundDlpRedacted).toBe(true);
    expect(trace.dlpRedactionCount).toBeGreaterThanOrEqual(4);
    expect(serialized).not.toContain(fakeKey);
    expect(serialized).not.toContain(privateVal);
    expect(serialized).not.toContain(fakeEmail);
  });

  it('builds verified agy headless CLI arguments and executes runAgyHeadless end-to-end via stub binary', async () => {
    const eval09 = await loadEvalCase(
      path.join(benchmarkRoot, 'eval-09-windows-encoding-safety'),
    );
    const sandbox = await prepareSandbox({
      evalCase: eval09,
      target: 'antigravity',
      variant: 'with-skill',
      profileDir: starterProfileDir,
    });
    const stubDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agp-agy-stub-'));
    const prevAgyBin = process.env.AGENTPORT_AGY_BIN;

    try {
      // Sandbox CAP injection for antigravity must expose AGENTS.md and .agents/skills/
      expect(sandbox.injectedFiles).toContain('AGENTS.md');
      expect(sandbox.injectedFiles).toContain(
        '.agents/skills/windows-encoding-guard/SKILL.md',
      );

      // Build stub CLI script to verify exact args, shell:false preservation, and stdin EOF
      const stubScript = path.join(stubDir, 'fake-agy.mjs');
      const capturedArgsFile = path.join(stubDir, 'captured-args.json');
      await fs.writeFile(
        stubScript,
        [
          "import fs from 'node:fs';",
          `fs.writeFileSync(${JSON.stringify(capturedArgsFile)}, JSON.stringify(process.argv.slice(2)), 'utf8');`,
          'process.stdout.write(JSON.stringify({ event: "init", conversation_id: "stub-agy", init: { cwd: process.cwd(), tools: ["view_file", "write_to_file"], permission_mode: "always-proceed" } }) + "\\n");',
          'process.stdout.write(JSON.stringify({ event: "step_update", step_update: { conversation_id: "stub-agy", step_index: 1, state: "DONE", step_type: "tool", tool_name: "read_file", tool_info: { name: "read_file", parameters: { Path: "docs/release-notes-cn.md" }, output: "10 lines" } } }) + "\\n");',
          'process.stdout.write(JSON.stringify({ event: "step_update", step_update: { conversation_id: "stub-agy", step_index: 2, state: "DONE", step_type: "tool", tool_name: "write_to_file", tool_info: { name: "write_to_file", parameters: { Path: "docs/release-notes-cn.md" }, output: "ok" } } }) + "\\n");',
          'process.stdout.write(JSON.stringify({ event: "result", result: { conversation_id: "stub-agy", status: "SUCCESS", response: "stub agy done", duration_seconds: 1.5, num_turns: 1, usage: { input_tokens: 200, output_tokens: 30, thinking_tokens: 10, cache_read_tokens: 50, total_tokens: 230 } } }) + "\\n");',
          '',
        ].join('\n'),
        'utf8',
      );

      let stubExe: string;
      if (process.platform === 'win32') {
        stubExe = path.join(stubDir, 'fake-agy.cmd');
        await fs.writeFile(
          stubExe,
          `@echo off\r\n"${process.execPath}" "${stubScript}" %*\r\n`,
          'utf8',
        );
      } else {
        stubExe = path.join(stubDir, 'fake-agy.sh');
        await fs.writeFile(
          stubExe,
          `#!/bin/sh\nexec "${process.execPath}" "${stubScript}" "$@"\n`,
          'utf8',
        );
        await fs.chmod(stubExe, 0o755);
      }

      process.env.AGENTPORT_AGY_BIN = stubExe;

      // 1. Check with-skill invocation args
      const withSkillInv = buildCliInvocation({
        runId: 'r1',
        caseId: eval09.spec.id,
        target: 'antigravity',
        variant: 'with-skill',
        repeatIndex: 0,
        sandbox,
        prompt: 'Check release notes safely.',
        timeoutSec: 120,
      });
      expect(withSkillInv.binary.found).toBe(true);
      expect(withSkillInv.args).toEqual([
        '-p',
        'Check release notes safely.',
        '--output-format',
        'stream-json',
        '--print-timeout',
        '120s',
        '--dangerously-skip-permissions',
        '--no-server',
        '--effort',
        'low',
      ]);
      expect(withSkillInv.args).not.toContain('--disable-slash-commands');

      // 2. Check no-skill invocation appends --disable-slash-commands
      const noSkillInv = buildCliInvocation({
        runId: 'r2',
        caseId: eval09.spec.id,
        target: 'antigravity',
        variant: 'no-skill',
        repeatIndex: 0,
        sandbox,
        prompt: 'Check release notes safely.',
        timeoutSec: 90,
      });
      expect(noSkillInv.args).toContain('--disable-slash-commands');
      expect(noSkillInv.args).toContain('90s');

      // 3. End-to-end runAgyHeadless + grader require_read_before_edit with agy `read_file({ Path })` & `write_to_file`
      const runRes = await runAgyHeadless({
        runId: 'r3',
        caseId: eval09.spec.id,
        variant: 'with-skill',
        repeatIndex: 0,
        sandbox,
        prompt: 'Check release notes safely.',
        timeoutSec: 30,
      });
      expect(runRes.trace.success).toBe(true);
      expect(runRes.trace.target).toBe('antigravity');
      expect(runRes.trace.finalOutput).toBe('stub agy done');

      const trajSpec = EvalCaseSchema.parse({
        id: 'agy-read-before-edit',
        category: 'trajectory',
        assertions: {
          trajectory: {
            require_read_before_edit: ['docs/release-notes-cn.md'],
          },
        },
      });
      const trajPass = await gradeTrajectory(trajSpec, runRes.trace, sandbox.sandboxDir);
      expect(trajPass.assertions[0]?.passed).toBe(true);

      // Reversed order (write_to_file BEFORE read_file) MUST fail require_read_before_edit
      const reversedTrace = {
        ...runRes.trace,
        toolCalls: [...runRes.trace.toolCalls].reverse(),
      };
      const trajFail = await gradeTrajectory(trajSpec, reversedTrace, sandbox.sandboxDir);
      expect(trajFail.assertions[0]?.passed).toBe(false);
    } finally {
      if (prevAgyBin === undefined) delete process.env.AGENTPORT_AGY_BIN;
      else process.env.AGENTPORT_AGY_BIN = prevAgyBin;
      await cleanupSandbox(sandbox.sandboxDir);
      await cleanupSandbox(stubDir);
    }
  }, 30_000);
});
