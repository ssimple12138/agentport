import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDefaultEvalRunsDir } from '@agentport/eval';
import {
  resolveDefaultBenchmarkDir,
  resolveDefaultProfileDir,
  startServer,
  type RunningAgentPortServer,
} from '@agentport/server';

export interface RunUiOptions {
  port?: number;
  noOpen?: boolean;
  workspaceDir?: string;
  profileDir?: string;
  benchmarkDir?: string;
  evalRunsDir?: string;
  webDistDir?: string;
  homeDir?: string;
}

function resolveDefaultWebDistDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..', '..', 'web', 'dist');
}

function tryOpenBrowser(url: string): void {
  try {
    if (process.platform === 'win32') {
      const child = spawn('cmd.exe', ['/d', '/c', 'start', '""', url], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
    } else if (process.platform === 'darwin') {
      const child = spawn('open', [url], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
    } else {
      const child = spawn('xdg-open', [url], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
    }
  } catch {
    // Non-fatal in headless environments; URL is already printed to stdout
  }
}

export async function startUiServer(
  options: RunUiOptions = {},
): Promise<RunningAgentPortServer> {
  const port = options.port ?? 4318;
  const resolvedHomeDir = options.homeDir
    ? path.resolve(options.homeDir)
    : os.homedir();
  const benchmarkDir = options.benchmarkDir
    ? path.resolve(options.benchmarkDir)
    : resolveDefaultBenchmarkDir();
  const defaultProfileDir = options.profileDir
    ? path.resolve(options.profileDir)
    : resolveDefaultProfileDir();
  const evalRunsDir = options.evalRunsDir
    ? path.resolve(options.evalRunsDir)
    : getDefaultEvalRunsDir(resolvedHomeDir);
  const webDistDir = options.webDistDir
    ? path.resolve(options.webDistDir)
    : resolveDefaultWebDistDir();

  const server = await startServer({
    host: '127.0.0.1',
    port,
    defaultHomeDir: resolvedHomeDir,
    defaultWorkspaceDir: options.workspaceDir
      ? path.resolve(options.workspaceDir)
      : undefined,
    defaultProfileDir,
    benchmarkDir,
    evalRunsDir,
    webDistDir,
  });

  if (!options.noOpen) {
    tryOpenBrowser(server.exchangeUrl);
  }

  return server;
}
