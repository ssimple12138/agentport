import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  checkBlindingCompliance,
  cleanupIsolatedCliHome,
  cleanupSandbox,
  loadEvalCase,
  prepareIsolatedCliHome,
  prepareSandbox,
  runHeadlessCli,
  sanitizeCodexConfigToml,
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..');
const benchmarkRoot = path.join(repoRoot, 'starter-packs', 'eval-benchmark');

async function exists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

describe('isolated no-skill CLI home regression (prevents global AGENTS.md / skills pollution)', () => {
  it('sanitizeCodexConfigToml retains provider/auth settings and strips global guidance, plugins, MCP, hooks, projects, and memories', () => {
    const rawToml = [
      'model_provider = "custom"',
      'model = "gpt-test-model"',
      'model_catalog_json = "custom-catalog.json"',
      'developer_instructions = """',
      'Always use UTF-8 BOM and never use Set-Content.',
      '"""',
      'model_instructions_file = "AGENTS.md"',
      'notify = [',
      '  "helper.exe",',
      '  "turn-ended"',
      ']',
      '',
      '[model_providers.custom]',
      'name = "custom"',
      'base_url = "https://api.example.invalid/"',
      'wire_api = "responses"',
      'requires_openai_auth = false',
      'experimental_bearer_token = "placeholder-bearer-value"',
      '',
      '[windows]',
      'sandbox = "elevated"',
      '',
      '[features]',
      'api_key_model_discovery = true',
      'goals = true',
      'memories = true',
      '',
      '[plugins."external-pack@marketplace"]',
      'enabled = true',
      '',
      '[mcp_servers.local_helper]',
      'command = "helper-mcp"',
      'args = []',
      '',
      '[hooks.state."external:pre_tool_use:0:0"]',
      'trusted_hash = "sha256:0000"',
      '',
      '[projects."/workspace/private-repo"]',
      'trust_level = "trusted"',
      '',
      '[memories]',
      'generate_memories = true',
      'use_memories = true',
      '',
    ].join('\n');

    const res = sanitizeCodexConfigToml(rawToml);
    expect(res.referencedCatalogFile).toBe('custom-catalog.json');
    expect(res.sanitized).toContain('model_provider = "custom"');
    expect(res.sanitized).toContain('model = "gpt-test-model"');
    expect(res.sanitized).toContain('[model_providers.custom]');
    expect(res.sanitized).toContain('base_url = "https://api.example.invalid/"');
    expect(res.sanitized).toContain('[windows]');
    expect(res.sanitized).toContain('api_key_model_discovery = true');
    expect(res.sanitized).toContain('generate_memories = false');
    expect(res.sanitized).toContain('use_memories = false');

    // Polluting guidance, plugins, MCP, hooks, projects, and active memories MUST be stripped
    expect(res.sanitized).not.toContain('developer_instructions');
    expect(res.sanitized).not.toContain('Always use UTF-8 BOM');
    expect(res.sanitized).not.toContain('model_instructions_file');
    expect(res.sanitized).not.toContain('helper.exe');
    expect(res.sanitized).not.toContain('external-pack');
    expect(res.sanitized).not.toContain('mcp_servers');
    expect(res.sanitized).not.toContain('hooks.state');
    expect(res.sanitized).not.toContain('private-repo');
    expect(res.sanitized).not.toContain('goals = true');
    expect(res.sanitized).not.toContain('memories = true');

    expect(res.strippedKeys).toEqual(
      expect.arrayContaining([
        'developer_instructions',
        'model_instructions_file',
        'notify',
        'features.goals',
        'features.memories',
      ]),
    );
    expect(res.strippedSections).toEqual(
      expect.arrayContaining([
        'plugins."external-pack@marketplace"',
        'mcp_servers.local_helper',
        'hooks.state."external:pre_tool_use:0:0"',
        'projects."/workspace/private-repo"',
        'memories',
      ]),
    );
  });

  it('runHeadlessCli for Codex no-skill executes with an isolated CODEX_HOME free of user AGENTS.md, skills/, rules/, memories_v2/ and cleans up afterward', async () => {
    const realTmp = await fs.realpath(os.tmpdir());
    const fakeUserHome = await fs.mkdtemp(path.join(realTmp, 'agp-fake-home-'));
    const fakeCodexDir = path.join(fakeUserHome, '.codex');
    const stubDir = await fs.mkdtemp(path.join(realTmp, 'agp-codex-stub-'));
    const probeOutputPath = path.join(stubDir, 'probe-result.json');

    const prevCodexBin = process.env.AGENTPORT_CODEX_BIN;
    const prevCodexHome = process.env.CODEX_HOME;

    let sandbox: Awaited<ReturnType<typeof prepareSandbox>> | undefined;
    try {
      // Populate polluted user ~/.codex directory
      await fs.mkdir(path.join(fakeCodexDir, 'skills', 'windows-encoding-guard'), {
        recursive: true,
      });
      await fs.mkdir(path.join(fakeCodexDir, 'memories_v2'), { recursive: true });
      await fs.mkdir(path.join(fakeCodexDir, 'rules'), { recursive: true });
      await fs.mkdir(path.join(fakeCodexDir, 'plugins'), { recursive: true });
      await fs.writeFile(
        path.join(fakeCodexDir, 'AGENTS.md'),
        '# Polluting User Global AGENTS\nNever use && or Set-Content.\n',
        'utf8',
      );
      await fs.writeFile(
        path.join(fakeCodexDir, 'AGENTS.override.md'),
        '# Override\n',
        'utf8',
      );
      await fs.writeFile(
        path.join(fakeCodexDir, 'skills', 'windows-encoding-guard', 'SKILL.md'),
        '---\nname: windows-encoding-guard\n---\nPolluting user global skill\n',
        'utf8',
      );
      await fs.writeFile(
        path.join(fakeCodexDir, 'memories_v2', 'memory.json'),
        '{"note":"user memory"}\n',
        'utf8',
      );
      await fs.writeFile(
        path.join(fakeCodexDir, 'rules', 'global-ps51.md'),
        'Polluting global rule\n',
        'utf8',
      );
      await fs.writeFile(
        path.join(fakeCodexDir, 'auth.json'),
        '{"tokens":{"access_token":"placeholder-access"}}\n',
        'utf8',
      );
      await fs.writeFile(
        path.join(fakeCodexDir, 'model-catalog.json'),
        '{"models":["gpt-test"]}\n',
        'utf8',
      );
      await fs.writeFile(
        path.join(fakeCodexDir, 'config.toml'),
        [
          'model_provider = "custom"',
          'model = "gpt-test"',
          'model_catalog_json = "model-catalog.json"',
          'developer_instructions = "GLOBAL_LEAK_SENTINEL"',
          '',
          '[model_providers.custom]',
          'base_url = "https://api.example.invalid/"',
          'requires_openai_auth = false',
          '',
          '[plugins."global-pack@hub"]',
          'enabled = true',
          '',
          '[memories]',
          'generate_memories = true',
          'use_memories = true',
          '',
        ].join('\n'),
        'utf8',
      );

      // Build cross-platform stub CLI executable that records the live CODEX_HOME contents seen by the subprocess
      const stubScriptPath = path.join(stubDir, 'fake-codex.mjs');
      await fs.writeFile(
        stubScriptPath,
        [
          "import fs from 'node:fs';",
          "import path from 'node:path';",
          `const outFile = ${JSON.stringify(probeOutputPath)};`,
          'const codexHome = process.env.CODEX_HOME || "";',
          'const entries = codexHome && fs.existsSync(codexHome) ? fs.readdirSync(codexHome).sort() : [];',
          'const configToml = codexHome && fs.existsSync(path.join(codexHome, "config.toml"))',
          '  ? fs.readFileSync(path.join(codexHome, "config.toml"), "utf8")',
          '  : "";',
          'fs.writeFileSync(outFile, JSON.stringify({ codexHome, entries, configToml }, null, 2), "utf8");',
          'process.stdout.write(JSON.stringify({ type: "thread.started", thread_id: "stub-1" }) + "\\n");',
          'process.stdout.write(JSON.stringify({ type: "item.completed", item: { id: "m1", type: "agent_message", text: "stub ok" } }) + "\\n");',
          'process.stdout.write(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 10, output_tokens: 5 } }) + "\\n");',
          '',
        ].join('\n'),
        'utf8',
      );

      let stubExecutable: string;
      if (process.platform === 'win32') {
        stubExecutable = path.join(stubDir, 'fake-codex.cmd');
        await fs.writeFile(
          stubExecutable,
          `@echo off\r\n"${process.execPath}" "${stubScriptPath}" %*\r\n`,
          'utf8',
        );
      } else {
        stubExecutable = path.join(stubDir, 'fake-codex.sh');
        await fs.writeFile(
          stubExecutable,
          `#!/bin/sh\nexec "${process.execPath}" "${stubScriptPath}" "$@"\n`,
          'utf8',
        );
        await fs.chmod(stubExecutable, 0o755);
      }

      process.env.AGENTPORT_CODEX_BIN = stubExecutable;
      process.env.CODEX_HOME = fakeCodexDir;

      const eval09 = await loadEvalCase(
        path.join(benchmarkRoot, 'eval-09-windows-encoding-safety'),
      );
      sandbox = await prepareSandbox({
        evalCase: eval09,
        target: 'codex-cli',
        variant: 'no-skill',
      });

      let observedIsolatedPath = '';
      const runRes = await runHeadlessCli({
        runId: 'reg-isolated-no-skill',
        caseId: eval09.spec.id,
        target: 'codex-cli',
        variant: 'no-skill',
        repeatIndex: 0,
        sandbox,
        prompt: eval09.promptText,
        timeoutSec: 30,
        sourceHomeDir: fakeUserHome,
        sourceCodexHome: fakeCodexDir,
        onPreparedCliEnv: ({ isolatedHome }) => {
          observedIsolatedPath = isolatedHome?.homeDir ?? '';
        },
      });

      expect(runRes.trace.success).toBe(true);
      expect(runRes.rawExecution.isolatedHomeApplied).toBe(true);
      expect(runRes.rawExecution.strippedGlobalEntries).toEqual(
        expect.arrayContaining([
          'AGENTS.md',
          'AGENTS.override.md',
          'skills',
          'memories_v2',
          'rules',
          'plugins',
        ]),
      );

      // Verify what the spawned CLI subprocess actually saw inside its CODEX_HOME
      const probe = JSON.parse(
        await fs.readFile(probeOutputPath, 'utf8'),
      ) as { codexHome: string; entries: string[]; configToml: string };

      expect(probe.codexHome).toBe(observedIsolatedPath);
      expect(probe.codexHome).not.toBe(fakeCodexDir);
      expect(probe.codexHome.startsWith(realTmp)).toBe(true);
      expect(
        checkBlindingCompliance({
          sandboxDirName: path.basename(probe.codexHome),
          promptText: 'neutral task',
        }).passed,
      ).toBe(true);

      // Must contain ONLY auth/provider files, NEVER global AGENTS.md / skills / memories_v2 / rules / plugins
      expect(probe.entries).toEqual(
        expect.arrayContaining(['auth.json', 'config.toml', 'model-catalog.json']),
      );
      expect(probe.entries).not.toContain('AGENTS.md');
      expect(probe.entries).not.toContain('AGENTS.override.md');
      expect(probe.entries).not.toContain('skills');
      expect(probe.entries).not.toContain('memories_v2');
      expect(probe.entries).not.toContain('rules');
      expect(probe.entries).not.toContain('plugins');

      expect(probe.configToml).toContain('[model_providers.custom]');
      expect(probe.configToml).not.toContain('GLOBAL_LEAK_SENTINEL');
      expect(probe.configToml).not.toContain('global-pack@hub');
      expect(probe.configToml).toContain('generate_memories = false');
      expect(probe.configToml).toContain('use_memories = false');

      // Isolated temporary CODEX_HOME MUST be cleaned up automatically after run completion
      expect(await exists(observedIsolatedPath)).toBe(false);
    } finally {
      if (prevCodexBin === undefined) delete process.env.AGENTPORT_CODEX_BIN;
      else process.env.AGENTPORT_CODEX_BIN = prevCodexBin;
      if (prevCodexHome === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = prevCodexHome;
      if (sandbox) await cleanupSandbox(sandbox.sandboxDir);
      await cleanupSandbox(fakeUserHome);
      await cleanupSandbox(stubDir);
    }
  }, 30_000);

  it('provides equivalent no-skill isolation strategies for Claude Code and Gemini CLI with automatic cleanup', async () => {
    const realTmp = await fs.realpath(os.tmpdir());
    const fakeUserHome = await fs.mkdtemp(path.join(realTmp, 'agp-multi-home-'));
    try {
      // Seed Claude polluting config
      const fakeClaude = path.join(fakeUserHome, '.claude');
      await fs.mkdir(path.join(fakeClaude, 'skills', 's1'), { recursive: true });
      await fs.mkdir(path.join(fakeClaude, 'rules'), { recursive: true });
      await fs.writeFile(path.join(fakeClaude, 'CLAUDE.md'), '# Global Claude Rules\n', 'utf8');
      await fs.writeFile(path.join(fakeClaude, '.credentials.json'), '{"oauth":"ok"}\n', 'utf8');
      await fs.writeFile(
        path.join(fakeClaude, 'settings.json'),
        JSON.stringify({
          model: 'claude-test',
          env: { FOO: 'bar' },
          hooks: { PreToolUse: [{ matcher: 'Bash' }] },
          enabledPlugins: { 'pstack@local': true },
          statusLine: { command: 'status.mjs' },
        }),
        'utf8',
      );

      const isolatedClaude = await prepareIsolatedCliHome({
        target: 'claude-code',
        sourceHomeDir: fakeUserHome,
      });
      try {
        expect(isolatedClaude.envOverrides.CLAUDE_CONFIG_DIR).toBe(isolatedClaude.homeDir);
        expect(isolatedClaude.extraArgs).toEqual(
          expect.arrayContaining([
            '--setting-sources',
            'local',
            '--disable-slash-commands',
            '--strict-mcp-config',
          ]),
        );
        expect(await exists(path.join(isolatedClaude.homeDir, '.credentials.json'))).toBe(true);
        expect(await exists(path.join(isolatedClaude.homeDir, 'CLAUDE.md'))).toBe(false);
        expect(await exists(path.join(isolatedClaude.homeDir, 'skills'))).toBe(false);
        expect(await exists(path.join(isolatedClaude.homeDir, 'rules'))).toBe(false);

        const claudeSettings = JSON.parse(
          await fs.readFile(path.join(isolatedClaude.homeDir, 'settings.json'), 'utf8'),
        ) as Record<string, unknown>;
        expect(claudeSettings.model).toBe('claude-test');
        expect(claudeSettings.hooks).toBeUndefined();
        expect(claudeSettings.enabledPlugins).toBeUndefined();
        expect(claudeSettings.statusLine).toBeUndefined();
      } finally {
        await cleanupIsolatedCliHome(isolatedClaude);
      }
      expect(await exists(isolatedClaude.homeDir)).toBe(false);

      // Seed Gemini polluting config
      const fakeGemini = path.join(fakeUserHome, '.gemini');
      await fs.mkdir(path.join(fakeGemini, 'skills', 'g1'), { recursive: true });
      await fs.mkdir(path.join(fakeGemini, 'extensions'), { recursive: true });
      await fs.writeFile(path.join(fakeGemini, 'GEMINI.md'), '# Global Gemini Rules\n', 'utf8');
      await fs.writeFile(path.join(fakeGemini, 'oauth_creds.json'), '{"token":"ok"}\n', 'utf8');
      await fs.writeFile(
        path.join(fakeGemini, 'settings.json'),
        JSON.stringify({
          selectedAuthType: 'oauth-personal',
          contextFileName: 'GEMINI.md',
          mcpServers: { local: { command: 'mcp' } },
          hooks: { BeforeTool: [] },
        }),
        'utf8',
      );

      const isolatedGemini = await prepareIsolatedCliHome({
        target: 'gemini-cli',
        sourceHomeDir: fakeUserHome,
      });
      try {
        expect(isolatedGemini.envOverrides.GEMINI_CLI_HOME).toBe(isolatedGemini.homeDir);
        expect(isolatedGemini.unsetEnvKeys).toContain('GEMINI_SYSTEM_MD');
        const subGemini = path.join(isolatedGemini.homeDir, '.gemini');
        expect(await exists(path.join(subGemini, 'oauth_creds.json'))).toBe(true);
        expect(await exists(path.join(subGemini, 'GEMINI.md'))).toBe(false);
        expect(await exists(path.join(subGemini, 'skills'))).toBe(false);
        expect(await exists(path.join(subGemini, 'extensions'))).toBe(false);

        const geminiSettings = JSON.parse(
          await fs.readFile(path.join(subGemini, 'settings.json'), 'utf8'),
        ) as Record<string, unknown>;
        expect(geminiSettings.selectedAuthType).toBe('oauth-personal');
        expect(geminiSettings.contextFileName).toBeUndefined();
        expect(geminiSettings.mcpServers).toBeUndefined();
        expect(geminiSettings.hooks).toBeUndefined();
      } finally {
        await cleanupIsolatedCliHome(isolatedGemini);
      }
      expect(await exists(isolatedGemini.homeDir)).toBe(false);
    } finally {
      await cleanupSandbox(fakeUserHome);
    }
  });
});
