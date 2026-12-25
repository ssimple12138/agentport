import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  EvalVariant,
  NormalizedTrace,
  NormalizedTraceEvent,
  RedactOutboundOptions,
  TargetId,
} from '@agentport/core';
import {
  parseAgyStreamJson,
  parseClaudeStreamJson,
  parseCodexJsonl,
  parseGeminiStreamJson,
} from './parsers.js';
import {
  cleanupIsolatedCliHome,
  collectSandboxDiff,
  prepareIsolatedCliHome,
  stripBlindingEnv,
  type IsolatedCliHome,
  type PreparedSandbox,
} from './sandbox.js';

export interface ResolvedCliBinary {
  found: boolean;
  executable: string;
  installSource?: 'env' | 'path' | 'msix-appx' | 'node-bundle' | 'local-bin';
  isCmdShim?: boolean;
  /** Direct Node.js script entrypoint (e.g. `@google/gemini-cli/bundle/gemini.js`) invoked via `process.execPath` with `shell: false`. */
  nodeEntrypoint?: string;
  notes?: string;
}

export interface HeadlessRunnerOptions {
  runId: string;
  caseId: string;
  target: TargetId;
  variant: EvalVariant;
  repeatIndex: number;
  sandbox: PreparedSandbox;
  prompt: string;
  timeoutSec: number;
  stripEnvHints?: boolean;
  dlpOptions?: RedactOutboundOptions;
  /** Grace period after terminal JSONL event before force-killing lingering child tree (ms). */
  terminalGraceMs?: number;
  /** Codex CLI options */
  codexEffort?: 'low' | 'medium' | 'high';
  codexSandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access';
  codexBypassHookTrust?: boolean;
  /** Claude CLI options */
  claudeMaxBudgetUsd?: number;
  /** Antigravity CLI (`agy`) options */
  agyEffort?: 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  agyModel?: string;
  /**
   * Construct an isolated CLI config home when `variant === 'no-skill'`
   * (strips user global AGENTS.md, skills/, rules/, memories_v2/, plugins, hooks, MCP).
   * Defaults to `true`.
   */
  isolateNoSkillHome?: boolean;
  /**
   * Construct a disposable isolated `CODEX_HOME` for Codex `with-skill` runs with the
   * temp sandbox marked `trust_level = "trusted"` + `--trust`, enabling `.codex/hooks.json`
   * without mutating host `~/.codex/config.toml` or leaking global host rules.
   * Defaults to `true`.
   */
  isolateCodexWithSkillHome?: boolean;
  /**
   * Explicit override to force isolated CLI config home regardless of variant
   * (useful when testing pure sandbox CAP rules without host global AGENTS.md pollution).
   */
  isolateCliHome?: boolean;
  /** Optional override for real user home directory (for deterministic tests). */
  sourceHomeDir?: string;
  /** Optional override for source CODEX_HOME (for deterministic tests). */
  sourceCodexHome?: string;
  /** Optional override for source CLAUDE_CONFIG_DIR (for deterministic tests). */
  sourceClaudeConfigDir?: string;
  /** Optional override for source Gemini config dir (for deterministic tests). */
  sourceGeminiConfigDir?: string;
  /** Live callback for SSE trace event streaming */
  onTraceEvent?: (event: NormalizedTraceEvent) => void;
  /** Optional inspection hook invoked after isolated env/args preparation. */
  onPreparedCliEnv?: (info: {
    isolatedHome?: IsolatedCliHome;
    env: NodeJS.ProcessEnv;
    args: string[];
  }) => void;
}

export interface HeadlessRawExecution {
  stdout: string;
  stderr: string;
  exitCode: number;
  durationMs: number;
  startedAt: string;
  finishedAt: string;
  timedOut: boolean;
  terminatedAfterCompletion: boolean;
  spawnError?: string;
  isolatedHomeApplied?: boolean;
  strippedGlobalEntries?: string[];
}

export type HeadlessRunResult = {
  trace: NormalizedTrace;
  rawExecution: HeadlessRawExecution;
};

export type CliRunnerFn = (
  options: HeadlessRunnerOptions,
) => Promise<HeadlessRunResult>;

function whichSync(cmd: string): string | null {
  if (process.platform === 'win32') {
    const res = spawnSync('where.exe', [cmd], {
      encoding: 'utf8',
      windowsHide: true,
      shell: false,
      timeout: 8_000,
    });
    if (res.error || res.status !== 0) return null;
    const candidates = (res.stdout ?? '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    // Prefer native .exe over .cmd/.ps1 shims on Windows
    const exeMatch = candidates.find((p) => p.toLowerCase().endsWith('.exe'));
    if (exeMatch && fs.existsSync(exeMatch)) return exeMatch;
    const cmdMatch = candidates.find((p) =>
      /\.(?:cmd|bat)$/i.test(p),
    );
    if (cmdMatch && fs.existsSync(cmdMatch)) return cmdMatch;
    const first = candidates[0];
    return first && fs.existsSync(first) ? first : null;
  }

  const res = spawnSync('which', [cmd], {
    encoding: 'utf8',
    shell: false,
    timeout: 8_000,
  });
  if (res.error || res.status !== 0) return null;
  const first = (res.stdout ?? '').split(/\r?\n/)[0]?.trim();
  return first && fs.existsSync(first) ? first : null;
}

/**
 * Dynamically resolves Codex CLI binary:
 * 1. `AGENTPORT_CODEX_BIN` env override
 * 2. PATH (`where.exe codex` / `which codex`)
 * 3. Windows MSIX `OpenAI.Codex` package (`Get-AppxPackage`) -> `app/resources/codex.exe`
 * Never hardcodes MSIX version strings.
 */
export function resolveCodexBinary(): ResolvedCliBinary {
  const envBin = process.env.AGENTPORT_CODEX_BIN;
  if (envBin && fs.existsSync(envBin)) {
    return {
      found: true,
      executable: envBin,
      installSource: 'env',
      isCmdShim: /\.(?:cmd|bat)$/i.test(envBin),
    };
  }

  const fromPath = whichSync('codex');
  if (fromPath) {
    return {
      found: true,
      executable: fromPath,
      installSource: 'path',
      isCmdShim: /\.(?:cmd|bat)$/i.test(fromPath),
    };
  }

  if (process.platform === 'win32') {
    const psRes = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "(Get-AppxPackage -Name 'OpenAI.Codex' | Select-Object -First 1 -ExpandProperty InstallLocation)",
      ],
      {
        encoding: 'utf8',
        windowsHide: true,
        shell: false,
        timeout: 12_000,
      },
    );
    if (!psRes.error && psRes.status === 0) {
      const installDir = (psRes.stdout ?? '').trim();
      if (installDir) {
        const candidate = path.join(installDir, 'app', 'resources', 'codex.exe');
        if (fs.existsSync(candidate)) {
          return {
            found: true,
            executable: candidate,
            installSource: 'msix-appx',
            isCmdShim: false,
          };
        }
      }
    }
  }

  return {
    found: false,
    executable: 'codex',
    notes: 'Codex CLI not found in AGENTPORT_CODEX_BIN, PATH, or Windows MSIX (OpenAI.Codex).',
  };
}

export function resolveClaudeBinary(): ResolvedCliBinary {
  const envBin = process.env.AGENTPORT_CLAUDE_BIN;
  if (envBin && fs.existsSync(envBin)) {
    return {
      found: true,
      executable: envBin,
      installSource: 'env',
      isCmdShim: /\.(?:cmd|bat)$/i.test(envBin),
    };
  }
  const fromPath = whichSync('claude');
  if (fromPath) {
    return {
      found: true,
      executable: fromPath,
      installSource: 'path',
      isCmdShim: /\.(?:cmd|bat)$/i.test(fromPath),
    };
  }
  return {
    found: false,
    executable: 'claude',
    notes: 'Claude Code CLI not found in AGENTPORT_CLAUDE_BIN or PATH.',
  };
}

/**
 * Resolves `@google/gemini-cli`'s direct Node entrypoint (`bundle/gemini.js`) from a
 * `.cmd`/POSIX npm shim path so Windows Node 24+ can spawn `process.execPath` with
 * `shell: false` (avoiding CVE-2024-27980 `EINVAL` on `.cmd` and avoiding `shell: true`
 * splitting whitespace inside `-p "<prompt>"` + `DEP0190`).
 */
export function resolveGeminiNodeBundleFromShim(shimPath: string): string | null {
  if (!shimPath) return null;
  if (/\.(?:m?js|cjs)$/i.test(shimPath) && fs.existsSync(shimPath)) {
    return path.resolve(shimPath);
  }

  const shimDir = path.dirname(shimPath);
  const directBundle = path.join(
    shimDir,
    'node_modules',
    '@google',
    'gemini-cli',
    'bundle',
    'gemini.js',
  );
  if (fs.existsSync(directBundle)) {
    return directBundle;
  }

  try {
    const stat = fs.statSync(shimPath);
    if (!stat.isFile() || stat.size > 16_384) return null;
    const raw = fs.readFileSync(shimPath, 'utf8');
    // Match npm `.cmd` (`%dp0%\...\gemini.js`) or POSIX shim (`$basedir/.../gemini.js`)
    const match =
      /(?:%dp0%|\$basedir)[\\/]([^"'`\r\n]+?gemini\.(?:m?js|cjs))/i.exec(raw);
    if (match?.[1]) {
      const rel = match[1].replace(/[\\/]+/g, path.sep);
      const candidate = path.resolve(shimDir, rel);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
  }
  return null;
}

export function resolveGeminiBinary(): ResolvedCliBinary {
  const envBin = process.env.AGENTPORT_GEMINI_BIN;
  if (envBin && fs.existsSync(envBin)) {
    const bundle = resolveGeminiNodeBundleFromShim(envBin);
    if (bundle) {
      return {
        found: true,
        executable: process.execPath,
        nodeEntrypoint: bundle,
        installSource: 'node-bundle',
        isCmdShim: false,
      };
    }
    return {
      found: true,
      executable: envBin,
      installSource: 'env',
      isCmdShim: /\.(?:cmd|bat)$/i.test(envBin),
    };
  }
  const fromPath = whichSync('gemini');
  if (fromPath) {
    if (process.platform === 'win32' || /\.(?:cmd|bat)$/i.test(fromPath)) {
      const bundle = resolveGeminiNodeBundleFromShim(fromPath);
      if (bundle) {
        return {
          found: true,
          executable: process.execPath,
          nodeEntrypoint: bundle,
          installSource: 'node-bundle',
          isCmdShim: false,
        };
      }
    }
    return {
      found: true,
      executable: fromPath,
      installSource: 'path',
      isCmdShim: /\.(?:cmd|bat)$/i.test(fromPath),
    };
  }
  return {
    found: false,
    executable: 'gemini',
    notes: 'Gemini CLI (Legacy) not found in AGENTPORT_GEMINI_BIN or PATH.',
  };
}

/**
 * Resolves the official Antigravity CLI (`agy`) binary:
 * 1. `AGENTPORT_AGY_BIN` env override
 * 2. PATH (`where.exe agy` / `which agy`)
 * 3. Default installer location (`%LOCALAPPDATA%\agy\bin\agy.exe` on Windows, `~/.local/bin/agy` on POSIX)
 */
export function resolveAgyBinary(): ResolvedCliBinary {
  const envBin = process.env.AGENTPORT_AGY_BIN;
  if (envBin && fs.existsSync(envBin)) {
    return {
      found: true,
      executable: envBin,
      installSource: 'env',
      isCmdShim: /\.(?:cmd|bat)$/i.test(envBin),
    };
  }

  const fromPath = whichSync('agy');
  if (fromPath) {
    return {
      found: true,
      executable: fromPath,
      installSource: 'path',
      isCmdShim: /\.(?:cmd|bat)$/i.test(fromPath),
    };
  }

  const localCandidates: string[] = [];
  if (process.platform === 'win32') {
    if (process.env.LOCALAPPDATA) {
      localCandidates.push(
        path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe'),
      );
    }
    localCandidates.push(
      path.join(os.homedir(), 'AppData', 'Local', 'agy', 'bin', 'agy.exe'),
    );
  } else {
    localCandidates.push(
      path.join(os.homedir(), '.local', 'bin', 'agy'),
      path.join(os.homedir(), 'bin', 'agy'),
    );
  }

  for (const candidate of localCandidates) {
    if (fs.existsSync(candidate)) {
      return {
        found: true,
        executable: candidate,
        installSource: 'local-bin',
        isCmdShim: /\.(?:cmd|bat)$/i.test(candidate),
      };
    }
  }

  return {
    found: false,
    executable: 'agy',
    notes:
      'Antigravity CLI (agy) not found in AGENTPORT_AGY_BIN, PATH, or %LOCALAPPDATA%\\agy\\bin\\agy.exe.',
  };
}

/**
 * Kills an entire process tree reliably on Windows (`taskkill /PID <pid> /T /F`)
 * and POSIX (`kill -9 -pid` / `kill -9 pid`) to prevent orphaned MCP subprocesses
 * and leaked stdout/stderr pipe handles from hanging eval runs.
 */
export function killProcessTree(pid: number | undefined): void {
  if (!pid || pid <= 0) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      shell: false,
      timeout: 10_000,
    });
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Process already exited
    }
  }
}

function isTerminalJsonlLine(target: TargetId, line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) return false;
  try {
    const parsed = JSON.parse(trimmed) as { type?: string; event?: string };
    if (target === 'codex-cli') {
      return parsed.type === 'turn.completed' || parsed.type === 'turn.failed';
    }
    if (target === 'claude-code') {
      return parsed.type === 'result';
    }
    if (target === 'gemini-cli') {
      return parsed.type === 'result' || parsed.type === 'complete';
    }
    if (target === 'antigravity') {
      return parsed.event === 'result';
    }
    return false;
  } catch {
    return false;
  }
}

function tryBuildQuickStreamEvent(
  line: string,
  seq: number,
  elapsedMs: number,
): NormalizedTraceEvent | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const obj = JSON.parse(trimmed) as Record<string, unknown>;
    const event = typeof obj.event === 'string' ? obj.event : '';
    if (event) {
      if (event === 'init') {
        return { seq, timestampMs: elapsedMs, kind: 'init', summary: 'agy:init' };
      }
      if (event === 'result') {
        return { seq, timestampMs: elapsedMs, kind: 'result', summary: 'agy:result' };
      }
      if (event === 'step_update') {
        const su = obj.step_update as Record<string, unknown> | undefined;
        const stepType = typeof su?.step_type === 'string' ? su.step_type : '';
        const state = typeof su?.state === 'string' ? su.state : '';
        if (stepType === 'tool') {
          const toolName = typeof su?.tool_name === 'string' ? su.tool_name : 'tool';
          return {
            seq,
            timestampMs: elapsedMs,
            kind: state === 'ACTIVE' ? 'tool_call' : 'tool_result',
            summary: `${toolName} (${state || 'update'})`,
          };
        }
        if (stepType === 'agent_response' && state === 'DONE') {
          return {
            seq,
            timestampMs: elapsedMs,
            kind: 'assistant_message',
            summary: String(su?.text_delta ?? 'agent_response').slice(0, 140),
          };
        }
      }
      return null;
    }

    const type = typeof obj.type === 'string' ? obj.type : '';
    if (!type) return null;
    if (type === 'thread.started' || type === 'init' || type === 'system') {
      return { seq, timestampMs: elapsedMs, kind: 'init', summary: type };
    }
    if (type === 'turn.completed' || type === 'result' || type === 'complete') {
      return { seq, timestampMs: elapsedMs, kind: 'result', summary: type };
    }
    if (type === 'turn.failed' || type === 'error') {
      return { seq, timestampMs: elapsedMs, kind: 'error', summary: type };
    }
    if (type === 'item.started' || type === 'item.completed') {
      const item = obj.item as Record<string, unknown> | undefined;
      const itemType = typeof item?.type === 'string' ? item.type : 'item';
      if (itemType === 'error' && item?.severity === 'warning') {
        return {
          seq,
          timestampMs: elapsedMs,
          kind: 'warning',
          summary: String(item.message ?? 'warning').slice(0, 160),
        };
      }
      if (itemType === 'command_execution') {
        return {
          seq,
          timestampMs: elapsedMs,
          kind: type === 'item.started' ? 'tool_call' : 'tool_result',
          summary: `command_execution: ${String(item?.command ?? '').slice(0, 120)}`,
        };
      }
      if (itemType === 'agent_message') {
        return {
          seq,
          timestampMs: elapsedMs,
          kind: 'assistant_message',
          summary: String(item?.text ?? '').slice(0, 140),
        };
      }
    }
    if (type === 'activate_skill' || type === 'tool_use' || type === 'tool_call') {
      return { seq, timestampMs: elapsedMs, kind: 'tool_call', summary: type };
    }
    return null;
  } catch {
    return null;
  }
}

export function buildCliInvocation(
  options: HeadlessRunnerOptions,
  extraArgs: string[] = [],
): {
  binary: ResolvedCliBinary;
  args: string[];
} {
  if (options.target === 'codex-cli') {
    const binary = resolveCodexBinary();
    const effort = options.codexEffort ?? 'low';
    const sandboxMode =
      options.codexSandboxMode ??
      (process.platform === 'win32' ? 'danger-full-access' : 'workspace-write');
    const args = [
      'exec',
      '--json',
      '--ephemeral',
      '--skip-git-repo-check',
      '--no-read-memories',
      '--effort',
      effort,
      '-c',
      'approval_policy="never"',
      '-s',
      sandboxMode,
    ];
    const shouldBypassHookTrust =
      options.codexBypassHookTrust ??
      (options.variant === 'with-skill' &&
        options.sandbox.injectedFiles.some(
          (f) => f.replace(/\\/g, '/') === '.codex/hooks.json',
        ));
    if (shouldBypassHookTrust) {
      args.push('--dangerously-bypass-hook-trust');
    }
    if (extraArgs.length > 0) {
      args.push(...extraArgs);
    }
    args.push('-C', options.sandbox.sandboxDir, options.prompt);
    return { binary, args };
  }

  if (options.target === 'claude-code') {
    const binary = resolveClaudeBinary();
    const args = [
      '-p',
      options.prompt,
      '--output-format',
      'stream-json',
      '--verbose',
      '--no-session-persistence',
      '--include-hook-events',
      '--permission-mode',
      'dontAsk',
    ];
    if (options.claudeMaxBudgetUsd !== undefined) {
      args.push('--max-budget-usd', String(options.claudeMaxBudgetUsd));
    }
    if (extraArgs.length > 0) {
      args.push(...extraArgs);
    }
    return { binary, args };
  }

  if (options.target === 'gemini-cli') {
    const binary = resolveGeminiBinary();
    const args: string[] = [];
    if (binary.nodeEntrypoint) {
      args.push(binary.nodeEntrypoint);
    }
    args.push('-p', options.prompt, '--output-format', 'stream-json', ...extraArgs);
    return {
      binary,
      args,
    };
  }

  const binary = resolveAgyBinary();
  const printTimeoutSec = Math.max(10, Math.round(options.timeoutSec));
  const args = [
    '-p',
    options.prompt,
    '--output-format',
    'stream-json',
    '--print-timeout',
    `${printTimeoutSec}s`,
    '--dangerously-skip-permissions',
    '--no-server',
    '--effort',
    options.agyEffort ?? 'low',
  ];
  if (options.agyModel) {
    args.push('--model', options.agyModel);
  }
  const combinedExtra = [...extraArgs];
  if (
    options.variant === 'no-skill' &&
    !combinedExtra.includes('--disable-slash-commands')
  ) {
    combinedExtra.push('--disable-slash-commands');
  }
  if (combinedExtra.length > 0) {
    args.push(...combinedExtra);
  }
  return {
    binary,
    args,
  };
}

function applyCaseInsensitiveEnvOverrides(
  env: NodeJS.ProcessEnv,
  overrides: Record<string, string>,
  unsetKeys: string[],
): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env };
  const removeUpper = new Set([
    ...unsetKeys.map((k) => k.toUpperCase()),
    ...Object.keys(overrides).map((k) => k.toUpperCase()),
  ]);
  for (const existingKey of Object.keys(next)) {
    if (removeUpper.has(existingKey.toUpperCase())) {
      delete next[existingKey];
    }
  }
  for (const [k, v] of Object.entries(overrides)) {
    next[k] = v;
  }
  return next;
}

function spawnHeadlessProcess(
  binary: ResolvedCliBinary,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
) {
  // Windows `.cmd`/`.bat` shims cannot be invoked with `shell: false` (throws ENOENT),
  // while `spawn(cmd, args, { shell: true })` triggers Node 24 DEP0190.
  // For native `.exe` (codex.exe, claude.exe), always use `shell: false`.
  if (process.platform === 'win32' && binary.isCmdShim) {
    const quoted = [binary.executable, ...args].map((a) =>
      /[\s"&|<>^()]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a,
    );
    return spawn('cmd.exe', ['/d', '/s', '/c', quoted.join(' ')], {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
    });
  }

  return spawn(binary.executable, args, {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: false,
    windowsHide: true,
    detached: process.platform !== 'win32',
  });
}

/**
 * Executes a real headless AI CLI inside the prepared isolated sandbox with:
 * - Explicit `child.stdin.end()` (prevents Codex from hanging on stdin EOF)
 * - Explicit UTF-8 stdout/stderr decoding
 * - Terminal JSONL grace period + Windows `taskkill /PID <pid> /T /F` process-tree cleanup
 * - Dual `exit` + `close` handling to break pipe-handle leaks from lingering MCP servers
 * - Mandatory Layer 4 secondary outbound DLP redaction on trace & gitDiff
 */
export async function runHeadlessCli(
  options: HeadlessRunnerOptions,
): Promise<HeadlessRunResult> {
  const startedMs = Date.now();
  const startedAt = new Date(startedMs).toISOString();
  const effectiveDlpOptions: RedactOutboundOptions = {
    ...options.dlpOptions,
    homeDir: options.dlpOptions?.homeDir ?? os.homedir(),
  };

  const shouldIsolateCliHome =
    options.isolateCliHome ??
    (options.target === 'codex-cli' && options.variant === 'with-skill'
      ? options.isolateCodexWithSkillHome !== false
      : options.variant === 'no-skill' && options.isolateNoSkillHome !== false);

  let isolatedHome: IsolatedCliHome | undefined;
  try {
    if (shouldIsolateCliHome) {
      isolatedHome = await prepareIsolatedCliHome({
        target: options.target,
        sourceHomeDir: options.sourceHomeDir,
        sourceCodexHome: options.sourceCodexHome,
        sourceClaudeConfigDir: options.sourceClaudeConfigDir,
        sourceGeminiConfigDir: options.sourceGeminiConfigDir,
        trustedProjectPaths:
          options.target === 'codex-cli' && options.variant === 'with-skill'
            ? [options.sandbox.sandboxDir]
            : undefined,
      });
    }

    const { binary, args } = buildCliInvocation(
      options,
      isolatedHome?.extraArgs ?? [],
    );

    const baseEnv =
      options.stripEnvHints !== false
        ? stripBlindingEnv(process.env)
        : { ...process.env };
    const env = isolatedHome
      ? applyCaseInsensitiveEnvOverrides(
          baseEnv,
          isolatedHome.envOverrides,
          isolatedHome.unsetEnvKeys,
        )
      : baseEnv;

    options.onPreparedCliEnv?.({ isolatedHome, env, args });

    if (!binary.found) {
      const finishedAt = new Date().toISOString();
      const rawExecution: HeadlessRawExecution = {
        stdout: '',
        stderr: binary.notes ?? `Binary "${binary.executable}" not found.`,
        exitCode: 127,
        durationMs: Date.now() - startedMs,
        startedAt,
        finishedAt,
        timedOut: false,
        terminatedAfterCompletion: false,
        spawnError: binary.notes,
        isolatedHomeApplied: Boolean(isolatedHome),
        strippedGlobalEntries: isolatedHome?.strippedEntries,
      };
      const trace = parseForTarget(options, '', rawExecution, '', effectiveDlpOptions);
      return { trace, rawExecution };
    }

    const timeoutMs = Math.max(5_000, options.timeoutSec * 1000);
    const terminalGraceMs = options.terminalGraceMs ?? 3_000;

    const rawExecution = await new Promise<HeadlessRawExecution>((resolve) => {
      let stdout = '';
      let stderr = '';
      let stdoutLineBuf = '';
      let settled = false;
      let timedOut = false;
      let sawTerminalEvent = false;
      let terminatedAfterCompletion = false;
      let exitedCode: number | null = null;
      let liveSeq = 0;

      let hardTimeoutTimer: NodeJS.Timeout | undefined;
      let graceTimer: NodeJS.Timeout | undefined;
      let postExitCloseTimer: NodeJS.Timeout | undefined;

      const child = spawnHeadlessProcess(
        binary,
        args,
        options.sandbox.sandboxDir,
        env,
      );

      const finalize = (code: number | null, spawnError?: string): void => {
        if (settled) return;
        settled = true;
        if (hardTimeoutTimer) clearTimeout(hardTimeoutTimer);
        if (graceTimer) clearTimeout(graceTimer);
        if (postExitCloseTimer) clearTimeout(postExitCloseTimer);

        const finishedMs = Date.now();
        resolve({
          stdout,
          stderr,
          exitCode: code ?? (terminatedAfterCompletion ? 0 : 1),
          durationMs: finishedMs - startedMs,
          startedAt,
          finishedAt: new Date(finishedMs).toISOString(),
          timedOut,
          terminatedAfterCompletion,
          spawnError,
          isolatedHomeApplied: Boolean(isolatedHome),
          strippedGlobalEntries: isolatedHome?.strippedEntries,
        });
      };

      // Critical Windows/Codex requirement: close stdin immediately so CLI never blocks waiting for EOF
      try {
        child.stdin?.end();
      } catch {
        // Stdin may already be closed
      }

      child.stdout?.setEncoding('utf8');
      child.stderr?.setEncoding('utf8');

      child.stdout?.on('data', (chunk: string) => {
        stdout += chunk;
        stdoutLineBuf += chunk;
        const lines = stdoutLineBuf.split(/\r?\n/);
        stdoutLineBuf = lines.pop() ?? '';
        for (const line of lines) {
          if (options.onTraceEvent) {
            const ev = tryBuildQuickStreamEvent(
              line,
              ++liveSeq,
              Date.now() - startedMs,
            );
            if (ev) options.onTraceEvent(ev);
          }
          if (!sawTerminalEvent && isTerminalJsonlLine(options.target, line)) {
            sawTerminalEvent = true;
            graceTimer = setTimeout(() => {
              if (!settled) {
                terminatedAfterCompletion = true;
                killProcessTree(child.pid);
                // Give OS a brief moment to emit close; otherwise force resolve
                setTimeout(() => finalize(0), 500);
              }
            }, terminalGraceMs);
          }
        }
      });

      child.stderr?.on('data', (chunk: string) => {
        stderr += chunk;
      });

      child.on('error', (err) => {
        stderr += `\n[spawn error] ${err.message}`;
        killProcessTree(child.pid);
        finalize(1, err.message);
      });

      child.on('exit', (code) => {
        exitedCode = code;
        // Windows pipe-handle leak guard: if an orphaned child keeps stdout open after parent exits,
        // `close` never fires. Kill the tree and resolve cleanly after 1.5s.
        postExitCloseTimer = setTimeout(() => {
          if (!settled) {
            killProcessTree(child.pid);
            finalize(exitedCode);
          }
        }, 1_500);
      });

      child.on('close', (code) => {
        finalize(code ?? exitedCode);
      });

      hardTimeoutTimer = setTimeout(() => {
        if (!settled) {
          timedOut = true;
          stderr += `\n[agentport-eval] Headless run exceeded timeout of ${options.timeoutSec}s; terminating process tree.`;
          killProcessTree(child.pid);
          setTimeout(() => finalize(124), 500);
        }
      }, timeoutMs);
    });

    const diffSummary = await collectSandboxDiff(
      options.sandbox.sandboxDir,
      options.sandbox.baseCommitSha,
      options.sandbox.injectedFiles,
      effectiveDlpOptions,
    );

    const trace = parseForTarget(
      options,
      rawExecution.stdout,
      rawExecution,
      diffSummary.redactedDiff,
      effectiveDlpOptions,
    );

    return { trace, rawExecution };
  } finally {
    await cleanupIsolatedCliHome(isolatedHome);
  }
}

/**
 * Executes the official Antigravity CLI (`agy`) in headless `stream-json` mode
 * with `shell: false`, explicit `child.stdin.end()`, process-tree cleanup, and outbound DLP.
 */
export async function runAgyHeadless(
  options: Omit<HeadlessRunnerOptions, 'target'> & { target?: 'antigravity' },
): Promise<HeadlessRunResult> {
  return runHeadlessCli({
    ...options,
    target: 'antigravity',
  });
}

function parseForTarget(
  options: HeadlessRunnerOptions,
  stdout: string,
  exec: HeadlessRawExecution,
  redactedGitDiff: string,
  dlpOptions: RedactOutboundOptions,
): NormalizedTrace {
  const meta = {
    runId: options.runId,
    caseId: options.caseId,
    target: options.target,
    variant: options.variant,
    repeatIndex: options.repeatIndex,
    startedAt: exec.startedAt,
    finishedAt: exec.finishedAt,
    durationMs: exec.durationMs,
    exitCode: exec.exitCode,
    stderr: exec.stderr,
    gitDiff: redactedGitDiff,
    terminatedAfterCompletion: exec.terminatedAfterCompletion,
    dlpOptions,
  };

  if (options.target === 'claude-code') {
    return parseClaudeStreamJson(stdout, meta);
  }
  if (options.target === 'codex-cli') {
    return parseCodexJsonl(stdout, meta);
  }
  if (options.target === 'antigravity') {
    return parseAgyStreamJson(stdout, meta);
  }
  return parseGeminiStreamJson(stdout, meta);
}
