import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type AuthStatus =
  | 'authenticated'
  | 'custom-provider'
  | 'unauthenticated'
  | 'not-applicable'
  | 'unknown';

export interface CliProbeResult {
  id:
    | 'claude-code'
    | 'codex-cli'
    | 'gemini-cli'
    | 'antigravity'
    | 'git'
    | 'node'
    | 'pnpm';
  command: string;
  installed: boolean;
  installSource?: 'path' | 'env' | 'msix-appx';
  resolvedPath?: string;
  version?: string;
  authStatus: AuthStatus;
  headlessSupported: boolean;
  headlessCommand?: string;
  notes?: string;
}

export interface PreflightReport {
  checkedAt: string;
  platform: NodeJS.Platform;
  nodeVersion: string;
  clis: CliProbeResult[];
  readyHeadlessAgentCount: number;
}

export interface ClaudeResultEventLike {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  terminal_reason?: string;
}

/**
 * Reliable Claude Code headless outcome predicate.
 * Note: When OAuth is expired, Claude still emits `result.subtype === "success"`
 * alongside `is_error: true` and `exitCode === 1`, so callers MUST check BOTH
 * exit code and `is_error !== true`.
 */
export function isClaudeHeadlessSuccess(
  exitCode: number,
  resultEvent?: ClaudeResultEventLike | null,
): boolean {
  if (exitCode !== 0) return false;
  if (resultEvent && resultEvent.is_error === true) return false;
  return true;
}

function runNativeExe(
  exePath: string,
  args: string[],
  timeout = 10_000,
): { status: number | null; stdout: string; stderr: string; error?: Error } {
  const res = spawnSync(exePath, args, {
    encoding: 'utf8',
    timeout,
    windowsHide: true,
    shell: false,
  });
  return {
    status: res.status,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    error: res.error,
  };
}

function probeBinary(
  cmd: string,
  args: string[] = ['--version'],
  isExplicitPath = false,
): { installed: boolean; version?: string; stdout: string; stderr: string } {
  const res =
    isExplicitPath || process.platform !== 'win32'
      ? runNativeExe(cmd, args)
      : runNativeExe('cmd.exe', ['/d', '/s', '/c', `${cmd} ${args.join(' ')}`]);

  if (res.error || res.status !== 0) {
    return { installed: false, stdout: res.stdout, stderr: res.stderr };
  }
  const combined = `${res.stdout}\n${res.stderr}`.trim();
  const firstLine = combined
    .split(/\r?\n/)
    .find((line) => line.trim().length > 0);
  return {
    installed: true,
    version: firstLine?.trim().slice(0, 80),
    stdout: res.stdout,
    stderr: res.stderr,
  };
}

/**
 * Resolves Codex CLI on Windows MSIX installs (`OpenAI.Codex`) when `codex` is not on PATH.
 * Never hardcodes package version numbers; queries InstallLocation dynamically.
 */
export function resolveCodexMsixBinary(): string | null {
  if (process.platform !== 'win32') return null;
  const psRes = runNativeExe(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "(Get-AppxPackage -Name 'OpenAI.Codex' | Select-Object -First 1 -ExpandProperty InstallLocation)",
    ],
    12_000,
  );
  if (psRes.error || psRes.status !== 0) return null;
  const installDir = psRes.stdout.trim();
  if (!installDir) return null;
  const candidate = path.join(installDir, 'app', 'resources', 'codex.exe');
  return fs.existsSync(candidate) ? candidate : null;
}

function hasCustomCodexProvider(homeDir: string): boolean {
  const configPath = path.join(homeDir, '.codex', 'config.toml');
  if (!fs.existsSync(configPath)) return false;
  try {
    const raw = fs.readFileSync(configPath, 'utf8');
    return /^\s*model_provider\s*=\s*["'][^"']+["']/m.test(raw);
  } catch {
    return false;
  }
}

function probeClaudeAuth(): AuthStatus {
  if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) {
    return 'authenticated';
  }
  const authRes = probeBinary('claude', ['auth', 'status']);
  const combined = `${authRes.stdout}\n${authRes.stderr}`.trim();
  try {
    const parsed = JSON.parse(combined) as { loggedIn?: boolean };
    if (parsed.loggedIn === true) return 'authenticated';
    if (parsed.loggedIn === false) return 'unauthenticated';
  } catch {
    // Non-JSON output; fall back to exit status
  }
  return authRes.installed ? 'authenticated' : 'unauthenticated';
}

function probeCodexAuth(
  codexCmd: string,
  isExplicitPath: boolean,
  homeDir: string,
): AuthStatus {
  const loginRes = probeBinary(codexCmd, ['login', 'status'], isExplicitPath);
  if (loginRes.installed) return 'authenticated';
  if (hasCustomCodexProvider(homeDir)) return 'custom-provider';
  return 'unauthenticated';
}

export function runPreflight(options?: { homeDir?: string }): PreflightReport {
  const homeDir = options?.homeDir ?? os.homedir();

  // 1. Claude Code
  const claude = probeBinary('claude', ['--version']);
  const claudeAuth: AuthStatus = claude.installed
    ? probeClaudeAuth()
    : 'unauthenticated';
  const claudeHeadlessReady =
    claude.installed && claudeAuth === 'authenticated';

  // 2. Codex CLI (env override -> PATH -> Windows MSIX OpenAI.Codex fallback)
  let codexProbe: { installed: boolean; version?: string } = {
    installed: false,
  };
  let codexInstallSource: CliProbeResult['installSource'];
  let codexResolvedPath: string | undefined;
  let codexExecCmd = 'codex';
  let codexIsExplicit = false;

  const envCodex = process.env.AGENTPORT_CODEX_BIN;
  if (envCodex && fs.existsSync(envCodex)) {
    codexProbe = probeBinary(envCodex, ['--version'], true);
    if (codexProbe.installed) {
      codexInstallSource = 'env';
      codexResolvedPath = envCodex;
      codexExecCmd = envCodex;
      codexIsExplicit = true;
    }
  }
  if (!codexProbe.installed) {
    codexProbe = probeBinary('codex', ['--version']);
    if (codexProbe.installed) {
      codexInstallSource = 'path';
    }
  }
  if (!codexProbe.installed && process.platform === 'win32') {
    const msixBin = resolveCodexMsixBinary();
    if (msixBin) {
      codexProbe = probeBinary(msixBin, ['--version'], true);
      if (codexProbe.installed) {
        codexInstallSource = 'msix-appx';
        codexResolvedPath = msixBin;
        codexExecCmd = msixBin;
        codexIsExplicit = true;
      }
    }
  }
  const codexAuth: AuthStatus = codexProbe.installed
    ? probeCodexAuth(codexExecCmd, codexIsExplicit, homeDir)
    : 'unauthenticated';
  const codexHeadlessReady =
    codexProbe.installed &&
    (codexAuth === 'authenticated' || codexAuth === 'custom-provider');

  // 3. Gemini CLI & Antigravity CLI (`agy`)
  const gemini = probeBinary('gemini', ['--version']);
  const agy = probeBinary('agy', ['--version']);
  const git = probeBinary('git', ['--version']);
  const pnpm = probeBinary('pnpm', ['--version']);

  const clis: CliProbeResult[] = [
    {
      id: 'claude-code',
      command: 'claude',
      installed: claude.installed,
      installSource: claude.installed ? 'path' : undefined,
      version: claude.version,
      authStatus: claudeAuth,
      headlessSupported: claudeHeadlessReady,
      headlessCommand:
        'claude -p "<prompt>" --output-format stream-json --verbose --no-session-persistence',
      notes: !claude.installed
        ? 'Not found on PATH.'
        : claudeHeadlessReady
          ? 'Native stream-json headless mode ready (verify exitCode === 0 && result.is_error !== true).'
          : 'Binary installed, but OAuth session is unauthenticated/expired (set ANTHROPIC_API_KEY or re-login).',
    },
    {
      id: 'codex-cli',
      command: codexInstallSource === 'msix-appx' ? 'codex.exe (MSIX)' : 'codex',
      installed: codexProbe.installed,
      installSource: codexInstallSource,
      resolvedPath: codexResolvedPath,
      version: codexProbe.version,
      authStatus: codexAuth,
      headlessSupported: codexHeadlessReady,
      headlessCommand:
        'codex exec --json --ephemeral --skip-git-repo-check --no-read-memories "<prompt>"',
      notes: !codexProbe.installed
        ? 'Not found on PATH or Windows MSIX (OpenAI.Codex).'
        : codexAuth === 'custom-provider'
          ? `Detected via ${codexInstallSource}; ready via custom model_provider in ~/.codex/config.toml.`
          : codexHeadlessReady
            ? `Detected via ${codexInstallSource}; native exec --json headless mode ready.`
            : `Detected via ${codexInstallSource}, but not logged in and no custom model_provider configured.`,
    },
    {
      id: 'gemini-cli',
      command: 'gemini',
      installed: gemini.installed,
      installSource: gemini.installed ? 'path' : undefined,
      version: gemini.version,
      authStatus: gemini.installed ? 'unknown' : 'unauthenticated',
      headlessSupported: gemini.installed,
      headlessCommand: 'gemini -p "<prompt>" --output-format stream-json',
      notes: gemini.installed
        ? 'Native stream-json headless mode available.'
        : 'Not installed on PATH.',
    },
    {
      id: 'antigravity',
      command: 'agy',
      installed: agy.installed,
      installSource: agy.installed ? 'path' : undefined,
      version: agy.version,
      authStatus: agy.installed ? 'unknown' : 'not-applicable',
      headlessSupported: agy.installed,
      headlessCommand: 'agy -p "<prompt>"',
      notes: agy.installed
        ? 'Standalone agy CLI detected; supports non-interactive -p mode and static contract checks.'
        : 'Standalone agy CLI not installed locally; validated via static contract checks (24 KB budget, camelCase protojson hook wrapper, skills.json).',
    },
    {
      id: 'git',
      command: 'git',
      installed: git.installed,
      version: git.version,
      authStatus: 'not-applicable',
      headlessSupported: false,
    },
    {
      id: 'node',
      command: 'node',
      installed: true,
      version: process.version,
      authStatus: 'not-applicable',
      headlessSupported: false,
    },
    {
      id: 'pnpm',
      command: 'pnpm',
      installed: pnpm.installed,
      version: pnpm.version,
      authStatus: 'not-applicable',
      headlessSupported: false,
    },
  ];

  const readyHeadlessAgentCount = clis.filter((c) => c.headlessSupported).length;

  return {
    checkedAt: new Date().toISOString(),
    platform: process.platform,
    nodeVersion: process.version,
    clis,
    readyHeadlessAgentCount,
  };
}
