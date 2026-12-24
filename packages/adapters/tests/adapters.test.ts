import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CapConfigSchema, type CapProfile } from '@agentport/core';
import {
  AGY_HOOK_WRAPPER_FILENAME,
  AntigravityAdapter,
  ClaudeCodeAdapter,
  CodexCliAdapter,
  GeminiCliAdapter,
  buildFullDegradationMatrix,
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

function buildSampleProfile(rootDir: string): CapProfile {
  return {
    rootDir,
    config: CapConfigSchema.parse({
      name: 'sample-cap',
      features: {
        statusLine: { enabled: true, script: './statusline.mjs' },
        promptQueueSteer: true,
        teamSkillBridge: ['.codex/skills'],
      },
    }),
    rules: [
      {
        id: 'L0-core',
        layer: 'L0',
        file: 'rules/L0-core.md',
        content: '# Core L0\nAlways inspect real callers before editing.\n',
        alwaysOn: true,
      },
      {
        id: 'windows-shell',
        layer: 'L1',
        file: 'rules/L1-scoped/windows-shell.md',
        content: '---\npaths:\n  - "**/*.ps1"\n---\nUse semicolons in PowerShell 5.1.\n',
        paths: ['**/*.ps1'],
        alwaysOn: false,
      },
    ],
    skills: [
      {
        name: 'deep-review',
        dir: path.join(rootDir, 'skills', 'deep-review'),
        skillFile: path.join(rootDir, 'skills', 'deep-review', 'SKILL.md'),
        frontmatter: {
          name: 'deep-review',
          description: 'Interactive deep understanding review skill.',
          disableModelInvocation: false,
          supersedes: ['legacy-quiz'],
          tags: ['learning'],
          layer: 'L2',
          overrides: undefined,
        },
        body: '\nRun helper `node {{SKILL_ROOT}}/scripts/helper.mjs` inside `{{WORKSPACE_ROOT}}`.\n',
        rawContent: '',
        scripts: [],
        references: [],
        evals: [],
      },
    ],
    hooks: [
      {
        id: 'guard-shell',
        description: 'Block unsafe git worktree commands',
        event: 'PreToolUse',
        capabilities: ['shell.exec'],
        command: 'node',
        args: ['./scripts/guard.mjs'],
        timeoutSec: 20,
        async: false,
        failClosed: true,
        enabled: true,
        blockExitCode: 2,
      },
      {
        id: 'bg-stop-collector',
        description: 'Background telemetry collector on Stop',
        event: 'Stop',
        capabilities: ['any'],
        command: 'node',
        args: ['./scripts/stop.mjs'],
        timeoutSec: 15,
        async: true,
        failClosed: false,
        enabled: true,
        blockExitCode: 2,
      },
    ],
    subagents: [
      {
        name: 'security-auditor',
        description: 'Audits diffs for safety regressions',
        instructions: 'Review every changed file carefully.',
        model_tier: 'strong',
        sandbox_mode: 'read-only',
        tools: ['Read', 'Grep'],
      },
    ],
    mcpServers: [
      {
        name: 'desktop-cdp',
        mode: 'attach_endpoint',
        command: 'npx',
        args: ['chrome-devtools-mcp@latest'],
        endpoint: 'http://127.0.0.1:9222',
        env: {},
        browserConflictCheck: true,
        enabled: true,
      },
    ],
    antiPatterns: [],
  };
}

describe('Four-Target Explicit Degradation Compilers', () => {
  it('generates explicit degradation matrix (statusLine Unsupported on non-Claude, Stop async Emulated)', async () => {
    const tmp = await makeTempDir('agentport-matrix-');
    const profile = buildSampleProfile(tmp);
    const matrix = buildFullDegradationMatrix(
      profile,
      ['claude-code', 'codex-cli', 'gemini-cli', 'antigravity'],
      { targetRoot: tmp, platform: 'win32' },
    );

    const statusLineEntries = matrix.filter((e) =>
      e.capability.includes('StatusLine'),
    );
    expect(statusLineEntries.length).toBe(4);
    expect(
      statusLineEntries.find((e) => e.target === 'claude-code')?.level,
    ).toBe('Native');
    for (const nonClaude of ['codex-cli', 'gemini-cli', 'antigravity'] as const) {
      const entry = statusLineEntries.find((e) => e.target === nonClaude);
      expect(entry?.level).toBe('Unsupported');
      expect(entry?.severity).toBe('error');
    }

    const agyStop = matrix.find(
      (e) => e.target === 'antigravity' && e.capability === 'Async Stop Hooks',
    );
    expect(agyStop?.level).toBe('Emulated');
    expect(agyStop?.severity).toBe('warn');
  });

  it('expands Windows Bash|PowerShell matcher and recursively merges Claude settings.json preserving permissions & statusLine', async () => {
    const tmp = await makeTempDir('agentport-claude-merge-');
    const profile = buildSampleProfile(tmp);
    const claudeDir = path.join(tmp, '.claude');
    await fs.mkdir(claudeDir, { recursive: true });

    const existingSettings = {
      permissions: { allow: ['Read', 'Grep'], deny: ['WebFetch'] },
      statusLine: { type: 'command', command: 'node ~/.claude/statusline.mjs' },
      env: { CLAUDE_CODE_USE_POWERSHELL_TOOL: '1' },
      hooks: {
        PreToolUse: [
          {
            matcher: 'Edit',
            hooks: [{ type: 'command', command: 'node ./user-custom-hook.mjs' }],
          },
        ],
      },
    };
    const settingsPath = path.join(claudeDir, 'settings.json');
    await fs.writeFile(
      settingsPath,
      JSON.stringify(existingSettings, null, 2),
      'utf8',
    );

    const adapter = new ClaudeCodeAdapter();
    const compiled = await adapter.compile(profile, {
      targetRoot: tmp,
      platform: 'win32',
      discoveredSkills: [],
      installedGlobalPlugins: [],
    });

    const settingsCompiled = compiled.files.find(
      (f) => f.relativePath === '.claude/settings.json',
    );
    expect(settingsCompiled?.mode).toBe('json-merge');
    const overlay = JSON.parse(settingsCompiled!.content) as {
      hooks: { PreToolUse: Array<{ matcher: string }> };
    };
    expect(overlay.hooks.PreToolUse[0]?.matcher).toBe('Bash|PowerShell');

    await adapter.apply(profile, compiled);
    const merged = JSON.parse(await fs.readFile(settingsPath, 'utf8')) as Record<
      string,
      unknown
    >;

    // Existing permissions, statusLine, env, and user-defined PreToolUse hook MUST be preserved
    expect(merged.permissions).toEqual(existingSettings.permissions);
    expect(merged.statusLine).toEqual(existingSettings.statusLine);
    expect(merged.env).toEqual(existingSettings.env);
    const preToolList = (
      merged.hooks as { PreToolUse: Array<{ matcher: string }> }
    ).PreToolUse;
    expect(preToolList.some((h) => h.matcher === 'Edit')).toBe(true);
    expect(preToolList.some((h) => h.matcher === 'Bash|PowerShell')).toBe(true);
  });

  it('compiles Antigravity camelCase protojson hooks and executes generated agy-hook-wrapper.mjs in real child process (exit 2 -> exit 0 deny)', async () => {
    const tmp = await makeTempDir('agentport-agy-wrapper-');
    const profile = buildSampleProfile(tmp);
    const adapter = new AntigravityAdapter();

    const compiled = await adapter.compile(profile, {
      targetRoot: tmp,
      platform: 'win32',
      discoveredSkills: [],
      installedGlobalPlugins: ['chrome-devtools-plugin'],
    });
    expect(compiled.errors.length).toBe(0);

    // MCP CDP conflict warning emitted against installed global browser plugin
    expect(
      compiled.warnings.some((w) => w.code === 'MCP_CDP_CONFLICT'),
    ).toBe(true);

    // Verify hooks.json uses camelCase protojson structure:
    // Grouped { matcher, hooks } for PreToolUse, Flat handler array for Stop
    const hooksJsonFile = compiled.files.find(
      (f) => f.relativePath === '.agents/hooks.json',
    );
    expect(hooksJsonFile).toBeDefined();
    const hooksObj = JSON.parse(hooksJsonFile!.content) as Record<
      string,
      Record<string, unknown>
    >;
    const preToolArr = hooksObj['guard-shell']?.PreToolUse as Array<
      Record<string, unknown>
    >;
    expect(Array.isArray(preToolArr)).toBe(true);
    expect(preToolArr[0]?.matcher).toBe('run_command');
    expect(Array.isArray(preToolArr[0]?.hooks)).toBe(true);
    expect(JSON.stringify(hooksObj['guard-shell'])).toContain(
      AGY_HOOK_WRAPPER_FILENAME,
    );

    const stopArr = hooksObj['bg-stop-collector']?.Stop as Array<
      Record<string, unknown>
    >;
    expect(Array.isArray(stopArr)).toBe(true);
    expect(stopArr[0]?.type).toBe('command');
    expect(stopArr[0]?.matcher).toBeUndefined();

    // Write compiled wrapper to temp dir and run real child-process tests
    const wrapperCompiled = compiled.files.find(
      (f) => f.relativePath === `.agents/hooks/${AGY_HOOK_WRAPPER_FILENAME}`,
    );
    expect(wrapperCompiled).toBeDefined();
    const wrapperPath = path.join(tmp, AGY_HOOK_WRAPPER_FILENAME);
    await fs.writeFile(wrapperPath, wrapperCompiled!.content, 'utf8');

    // Create a legacy exit-2 blocking child hook that reads Claude-style tool_input.command
    const blockHookScript = path.join(tmp, 'legacy-block.mjs');
    await fs.writeFile(
      blockHookScript,
      `import fs from 'node:fs';
const input = JSON.parse(fs.readFileSync(0, 'utf8'));
const cmd = input.tool_input?.command || '';
if (cmd.includes('git worktree add')) {
  process.stderr.write('Blocked forbidden git worktree add command');
  process.exit(2);
}
process.exit(0);
`,
      'utf8',
    );

    // Subcase A: Antigravity camelCase stdin triggers exit 2 in child -> wrapper MUST exit 0 with {"decision":"deny"}
    const blockedPayload = JSON.stringify({
      conversationId: 'conv-001',
      hookEventName: 'PreToolUse',
      cwd: tmp,
      toolCall: {
        id: 'tc-1',
        name: 'run_command',
        args: { CommandLine: 'git worktree add ../bad-dir' },
      },
    });
    const runBlocked = spawnSync(
      process.execPath,
      [
        wrapperPath,
        '--event',
        'PreToolUse',
        '--block-exit-code',
        '2',
        '--fail-closed',
        'true',
        '--',
        process.execPath,
        blockHookScript,
      ],
      { input: blockedPayload, encoding: 'utf8', windowsHide: true },
    );

    expect(runBlocked.status).toBe(0);
    const outBlocked = JSON.parse(runBlocked.stdout.trim()) as {
      decision: string;
      reason: string;
    };
    expect(outBlocked.decision).toBe('deny');
    expect(outBlocked.reason).toContain('git worktree add');

    // Subcase B: Safe command -> wrapper exits 0 with {"decision":"allow"}
    const safePayload = JSON.stringify({
      conversationId: 'conv-001',
      hookEventName: 'PreToolUse',
      cwd: tmp,
      toolCall: {
        id: 'tc-2',
        name: 'run_command',
        args: { CommandLine: 'git status' },
      },
    });
    const runAllowed = spawnSync(
      process.execPath,
      [
        wrapperPath,
        '--event',
        'PreToolUse',
        '--block-exit-code',
        '2',
        '--fail-closed',
        'true',
        '--',
        process.execPath,
        blockHookScript,
      ],
      { input: safePayload, encoding: 'utf8', windowsHide: true },
    );
    expect(runAllowed.status).toBe(0);
    const outAllowed = JSON.parse(runAllowed.stdout.trim()) as {
      decision: string;
    };
    expect(outAllowed.decision).toBe('allow');

    // Subcase C: Child crashes with unexpected exit code 1 under fail-closed -> wrapper still exits 0 deny (no fail-open!)
    const crashScript = path.join(tmp, 'crash-hook.mjs');
    await fs.writeFile(
      crashScript,
      `process.stderr.write('Unexpected crash'); process.exit(1);\n`,
      'utf8',
    );
    const runCrash = spawnSync(
      process.execPath,
      [
        wrapperPath,
        '--event',
        'PreToolUse',
        '--block-exit-code',
        '2',
        '--fail-closed',
        'true',
        '--',
        process.execPath,
        crashScript,
      ],
      { input: safePayload, encoding: 'utf8', windowsHide: true },
    );
    expect(runCrash.status).toBe(0);
    const outCrash = JSON.parse(runCrash.stdout.trim()) as {
      decision: string;
      reason: string;
    };
    expect(outCrash.decision).toBe('deny');
    expect(outCrash.reason).toContain('Unexpected crash');
  });

  it('expands {{SKILL_ROOT}} / {{WORKSPACE_ROOT}}, detects supersedes conflicts, and errors on unregistered model names', async () => {
    const tmp = await makeTempDir('agentport-models-');
    const profile = buildSampleProfile(tmp);

    // Add unregistered model override to trigger blocking error (no silent downgrade)
    profile.subagents.push({
      name: 'bad-model-agent',
      description: 'Uses an unknown model name',
      instructions: 'Do work.',
      model_tier: 'strong',
      model_overrides: { 'codex-cli': 'mystery-unregistered-model-99' },
      sandbox_mode: 'read-only',
    });

    const codex = new CodexCliAdapter();
    const res = await codex.compile(profile, {
      targetRoot: tmp,
      workspaceDir: tmp,
      discoveredSkills: [
        {
          name: 'legacy-quiz',
          skillFile: path.join(tmp, '.agents', 'skills', 'legacy-quiz', 'SKILL.md'),
          dir: path.join(tmp, '.agents', 'skills', 'legacy-quiz'),
          source: 'agents-global',
          description: 'Old quiz skill',
          disableModelInvocation: false,
          supersedes: [],
          rawContent: '',
        },
      ],
      installedGlobalPlugins: [],
    });

    // {{SKILL_ROOT}} expanded in compiled skill
    const skillFile = res.files.find(
      (f) => f.relativePath === '.agents/skills/deep-review/SKILL.md',
    );
    expect(skillFile?.content).not.toContain('{{SKILL_ROOT}}');
    expect(skillFile?.content).toContain('.agents/skills/deep-review/scripts/helper.mjs');

    // supersedes conflict detected
    expect(res.conflicts.length).toBe(1);
    expect(res.conflicts[0]?.supersededSkill).toBe('legacy-quiz');

    // Unregistered model blocked compilation
    expect(
      res.errors.some((e) => e.code === 'UNREGISTERED_MODEL'),
    ).toBe(true);

    // Valid subagent compiled to TOML + MCP compiled to config.toml
    const auditorToml = res.files.find(
      (f) => f.relativePath === '.codex/agents/security-auditor.toml',
    );
    expect(auditorToml?.content).toContain('model = "gpt-5.4"');
    const mcpToml = res.files.find(
      (f) => f.relativePath === '.codex/config.toml',
    );
    expect(mcpToml?.content).toContain('--browserUrl');
    expect(mcpToml?.content).toContain('http://127.0.0.1:9222');

    // Gemini adapter emulates subagent as role skill and maps PreToolUse -> BeforeTool
    const gemini = new GeminiCliAdapter();
    const gRes = await gemini.compile(profile, {
      targetRoot: tmp,
      discoveredSkills: [],
      installedGlobalPlugins: [],
    });
    expect(
      gRes.files.some(
        (f) => f.relativePath === '.gemini/skills/role-security-auditor/SKILL.md',
      ),
    ).toBe(true);
    const gSettings = gRes.files.find(
      (f) => f.relativePath === '.gemini/settings.json',
    );
    expect(gSettings?.content).toContain('"BeforeTool"');
  });

  it('AntigravityAdapter.discover detects skills and hooks across all 4 workspace roots (.agents, .agent, _agents, _agent)', async () => {
    const fakeHome = await makeTempDir('agentport-agy-disc-home-');
    const wsDir = await makeTempDir('agentport-agy-disc-ws-');
    await fs.mkdir(path.join(wsDir, '_agents', 'skills', 'underscore-skill'), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(wsDir, '_agents', 'skills', 'underscore-skill', 'SKILL.md'),
      '---\nname: underscore-skill\ndescription: Skill inside _agents dir\n---\n# Skill\n',
      'utf8',
    );
    await fs.mkdir(path.join(wsDir, '_agent'), { recursive: true });
    await fs.writeFile(
      path.join(wsDir, '_agent', 'hooks.json'),
      '{"guard":{"PreToolUse":[]}}\n',
      'utf8',
    );

    const agy = new AntigravityAdapter();
    const discovered = await agy.discover({
      homeDir: fakeHome,
      workspaceDir: wsDir,
    });
    expect(discovered.skills.some((s) => s.name === 'underscore-skill')).toBe(
      true,
    );
    expect(
      discovered.hookFiles.some((f) => f.replace(/\\/g, '/').endsWith('_agent/hooks.json')),
    ).toBe(true);
  });
});
