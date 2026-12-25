import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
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

export interface SanitizedCodexTomlResult {
  sanitized: string;
  referencedCatalogFile?: string;
  strippedKeys: string[];
  strippedSections: string[];
}

export interface IsolatedCliHome {
  target: TargetId;
  /** Neutral out-of-repo temp directory strictly under os.tmpdir(). */
  homeDir: string;
  /** Environment overrides pointing the CLI at the clean isolated config root. */
  envOverrides: Record<string, string>;
  /** Env keys that must be deleted to avoid leaking host global instructions. */
  unsetEnvKeys: string[];
  /** Extra target-specific CLI flags enforcing pure no-skill isolation. */
  extraArgs: string[];
  /** Sanitized relative paths copied into the isolated home. */
  copiedFiles: string[];
  /** Global guidance/skill/memory/plugin entries detected and excluded from isolation. */
  strippedEntries: string[];
}

export interface PrepareIsolatedCliHomeOptions {
  target: TargetId;
  /** Override real user home dir (defaults to os.homedir()). */
  sourceHomeDir?: string;
  /** Explicit override for source CODEX_HOME. */
  sourceCodexHome?: string;
  /** Explicit override for source CLAUDE_CONFIG_DIR. */
  sourceClaudeConfigDir?: string;
  /** Explicit override for source Gemini config dir (<home>/.gemini). */
  sourceGeminiConfigDir?: string;
  /**
   * Optional workspace/sandbox directories to mark `trust_level = "trusted"` inside the
   * disposable isolated Codex `config.toml` (plus `--trust`), enabling project-local
   * `.codex/hooks.json` without ever modifying the host `~/.codex/config.toml`.
   */
  trustedProjectPaths?: string[];
}

/**
 * Resolves `os.tmpdir()` to a canonical long path on Windows (avoiding 8.3 short paths like
 * `USER~1` so Codex `[projects.'...']` trust keys match the working directory exactly).
 */
async function resolveCanonicalTmpDir(): Promise<string> {
  try {
    if (typeof fsSync.realpathSync.native === 'function') {
      return fsSync.realpathSync.native(os.tmpdir());
    }
  } catch {
    // Fallback to fs.realpath below
  }
  return fs.realpath(os.tmpdir());
}

/**
 * Renders Codex `[projects.'<path>']` TOML trust blocks for disposable isolated `CODEX_HOME`
 * configs. Lowercases Windows paths to match Codex CLI's internal project-trust lookup.
 */
export function formatCodexTrustedProjectToml(
  projectPaths: string[],
  platform: NodeJS.Platform = process.platform,
): string {
  const seen = new Set<string>();
  const blocks: string[] = [];
  for (const rawPath of projectPaths) {
    if (!rawPath || !rawPath.trim()) continue;
    let resolved =
      platform === 'win32' && /^[A-Za-z]:[\\/]/.test(rawPath)
        ? path.win32.resolve(rawPath)
        : path.resolve(rawPath);
    if (platform === process.platform) {
      try {
        if (typeof fsSync.realpathSync.native === 'function') {
          resolved = fsSync.realpathSync.native(resolved);
        }
      } catch {
        // Directory may not yet exist in synthetic unit tests; keep resolved path
      }
    }
    const key = platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) continue;
    seen.add(key);
    const tomlKey = key.includes("'")
      ? `"${key.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
      : `'${key}'`;
    blocks.push(`[projects.${tomlKey}]\ntrust_level = "trusted"\n`);
  }
  return blocks.join('\n');
}

const CODEX_TOP_LEVEL_STRIP_KEYS = new Set([
  'model_instructions_file',
  'experimental_instructions_file',
  'developer_instructions',
  'instructions',
  'notify',
  'project_doc_fallback_filenames',
  'project_doc_max_bytes',
  'profile',
]);

const CODEX_ALLOWED_SECTION_ROOTS = new Set([
  'model_providers',
  'windows',
  'sandbox_workspace_write',
  'shell_environment_policy',
  'features',
]);

const CODEX_FEATURES_STRIP_KEYS = new Set([
  'memories',
  'goals',
  'plugins',
  'skills',
  'collaboration_modes',
]);

const CODEX_POLLUTING_ENTRIES = [
  'AGENTS.md',
  'AGENTS.override.md',
  'skills',
  'memories_v2',
  'rules',
  'plugins',
  'hooks',
  'hooks.json',
  'sessions',
  'archived_sessions',
  'vendor_imports',
];

const CLAUDE_POLLUTING_ENTRIES = [
  'CLAUDE.md',
  'skills',
  'rules',
  'plugins',
  'commands',
  'agents',
  'hooks',
  'projects',
];

const GEMINI_POLLUTING_ENTRIES = [
  'GEMINI.md',
  'skills',
  'rules',
  'commands',
  'extensions',
  'antigravity',
];

const CLAUDE_SAFE_SETTINGS_KEYS = new Set([
  'env',
  'apiKeyHelper',
  'model',
  'awsAuthRefresh',
  'forceLoginMethod',
  'forceLoginOrgUUID',
]);

const GEMINI_SAFE_SETTINGS_KEYS = new Set([
  'selectedAuthType',
  'security',
  'model',
  'theme',
]);

function extractTomlSectionRoot(headerLine: string): string {
  const trimmed = headerLine.trim();
  const inner = trimmed
    .replace(/^\[\[?/, '')
    .replace(/\]\]?(?:\s*#.*)?$/, '')
    .trim();
  if (!inner) return '';
  const match = /^(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))/.exec(inner);
  return (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').toLowerCase();
}

function stripTomlInlineComment(valuePart: string): string {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < valuePart.length; i += 1) {
    const ch = valuePart[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inDouble && ch === '\\') {
      escaped = true;
      continue;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
    } else if (!inDouble && ch === "'") {
      inSingle = !inSingle;
    } else if (!inSingle && !inDouble && ch === '#') {
      return valuePart.slice(0, i).trim();
    }
  }
  return valuePart.trim();
}

function computeBracketAndMultilineDelta(
  text: string,
  state: { bracketDepth: number; braceDepth: number; tripleQuote: '"""' | "'''" | null },
): void {
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  while (i < text.length) {
    if (state.tripleQuote) {
      const endIdx = text.indexOf(state.tripleQuote, i);
      if (endIdx === -1) return;
      state.tripleQuote = null;
      i = endIdx + 3;
      continue;
    }
    const ch = text[i]!;
    if (escaped) {
      escaped = false;
      i += 1;
      continue;
    }
    if (inDouble && ch === '\\') {
      escaped = true;
      i += 1;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (text.startsWith('"""', i)) {
        state.tripleQuote = '"""';
        i += 3;
        continue;
      }
      if (text.startsWith("'''", i)) {
        state.tripleQuote = "'''";
        i += 3;
        continue;
      }
      if (ch === '#') return;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
    } else if (!inDouble && ch === "'") {
      inSingle = !inSingle;
    } else if (!inSingle && !inDouble) {
      if (ch === '[') state.bracketDepth += 1;
      else if (ch === ']') state.bracketDepth = Math.max(0, state.bracketDepth - 1);
      else if (ch === '{') state.braceDepth += 1;
      else if (ch === '}') state.braceDepth = Math.max(0, state.braceDepth - 1);
    }
    i += 1;
  }
}

/**
 * Clean-room sanitizer for `~/.codex/config.toml` during isolated `no-skill` runs.
 * Preserves authentication & provider settings (`model`, `model_provider`, `[model_providers.*]`,
 * `[windows]`, `model_catalog_json`) while stripping all user guidance keys, plugins, marketplaces,
 * MCP servers, hooks, project trust lists, desktop state, and memories.
 */
export function sanitizeCodexConfigToml(rawToml: string): SanitizedCodexTomlResult {
  const lines = rawToml.replace(/^\uFEFF/, '').split(/\r?\n/);
  const keptLines: string[] = [];
  const strippedKeys: string[] = [];
  const strippedSections: string[] = [];
  let referencedCatalogFile: string | undefined;

  let currentSectionRoot: string | null = null;
  let keepingCurrentSection = true;
  let skippingMultilineValue = false;
  const skipState: {
    bracketDepth: number;
    braceDepth: number;
    tripleQuote: '"""' | "'''" | null;
  } = { bracketDepth: 0, braceDepth: 0, tripleQuote: null };

  for (const line of lines) {
    const trimmed = line.trim();

    if (skippingMultilineValue) {
      computeBracketAndMultilineDelta(line, skipState);
      if (
        skipState.bracketDepth === 0 &&
        skipState.braceDepth === 0 &&
        skipState.tripleQuote === null
      ) {
        skippingMultilineValue = false;
      }
      continue;
    }

    if (/^\s*\[/.test(line) && !trimmed.startsWith('#')) {
      const root = extractTomlSectionRoot(trimmed);
      currentSectionRoot = root;
      keepingCurrentSection = CODEX_ALLOWED_SECTION_ROOTS.has(root);
      if (keepingCurrentSection) {
        keptLines.push(line);
      } else {
        const sectionLabel = trimmed.replace(/^\[+/, '').replace(/\]+(?:\s*#.*)?$/, '').trim();
        strippedSections.push(sectionLabel || root);
      }
      continue;
    }

    if (!keepingCurrentSection) {
      continue;
    }

    const kvMatch = /^\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*=(.*)$/.exec(line);
    if (kvMatch) {
      const key = (kvMatch[1] ?? kvMatch[2] ?? kvMatch[3] ?? '').toLowerCase();
      const rawVal = kvMatch[4] ?? '';

      const shouldStripTopLevel =
        currentSectionRoot === null && CODEX_TOP_LEVEL_STRIP_KEYS.has(key);
      const shouldStripFeature =
        currentSectionRoot === 'features' && CODEX_FEATURES_STRIP_KEYS.has(key);

      if (shouldStripTopLevel || shouldStripFeature) {
        strippedKeys.push(
          currentSectionRoot ? `${currentSectionRoot}.${key}` : key,
        );
        skipState.bracketDepth = 0;
        skipState.braceDepth = 0;
        skipState.tripleQuote = null;
        computeBracketAndMultilineDelta(rawVal, skipState);
        if (
          skipState.bracketDepth > 0 ||
          skipState.braceDepth > 0 ||
          skipState.tripleQuote !== null
        ) {
          skippingMultilineValue = true;
        }
        continue;
      }

      if (currentSectionRoot === null && key === 'model_catalog_json') {
        const cleanVal = stripTomlInlineComment(rawVal);
        const strMatch = /^(?:"([^"]+)"|'([^']+)')$/.exec(cleanVal);
        const candidate = strMatch?.[1] ?? strMatch?.[2];
        if (candidate) {
          referencedCatalogFile = candidate;
        }
      }
    }

    keptLines.push(line);
  }

  const body = keptLines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const memoriesBlock = '[memories]\ngenerate_memories = false\nuse_memories = false\n';
  const sanitized = body ? `${body}\n\n${memoriesBlock}` : memoriesBlock;

  return {
    sanitized,
    referencedCatalogFile,
    strippedKeys,
    strippedSections,
  };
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
  const tmpBase = await resolveCanonicalTmpDir();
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
  try {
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

        // Store the harness apply manifest inside `.git/info/` so it NEVER collides with
        // fixture-owned `.agentport-manifest.json` files (e.g. eval-01) or leaks harness branding.
        await adapter.apply(profile, compiled, {
          manifestPath: path.join(sandboxDir, '.git', 'info', 'cap-injected-manifest.json'),
        });
        for (const file of compiled.files) {
          const rel = file.relativePath.replace(/\\/g, '/');
          if (!fixtureFileSet.has(rel)) {
            injectedFiles.push(rel);
          }
        }

        // Copy supporting hook scripts referenced by CAP hooks (e.g. hooks/block-worktree-add.cjs)
        // into the sandbox and register them in injectedFiles so fail-closed wrappers never fail with ENOENT.
        const profileHooksDir = path.join(resolvedProfileDir, 'hooks');
        if (await pathExists(profileHooksDir)) {
          const hookEntries = await fs.readdir(profileHooksDir, {
            withFileTypes: true,
          });
          for (const entry of hookEntries) {
            if (!entry.isFile() || !/\.(?:cjs|mjs|js|ps1|sh)$/i.test(entry.name)) {
              continue;
            }
            const rel = `hooks/${entry.name}`;
            if (fixtureFileSet.has(rel)) continue;
            const destPath = path.join(sandboxDir, 'hooks', entry.name);
            await fs.mkdir(path.dirname(destPath), { recursive: true });
            await fs.copyFile(path.join(profileHooksDir, entry.name), destPath);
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
  } catch (err) {
    await cleanupSandbox(sandboxDir);
    throw err;
  }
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
    await resolveCanonicalTmpDir(),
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

async function copyFileIfPresent(
  srcPath: string,
  destPath: string,
  relLabel: string,
  copiedFiles: string[],
): Promise<boolean> {
  if (!(await pathExists(srcPath))) return false;
  const stat = await fs.stat(srcPath);
  if (!stat.isFile()) return false;
  await fs.mkdir(path.dirname(destPath), { recursive: true });
  await fs.copyFile(srcPath, destPath);
  copiedFiles.push(relLabel);
  return true;
}

async function recordStrippedEntries(
  sourceDir: string,
  candidates: string[],
  strippedEntries: string[],
): Promise<void> {
  for (const name of candidates) {
    if (await pathExists(path.join(sourceDir, name))) {
      strippedEntries.push(name);
    }
  }
}

/**
 * Constructs a clean-room temporary CLI configuration home under `os.tmpdir()` for pure
 * `no-skill` baseline runs (and optional strict isolation).
 *
 * - **codex-cli**: Copies ONLY `auth.json`, client identity files (`cap_sid`/`installation_id`),
 *   a sanitized `config.toml` (auth/provider retained; global instructions, plugins, marketplaces,
 *   MCP servers, hooks, projects, and memories stripped), and relative `model_catalog_json` if referenced.
 *   Strictly excludes `AGENTS.md`, `AGENTS.override.md`, `skills/`, `memories_v2/`, `rules/`, `plugins/`, `hooks/`.
 * - **claude-code**: Copies ONLY `.credentials.json` and a minimal sanitized `settings.json`
 *   (auth/model/env only; hooks/plugins/statusLine/customInstructions stripped), sets `CLAUDE_CONFIG_DIR`,
 *   and attaches `--setting-sources local --disable-slash-commands --strict-mcp-config`.
 * - **gemini-cli**: Creates `<tmp>/.gemini` with ONLY auth files (`oauth_creds.json`, `google_accounts.json`,
 *   `installation_id`) and minimal sanitized `settings.json`, sets `GEMINI_CLI_HOME`, unsets `GEMINI_SYSTEM_MD`,
 *   and strictly excludes `GEMINI.md`, `skills/`, `rules/`, `commands/`, `extensions/`.
 */
export async function prepareIsolatedCliHome(
  options: PrepareIsolatedCliHomeOptions,
): Promise<IsolatedCliHome> {
  const realTmp = await resolveCanonicalTmpDir();
  // Neutral directory name (zero blinding-leak keywords)
  const homeDir = path.join(
    realTmp,
    `proj-cfg-${crypto.randomBytes(5).toString('hex')}`,
  );
  await fs.mkdir(homeDir, { recursive: true });

  const resolvedUserHome = options.sourceHomeDir
    ? path.resolve(options.sourceHomeDir)
    : os.homedir();
  const copiedFiles: string[] = [];
  const strippedEntries: string[] = [];

  if (options.target === 'codex-cli') {
    const sourceCodexDir = options.sourceCodexHome
      ? path.resolve(options.sourceCodexHome)
      : !options.sourceHomeDir && process.env.CODEX_HOME
        ? path.resolve(process.env.CODEX_HOME)
        : path.join(resolvedUserHome, '.codex');

    if (await pathExists(sourceCodexDir)) {
      await recordStrippedEntries(
        sourceCodexDir,
        CODEX_POLLUTING_ENTRIES,
        strippedEntries,
      );

      await copyFileIfPresent(
        path.join(sourceCodexDir, 'auth.json'),
        path.join(homeDir, 'auth.json'),
        'auth.json',
        copiedFiles,
      );
      await copyFileIfPresent(
        path.join(sourceCodexDir, 'cap_sid'),
        path.join(homeDir, 'cap_sid'),
        'cap_sid',
        copiedFiles,
      );
      await copyFileIfPresent(
        path.join(sourceCodexDir, 'installation_id'),
        path.join(homeDir, 'installation_id'),
        'installation_id',
        copiedFiles,
      );

      const trustedBlock = formatCodexTrustedProjectToml(
        options.trustedProjectPaths ?? [],
      );
      const appendTrust = (baseToml: string): string =>
        trustedBlock ? `${baseToml.trimEnd()}\n\n${trustedBlock}` : baseToml;

      const srcConfigPath = path.join(sourceCodexDir, 'config.toml');
      if (await pathExists(srcConfigPath)) {
        const rawToml = await fs.readFile(srcConfigPath, 'utf8');
        const sanitizedRes = sanitizeCodexConfigToml(rawToml);
        await fs.writeFile(
          path.join(homeDir, 'config.toml'),
          appendTrust(sanitizedRes.sanitized),
          'utf8',
        );
        copiedFiles.push('config.toml');
        for (const k of sanitizedRes.strippedKeys) {
          strippedEntries.push(`config.toml:${k}`);
        }
        for (const sec of sanitizedRes.strippedSections) {
          strippedEntries.push(`config.toml:[${sec}]`);
        }

        if (
          sanitizedRes.referencedCatalogFile &&
          !path.isAbsolute(sanitizedRes.referencedCatalogFile)
        ) {
          const srcCatalog = path.resolve(
            sourceCodexDir,
            sanitizedRes.referencedCatalogFile,
          );
          if (isSubPath(sourceCodexDir, srcCatalog)) {
            const relCatalog = path
              .relative(sourceCodexDir, srcCatalog)
              .replace(/\\/g, '/');
            await copyFileIfPresent(
              srcCatalog,
              path.join(homeDir, relCatalog),
              relCatalog,
              copiedFiles,
            );
          }
        }
      } else {
        await fs.writeFile(
          path.join(homeDir, 'config.toml'),
          appendTrust('[memories]\ngenerate_memories = false\nuse_memories = false\n'),
          'utf8',
        );
        copiedFiles.push('config.toml');
      }
    } else {
      const trustedBlock = formatCodexTrustedProjectToml(
        options.trustedProjectPaths ?? [],
      );
      const baseToml = '[memories]\ngenerate_memories = false\nuse_memories = false\n';
      await fs.writeFile(
        path.join(homeDir, 'config.toml'),
        trustedBlock ? `${baseToml}\n${trustedBlock}` : baseToml,
        'utf8',
      );
      copiedFiles.push('config.toml');
    }

    const codexExtraArgs: string[] = [];
    if ((options.trustedProjectPaths?.length ?? 0) > 0) {
      // Safe because CODEX_HOME is bound to the disposable temp homeDir; never mutates host ~/.codex/config.toml
      codexExtraArgs.push('--trust');
    }

    return {
      target: options.target,
      homeDir,
      envOverrides: { CODEX_HOME: homeDir },
      unsetEnvKeys: ['CODEX_INSTRUCTIONS'],
      extraArgs: codexExtraArgs,
      copiedFiles,
      strippedEntries,
    };
  }

  if (options.target === 'claude-code') {
    const sourceClaudeDir = options.sourceClaudeConfigDir
      ? path.resolve(options.sourceClaudeConfigDir)
      : !options.sourceHomeDir && process.env.CLAUDE_CONFIG_DIR
        ? path.resolve(process.env.CLAUDE_CONFIG_DIR)
        : path.join(resolvedUserHome, '.claude');

    if (await pathExists(sourceClaudeDir)) {
      await recordStrippedEntries(
        sourceClaudeDir,
        CLAUDE_POLLUTING_ENTRIES,
        strippedEntries,
      );

      await copyFileIfPresent(
        path.join(sourceClaudeDir, '.credentials.json'),
        path.join(homeDir, '.credentials.json'),
        '.credentials.json',
        copiedFiles,
      );

      const srcSettingsPath = path.join(sourceClaudeDir, 'settings.json');
      if (await pathExists(srcSettingsPath)) {
        const raw = await fs.readFile(srcSettingsPath, 'utf8');
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          const safeSettings: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(parsed)) {
            if (CLAUDE_SAFE_SETTINGS_KEYS.has(k)) {
              safeSettings[k] = v;
            } else {
              strippedEntries.push(`settings.json:${k}`);
            }
          }
          await fs.writeFile(
            path.join(homeDir, 'settings.json'),
            `${JSON.stringify(safeSettings, null, 2)}\n`,
            'utf8',
          );
          copiedFiles.push('settings.json');
        } catch (err) {
          throw new Error(
            `Failed to parse source Claude settings.json during isolated home preparation: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }

    return {
      target: options.target,
      homeDir,
      envOverrides: { CLAUDE_CONFIG_DIR: homeDir },
      unsetEnvKeys: [],
      extraArgs: [
        '--setting-sources',
        'local',
        '--disable-slash-commands',
        '--strict-mcp-config',
      ],
      copiedFiles,
      strippedEntries,
    };
  }

  if (options.target === 'gemini-cli') {
    const sourceGeminiDir = options.sourceGeminiConfigDir
      ? path.resolve(options.sourceGeminiConfigDir)
      : !options.sourceHomeDir && process.env.GEMINI_CLI_HOME
        ? path.join(path.resolve(process.env.GEMINI_CLI_HOME), '.gemini')
        : path.join(resolvedUserHome, '.gemini');

    const isolatedGeminiSubdir = path.join(homeDir, '.gemini');
    await fs.mkdir(isolatedGeminiSubdir, { recursive: true });

    if (await pathExists(sourceGeminiDir)) {
      await recordStrippedEntries(
        sourceGeminiDir,
        GEMINI_POLLUTING_ENTRIES,
        strippedEntries,
      );

      for (const authFile of [
        'oauth_creds.json',
        'google_accounts.json',
        'installation_id',
      ]) {
        await copyFileIfPresent(
          path.join(sourceGeminiDir, authFile),
          path.join(isolatedGeminiSubdir, authFile),
          `.gemini/${authFile}`,
          copiedFiles,
        );
      }

      const srcSettingsPath = path.join(sourceGeminiDir, 'settings.json');
      if (await pathExists(srcSettingsPath)) {
        const raw = await fs.readFile(srcSettingsPath, 'utf8');
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          const safeSettings: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(parsed)) {
            if (GEMINI_SAFE_SETTINGS_KEYS.has(k)) {
              safeSettings[k] = v;
            } else {
              strippedEntries.push(`.gemini/settings.json:${k}`);
            }
          }
          await fs.writeFile(
            path.join(isolatedGeminiSubdir, 'settings.json'),
            `${JSON.stringify(safeSettings, null, 2)}\n`,
            'utf8',
          );
          copiedFiles.push('.gemini/settings.json');
        } catch (err) {
          throw new Error(
            `Failed to parse source Gemini settings.json during isolated home preparation: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }

    return {
      target: options.target,
      homeDir,
      envOverrides: { GEMINI_CLI_HOME: homeDir },
      unsetEnvKeys: ['GEMINI_SYSTEM_MD'],
      extraArgs: [],
      copiedFiles,
      strippedEntries,
    };
  }

  // Antigravity (`agy`) top-level CLI does not expose a separate AGY_HOME env var.
  // Enforce `--disable-slash-commands` for no-skill baseline and audit existing host global dirs read-only.
  if (options.target === 'antigravity') {
    for (const [sub, label] of [
      [path.join('.gemini', 'config'), '~/.gemini/config (read-only notice: top-level agy CLI has no AGY_HOME override)'],
      [path.join('.agents', 'skills'), '~/.agents/skills (read-only notice)'],
      [path.join('.gemini', 'antigravity-cli', 'settings.json'), '~/.gemini/antigravity-cli/settings.json (read-only notice)'],
    ] as const) {
      if (await pathExists(path.join(resolvedUserHome, sub))) {
        strippedEntries.push(label);
      }
    }
    return {
      target: options.target,
      homeDir,
      envOverrides: {},
      unsetEnvKeys: [],
      extraArgs: ['--disable-slash-commands'],
      copiedFiles,
      strippedEntries,
    };
  }

  return {
    target: options.target,
    homeDir,
    envOverrides: {},
    unsetEnvKeys: [],
    extraArgs: [],
    copiedFiles,
    strippedEntries,
  };
}

export async function cleanupIsolatedCliHome(
  isolated: IsolatedCliHome | undefined,
): Promise<void> {
  if (!isolated) return;
  await cleanupSandbox(isolated.homeDir);
}
