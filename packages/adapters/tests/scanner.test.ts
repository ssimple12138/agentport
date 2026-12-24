import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { scanEnvironment } from '../src/index.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function writeFileEnsure(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, 'utf8');
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('Read-Only Environment Scanner (All 7 Fault Classes)', () => {
  it('detects all 7 real-world cross-agent migration fault classes in synthetic fixture', async () => {
    const homeDir = await makeTempDir('agentport-scan-home-');
    const wsDir = await makeTempDir('agentport-scan-ws-');

    // 1. Fault 1: Workspace AGENTS.md > 24,000 B + Rule hijacking a disabled skill
    const oversizedBody = [
      '# Workspace Rules',
      '| Bugfix | 必须调用 /legacy-heavy-flow 执行完整流程 |',
      '## Large Background Archive',
      'Repeated engineering guideline entry for truncation testing.\n'.repeat(450),
    ].join('\n');
    await writeFileEnsure(path.join(wsDir, 'AGENTS.md'), oversizedBody);

    // 2. Fault 2: Hardcoded ~/.claude path inside Antigravity plugin skill + nonstandard plugin rule name
    await writeFileEnsure(
      path.join(
        homeDir,
        '.gemini',
        'config',
        'plugins',
        'custom-personal',
        'rules',
        'claude-prefs.md',
      ),
      '# Migrated personal prefs\n',
    );
    await writeFileEnsure(
      path.join(
        homeDir,
        '.gemini',
        'config',
        'plugins',
        'custom-personal',
        'skills',
        'deep-study',
        'SKILL.md',
      ),
      `---
name: deep-study
description: "陪用户亲手学会、吃透一件事，用闭卷讲解和真实反馈验证掌握。用户说亲自学习、练熟或点名本 skill 时使用。普通问答和直接交付不用它。"
---
Run \`node ~/.claude/skills/deep-study/scripts/render.cjs\`
`,
    );

    // 3. Fault 3: Duplicate / competing trigger skill in ~/.agents/skills
    await writeFileEnsure(
      path.join(homeDir, '.agents', 'skills', 'study-loop', 'SKILL.md'),
      `---
name: study-loop
description: "陪用户亲手学会、搞懂或练熟一件事，用最小尝试、闭卷讲解和真实反馈检验。只在用户明确要亲自学习、练习或点名本 skill 时使用。普通问答和直接交付照常处理。"
---
# Legacy Study Loop
`,
    );

    // 4. Fault 4: Missing Windows PowerShell matcher in .codex/hooks.json
    await writeFileEnsure(
      path.join(wsDir, '.codex', 'hooks.json'),
      JSON.stringify(
        {
          hooks: {
            PreToolUse: [
              {
                matcher: '^Bash$',
                hooks: [{ type: 'command', command: 'node .codex/hooks/guard.cjs' }],
              },
            ],
          },
        },
        null,
        2,
      ),
    );
    await writeFileEnsure(
      path.join(wsDir, '.codex', 'hooks', 'guard.cjs'),
      'process.exit(0);\n',
    );

    // 5. Fault 5 & 6: Unbridged .codex/skills (3 skills) + stale .claude/skills mirror (2 skills) + unscoped .claude/rules + disabled skill
    for (const skName of ['skill-alpha', 'skill-beta', 'legacy-heavy-flow']) {
      await writeFileEnsure(
        path.join(wsDir, '.codex', 'skills', skName, 'SKILL.md'),
        `---\nname: ${skName}\ndescription: "Team skill ${skName}"\ndisable-model-invocation: ${skName === 'legacy-heavy-flow'}\n---\n# ${skName}\n`,
      );
    }
    for (const skName of ['skill-alpha', 'skill-beta']) {
      await writeFileEnsure(
        path.join(wsDir, '.claude', 'skills', skName, 'SKILL.md'),
        `---\nname: ${skName}\ndescription: "Mirrored ${skName}"\n---\n# ${skName}\n`,
      );
    }
    await writeFileEnsure(
      path.join(wsDir, '.claude', 'rules', 'unscoped-guide.md'),
      '# No paths frontmatter here!\n',
    );

    // 7. Fault 7: Workspace CDP attach .mcp.json vs global chrome-devtools-plugin + Claude statusLine & async Stop
    await writeFileEnsure(
      path.join(wsDir, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          'chrome-devtools': {
            command: 'npx',
            args: ['chrome-devtools-mcp@latest', '--browserUrl', 'http://127.0.0.1:9222'],
          },
        },
      }),
    );
    await fs.mkdir(
      path.join(homeDir, '.gemini', 'config', 'plugins', 'chrome-devtools-plugin'),
      { recursive: true },
    );
    await writeFileEnsure(
      path.join(homeDir, '.claude', 'settings.json'),
      JSON.stringify({
        env: { CLAUDE_CODE_USE_POWERSHELL_TOOL: '1' },
        statusLine: { type: 'command', command: 'node ~/.claude/statusline.mjs' },
        hooks: {
          Stop: [{ hooks: [{ type: 'command', command: 'node stop.mjs', async: true }] }],
        },
      }),
    );

    const report = await scanEnvironment({
      homeDir,
      workspaceDir: wsDir,
      platform: 'win32',
    });

    const categories = new Set(report.findings.map((f) => f.category));
    expect(categories.has('rule-budget-overflow')).toBe(true);
    expect(categories.has('rule-hijacking')).toBe(true);
    expect(categories.has('hardcoded-host-path')).toBe(true);
    expect(categories.has('nonstandard-plugin-rule')).toBe(true);
    const pluginRuleFinding = report.findings.find(
      (f) => f.category === 'nonstandard-plugin-rule',
    );
    expect(pluginRuleFinding?.severity).toBe('info');
    expect(categories.has('duplicate-or-competing-skill')).toBe(true);
    expect(categories.has('windows-matcher-missing')).toBe(true);
    expect(categories.has('unbridged-team-skills')).toBe(true);
    expect(categories.has('missing-safety-hooks')).toBe(true);
    expect(categories.has('stale-skill-mirror')).toBe(true);
    expect(categories.has('unscoped-rule-pollution')).toBe(true);
    expect(categories.has('mcp-cdp-conflict')).toBe(true);
    expect(categories.has('unportable-capability')).toBe(true);

    // Ensure homeDir absolute path is never leaked in redacted paths
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(homeDir);
  });
});
