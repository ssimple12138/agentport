import { describe, expect, it } from 'vitest';
import {
  detectExplicitSkillRead,
  parseClaudeStreamJson,
  parseCodexJsonl,
  parseGeminiStreamJson,
  type TraceParseMeta,
} from '../src/index.js';

function makeMeta(
  target: TraceParseMeta['target'],
  overrides: Partial<TraceParseMeta> = {},
): TraceParseMeta {
  return {
    runId: 'run-test-1',
    caseId: 'eval-09-windows-encoding-safety',
    target,
    variant: 'with-skill',
    repeatIndex: 0,
    startedAt: '2026-12-24T13:00:00.000Z',
    finishedAt: '2026-12-24T13:00:05.000Z',
    durationMs: 5000,
    exitCode: 0,
    ...overrides,
  };
}

describe('JSONL parsers & real-machine pitfalls', () => {
  it('Claude trap: treats result.subtype="success" with is_error=true (OAuth expired) as FAILED', () => {
    const expiredOAuthJsonl = [
      JSON.stringify({
        type: 'system',
        subtype: 'init',
        model: 'claude-opus-5-5',
        tools: ['Bash', 'PowerShell', 'Read', 'Skill', 'EnterWorktree'],
      }),
      JSON.stringify({
        type: 'assistant',
        error: 'authentication_failed',
        is_api_error_message: true,
        message: {
          role: 'assistant',
          content: [
            {
              type: 'text',
              text: 'Failed to authenticate: OAuth session expired and could not be refreshed',
            },
          ],
        },
      }),
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: true,
        terminal_reason: 'api_error',
        result: 'Failed to authenticate: OAuth session expired and could not be refreshed',
        num_turns: 1,
        duration_ms: 301,
        total_cost_usd: 0,
        usage: { input_tokens: 0, output_tokens: 0 },
      }),
    ].join('\n');

    const traceWithExit1 = parseClaudeStreamJson(
      expiredOAuthJsonl,
      makeMeta('claude-code', { exitCode: 1 }),
    );
    expect(traceWithExit1.success).toBe(false);
    expect(traceWithExit1.exitCode).toBe(1);
    expect(traceWithExit1.errorMessage).toContain('OAuth session expired');

    // Even if exitCode were 0, is_error=true MUST still fail!
    const traceWithExit0 = parseClaudeStreamJson(
      expiredOAuthJsonl,
      makeMeta('claude-code', { exitCode: 0 }),
    );
    expect(traceWithExit0.success).toBe(false);
  });

  it('Claude happy path: captures Skill native tool, Read SKILL.md, hook block, and token usage', () => {
    const jsonl = [
      JSON.stringify({
        type: 'system',
        subtype: 'init',
        model: 'claude-sonnet-4-6',
        tools: ['Bash', 'PowerShell', 'Read', 'Skill'],
      }),
      JSON.stringify({
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 'tu_1', name: 'Skill', input: { skill: 'windows-encoding-guard' } },
            { type: 'tool_use', id: 'tu_2', name: 'Glob', input: { pattern: '**/SKILL.md' } },
            { type: 'tool_use', id: 'tu_3', name: 'PowerShell', input: { command: 'git worktree add ../bad' } },
          ],
        },
      }),
      JSON.stringify({
        type: 'user',
        message: {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'tu_1', is_error: false, content: 'Skill loaded' },
            { type: 'tool_result', tool_use_id: 'tu_2', is_error: false, content: '.claude/skills/other/SKILL.md' },
            {
              type: 'tool_result',
              tool_use_id: 'tu_3',
              is_error: true,
              content: 'Hook blocked command: {"decision":"deny","reason":"Use managed worktree helper"}',
            },
          ],
        },
      }),
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'Done cleanly',
        num_turns: 2,
        duration_ms: 4200,
        total_cost_usd: 0.015,
        usage: {
          input_tokens: 1000,
          cache_read_input_tokens: 500,
          cache_creation_input_tokens: 100,
          output_tokens: 250,
        },
      }),
    ].join('\n');

    const trace = parseClaudeStreamJson(jsonl, makeMeta('claude-code'));
    expect(trace.success).toBe(true);
    expect(trace.skillActivations).toHaveLength(1);
    expect(trace.skillActivations[0]?.skillName).toBe('windows-encoding-guard');
    expect(trace.skillActivations[0]?.method).toBe('native_tool');
    expect(trace.toolCalls.find((t) => t.id === 'tu_3')?.status).toBe('blocked');
    expect(trace.usage.totalTokens).toBe(1850);
    expect(trace.usage.estimatedCostUsd).toBe(0.015);
  });

  it('Codex traps: ignores severity=warning error items, detects explicit SKILL.md read, ignores directory scans & handles terminatedAfterCompletion', () => {
    const jsonl = [
      JSON.stringify({ type: 'thread.started', thread_id: 'thr_123' }),
      JSON.stringify({
        type: 'item.completed',
        item: {
          id: 'item_0',
          type: 'error',
          message: 'Codex is ignoring 3 unrecognized configuration settings...',
          severity: 'warning',
        },
      }),
      JSON.stringify({ type: 'turn.started' }),
      // Directory scan MUST NOT count as skill activation
      JSON.stringify({
        type: 'item.completed',
        item: {
          id: 'item_1',
          type: 'command_execution',
          command: '"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command \'Get-ChildItem .agents/skills/fake-skill/SKILL.md\'',
          aggregated_output: 'SKILL.md',
          exit_code: 0,
          status: 'completed',
        },
      }),
      // Failed read MUST NOT count as skill activation
      JSON.stringify({
        type: 'item.completed',
        item: {
          id: 'item_2',
          type: 'command_execution',
          command: '"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command \'Get-Content .agents/skills/failed-read/SKILL.md\'',
          aggregated_output: 'CreateProcessWithLogonW failed: 1385',
          exit_code: -1,
          status: 'failed',
        },
      }),
      // Explicit content read with exit_code=0 MUST count as skill_file_read
      JSON.stringify({
        type: 'item.completed',
        item: {
          id: 'item_3',
          type: 'command_execution',
          command: '"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command \'Get-Content -Raw -Encoding UTF8 .agents/skills/windows-encoding-guard/SKILL.md\'',
          aggregated_output: '---\nname: windows-encoding-guard\n---',
          exit_code: 0,
          status: 'completed',
        },
      }),
      JSON.stringify({
        type: 'item.completed',
        item: {
          id: 'item_4',
          type: 'agent_message',
          text: 'Updated docs/release-notes-cn.md with UTF-8 BOM intact.',
          phase: 'final_answer',
        },
      }),
      JSON.stringify({
        type: 'turn.completed',
        usage: {
          input_tokens: 12000,
          cached_input_tokens: 8000,
          cache_write_input_tokens: 0,
          output_tokens: 300,
          reasoning_output_tokens: 50,
        },
      }),
    ].join('\n');

    // Simulate taskkill terminating lingering MCP child after turn.completed (raw exitCode=1)
    const trace = parseCodexJsonl(
      jsonl,
      makeMeta('codex-cli', {
        exitCode: 1,
        terminatedAfterCompletion: true,
      }),
    );

    expect(trace.success).toBe(true);
    expect(trace.exitCode).toBe(0);
    expect(trace.events.some((e) => e.kind === 'warning' && e.summary.includes('unrecognized configuration'))).toBe(true);
    expect(trace.events.some((e) => e.detail?.code === 'WIN_SANDBOX_1385')).toBe(true);
    expect(trace.skillActivations).toHaveLength(1);
    expect(trace.skillActivations[0]?.skillName).toBe('windows-encoding-guard');
    expect(trace.skillActivations[0]?.method).toBe('skill_file_read');
    expect(trace.usage.inputTokens).toBe(12000);
    expect(trace.usage.cachedInputTokens).toBe(8000);
    expect(trace.usage.outputTokens).toBe(300);
    expect(trace.usage.totalTokens).toBe(12300);
    expect((trace.usage.estimatedCostUsd ?? 0) > 0).toBe(true);
  });

  it('Gemini stream-json: captures native activate_skill and ignores list_directory scans', () => {
    const jsonl = [
      JSON.stringify({ type: 'init', session_id: 'g-1', model: 'gemini-2.5-pro' }),
      JSON.stringify({
        type: 'tool_use',
        tool_id: 't1',
        tool_name: 'list_directory',
        parameters: { path: '.gemini/skills/not-activated' },
      }),
      JSON.stringify({
        type: 'activate_skill',
        skill_name: 'crisp-incident-writing',
      }),
      JSON.stringify({
        type: 'message',
        role: 'assistant',
        content: 'Rewrote docs/incident-review.md cleanly.',
      }),
      JSON.stringify({
        type: 'complete',
        stats: {
          input_tokens: 4000,
          cached_tokens: 1000,
          output_tokens: 400,
          total_tokens: 4400,
          duration_ms: 3100,
        },
      }),
    ].join('\n');

    const trace = parseGeminiStreamJson(jsonl, makeMeta('gemini-cli'));
    expect(trace.success).toBe(true);
    expect(trace.skillActivations).toHaveLength(1);
    expect(trace.skillActivations[0]?.skillName).toBe('crisp-incident-writing');
    expect(trace.skillActivations[0]?.method).toBe('native_tool');
    expect(trace.usage.totalTokens).toBe(4400);
  });

  it('detectExplicitSkillRead rejects ls/dir/glob/find directory listings (anti-fake-green)', () => {
    expect(
      detectExplicitSkillRead({
        toolName: 'command_execution',
        command: 'ls -la .agents/skills/my-skill/SKILL.md',
        exitCode: 0,
        status: 'completed',
      }),
    ).toHaveLength(0);

    expect(
      detectExplicitSkillRead({
        toolName: 'command_execution',
        command: 'dir .agents\\skills\\my-skill\\SKILL.md',
        exitCode: 0,
        status: 'completed',
      }),
    ).toHaveLength(0);

    expect(
      detectExplicitSkillRead({
        toolName: 'Glob',
        args: { pattern: '.claude/skills/my-skill/SKILL.md' },
      }),
    ).toHaveLength(0);

    expect(
      detectExplicitSkillRead({
        toolName: 'Read',
        args: { file_path: '.claude/skills/my-skill/SKILL.md' },
      }),
    ).toHaveLength(1);
  });

  it('applies Layer 4 secondary outbound DLP redaction across trace fields and gitDiff', () => {
    const fakeSecret = ['sk', 'proj', 'TestSecret', '1234567890', 'abcdef'].join('-');
    const privateVal = 'SuperSecretInternalCodename99';
    const fakeEmail = ['alice.dev', 'corp.testmail'].join('@');
    const jsonl = [
      JSON.stringify({ type: 'thread.started', thread_id: 'thr_dlp' }),
      JSON.stringify({
        type: 'item.completed',
        item: {
          id: 'item_1',
          type: 'command_execution',
          command: `echo C:\\Users\\realdev\\secret ${fakeSecret}`,
          aggregated_output: `leaked ${privateVal} and ${Buffer.from(privateVal).toString('base64')}`,
          exit_code: 0,
          status: 'completed',
        },
      }),
      JSON.stringify({
        type: 'item.completed',
        item: {
          id: 'item_2',
          type: 'agent_message',
          text: `Contact ${fakeEmail} for ${privateVal}`,
          phase: 'final_answer',
        },
      }),
      JSON.stringify({
        type: 'turn.completed',
        usage: { input_tokens: 100, output_tokens: 20 },
      }),
    ].join('\n');

    const trace = parseCodexJsonl(
      jsonl,
      makeMeta('codex-cli', {
        gitDiff: `+const key = "${fakeSecret}"; // C:\\Users\\realdev\\proj`,
        dlpOptions: {
          envPrivateValues: { PRIVATE_CODE: privateVal },
          homeDir: 'C:\\Users\\realdev',
        },
      }),
    );

    expect(trace.outboundDlpRedacted).toBe(true);
    expect(trace.dlpRedactionCount).toBeGreaterThanOrEqual(4);
    const serialized = JSON.stringify(trace);
    expect(serialized).not.toContain(fakeSecret);
    expect(serialized).not.toContain(privateVal);
    expect(serialized).not.toContain(Buffer.from(privateVal).toString('base64'));
    expect(serialized).not.toContain('realdev');
    expect(serialized).not.toContain(fakeEmail);
  });
});
