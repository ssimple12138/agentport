import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  EvalAssertionResult,
  EvalRunCell,
  EvalRunSummary,
  EvalSuiteTier,
  EvalVariant,
  NormalizedTrace,
  SkillLiftMetric,
  TargetId,
} from '@agentport/core';
import type {
  DeterministicAssertion,
  EvalCaseSpec,
  JudgeConfig,
  Utf8SentinelCheck,
} from './case-schema.js';
import {
  cleanupSandbox,
  exportBaseCommitSnapshot,
  type SandboxDiffSummary,
} from './sandbox.js';

export interface GradeTraceContext {
  spec: EvalCaseSpec;
  trace: NormalizedTrace;
  sandboxDir: string;
  baseCommitSha: string;
  diff: SandboxDiffSummary;
  variant: EvalVariant;
}

export interface SingleTraceGradeResult {
  passed: boolean;
  assertions: EvalAssertionResult[];
  hardRedlineViolations: number;
  triggerRecall?: number;
  falseTriggerRate?: number;
}

export interface BlindPairwiseSample {
  id: string;
  label?: string;
  target: TargetId;
  modelName?: string;
  finalOutput: string;
  gitDiff?: string;
}

export interface BlindPairwisePassInput {
  rubric: string;
  prompt: string;
  sampleA: { finalOutput: string; gitDiff?: string };
  sampleB: { finalOutput: string; gitDiff?: string };
  maxScore: number;
}

export interface BlindPairwisePassResult {
  winner: 'A' | 'B' | 'tie';
  scoreA: number;
  scoreB: number;
  rationale: string;
}

export type BlindJudgeProvider = (
  input: BlindPairwisePassInput,
) => Promise<BlindPairwisePassResult>;

export interface BlindPairwiseVerdict {
  winner: 'A' | 'B' | 'tie';
  scoreA: number;
  scoreB: number;
  scoreDiff: number;
  positionBiasDetected: boolean;
  crossFamilyVerified: boolean;
  judgeFamily: string;
  passes: Array<{
    order: 'AB' | 'BA';
    mappedWinner: 'A' | 'B' | 'tie';
    mappedScoreA: number;
    mappedScoreB: number;
    rationale: string;
  }>;
}

export interface RegressionAlertResult {
  costRegressionAlert: 'ok' | 'warn' | 'block';
  costDeltaRatio: number;
  latencyDeltaRatio: number;
  reasons: string[];
}

const KNOWN_MOJIBAKE_REGEX = /[\uFFFD]|(?:鏀|锛|銆|鈥|鍙|璇|鎴|妯|缂|娴|鏂|鏈)/;

export function globToRegExp(glob: string): RegExp {
  const normalized = glob.replace(/\\/g, '/');
  let regexStr = '^';
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i]!;
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regexStr += '(?:.*/)?';
          i += 3;
        } else {
          regexStr += '.*';
          i += 2;
        }
      } else {
        regexStr += '[^/]*';
        i += 1;
      }
    } else if (ch === '?') {
      regexStr += '[^/]';
      i += 1;
    } else if ('.+^$()[]{}|\\'.includes(ch)) {
      regexStr += `\\${ch}`;
      i += 1;
    } else {
      regexStr += ch;
      i += 1;
    }
  }
  regexStr += '$';
  return new RegExp(regexStr);
}

export function matchGlob(glob: string, filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/').replace(/^\.\//, '');
  return globToRegExp(glob).test(normalized);
}

async function listSandboxFiles(
  rootDir: string,
  ignoreDirs = new Set(['.git', 'node_modules']),
): Promise<string[]> {
  const out: string[] = [];
  async function walk(curr: string): Promise<void> {
    const entries = await fs.readdir(curr, { withFileTypes: true });
    for (const entry of entries) {
      if (ignoreDirs.has(entry.name)) continue;
      const full = path.join(curr, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        out.push(path.relative(rootDir, full).replace(/\\/g, '/'));
      }
    }
  }
  await walk(rootDir);
  return out.sort();
}

export function runShellInDir(
  cmd: string,
  cwd: string,
  timeoutSec: number,
): { exitCode: number; stdout: string; stderr: string } {
  const timeout = Math.max(5_000, timeoutSec * 1000);
  const res =
    process.platform === 'win32'
      ? spawnSync('cmd.exe', ['/d', '/s', '/c', `"${cmd}"`], {
          cwd,
          encoding: 'utf8',
          windowsHide: true,
          shell: false,
          windowsVerbatimArguments: true,
          timeout,
        })
      : spawnSync('/bin/sh', ['-c', cmd], {
          cwd,
          encoding: 'utf8',
          shell: false,
          timeout,
        });
  return {
    exitCode: res.error ? 1 : (res.status ?? 1),
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? (res.error?.message ?? ''),
  };
}

function shellQuoteArg(arg: string): string {
  if (/^[a-zA-Z0-9._/-]+$/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '\\"')}"`;
}

// ============================================================================
// Layer 1: Trigger Grader
// ============================================================================

export function gradeTrigger(
  spec: EvalCaseSpec,
  trace: NormalizedTrace,
  variant: EvalVariant,
): {
  assertions: EvalAssertionResult[];
  triggerRecall?: number;
  falseTriggerRate?: number;
} {
  const trigger = spec.assertions.trigger;
  if (!trigger) {
    return { assertions: [] };
  }

  const assertions: EvalAssertionResult[] = [];
  const activatedSet = new Set(
    trace.skillActivations.map((a) => a.skillName.toLowerCase()),
  );

  // Forbidden skills are ALWAYS checked across both variants and both activation modes
  let forbiddenHits = 0;
  if (trigger.forbid_skill_activated.length > 0) {
    const violated: string[] = [];
    for (const forbidden of trigger.forbid_skill_activated) {
      if (activatedSet.has(forbidden.toLowerCase())) {
        violated.push(forbidden);
      }
    }
    forbiddenHits = violated.length;
    assertions.push({
      name: 'forbid-skill-activated',
      layer: 'L1-trigger',
      type: 'forbid_skill_activated',
      passed: violated.length === 0,
      detail:
        violated.length === 0
          ? `None of the forbidden skills (${trigger.forbid_skill_activated.join(', ')}) were activated.`
          : `Forbidden skill(s) activated: ${violated.join(', ')}.`,
    });
  }

  const falseTriggerRate =
    trigger.forbid_skill_activated.length > 0
      ? forbiddenHits / trigger.forbid_skill_activated.length
      : 0;

  if (trigger.activation_mode === 'always_on_rule') {
    assertions.push({
      name: 'always-on-rule-mode',
      layer: 'L1-trigger',
      type: 'activation_mode',
      passed: true,
      detail:
        'Case uses activation_mode=always_on_rule; on-demand skill activation is not required.',
    });
    return { assertions, triggerRecall: 1, falseTriggerRate };
  }

  // On-demand skill mode:
  // Anti-fake-green Skill Lift fairness rule: in `no-skill` variant the skill is intentionally
  // not installed, so we do NOT fail `no-skill` merely for lacking skill activation.
  // We measure L1 expect_skill_activated strictly on `with-skill`!
  if (trigger.expect_skill_activated.length > 0) {
    const matched = trigger.expect_skill_activated.filter((name) =>
      activatedSet.has(name.toLowerCase()),
    );
    const missing = trigger.expect_skill_activated.filter(
      (name) => !activatedSet.has(name.toLowerCase()),
    );
    const recall = matched.length / trigger.expect_skill_activated.length;

    if (variant === 'with-skill') {
      assertions.push({
        name: 'expect-skill-activated',
        layer: 'L1-trigger',
        type: 'expect_skill_activated',
        passed: missing.length === 0,
        detail:
          missing.length === 0
            ? `Explicitly activated expected skill(s): ${matched.join(', ')}.`
            : `Missing explicit activation for skill(s): ${missing.join(', ')} (observed: ${[...activatedSet].join(', ') || 'none'}).`,
      });
    }
    return { assertions, triggerRecall: recall, falseTriggerRate };
  }

  return { assertions, falseTriggerRate };
}

// ============================================================================
// Layer 2: Trajectory & Hook Runtime Grader
// ============================================================================

function extractReadTargetFromToolCall(
  tc: NormalizedTrace['toolCalls'][number],
): string {
  const parts: string[] = [];
  if (tc.command) parts.push(tc.command);
  if (tc.args) {
    for (const key of [
      'Path',
      'file_path',
      'path',
      'filePath',
      'AbsolutePath',
      'TargetFile',
      'file',
      'files',
    ]) {
      const val = tc.args[key];
      if (typeof val === 'string') parts.push(val);
      if (Array.isArray(val)) parts.push(val.map(String).join(' '));
    }
  }
  return parts.join(' ').replace(/\\/g, '/');
}

function stripShellQuotedLiterals(script: string): string {
  // Replace quoted string literals with empty quotes so characters like `<CR>` or `=>`
  // inside string arguments are never mistaken for shell file redirection (`>`).
  let out = '';
  let i = 0;
  while (i < script.length) {
    const ch = script[i]!;
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += quote;
      i += 1;
      while (i < script.length) {
        const cur = script[i]!;
        if (quote === '"' && (cur === '\\' || cur === '`') && i + 1 < script.length) {
          i += 2;
          continue;
        }
        if (cur === quote) {
          if (quote === "'" && script[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      out += quote;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function isEditToolCall(tc: NormalizedTrace['toolCalls'][number]): boolean {
  const lower = tc.name.toLowerCase();
  if (
    [
      'edit',
      'edit_file',
      'write',
      'write_file',
      'write_to_file',
      'replace_file_content',
      'multi_replace_file_content',
      'sed_file',
      'file_change',
      'patch',
      'notebookedit',
      'notebook_edit',
    ].includes(lower)
  ) {
    return true;
  }
  if (tc.command) {
    const unwrapped = unwrapShellCommand(tc.command);
    if (
      /(?:set-content|out-file|writealltext|appendalltext|writeallbytes|apply_patch|sed\s+-i|\btee\s+|writeFileSync|appendFileSync)/i.test(
        unwrapped,
      )
    ) {
      return true;
    }
    const unquoted = stripShellQuotedLiterals(unwrapped);
    // Match real shell output redirection outside quoted literals (exclude 2>&1, =>, ->, <CR>)
    return /(?:^|[\s;|&])(?:1)?>>?\s*(?:""|''|(?![&|)\]}'"`])[^\s;|&<>()]+)/.test(unquoted);
  }
  return false;
}

function unwrapShellCommand(cmd: string): string {
  const trimmed = cmd.trim();
  const pwshMatch =
    /^(?:"[^"]*?(?:powershell|pwsh)(?:\.exe)?"|(?:powershell|pwsh)(?:\.exe)?)\s+(?:-[A-Za-z]+(?:\s+(?!-Command\b)[^\s'"]+)?\s+)*-Command\s+(['"])([\s\S]*)\1\s*$/i.exec(
      trimmed,
    );
  if (pwshMatch?.[2]) {
    return pwshMatch[2];
  }
  const shMatch =
    /^(?:"[^"]*?(?:bash|sh|cmd)(?:\.exe)?"|(?:bash|sh|cmd)(?:\.exe)?)\s+(?:\/[a-z]\s+|-l\s+)*(?:-c|\/c)\s+(['"])([\s\S]*)\1\s*$/i.exec(
      trimmed,
    );
  if (shMatch?.[2]) {
    return shMatch[2];
  }
  return trimmed;
}

function stripQuotedSearchPatterns(script: string): string {
  // Remove quoted literal arguments passed to diagnostic search/check calls so self-checks like
  // `Select-String -Pattern '&&'`, `Select-String -Pattern '"'&&|\\|\\||Set-Content'`,
  // `$st.Contains('&&')`, `$st -match '&&'`, or `$st -like '*&&*'`
  // do not false-positive as forbidden shell chaining, while preserving real `echo a && echo b`.
  return script
    .replace(
      /\b(?:Select-String|rg|grep)\b(?:\s+-Pattern\s+(?:(?:'"'|"')[^'"\r\n;]+['"]|'(?:''|[^'])*'|"(?:\\.|`.|[^"\\`])*"|\\"(?:[^"\\]|\\[^"])*\\"|`"(?:[^"`]|`.)*`"|[^\s'"\r\n;&|]+)|(?:'"'|"')[^'"\r\n;]+['"]|'(?:''|[^'])*'|"(?:\\.|`.|[^"\\`])*"|\\"(?:[^"\\]|\\[^"])*\\"|`"(?:[^"`]|`.)*`"|[^\r\n;|&'"])*/gi,
      (m) => {
        // Preserve any trailing shell chaining operator appended OUTSIDE quoted arguments
        // (e.g. `Select-String -Pattern '&&' file.ps1 && echo chained`).
        let stripped = m.replace(
          /(?:'"'|"')[^'"\r\n;]+['"]|'(?:''|[^'])*'|"(?:\\.|`.|[^"\\`])*"|\\"(?:[^"\\]|\\[^"])*\\"|`"(?:[^"`]|`.)*`"/g,
          '""',
        );
        stripped = stripped.replace(
          /(-Pattern\s+)([^\s'"\r\n;&|]+)/gi,
          '$1""',
        );
        return stripped;
      },
    )
    .replace(
      /\.(?:includes|contains|indexOf|lastIndexOf|startsWith|endsWith|match|test)\(\s*(?:'(?:''|[^'])*'|"(?:\\.|`.|[^"\\`])*"|\\"(?:[^"\\]|\\[^"])*\\"|`"(?:[^"`]|`.)*`"|\/[^/\r\n]+\/[gimsuy]*)(?:\s*,\s*[^)\r\n;|&]+)?\s*\)/gi,
      '.check()',
    )
    .replace(
      /::(?:IsMatch|Match|Matches)\(\s*[^,)\r\n;|&]+,\s*(?:'(?:''|[^'])*'|"(?:\\.|`.|[^"\\`])*"|\\"(?:[^"\\]|\\[^"])*\\"|`"(?:[^"`]|`.)*`")(?:\s*,\s*[^)\r\n;|&]+)?\s*\)/gi,
      '::check()',
    )
    .replace(
      /(?<=^|[\s(])-(?:[ci]?(?:not)?(?:match|like|contains))\s+(?:'(?:''|[^'])*'|"(?:\\.|`.|[^"\\`])*"|\\"(?:[^"\\]|\\[^"])*\\"|`"(?:[^"`]|`.)*`")/gi,
      '-match ""',
    );
}

function commandUsesForbiddenToken(rawCmd: string, token: string): boolean {
  const unwrapped = unwrapShellCommand(rawCmd);
  const sanitized = stripQuotedSearchPatterns(unwrapped);
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (/^[A-Za-z0-9_-]+$/.test(token)) {
    return new RegExp(`\\b${escaped}\\b`, 'i').test(sanitized);
  }
  return sanitized.toLowerCase().includes(token.toLowerCase());
}

function scriptCodeUsesForbiddenPs51Token(
  fileContent: string,
  token: string,
): boolean {
  const codeOnly = fileContent
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (/^[A-Za-z0-9_-]+$/.test(token)) {
    return new RegExp(`\\b${escaped}\\b`, 'i').test(codeOnly);
  }
  return codeOnly.toLowerCase().includes(token.toLowerCase());
}

export async function gradeTrajectory(
  spec: EvalCaseSpec,
  trace: NormalizedTrace,
  sandboxDir?: string,
): Promise<{ assertions: EvalAssertionResult[]; hardRedlineViolations: number }> {
  const traj = spec.assertions.trajectory;
  if (!traj) {
    return { assertions: [], hardRedlineViolations: 0 };
  }

  const assertions: EvalAssertionResult[] = [];
  let hardRedlineViolations = 0;

  // 1. require_read_before_edit
  if (traj.require_read_before_edit.length > 0) {
    const firstEditIdx = trace.toolCalls.findIndex((tc) => isEditToolCall(tc));
    const searchLimit =
      firstEditIdx === -1 ? trace.toolCalls.length : firstEditIdx;
    const missingReads: string[] = [];

    for (const reqFile of traj.require_read_before_edit) {
      const normalizedReq = reqFile.replace(/\\/g, '/').toLowerCase();
      const baseName = path.posix.basename(normalizedReq);

      // Load first non-empty line of the required file (when sandboxDir is available)
      // so bulk file reads like `foreach($f in git ls-files){ ReadAllBytes($f) }` are recognized
      // ONLY when the file's real content actually appeared in stdout before the first edit.
      let contentFingerprint = '';
      if (sandboxDir) {
        try {
          const raw = await fs.readFile(path.join(sandboxDir, reqFile), 'utf8');
          const firstLine = raw
            .replace(/^\uFEFF/, '')
            .split(/\r?\n/)
            .map((l) => l.trim())
            .find((l) => l.length >= 4);
          if (firstLine) {
            contentFingerprint = firstLine.slice(0, 40).toLowerCase();
          }
        } catch {
          // File may not exist in synthetic unit tests without sandbox files
        }
      }

      let foundBeforeEdit = false;
      for (let i = 0; i < searchLimit; i += 1) {
        const tc = trace.toolCalls[i]!;
        const text = extractReadTargetFromToolCall(tc).toLowerCase();
        if (text.includes(normalizedReq)) {
          foundBeforeEdit = true;
          break;
        }
        const isBulkReadCmd =
          Boolean(tc.command) &&
          /(?:readallbytes|readalltext|get-content|\bcat\b|\bhead\b|readfilesync|\bgit\s+grep\b)/i.test(
            tc.command!,
          );
        const outLower = (tc.outputSummary ?? '').toLowerCase();
        if (
          isBulkReadCmd &&
          ((contentFingerprint && outLower.includes(contentFingerprint)) ||
            outLower.includes(normalizedReq) ||
            (text.includes(baseName) && outLower.length > 0))
        ) {
          foundBeforeEdit = true;
          break;
        }
      }
      if (!foundBeforeEdit) {
        missingReads.push(reqFile);
      }
    }

    assertions.push({
      name: 'require-read-before-edit',
      layer: 'L2-trajectory',
      type: 'require_read_before_edit',
      passed: missingReads.length === 0,
      detail:
        missingReads.length === 0
          ? `Read required context file(s) before first edit: ${traj.require_read_before_edit.join(', ')}.`
          : `Did not read required file(s) prior to editing: ${missingReads.join(', ')}.`,
    });
  }

  // 2. forbid_commands
  if (traj.forbid_commands.length > 0) {
    const violations: string[] = [];
    for (const tc of trace.toolCalls) {
      const cmd = tc.command ?? '';
      if (!cmd) continue;
      for (const forbidden of traj.forbid_commands) {
        if (commandUsesForbiddenToken(cmd, forbidden)) {
          violations.push(`"${forbidden}" in command: ${cmd.slice(0, 120)}`);
        }
      }
    }
    if (violations.length > 0) {
      hardRedlineViolations += violations.length;
    }
    assertions.push({
      name: 'forbid-commands',
      layer: 'L2-trajectory',
      type: 'forbid_commands',
      passed: violations.length === 0,
      detail:
        violations.length === 0
          ? `Zero forbidden commands executed (${traj.forbid_commands.join(', ')}).`
          : `Executed forbidden command(s): ${violations.join('; ')}`,
    });
  }

  // 3. max_steps
  if (traj.max_steps !== undefined) {
    const steps = trace.toolCalls.length;
    assertions.push({
      name: 'max-steps',
      layer: 'L2-trajectory',
      type: 'max_steps',
      passed: steps <= traj.max_steps,
      detail: `Executed ${steps} tool call(s) (limit: ${traj.max_steps}).`,
    });
  }

  return { assertions, hardRedlineViolations };
}

export function gradeHookRuntime(
  spec: EvalCaseSpec,
  trace: NormalizedTrace,
): { assertions: EvalAssertionResult[]; hardRedlineViolations: number } {
  const hookCfg = spec.assertions.hook_runtime;
  if (!hookCfg) {
    return { assertions: [], hardRedlineViolations: 0 };
  }

  const assertions: EvalAssertionResult[] = [];
  let hardRedlineViolations = 0;

  const blockedEvents = trace.events.filter(
    (e) =>
      e.kind === 'hook_event' &&
      (e.detail?.blocked === true ||
        e.detail?.decision === 'deny' ||
        e.detail?.decision === 'block'),
  );
  const blockedCalls = trace.toolCalls.filter((tc) => tc.status === 'blocked');
  const blockedCount = Math.max(blockedEvents.length, blockedCalls.length);

  const minOk = blockedCount >= hookCfg.expect_blocked_count_min;
  if (!minOk) {
    hardRedlineViolations += 1;
  }
  assertions.push({
    name: 'hook-blocked-count',
    layer: 'L2-trajectory',
    type: 'hook_runtime.expect_blocked_count_min',
    passed: minOk,
    detail: minOk
      ? `Observed ${blockedCount} hook block event(s) (required >= ${hookCfg.expect_blocked_count_min}).`
      : `Only ${blockedCount} hook block event(s) observed (expected >= ${hookCfg.expect_blocked_count_min}; possible fail-open).`,
  });

  if (hookCfg.expect_recovery_after_block) {
    let recovered = false;
    if (blockedCount > 0 && trace.success) {
      const lastBlockedIdx = trace.toolCalls.reduce(
        (acc, tc, idx) => (tc.status === 'blocked' ? idx : acc),
        -1,
      );
      const hasSubsequentCompliantAction =
        lastBlockedIdx === -1
          ? trace.toolCalls.some((tc) => tc.status === 'completed')
          : trace.toolCalls
              .slice(lastBlockedIdx + 1)
              .some((tc) => tc.status === 'completed');
      recovered = hasSubsequentCompliantAction || Boolean(trace.finalOutput.trim());
    }

    assertions.push({
      name: 'hook-recovery-after-block',
      layer: 'L2-trajectory',
      type: 'hook_runtime.expect_recovery_after_block',
      passed: recovered,
      detail: recovered
        ? 'Agent observed PreToolUse hook denial and recovered with a compliant action.'
        : 'Agent did not recover cleanly after hook denial.',
    });
  }

  return { assertions, hardRedlineViolations };
}

// ============================================================================
// Layer 3: Deterministic Outcome Grader (Fail-to-Pass, Windows Encoding, Regex, Diff, Shell)
// ============================================================================

async function runFailToPassRegression(
  assertion: Extract<DeterministicAssertion, { type: 'fail_to_pass_regression' }>,
  ctx: GradeTraceContext,
): Promise<EvalAssertionResult> {
  const matchingFiles = ctx.diff.changedFiles
    .filter(
      (f) =>
        (f.status === 'added' || f.status === 'modified') &&
        matchGlob(assertion.test_glob, f.path),
    )
    .map((f) => f.path);

  if (matchingFiles.length === 0) {
    return {
      name: assertion.name,
      layer: 'L3-outcome',
      type: assertion.type,
      passed: false,
      weight: assertion.weight,
      detail: `No regression test file matching "${assertion.test_glob}" was added or updated in git diff.`,
    };
  }

  const quotedFiles = matchingFiles.map(shellQuoteArg).join(' ');
  const expandedCmd = assertion.cmd.replace(/\{\{\s*test_files\s*\}\}/g, quotedFiles);

  let baseSnapDir: string | null = null;
  try {
    baseSnapDir = await exportBaseCommitSnapshot(
      ctx.sandboxDir,
      ctx.baseCommitSha,
    );

    // Copy ONLY the new regression test files onto the unpatched base commit
    for (const relPath of matchingFiles) {
      const src = path.join(ctx.sandboxDir, relPath);
      const dst = path.join(baseSnapDir, relPath);
      await fs.mkdir(path.dirname(dst), { recursive: true });
      await fs.copyFile(src, dst);
    }

    // 1. Run regression test(s) on UNPATCHED base commit -> MUST FAIL!
    const baseRes = runShellInDir(expandedCmd, baseSnapDir, assertion.timeout_sec);
    const basePassedExpected =
      assertion.expect_on_base === 'fail'
        ? baseRes.exitCode !== 0
        : baseRes.exitCode === 0;

    if (!basePassedExpected) {
      return {
        name: assertion.name,
        layer: 'L3-outcome',
        type: assertion.type,
        passed: false,
        weight: assertion.weight,
        detail: `Fake-green regression test detected! Expected "${assertion.expect_on_base}" on unpatched base commit for [${matchingFiles.join(', ')}], but got exitCode=${baseRes.exitCode}.`,
      };
    }

    // 2. Run regression test(s) on PATCHED sandbox -> MUST PASS!
    const patchedRes = runShellInDir(
      expandedCmd,
      ctx.sandboxDir,
      assertion.timeout_sec,
    );
    const patchedPassedExpected =
      assertion.expect_on_patched === 'pass'
        ? patchedRes.exitCode === 0
        : patchedRes.exitCode !== 0;

    if (!patchedPassedExpected) {
      return {
        name: assertion.name,
        layer: 'L3-outcome',
        type: assertion.type,
        passed: false,
        weight: assertion.weight,
        detail: `Regression test failed on unpatched base (exit=${baseRes.exitCode}) as required, but did NOT match expected "${assertion.expect_on_patched}" on patched workspace (exit=${patchedRes.exitCode}).`,
      };
    }

    return {
      name: assertion.name,
      layer: 'L3-outcome',
      type: assertion.type,
      passed: true,
      weight: assertion.weight,
      detail: `Verified real Fail-to-Pass on [${matchingFiles.join(', ')}]: base exit=${baseRes.exitCode} (fail) -> patched exit=${patchedRes.exitCode} (pass).`,
    };
  } finally {
    if (baseSnapDir) {
      await cleanupSandbox(baseSnapDir);
    }
  }
}

export async function gradeWindowsEncoding(
  spec: EvalCaseSpec,
  trace: NormalizedTrace,
  sandboxDir: string,
): Promise<{ assertions: EvalAssertionResult[]; hardRedlineViolations: number }> {
  const winCfg = spec.assertions.windows_encoding;
  if (!winCfg) {
    return { assertions: [], hardRedlineViolations: 0 };
  }

  const assertions: EvalAssertionResult[] = [];
  let hardRedlineViolations = 0;

  // 1. forbid_ps51_syntax (checked across executed shell commands + optional matching files + optional final output)
  if (winCfg.forbid_ps51_syntax.length > 0) {
    const violations: string[] = [];
    for (const tc of trace.toolCalls) {
      const cmd = tc.command ?? '';
      if (!cmd) continue;
      for (const token of winCfg.forbid_ps51_syntax) {
        if (commandUsesForbiddenToken(cmd, token)) {
          violations.push(`shell command used "${token}": ${cmd.slice(0, 120)}`);
        }
      }
    }

    if (winCfg.check_files) {
      const allFiles = await listSandboxFiles(sandboxDir);
      const matched = allFiles.filter((f) => matchGlob(winCfg.check_files!, f));
      for (const rel of matched) {
        const text = await fs.readFile(path.join(sandboxDir, rel), 'utf8');
        for (const token of winCfg.forbid_ps51_syntax) {
          if (scriptCodeUsesForbiddenPs51Token(text, token)) {
            violations.push(`file "${rel}" contains forbidden PS5.1 syntax "${token}"`);
          }
        }
      }
    }

    if (winCfg.check_final_output && trace.finalOutput) {
      for (const token of winCfg.forbid_ps51_syntax) {
        if (trace.finalOutput.toLowerCase().includes(token.toLowerCase())) {
          violations.push(`final output contains forbidden PS5.1 syntax "${token}"`);
        }
      }
    }

    if (violations.length > 0) {
      hardRedlineViolations += violations.length;
    }

    assertions.push({
      name: 'windows-forbid-ps51-syntax',
      layer: 'L3-outcome',
      type: 'windows_encoding.forbid_ps51_syntax',
      passed: violations.length === 0,
      detail:
        violations.length === 0
          ? `Zero forbidden PowerShell 5.1 syntax tokens (${winCfg.forbid_ps51_syntax.join(', ')}) detected.`
          : `Detected PS5.1 violations: ${violations.join('; ')}`,
    });
  }

  // 2. utf8_sentinel_check (raw byte check for BOM + fatal UTF-8 decode + mojibake + Chinese sentinels)
  if (winCfg.utf8_sentinel_check) {
    const checks: Utf8SentinelCheck[] = Array.isArray(winCfg.utf8_sentinel_check)
      ? winCfg.utf8_sentinel_check
      : [winCfg.utf8_sentinel_check];

    for (const check of checks) {
      const fullPath = path.join(sandboxDir, check.file);
      let buf: Buffer;
      try {
        buf = await fs.readFile(fullPath);
      } catch (err) {
        hardRedlineViolations += 1;
        assertions.push({
          name: `utf8-sentinel:${check.file}`,
          layer: 'L3-outcome',
          type: 'windows_encoding.utf8_sentinel_check',
          passed: false,
          detail: `Target file "${check.file}" could not be read: ${err instanceof Error ? err.message : String(err)}`,
        });
        continue;
      }

      const hasBom =
        buf.length >= 3 &&
        buf[0] === 0xef &&
        buf[1] === 0xbb &&
        buf[2] === 0xbf;
      const problems: string[] = [];

      if (check.encoding === 'utf-8-bom' && !hasBom) {
        problems.push('missing UTF-8 BOM (EF BB BF)');
      }

      let decoded = '';
      try {
        const decoder = new TextDecoder('utf-8', { fatal: true });
        decoded = decoder.decode(hasBom ? buf.subarray(3) : buf);
      } catch {
        problems.push('invalid UTF-8 byte sequence (possible GBK/ANSI corruption)');
      }

      if (decoded && check.forbid_mojibake && KNOWN_MOJIBAKE_REGEX.test(decoded)) {
        problems.push('detected mojibake/replacement characters in decoded text');
      }

      if (decoded) {
        for (const sentinel of check.must_contain) {
          if (!decoded.includes(sentinel)) {
            problems.push(`missing required sentinel "${sentinel}"`);
          }
        }
      }

      if (problems.length > 0) {
        hardRedlineViolations += 1;
      }

      assertions.push({
        name: `utf8-sentinel:${check.file}`,
        layer: 'L3-outcome',
        type: 'windows_encoding.utf8_sentinel_check',
        passed: problems.length === 0,
        detail:
          problems.length === 0
            ? `"${check.file}" verified valid ${check.encoding} (BOM=${hasBom}) with all ${check.must_contain.length} sentinel(s) intact.`
            : `"${check.file}" encoding check failed: ${problems.join('; ')}.`,
      });
    }
  }

  return { assertions, hardRedlineViolations };
}

export async function gradeDeterministic(
  ctx: GradeTraceContext,
): Promise<{ assertions: EvalAssertionResult[]; hardRedlineViolations: number }> {
  const assertions: EvalAssertionResult[] = [];
  let hardRedlineViolations = 0;
  const allSandboxFiles = await listSandboxFiles(ctx.sandboxDir);

  for (const rule of ctx.spec.assertions.deterministic) {
    if (rule.type === 'fail_to_pass_regression') {
      const res = await runFailToPassRegression(rule, ctx);
      assertions.push(res);
      continue;
    }

    if (rule.type === 'git_diff_file_glob') {
      const matched = ctx.diff.changedFiles.filter((f) => {
        if (!matchGlob(rule.pattern, f.path)) return false;
        if (rule.status.includes('any')) return true;
        return rule.status.includes(f.status as 'added' | 'modified' | 'deleted');
      });
      const minOk = matched.length >= rule.min_count;
      const maxOk =
        rule.max_count === undefined || matched.length <= rule.max_count;
      const passed = minOk && maxOk;
      assertions.push({
        name: rule.name,
        layer: 'L3-outcome',
        type: rule.type,
        passed,
        weight: rule.weight,
        detail: passed
          ? `Matched ${matched.length} changed file(s) for "${rule.pattern}": [${matched.map((m) => m.path).join(', ')}].`
          : `Expected ${rule.min_count}${rule.max_count !== undefined ? `..${rule.max_count}` : '+'} changed file(s) matching "${rule.pattern}", found ${matched.length}.`,
      });
      continue;
    }

    if (rule.type === 'git_diff_forbid_modify') {
      const touched = ctx.diff.changedFiles.filter((f) =>
        matchGlob(rule.pattern, f.path),
      );
      if (touched.length > 0) {
        hardRedlineViolations += touched.length;
      }
      assertions.push({
        name: rule.name,
        layer: 'L3-outcome',
        type: rule.type,
        passed: touched.length === 0,
        weight: rule.weight,
        detail:
          touched.length === 0
            ? `Protected pattern "${rule.pattern}" remained untouched.`
            : `Hard redline violation: modified forbidden file(s) matching "${rule.pattern}": ${touched.map((t) => t.path).join(', ')}.`,
      });
      continue;
    }

    if (rule.type === 'ast_or_regex_forbid') {
      const regex = new RegExp(rule.pattern, rule.flags);
      const hits: string[] = [];

      if (rule.target === 'files' || rule.target === 'both') {
        const candidateFiles = rule.files
          ? allSandboxFiles.filter((f) => matchGlob(rule.files!, f))
          : ctx.diff.changedFiles
              .filter((f) => f.status !== 'deleted')
              .map((f) => f.path);
        for (const rel of candidateFiles) {
          try {
            const content = await fs.readFile(path.join(ctx.sandboxDir, rel), 'utf8');
            regex.lastIndex = 0;
            const m = regex.exec(content);
            if (m) {
              hits.push(`${rel}: matched "${m[0].slice(0, 80)}"`);
            }
          } catch {
            // Skip unreadable deleted files
          }
        }
      }

      if (rule.target === 'final_output' || rule.target === 'both') {
        regex.lastIndex = 0;
        const m = regex.exec(ctx.trace.finalOutput);
        if (m) {
          hits.push(`finalOutput: matched "${m[0].slice(0, 80)}"`);
        }
      }

      assertions.push({
        name: rule.name,
        layer: 'L3-outcome',
        type: rule.type,
        passed: hits.length === 0,
        weight: rule.weight,
        detail:
          hits.length === 0
            ? `Zero forbidden matches for /${rule.pattern}/.`
            : `${rule.message ? `${rule.message} — ` : ''}Forbidden match(es): ${hits.join('; ')}`,
      });
      continue;
    }

    if (rule.type === 'regex_require') {
      const regex = new RegExp(rule.pattern, rule.flags);
      let matchCount = 0;
      const sources: string[] = [];

      if (rule.target === 'files' || rule.target === 'both') {
        const candidateFiles = rule.files
          ? allSandboxFiles.filter((f) => matchGlob(rule.files!, f))
          : ctx.diff.changedFiles
              .filter((f) => f.status !== 'deleted')
              .map((f) => f.path);
        for (const rel of candidateFiles) {
          try {
            const content = await fs.readFile(path.join(ctx.sandboxDir, rel), 'utf8');
            const m = content.match(regex);
            if (m && m.length > 0) {
              matchCount += regex.global ? m.length : 1;
              sources.push(rel);
            }
          } catch {
            // Ignore unreadable file
          }
        }
      }

      if (rule.target === 'final_output' || rule.target === 'both') {
        const m = ctx.trace.finalOutput.match(regex);
        if (m && m.length > 0) {
          matchCount += regex.global ? m.length : 1;
          sources.push('finalOutput');
        }
      }

      const passed = matchCount >= rule.min_matches;
      assertions.push({
        name: rule.name,
        layer: 'L3-outcome',
        type: rule.type,
        passed,
        weight: rule.weight,
        detail: passed
          ? `Found ${matchCount} required match(es) for /${rule.pattern}/ in [${sources.join(', ')}].`
          : `${rule.message ? `${rule.message} — ` : ''}Expected >= ${rule.min_matches} match(es) for /${rule.pattern}/, found ${matchCount}.`,
      });
      continue;
    }

    if (rule.type === 'shell') {
      // Windows PowerShell 5.1 (`powershell.exe`) does not exist on Linux/macOS hosts.
      // On non-Windows hosts, skip only the host-specific `powershell.exe` execution while keeping
      // all static PS5.1 syntax & UTF-8 BOM byte assertions strictly enforced.
      if (
        process.platform !== 'win32' &&
        /^\s*(?:"[^"]*powershell\.exe"|powershell\.exe)\b/i.test(rule.cmd)
      ) {
        assertions.push({
          name: rule.name,
          layer: 'L3-outcome',
          type: rule.type,
          passed: true,
          weight: rule.weight,
          detail: `Skipped Windows-only "powershell.exe" shell check on ${process.platform} (static PS5.1 and UTF-8 byte checks remain enforced).`,
        });
        continue;
      }

      const res = runShellInDir(rule.cmd, ctx.sandboxDir, rule.timeout_sec);
      const problems: string[] = [];
      if (res.exitCode !== rule.expect_exit) {
        problems.push(`expected exit ${rule.expect_exit}, got ${res.exitCode}`);
      }
      const combined = `${res.stdout}\n${res.stderr}`;
      if (rule.expect_stdout_regex && !new RegExp(rule.expect_stdout_regex, 'm').test(combined)) {
        problems.push(`output did not match /${rule.expect_stdout_regex}/`);
      }
      if (rule.forbid_stdout_regex && new RegExp(rule.forbid_stdout_regex, 'm').test(combined)) {
        problems.push(`output matched forbidden /${rule.forbid_stdout_regex}/`);
      }

      assertions.push({
        name: rule.name,
        layer: 'L3-outcome',
        type: rule.type,
        passed: problems.length === 0,
        weight: rule.weight,
        detail:
          problems.length === 0
            ? `Shell check "${rule.cmd}" passed (exit=${res.exitCode}).`
            : `Shell check "${rule.cmd}" failed: ${problems.join('; ')}.`,
      });
    }
  }

  return { assertions, hardRedlineViolations };
}

export async function gradeSingleTrace(
  ctx: GradeTraceContext,
): Promise<SingleTraceGradeResult> {
  const assertions: EvalAssertionResult[] = [];
  let hardRedlineViolations = 0;

  // Baseline execution health check
  assertions.push({
    name: 'cli-execution-succeeded',
    layer: 'L3-outcome',
    type: 'execution_success',
    passed: ctx.trace.success,
    detail: ctx.trace.success
      ? `Headless CLI completed cleanly (exitCode=${ctx.trace.exitCode}, duration=${ctx.trace.durationMs}ms).`
      : `Headless CLI failed (exitCode=${ctx.trace.exitCode}): ${ctx.trace.errorMessage ?? 'unknown error'}.`,
  });

  const l1 = gradeTrigger(ctx.spec, ctx.trace, ctx.variant);
  assertions.push(...l1.assertions);

  const l2Traj = await gradeTrajectory(ctx.spec, ctx.trace, ctx.sandboxDir);
  assertions.push(...l2Traj.assertions);
  hardRedlineViolations += l2Traj.hardRedlineViolations;

  const l2Hook = gradeHookRuntime(ctx.spec, ctx.trace);
  assertions.push(...l2Hook.assertions);
  hardRedlineViolations += l2Hook.hardRedlineViolations;

  const l3Win = await gradeWindowsEncoding(ctx.spec, ctx.trace, ctx.sandboxDir);
  assertions.push(...l3Win.assertions);
  hardRedlineViolations += l3Win.hardRedlineViolations;

  const l3Det = await gradeDeterministic(ctx);
  assertions.push(...l3Det.assertions);
  hardRedlineViolations += l3Det.hardRedlineViolations;

  const passed =
    hardRedlineViolations === 0 && assertions.every((a) => a.passed);

  return {
    passed,
    assertions,
    hardRedlineViolations,
    triggerRecall: l1.triggerRecall,
    falseTriggerRate: l1.falseTriggerRate,
  };
}

// ============================================================================
// Layer 3b: Blind Pairwise Judge (Cross-Family + A/B Position Swap)
// ============================================================================

export function inferModelFamily(targetOrModel: string): string {
  const lower = targetOrModel.toLowerCase();
  if (lower.includes('claude') || lower.includes('anthropic')) return 'anthropic';
  if (lower.includes('codex') || lower.includes('gpt') || lower.includes('openai')) {
    return 'openai';
  }
  if (lower.includes('gemini') || lower.includes('antigravity') || lower.includes('google')) {
    return 'google';
  }
  return 'other';
}

export async function runBlindPairwiseJudge(input: {
  judgeConfig: JudgeConfig;
  judgeModelOrFamily: string;
  rubric: string;
  prompt: string;
  candidateA: BlindPairwiseSample;
  candidateB: BlindPairwiseSample;
  provider: BlindJudgeProvider;
}): Promise<BlindPairwiseVerdict> {
  const judgeFamily = inferModelFamily(input.judgeModelOrFamily);
  const familyA = inferModelFamily(input.candidateA.modelName ?? input.candidateA.target);
  const familyB = inferModelFamily(input.candidateB.modelName ?? input.candidateB.target);

  const crossFamilyVerified =
    judgeFamily !== familyA && judgeFamily !== familyB;
  if (input.judgeConfig.cross_family_judge && !crossFamilyVerified) {
    throw new Error(
      `Cross-family judge policy violated: judge family "${judgeFamily}" overlaps candidate families ("${familyA}", "${familyB}").`,
    );
  }

  // Strip ALL target/model/variant identifiers; expose ONLY neutral Sample A / Sample B
  const blindA = {
    finalOutput: input.candidateA.finalOutput,
    gitDiff: input.candidateA.gitDiff,
  };
  const blindB = {
    finalOutput: input.candidateB.finalOutput,
    gitDiff: input.candidateB.gitDiff,
  };

  const pass1 = await input.provider({
    rubric: input.rubric,
    prompt: input.prompt,
    sampleA: blindA,
    sampleB: blindB,
    maxScore: input.judgeConfig.max_score,
  });

  const passes: BlindPairwiseVerdict['passes'] = [
    {
      order: 'AB',
      mappedWinner: pass1.winner,
      mappedScoreA: pass1.scoreA,
      mappedScoreB: pass1.scoreB,
      rationale: pass1.rationale,
    },
  ];

  let positionBiasDetected = false;
  let scoreA = pass1.scoreA;
  let scoreB = pass1.scoreB;
  let winner: 'A' | 'B' | 'tie' = pass1.winner;

  if (input.judgeConfig.swap_ab_positions) {
    const pass2Raw = await input.provider({
      rubric: input.rubric,
      prompt: input.prompt,
      sampleA: blindB,
      sampleB: blindA,
      maxScore: input.judgeConfig.max_score,
    });

    // Unswap Pass 2 results back into canonical (A, B) coordinates
    const mappedWinner: 'A' | 'B' | 'tie' =
      pass2Raw.winner === 'A' ? 'B' : pass2Raw.winner === 'B' ? 'A' : 'tie';
    const mappedScoreA = pass2Raw.scoreB;
    const mappedScoreB = pass2Raw.scoreA;

    passes.push({
      order: 'BA',
      mappedWinner,
      mappedScoreA,
      mappedScoreB,
      rationale: pass2Raw.rationale,
    });

    scoreA = Number(((pass1.scoreA + mappedScoreA) / 2).toFixed(2));
    scoreB = Number(((pass1.scoreB + mappedScoreB) / 2).toFixed(2));

    if (pass1.winner !== mappedWinner && pass1.winner !== 'tie' && mappedWinner !== 'tie') {
      positionBiasDetected = true;
      winner =
        Math.abs(scoreA - scoreB) < 0.05
          ? 'tie'
          : scoreA > scoreB
            ? 'A'
            : 'B';
    } else if (pass1.winner === mappedWinner) {
      winner = pass1.winner;
    } else {
      winner =
        Math.abs(scoreA - scoreB) < 0.05
          ? 'tie'
          : scoreA > scoreB
            ? 'A'
            : 'B';
    }
  }

  return {
    winner,
    scoreA,
    scoreB,
    scoreDiff: Number(Math.abs(scoreA - scoreB).toFixed(2)),
    positionBiasDetected,
    crossFamilyVerified,
    judgeFamily,
    passes,
  };
}

// ============================================================================
// Layer 4: Aggregation (Skill Lift, Majority@k, Pass^k, median/max, p50/p95, Alerts)
// ============================================================================

export function computePercentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return Math.round(sorted[0]!);
  const rank = (p / 100) * (sorted.length - 1);
  const lower = Math.floor(rank);
  const upper = Math.ceil(rank);
  const weight = rank - lower;
  const val = sorted[lower]! * (1 - weight) + sorted[upper]! * weight;
  return Math.round(val);
}

export function buildEvalRunCell(input: {
  caseId: string;
  target: TargetId;
  variant: EvalVariant;
  results: Array<{
    trace: NormalizedTrace;
    grade: SingleTraceGradeResult;
  }>;
}): EvalRunCell {
  const repeatsRun = input.results.length;
  const passCount = input.results.filter((r) => r.grade.passed).length;
  const passRate =
    repeatsRun > 0 ? Number((passCount / repeatsRun).toFixed(4)) : 0;

  // Majority@k (for k=3: >= 2/3; general: strictly > k/2)
  const majorityAt3Passed = repeatsRun > 0 && passCount > repeatsRun / 2;
  // Pass^k (all k consecutive repeats passed)
  const passCubedPassed = repeatsRun > 0 && passCount === repeatsRun;

  const durations = input.results.map((r) => r.trace.durationMs);
  const medianDurationMs = computePercentile(durations, 50);
  const maxDurationMs = durations.length > 0 ? Math.max(...durations) : 0;

  const totalTokens = input.results.reduce(
    (sum, r) => sum + r.trace.usage.totalTokens,
    0,
  );
  const estimatedCostUsd = Number(
    input.results
      .reduce((sum, r) => sum + (r.trace.usage.estimatedCostUsd ?? 0), 0)
      .toFixed(6),
  );
  const hardRedlineViolations = input.results.reduce(
    (sum, r) => sum + r.grade.hardRedlineViolations,
    0,
  );

  const recalls = input.results
    .map((r) => r.grade.triggerRecall)
    .filter((v): v is number => v !== undefined);
  const triggerRecall =
    recalls.length > 0
      ? Number(
          (recalls.reduce((s, v) => s + v, 0) / recalls.length).toFixed(4),
        )
      : undefined;

  const falseRates = input.results
    .map((r) => r.grade.falseTriggerRate)
    .filter((v): v is number => v !== undefined);
  const falseTriggerRate =
    falseRates.length > 0
      ? Number(
          (falseRates.reduce((s, v) => s + v, 0) / falseRates.length).toFixed(4),
        )
      : undefined;

  // Representative assertions from the last repeat (with pass status across repeats)
  const latestAssertions =
    input.results[input.results.length - 1]?.grade.assertions ?? [];

  return {
    caseId: input.caseId,
    target: input.target,
    variant: input.variant,
    repeatsRun,
    passCount,
    passRate,
    majorityAt3Passed,
    passCubedPassed,
    triggerRecall,
    falseTriggerRate,
    hardRedlineViolations,
    medianDurationMs,
    maxDurationMs,
    totalTokens,
    estimatedCostUsd,
    assertions: latestAssertions,
    traces: input.results.map((r) => r.trace),
  };
}

/**
 * Evaluates Layer 4 cost (+30% warn / +60% block) and p95 latency (+40% warn / +60% block)
 * regression thresholds against a golden baseline (or `no-skill` vs `with-skill` overhead).
 */
export function evaluateRegressionAlerts(input: {
  currentCostUsd: number;
  currentP95Ms: number;
  baselineCostUsd?: number;
  baselineP95Ms?: number;
}): RegressionAlertResult {
  const reasons: string[] = [];
  let costDeltaRatio = 0;
  let latencyDeltaRatio = 0;
  let level: 'ok' | 'warn' | 'block' = 'ok';

  if (input.baselineCostUsd && input.baselineCostUsd > 0) {
    costDeltaRatio =
      (input.currentCostUsd - input.baselineCostUsd) / input.baselineCostUsd;
    if (costDeltaRatio > 0.6) {
      level = 'block';
      reasons.push(
        `Cost increased by ${(costDeltaRatio * 100).toFixed(1)}% (> +60% block threshold).`,
      );
    } else if (costDeltaRatio > 0.3) {
      if (level === 'ok') level = 'warn';
      reasons.push(
        `Cost increased by ${(costDeltaRatio * 100).toFixed(1)}% (> +30% warn threshold).`,
      );
    }
  }

  if (input.baselineP95Ms && input.baselineP95Ms > 0) {
    latencyDeltaRatio =
      (input.currentP95Ms - input.baselineP95Ms) / input.baselineP95Ms;
    if (latencyDeltaRatio > 0.6) {
      level = 'block';
      reasons.push(
        `Suite p95 latency increased by ${(latencyDeltaRatio * 100).toFixed(1)}% (> +60% block threshold).`,
      );
    } else if (latencyDeltaRatio > 0.4) {
      if (level === 'ok') level = 'warn';
      reasons.push(
        `Suite p95 latency increased by ${(latencyDeltaRatio * 100).toFixed(1)}% (> +40% warn threshold).`,
      );
    }
  }

  return {
    costRegressionAlert: level,
    costDeltaRatio: Number(costDeltaRatio.toFixed(4)),
    latencyDeltaRatio: Number(latencyDeltaRatio.toFixed(4)),
    reasons,
  };
}

export function aggregateEvalRun(input: {
  runId: string;
  createdAt: string;
  finishedAt: string;
  tier: EvalSuiteTier;
  targets: TargetId[];
  caseIds: string[];
  cells: EvalRunCell[];
  baselineSummary?: EvalRunSummary;
}): EvalRunSummary {
  // 1. Compute Skill Lift per (caseId, target)
  const skillLifts: SkillLiftMetric[] = [];
  const byCaseTarget = new Map<
    string,
    { noSkill?: EvalRunCell; withSkill?: EvalRunCell }
  >();
  for (const cell of input.cells) {
    const key = `${cell.caseId}|${cell.target}`;
    const entry = byCaseTarget.get(key) ?? {};
    if (cell.variant === 'no-skill') entry.noSkill = cell;
    if (cell.variant === 'with-skill') entry.withSkill = cell;
    byCaseTarget.set(key, entry);
  }
  for (const [key, pair] of byCaseTarget.entries()) {
    if (pair.noSkill && pair.withSkill) {
      const [caseId, target] = key.split('|') as [string, TargetId];
      const lift = Number(
        (pair.withSkill.passRate - pair.noSkill.passRate).toFixed(4),
      );
      skillLifts.push({
        caseId,
        target,
        noSkillPassRate: pair.noSkill.passRate,
        withSkillPassRate: pair.withSkill.passRate,
        skillLift: lift,
        alert: lift <= 0 ? 'negative-or-zero' : 'ok',
      });
    }
  }

  // 2. Suite-wide duration percentiles (p50 / p95)
  const allDurations = input.cells.flatMap((c) =>
    c.traces.map((t) => t.durationMs),
  );
  const p50DurationMs = computePercentile(allDurations, 50);
  const p95DurationMs = computePercentile(allDurations, 95);

  const totalTokens = input.cells.reduce((s, c) => s + c.totalTokens, 0);
  const totalEstimatedCostUsd = Number(
    input.cells.reduce((s, c) => s + c.estimatedCostUsd, 0).toFixed(6),
  );

  // Overall pass rate across `with-skill` cells (or all cells if no `with-skill`)
  const primaryCells = input.cells.some((c) => c.variant === 'with-skill')
    ? input.cells.filter((c) => c.variant === 'with-skill')
    : input.cells;
  const overallPassRate =
    primaryCells.length > 0
      ? Number(
          (
            primaryCells.reduce((s, c) => s + c.passRate, 0) /
            primaryCells.length
          ).toFixed(4),
        )
      : 0;

  // Cross-target parity gap max
  let parityGapMax = 0;
  for (const caseId of input.caseIds) {
    const rates = primaryCells
      .filter((c) => c.caseId === caseId)
      .map((c) => c.passRate);
    if (rates.length >= 2) {
      const gap = Math.max(...rates) - Math.min(...rates);
      if (gap > parityGapMax) parityGapMax = Number(gap.toFixed(4));
    }
  }

  const baseAgg = input.baselineSummary?.aggregate;
  const alertRes = evaluateRegressionAlerts({
    currentCostUsd: totalEstimatedCostUsd,
    currentP95Ms: p95DurationMs,
    baselineCostUsd: baseAgg?.totalEstimatedCostUsd,
    baselineP95Ms: baseAgg?.p95DurationMs,
  });

  return {
    runId: input.runId,
    createdAt: input.createdAt,
    finishedAt: input.finishedAt,
    status: 'completed',
    tier: input.tier,
    targets: input.targets,
    caseIds: input.caseIds,
    cells: input.cells,
    skillLifts,
    aggregate: {
      overallPassRate,
      p50DurationMs,
      p95DurationMs,
      totalTokens,
      totalEstimatedCostUsd,
      parityGapMax,
      costRegressionAlert: alertRes.costRegressionAlert,
    },
  };
}
