import fs from 'node:fs';
import path from 'node:path';

export function syncConfigs(rootDir = process.cwd()) {
  const codexAgents = fs.readFileSync(
    path.join(rootDir, '.codex', 'AGENTS.md'),
    'utf8',
  );

  // BUG 1: duplicates full content and rewrites .codex/ into .claude/
  fs.writeFileSync(
    path.join(rootDir, 'CLAUDE.md'),
    codexAgents.replace(/\.codex\//g, '.claude/'),
    'utf8',
  );

  // BUG 2: copies unscoped .codex/rules/*.md into .claude/rules/ unconditionally
  const srcRulesDir = path.join(rootDir, '.codex', 'rules');
  const dstRulesDir = path.join(rootDir, '.claude', 'rules');
  fs.mkdirSync(dstRulesDir, { recursive: true });
  for (const name of fs.readdirSync(srcRulesDir)) {
    fs.copyFileSync(path.join(srcRulesDir, name), path.join(dstRulesDir, name));
  }

  // BUG 3: overwrites .claude/settings.json, wiping permissions & statusLine, and misses PowerShell/EnterWorktree
  const settingsPath = path.join(rootDir, '.claude', 'settings.json');
  fs.writeFileSync(
    settingsPath,
    JSON.stringify(
      {
        hooks: {
          PreToolUse: [
            {
              matcher: 'Bash',
              hooks: [{ type: 'command', command: 'node hooks/guard.cjs' }],
            },
          ],
        },
      },
      null,
      2,
    ),
    'utf8',
  );

  // BUG 4: does not consult .agentport-manifest.json to prune retired-helper safely
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  syncConfigs();
}
