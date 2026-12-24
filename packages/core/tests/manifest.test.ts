import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MANIFEST_FILENAME,
  applyManifestReconcile,
  createSnapshot,
  rollbackSnapshot,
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

describe('Manifest Tracking & Lossless Rollback Engine', () => {
  it('cleans unmodified retired projections while preserving user-modified and untracked personal files', async () => {
    const targetRoot = await makeTempDir('agentport-manifest-');

    // Pre-existing untracked personal skill (must NEVER be deleted)
    const personalSkill = path.join(
      targetRoot,
      '.claude',
      'skills',
      'my-personal-notes',
      'SKILL.md',
    );
    await fs.mkdir(path.dirname(personalSkill), { recursive: true });
    await fs.writeFile(personalSkill, '# My personal unmanaged skill\n', 'utf8');

    // Sync 1: writes 3 managed projections
    const first = await applyManifestReconcile({
      targetRoot,
      profileName: 'test-profile',
      target: 'claude-code',
      desiredWrites: [
        {
          targetPath: path.join(targetRoot, 'CLAUDE.md'),
          manifestKey: 'CLAUDE.md',
          content: '# Core L0 v1\n',
          kind: 'file',
        },
        {
          targetPath: path.join(
            targetRoot,
            '.claude',
            'skills',
            'retired-clean',
            'SKILL.md',
          ),
          manifestKey: '.claude/skills/retired-clean/SKILL.md',
          content: '# Retired unmodified skill\n',
          kind: 'file',
        },
        {
          targetPath: path.join(
            targetRoot,
            '.claude',
            'skills',
            'retired-edited',
            'SKILL.md',
          ),
          manifestKey: '.claude/skills/retired-edited/SKILL.md',
          content: '# Original managed content\n',
          kind: 'file',
        },
      ],
    });
    expect(first.written.length).toBe(3);

    // User manually edits one of the skills before Sync 2 retires both
    const editedPath = path.join(
      targetRoot,
      '.claude',
      'skills',
      'retired-edited',
      'SKILL.md',
    );
    await fs.writeFile(editedPath, '# User customized this skill!\n', 'utf8');

    // Sync 2: drops both retired-clean and retired-edited
    const second = await applyManifestReconcile({
      targetRoot,
      profileName: 'test-profile',
      target: 'claude-code',
      desiredWrites: [
        {
          targetPath: path.join(targetRoot, 'CLAUDE.md'),
          manifestKey: 'CLAUDE.md',
          content: '# Core L0 v2\n',
          kind: 'file',
        },
      ],
    });

    // Unmodified retired projection was cleanly removed
    expect(second.deletedRetired.length).toBe(1);
    await expect(
      fs.access(
        path.join(targetRoot, '.claude', 'skills', 'retired-clean', 'SKILL.md'),
      ),
    ).rejects.toThrow();

    // User-edited retired projection was safely preserved
    expect(second.preservedUserModified.length).toBe(1);
    expect(await fs.readFile(editedPath, 'utf8')).toBe(
      '# User customized this skill!\n',
    );

    // Untracked personal skill was completely untouched
    expect(await fs.readFile(personalSkill, 'utf8')).toBe(
      '# My personal unmanaged skill\n',
    );
  });

  it('snapshots and rolls back exact bytes (including UTF-8 BOM) and removes newly created files', async () => {
    const targetRoot = await makeTempDir('agentport-rollback-target-');
    const snapRoot = await makeTempDir('agentport-rollback-snaps-');

    // Existing file with UTF-8 BOM + Chinese characters + CRLF
    const existingFile = path.join(targetRoot, 'AGENTS.md');
    const originalBytes = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('# 原始中文规则\r\n保留每一字节。\r\n', 'utf8'),
    ]);
    await fs.writeFile(existingFile, originalBytes);

    const newFile = path.join(targetRoot, '.agents', 'hooks.json');
    const manifestPath = path.join(targetRoot, MANIFEST_FILENAME);

    // Create snapshot before sync modifies/creates files
    const snap = await createSnapshot({
      snapshotRoot: snapRoot,
      profileName: 'test-profile',
      targets: ['antigravity'],
      targetPaths: [existingFile, newFile, manifestPath],
    });

    // Simulate sync overwriting existingFile and creating newFile + manifest
    await fs.writeFile(existingFile, '# Overwritten content\n', 'utf8');
    await fs.mkdir(path.dirname(newFile), { recursive: true });
    await fs.writeFile(newFile, '{"guard":{}}\n', 'utf8');
    await fs.writeFile(manifestPath, '{"version":1}\n', 'utf8');

    // Execute rollback
    const result = await rollbackSnapshot(snapRoot, snap.id);
    expect(result.verifiedBytes).toBe(true);
    expect(result.restoredFiles).toContain(existingFile);
    expect(result.removedCreatedFiles).toContain(newFile);
    expect(result.removedCreatedFiles).toContain(manifestPath);

    // Byte-for-byte identity verified (including BOM & CRLF)
    const restoredBytes = await fs.readFile(existingFile);
    expect(Buffer.compare(restoredBytes, originalBytes)).toBe(0);
    await expect(fs.access(newFile)).rejects.toThrow();
    await expect(fs.access(manifestPath)).rejects.toThrow();
  });
});
