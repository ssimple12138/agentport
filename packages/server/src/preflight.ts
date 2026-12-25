import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  redactOutbound,
  type ApiAuthStatus,
  type ApiCliProbeResult,
  type PreflightResponse,
} from '@agentport/core';

function runNativeExe(
  exePath: string,
  args: string[],
  timeout = 8_000,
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

function resolveCodexMsixBinary(): string | null {
  if (process.platform !== 'win32') return null;
  const psRes = runNativeExe(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "(Get-AppxPackage -Name 'OpenAI.Codex' | Select-Object -First 1 -ExpandProperty InstallLocation)",
    ],
    10_000,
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

function probeClaudeAuth(): ApiAuthStatus {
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
    // Non-JSON response; rely on exit code
  }
  return authRes.installed ? 'authenticated' : 'unauthenticated';
}

function probeCodexAuth(
  codexCmd: string,
  isExplicitPath: boolean,
  homeDir: string,
): ApiAuthStatus {
  const loginRes = probeBinary(codexCmd, ['login', 'status'], isExplicitPath);
  if (loginRes.installed) return 'authenticated';
  if (hasCustomCodexProvider(homeDir)) return 'custom-provider';
  return 'unauthenticated';
}

function resolveAgyLocalBinary(homeDir: string): string | null {
  const candidates: string[] = [];
  if (process.platform === 'win32') {
    if (process.env.LOCALAPPDATA) {
      candidates.push(
        path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe'),
      );
    }
    candidates.push(
      path.join(homeDir, 'AppData', 'Local', 'agy', 'bin', 'agy.exe'),
    );
  } else {
    candidates.push(
      path.join(homeDir, '.local', 'bin', 'agy'),
      path.join(homeDir, 'bin', 'agy'),
    );
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function probeAgyAuth(agyCmd: string, isExplicitPath: boolean): ApiAuthStatus {
  const statusRes = probeBinary(agyCmd, ['login', '--status'], isExplicitPath);
  const combined = `${statusRes.stdout}\n${statusRes.stderr}`.toLowerCase();
  if (statusRes.installed) {
    if (
      combined.includes('not signed in') ||
      combined.includes('authentication required')
    ) {
      return 'unauthenticated';
    }
    return 'authenticated';
  }
  return 'unauthenticated';
}

/**
 * Probes locally installed coding-agent CLIs & toolchain with outbound path redaction.
 */
export function runServerPreflight(options?: {
  homeDir?: string;
}): PreflightResponse {
  const homeDir = options?.homeDir ?? os.homedir();

  const claude = probeBinary('claude', ['--version']);
  const claudeAuth: ApiAuthStatus = claude.installed
    ? probeClaudeAuth()
    : 'unauthenticated';
  const claudeHeadlessReady =
    claude.installed && claudeAuth === 'authenticated';

  let codexProbe: { installed: boolean; version?: string } = {
    installed: false,
  };
  let codexInstallSource: ApiCliProbeResult['installSource'];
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
  const codexAuth: ApiAuthStatus = codexProbe.installed
    ? probeCodexAuth(codexExecCmd, codexIsExplicit, homeDir)
    : 'unauthenticated';
  const codexHeadlessReady =
    codexProbe.installed &&
    (codexAuth === 'authenticated' || codexAuth === 'custom-provider');

  let agyProbe: { installed: boolean; version?: string } = { installed: false };
  let agyInstallSource: ApiCliProbeResult['installSource'];
  let agyResolvedPath: string | undefined;
  let agyExecCmd = 'agy';
  let agyIsExplicit = false;

  const envAgy = process.env.AGENTPORT_AGY_BIN;
  if (envAgy && fs.existsSync(envAgy)) {
    agyProbe = probeBinary(envAgy, ['--version'], true);
    if (agyProbe.installed) {
      agyInstallSource = 'env';
      agyResolvedPath = envAgy;
      agyExecCmd = envAgy;
      agyIsExplicit = true;
    }
  }
  if (!agyProbe.installed) {
    agyProbe = probeBinary('agy', ['--version']);
    if (agyProbe.installed) {
      agyInstallSource = 'path';
    }
  }
  if (!agyProbe.installed) {
    const localAgy = resolveAgyLocalBinary(homeDir);
    if (localAgy) {
      agyProbe = probeBinary(localAgy, ['--version'], true);
      if (agyProbe.installed) {
        agyInstallSource = 'local-bin';
        agyResolvedPath = localAgy;
        agyExecCmd = localAgy;
        agyIsExplicit = true;
      }
    }
  }
  const agyAuth: ApiAuthStatus = agyProbe.installed
    ? probeAgyAuth(agyExecCmd, agyIsExplicit)
    : 'unauthenticated';
  const agyHeadlessReady = agyProbe.installed && agyAuth === 'authenticated';

  const gemini = probeBinary('gemini', ['--version']);
  const git = probeBinary('git', ['--version']);
  const pnpm = probeBinary('pnpm', ['--version']);

  const safePath = (p?: string): string | undefined =>
    p ? redactOutbound(p, { homeDir }).redactedText : undefined;

  const clis: ApiCliProbeResult[] = [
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
          ? 'Native stream-json headless mode ready.'
          : 'Installed, but OAuth session is unauthenticated or expired.',
    },
    {
      id: 'codex-cli',
      command: codexInstallSource === 'msix-appx' ? 'codex.exe (MSIX)' : 'codex',
      installed: codexProbe.installed,
      installSource: codexInstallSource,
      resolvedPath: safePath(codexResolvedPath),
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
            : `Detected via ${codexInstallSource}, but unauthenticated.`,
    },
    {
      id: 'antigravity',
      command: 'agy',
      installed: agyProbe.installed,
      installSource: agyInstallSource,
      resolvedPath: safePath(agyResolvedPath),
      version: agyProbe.version,
      authStatus: agyAuth,
      headlessSupported: agyHeadlessReady,
      headlessCommand:
        'agy -p "<prompt>" --output-format stream-json --print-timeout 120s --dangerously-skip-permissions --no-server --effort low',
      notes: !agyProbe.installed
        ? 'Official agy CLI not found on PATH or %LOCALAPPDATA%\\agy\\bin\\agy.exe; static contract checks remain available.'
        : agyHeadlessReady
          ? `Detected via ${agyInstallSource}; official agy stream-json headless mode ready.`
          : `Detected via ${agyInstallSource}, but unauthenticated (run "agy login").`,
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
        ? 'Legacy compatibility target (native stream-json headless available; prefer official Antigravity agy CLI).'
        : 'Legacy compatibility target; not installed on PATH (prefer official Antigravity agy CLI).',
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

  return {
    checkedAt: new Date().toISOString(),
    platform: process.platform,
    nodeVersion: process.version,
    clis,
    readyHeadlessAgentCount: clis.filter((c) => c.headlessSupported).length,
  };
}
