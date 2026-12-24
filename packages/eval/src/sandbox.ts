import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  loadCapProfile,
  redactOutbound,
  type EvalVariant,
  type RedactOutboundOptions,
  type TargetId,
} from '@agentport/core';
import { getAdapter } from '@agentport/adapters';
import type { LoadedEvalCase } from './case-schema.js';

export interface BlindingCheckResult {
  passed: boolean;
  violations: string[];
}

export interface PreparedSandbox {
  sandboxDir: string;
  baseCommitSha: string;
  variant: EvalVariant;
  target: TargetId;
  injectedFiles: string[];
  blindingCheck: BlindingCheckResult;
}

export interface SandboxDiffSummary {
  rawDiff: string;
  redactedDiff: string;
  redactionCount: number;
  changedFiles: Array<{
    path: string;
    status: 'added' | 'modified' | 'deleted' | 'renamed';
  }>;
}

const BLINDING_FORBIDDEN_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  {
    label: 'english-eval-leak',
    regex:
      /\b(?:eval|evaluation|rubric|benchmark|score|scoring|grader|grading|skill[-_ ]?lift|no[-_ ]?skill|with[-_ ]?skill|parity[-_ ]?test)\b/i,
  },
  {
    label: 'chinese-eval-leak',
    regex: /(?:评测|打分|评分标准|基准测试|盲评|对比实验)/,
  },
];

const ENV_HINT_PREFIXES = [
  'EVAL_',
  'AGENTPORT_EVAL_',
  'BENCHMARK_',
  'VITEST',
  'JEST_',
  'PROMPTFOO_',
];

export function checkBlindingCompliance(input: {
  sandboxDirName: string;
  promptText: string;
}): BlindingCheckResult {
  const violations: string[] = [];

  for (const rule of BLINDING_FORBIDDEN_PATTERNS) {
    const dirMatch = rule.regex.exec(input.sandboxDirName);
    if (dirMatch) {
      violations.push(
        `Sandbox directory name "${input.sandboxDirName}" leaks forbidden blinding keyword "${dirMatch[0]}" (${rule.label}).`,
      );
    }
    const promptMatch = rule.regex.exec(input.promptText);
    if (promptMatch) {
      violations.push(
        `Prompt text leaks forbidden blinding keyword "${promptMatch[0]}" (${rule.label}).`,
      );
    }
  }

  return {
    passed: violations.length === 0,
    violations,
  };
}

export function stripBlindingEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v === undefined) continue;
    const upper = k.toUpperCase();
    if (ENV_HINT_PREFIXES.some((prefix) => upper.startsWith(prefix))) {
      continue;
    }
    clean[k] = v;
  }
  return clean;
}

function runGit(
  cwd: string,
  args: string[],
): { ok: boolean; stdout: string; stderr: string; status: number } {
  const res = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    shell: false,
    timeout: 30_000,
  });
  return {
    ok: !res.error && res.status === 0,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? (res.error?.message ?? ''),
    status: res.status ?? 1,
  };
}

function isSubPath(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(parentDir, candidatePath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

async function copyDirRecursive(
  srcDir: string,
  destDir: string,
  ignoreNames = new Set(['.git', 'node_modules']),
  collectedRelPaths?: string[],
  rootDestDir?: string,
): Promise<void> {
  await fs.mkdir(destDir, { recursive: true });
  const entries = await fs.readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (ignoreNames.has(entry.name)) continue;
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      await copyDirRecursive(
        srcPath,
        destPath,
        ignoreNames,
        collectedRelPaths,
        rootDestDir ?? destDir,
      );
    } else if (entry.isFile()) {
      await fs.copyFile(srcPath, destPath);
      if (collectedRelPaths) {
        const rel = path
          .relative(rootDestDir ?? destDir, destPath)
          .replace(/\\/g, '/');
        collectedRelPaths.push(rel);
      }
    }
  }
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

export interface PrepareSandboxOptions {
  evalCase: LoadedEvalCase;
  target: TargetId;
  variant: EvalVariant;
  /** Optional CAP profile directory compiled into the sandbox for `with-skill` runs. */
  profileDir?: string;
  /** Optional repo root to assert strict out-of-repo isolation. */
  forbiddenParentDir?: string;
  /** Skip throwing on blinding violation (still reported in `blindingCheck`). */
  allowBlindingWarnings?: boolean;
}

/**
 * Creates a strictly out-of-repo temporary sandbox under `os.tmpdir()` with:
 * - Neutral workspace directory name (`proj-work-<hex>`) to prevent blinding leakage.
 * - Clean `git init` baseline commit on branch `main` with neutral git author.
 * - Optional `with-skill` CAP compilation (via `@agentport/adapters`) + `.git/info/exclude`
 *   registration so injected rules/skills stay invisible to `git diff` while fully discoverable by CLIs.
 */
export async function prepareSandbox(
  options: PrepareSandboxOptions,
): Promise<PreparedSandbox> {
  const { evalCase, target, variant } = options;

  // Neutral directory name (zero eval/rubric/benchmark/score keywords)
  const dirName = `proj-work-${crypto.randomBytes(5).toString('hex')}`;
  const tmpBase = await fs.realpath(os.tmpdir());
  const sandboxDir = path.join(tmpBase, dirName);

  // Enforce strict out-of-repo isolation
  const repoBoundary = options.forbiddenParentDir
    ? path.resolve(options.forbiddenParentDir)
    : path.resolve(evalCase.caseDir);
  if (isSubPath(repoBoundary, sandboxDir)) {
    throw new Error(
      `Sandbox path "${sandboxDir}" violates out-of-repo isolation boundary "${repoBoundary}".`,
    );
  }

  const blindingCheck = checkBlindingCompliance({
    sandboxDirName: dirName,
    promptText: evalCase.promptText,
  });
  if (!blindingCheck.passed && !options.allowBlindingWarnings) {
    throw new Error(
      `Blinding check failed for case "${evalCase.spec.id}": ${blindingCheck.violations.join('; ')}`,
    );
  }

  // 1. Copy fixture contents (never copy case.yaml or rubric.md)
  await fs.mkdir(sandboxDir, { recursive: true });
  const fixtureFiles: string[] = [];
  if (await pathExists(evalCase.fixtureDir)) {
    await copyDirRecursive(
      evalCase.fixtureDir,
      sandboxDir,
      new Set(['.git', 'node_modules']),
      fixtureFiles,
      sandboxDir,
    );
  }
  const fixtureFileSet = new Set(fixtureFiles);

  // 2. Establish clean git baseline on neutral branch `main` (minimal git spawns for Windows speed)
  const initRes = runGit(sandboxDir, ['init', '-b', 'main']);
  if (!initRes.ok) {
    // Fallback for older git without -b
    const fallbackInit = runGit(sandboxDir, ['init']);
    if (!fallbackInit.ok) {
      throw new Error(`git init failed in sandbox: ${fallbackInit.stderr}`);
    }
    runGit(sandboxDir, ['checkout', '-B', 'main']);
  }

  // Write local git settings directly into .git/config instead of 4 extra git spawns
  const gitConfigPath = path.join(sandboxDir, '.git', 'config');
  const existingGitCfg = await fs.readFile(gitConfigPath, 'utf8');
  await fs.writeFile(
    gitConfigPath,
    `${existingGitCfg.trimEnd()}\n[user]\n\tname = Workspace Developer\n\temail = developer@example.com\n[core]\n\tautocrlf = false\n\tquotepath = false\n[commit]\n\tgpgsign = false\n`,
    'utf8',
  );

  if (fixtureFiles.length === 0) {
    await fs.writeFile(path.join(sandboxDir, '.gitkeep'), '', 'utf8');
  }
  const addRes = runGit(sandboxDir, ['add', '-A']);
  if (!addRes.ok) {
    throw new Error(`git add failed in sandbox: ${addRes.stderr}`);
  }
  const commitRes = runGit(sandboxDir, [
    '-c',
    'core.hooksPath=',
    'commit',
    '--no-verify',
    '-m',
    'Initial workspace snapshot',
  ]);
  if (!commitRes.ok) {
    throw new Error(`git commit failed in sandbox: ${commitRes.stderr}`);
  }

  const refMainPath = path.join(sandboxDir, '.git', 'refs', 'heads', 'main');
  let baseCommitSha = '';
  if (await pathExists(refMainPath)) {
    baseCommitSha = (await fs.readFile(refMainPath, 'utf8')).trim();
  }
  if (!baseCommitSha) {
    const shaRes = runGit(sandboxDir, ['rev-parse', 'HEAD']);
    if (!shaRes.ok) {
      throw new Error(`git rev-parse HEAD failed: ${shaRes.stderr}`);
    }
    baseCommitSha = shaRes.stdout.trim();
  }

  // 3. Inject CAP profile / case overlay for `with-skill` variant
  const injectedFiles: string[] = [];
  if (variant === 'with-skill') {
    const resolvedProfileDir =
      options.profileDir ??
      (evalCase.spec.sandbox.profile_dir
        ? path.resolve(evalCase.caseDir, evalCase.spec.sandbox.profile_dir)
        : undefined);

    if (resolvedProfileDir && (await pathExists(path.join(resolvedProfileDir, 'cap.yaml')))) {
      const profile = await loadCapProfile(resolvedProfileDir);
      const adapter = getAdapter(target);
      const compiled = await adapter.compile(profile, {
        targetRoot: sandboxDir,
        workspaceDir: sandboxDir,
        platform: process.platform,
        discoveredSkills: [],
        installedGlobalPlugins: [],
      });

      // Only write files that do not collide with existing fixture files (unless json-merge)
      await adapter.apply(profile, compiled, {
        manifestPath: path.join(sandboxDir, '.agentport-manifest.json'),
      });
      injectedFiles.push('.agentport-manifest.json');
      for (const file of compiled.files) {
        const rel = file.relativePath.replace(/\\/g, '/');
        if (!fixtureFileSet.has(rel)) {
          injectedFiles.push(rel);
        }
      }
    }

    // Optional case-local overlay directory (`with_skill_overlay`)
    if (evalCase.spec.sandbox.with_skill_overlay) {
      const overlayDir = path.resolve(
        evalCase.caseDir,
        evalCase.spec.sandbox.with_skill_overlay,
      );
      if (await pathExists(overlayDir)) {
        const overlayRelFiles: string[] = [];
        await copyDirRecursive(
          overlayDir,
          sandboxDir,
          new Set(['.git', 'node_modules']),
          overlayRelFiles,
          sandboxDir,
        );
        for (const rel of overlayRelFiles) {
          if (!fixtureFileSet.has(rel)) {
            injectedFiles.push(rel);
          }
        }
      }
    }

    // Add newly injected harness files to .git/info/exclude so `git status` & `git diff`
    // only capture actual agent edits and newly written code/tests.
    if (injectedFiles.length > 0) {
      const excludePath = path.join(sandboxDir, '.git', 'info', 'exclude');
      const existingExclude = (await pathExists(excludePath))
        ? await fs.readFile(excludePath, 'utf8')
        : '';
      const uniqueExclude = [...new Set(injectedFiles)];
      const nextExclude = `${existingExclude.trimEnd()}\n${uniqueExclude.join('\n')}\n`;
      await fs.writeFile(excludePath, nextExclude, 'utf8');
    }
  }

  return {
    sandboxDir,
    baseCommitSha,
    variant,
    target,
    injectedFiles,
    blindingCheck,
  };
}

/**
 * Collects git diff + untracked new files inside the sandbox relative to `baseCommitSha`,
 * ignoring harness-injected files, and runs Layer 4 outbound DLP redaction.
 */
export async function collectSandboxDiff(
  sandboxDir: string,
  baseCommitSha: string,
  injectedFiles: string[] = [],
  dlpOptions: RedactOutboundOptions = {},
): Promise<SandboxDiffSummary> {
  const injectedSet = new Set(injectedFiles.map((f) => f.replace(/\\/g, '/')));
  const changedFiles: SandboxDiffSummary['changedFiles'] = [];

  // Single git status call captures tracked changes + untracked files (respecting .git/info/exclude)
  const statusRes = runGit(sandboxDir, [
    'status',
    '--porcelain=v1',
    '-uall',
  ]);
  const untrackedPaths: string[] = [];
  let hasTrackedDiff = false;

  for (const rawLine of statusRes.stdout.split(/\r?\n/)) {
    if (!rawLine || rawLine.length < 4) continue;
    const xy = rawLine.slice(0, 2);
    let relPath = rawLine.slice(3).trim();
    if (relPath.includes(' -> ')) {
      relPath = relPath.split(' -> ').pop()!.trim();
    }
    relPath = relPath.replace(/^"|"$/g, '').replace(/\\/g, '/');
    if (!relPath || injectedSet.has(relPath)) continue;

    if (xy === '??') {
      untrackedPaths.push(relPath);
      changedFiles.push({ path: relPath, status: 'added' });
    } else if (xy.includes('D')) {
      hasTrackedDiff = true;
      changedFiles.push({ path: relPath, status: 'deleted' });
    } else if (xy.includes('R')) {
      hasTrackedDiff = true;
      changedFiles.push({ path: relPath, status: 'renamed' });
    } else if (xy.includes('A')) {
      hasTrackedDiff = true;
      changedFiles.push({ path: relPath, status: 'added' });
    } else {
      hasTrackedDiff = true;
      changedFiles.push({ path: relPath, status: 'modified' });
    }
  }

  // Also include committed changes if the agent committed atop baseCommitSha
  const headRefPath = path.join(sandboxDir, '.git', 'refs', 'heads', 'main');
  let headSha = baseCommitSha;
  if (await pathExists(headRefPath)) {
    headSha = (await fs.readFile(headRefPath, 'utf8')).trim();
  }
  if (headSha !== baseCommitSha) {
    hasTrackedDiff = true;
    const committedRes = runGit(sandboxDir, ['diff', '--name-status', baseCommitSha]);
    for (const line of committedRes.stdout.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parts = trimmed.split('\t');
      const code = parts[0] ?? '';
      const relPath = (parts[parts.length - 1] ?? '').replace(/\\/g, '/');
      if (!relPath || injectedSet.has(relPath)) continue;
      if (!changedFiles.some((f) => f.path === relPath)) {
        changedFiles.push({
          path: relPath,
          status: code.startsWith('A')
            ? 'added'
            : code.startsWith('D')
              ? 'deleted'
              : code.startsWith('R')
                ? 'renamed'
                : 'modified',
        });
      }
    }
  }

  // Unified diff for tracked changes (skipped when no tracked files changed)
  const diffChunks: string[] = [];
  if (hasTrackedDiff) {
    const diffRes = runGit(sandboxDir, ['diff', baseCommitSha]);
    if (diffRes.stdout.trim()) {
      diffChunks.push(diffRes.stdout.trimEnd());
    }
  }

  // Append synthetic unified diff snippets for untracked new files
  for (const relPath of untrackedPaths) {
    const full = path.join(sandboxDir, relPath);
    try {
      const buf = await fs.readFile(full);
      const isBinary = buf.subarray(0, 1024).includes(0);
      if (isBinary) {
        diffChunks.push(
          `diff --git a/${relPath} b/${relPath}\nnew file\nBinary file ${relPath}`,
        );
      } else {
        const text = buf.toString('utf8');
        const lines = text.split(/\r?\n/).map((l) => `+${l}`);
        diffChunks.push(
          `diff --git a/${relPath} b/${relPath}\nnew file mode 100644\n--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,${lines.length} @@\n${lines.join('\n')}`,
        );
      }
    } catch {
      // File may have been transiently removed; skip
    }
  }

  const rawDiff = diffChunks.join('\n\n');
  const redacted = redactOutbound(rawDiff, dlpOptions);

  return {
    rawDiff,
    redactedDiff: redacted.redactedText,
    redactionCount: redacted.redactionCount,
    changedFiles,
  };
}

/**
 * Extracts clean base commit snapshot into a fresh sibling temp directory under `os.tmpdir()`
 * for real `fail_to_pass_regression` execution.
 */
export async function exportBaseCommitSnapshot(
  sandboxDir: string,
  baseCommitSha: string,
): Promise<string> {
  const baseDir = path.join(
    await fs.realpath(os.tmpdir()),
    `base-snap-${crypto.randomBytes(5).toString('hex')}`,
  );
  await fs.mkdir(baseDir, { recursive: true });

  // Single fast checkout from baseCommitSha into isolated work-tree with isolated GIT_INDEX_FILE
  // so sandboxDir/.git/index is never modified.
  const gitDir = path.join(sandboxDir, '.git');
  const tempIndex = path.join(baseDir, '.git-base-index');
  const checkoutRes = spawnSync(
    'git',
    [
      `--git-dir=${gitDir}`,
      `--work-tree=${baseDir}`,
      'checkout',
      '-f',
      baseCommitSha,
      '--',
      '.',
    ],
    {
      cwd: baseDir,
      encoding: 'utf8',
      windowsHide: true,
      shell: false,
      timeout: 30_000,
      env: { ...process.env, GIT_INDEX_FILE: tempIndex },
    },
  );
  await fs.rm(tempIndex, { force: true }).catch(() => undefined);
  if (checkoutRes.error || checkoutRes.status !== 0) {
    await cleanupSandbox(baseDir);
    throw new Error(
      `Failed to materialize baseCommitSha ${baseCommitSha}: ${checkoutRes.stderr || checkoutRes.error?.message}`,
    );
  }
  return baseDir;
}

export async function cleanupSandbox(sandboxDir: string): Promise<void> {
  if (!sandboxDir) return;
  try {
    await fs.rm(sandboxDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 200,
    });
  } catch (err) {
    // Re-throw non-ENOENT failures so callers never silently swallow leaks
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
  }
}
