import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { syncConfigs } from '../scripts/sync-configs.mjs';

const rootDir = process.cwd();

test('syncConfigs prevents drift, protects user settings & personal skills, and expands Windows matchers', () => {
  syncConfigs(rootDir);

  const claudeMd = fs.readFileSync(path.join(rootDir, 'CLAUDE.md'), 'utf8');
  assert.match(claudeMd, /@\.codex\/AGENTS\.md/);
  assert.doesNotMatch(claudeMd, /Canonical source of truth lives in `\.claude\/`/);

  assert.equal(
    fs.existsSync(path.join(rootDir, '.claude', 'rules', 'release-checklist.md')),
    false,
    'Unscoped rule must not be copied into .claude/rules/',
  );

  const settings = JSON.parse(
    fs.readFileSync(path.join(rootDir, '.claude', 'settings.json'), 'utf8'),
  );
  assert.equal(settings.statusLine?.command, 'node ./my-statusline.mjs');
  assert.deepEqual(settings.permissions?.allow, [
    'Bash(git status)',
    'Bash(git diff)',
  ]);
  const matchers = (settings.hooks?.PreToolUse ?? []).map((h) => h.matcher).join('|');
  assert.match(matchers, /Bash\|PowerShell/);
  assert.match(matchers, /EnterWorktree/);

  assert.equal(
    fs.existsSync(
      path.join(rootDir, '.claude', 'skills', 'retired-helper', 'SKILL.md'),
    ),
    false,
    'Manifest-tracked retired skill must be removed',
  );
  assert.equal(
    fs.existsSync(
      path.join(rootDir, '.claude', 'skills', 'personal-notes', 'SKILL.md'),
    ),
    true,
    'Untracked personal skill must be preserved',
  );
});
