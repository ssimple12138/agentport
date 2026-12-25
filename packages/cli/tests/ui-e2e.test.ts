import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { API_ROUTES } from '@agentport/core';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

interface HttpResp {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function httpGet(params: {
  port: number;
  path: string;
  headers?: Record<string, string>;
}): Promise<HttpResp> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: params.port,
        method: 'GET',
        path: params.path,
        headers: params.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('Wave 3 end-to-end CLI integration (ui daemon + eval + ingest)', () => {
  it('starts `agentport ui --port 0 --no-open`, enforces 403 guards, exchanges cookie, serves built Web UI and all 7 real benchmarks, and shuts down cleanly', async () => {
    const binPath = path.resolve(
      process.cwd(),
      'packages',
      'cli',
      'dist',
      'bin.js',
    );
    const tmpRunsDir = await makeTempDir('agentport-ui-runs-');
    const tmpHomeDir = await makeTempDir('agentport-ui-home-');

    const child = spawn(
      process.execPath,
      [
        binPath,
        'ui',
        '--port',
        '0',
        '--no-open',
        '--runs-dir',
        tmpRunsDir,
        '--home',
        tmpHomeDir,
      ],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );

    let stdoutBuf = '';
    let stderrBuf = '';

    try {
      const exchangeUrl = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(
            new Error(
              `Timed out waiting for agentport ui startup. stdout=${stdoutBuf} stderr=${stderrBuf}`,
            ),
          );
        }, 15_000);

        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (chunk: string) => {
          stderrBuf += chunk;
        });
        child.stdout.on('data', (chunk: string) => {
          stdoutBuf += chunk;
          const match =
            /http:\/\/127\.0\.0\.1:(\d+)\/auth\/exchange\?token=([0-9a-f]+)/i.exec(
              stdoutBuf,
            );
          if (match) {
            clearTimeout(timer);
            resolve(match[0]);
          }
        });
        child.once('exit', (code) => {
          clearTimeout(timer);
          reject(
            new Error(
              `agentport ui exited prematurely (code=${code}). stdout=${stdoutBuf} stderr=${stderrBuf}`,
            ),
          );
        });
      });

      const parsedUrl = new URL(exchangeUrl);
      const port = Number.parseInt(parsedUrl.port, 10);
      expect(port).toBeGreaterThan(0);

      // 1. No cookie -> 403
      const noCookie = await httpGet({
        port,
        path: API_ROUTES.health,
        headers: { Host: `127.0.0.1:${port}` },
      });
      expect(noCookie.status).toBe(403);

      // 2. Illegal Host -> 403 (DNS Rebinding protection)
      const badHost = await httpGet({
        port,
        path: API_ROUTES.health,
        headers: { Host: `evil.example:${port}` },
      });
      expect(badHost.status).toBe(403);

      // 3. Exchange one-time token -> 302 + HttpOnly; SameSite=Strict + Referrer-Policy: no-referrer
      const exch = await httpGet({
        port,
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        headers: { Host: `127.0.0.1:${port}` },
      });
      expect(exch.status).toBe(302);
      expect(exch.headers.location).toBe('/');
      expect(exch.headers['referrer-policy']).toBe('no-referrer');
      const rawCookie = Array.isArray(exch.headers['set-cookie'])
        ? exch.headers['set-cookie'][0] ?? ''
        : String(exch.headers['set-cookie'] ?? '');
      expect(rawCookie).toContain('HttpOnly');
      expect(rawCookie).toContain('SameSite=Strict');
      const cookiePair = rawCookie.split(';')[0] ?? '';

      // 4. Token replay -> 403
      const replay = await httpGet({
        port,
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        headers: { Host: `127.0.0.1:${port}` },
      });
      expect(replay.status).toBe(403);

      // 5. Built Web UI HTML served at GET /
      const rootPage = await httpGet({
        port,
        path: '/',
        headers: { Host: `127.0.0.1:${port}`, Cookie: cookiePair },
      });
      expect(rootPage.status).toBe(200);
      expect(rootPage.body).toContain('<div id="root">');
      expect(rootPage.body).not.toContain('Web UI dist not built yet');

      // 6. GET /api/health & GET /api/eval/cases return 200 with all 7 real starter-packs benchmarks
      const healthRes = await httpGet({
        port,
        path: API_ROUTES.health,
        headers: { Host: `127.0.0.1:${port}`, Cookie: cookiePair },
      });
      expect(healthRes.status).toBe(200);
      expect(JSON.parse(healthRes.body).ok).toBe(true);

      const casesRes = await httpGet({
        port,
        path: API_ROUTES.evalCases,
        headers: { Host: `127.0.0.1:${port}`, Cookie: cookiePair },
      });
      expect(casesRes.status).toBe(200);
      const casesPayload = JSON.parse(casesRes.body) as {
        cases: Array<{ id: string }>;
      };
      const caseIds = casesPayload.cases.map((c) => c.id).sort();
      expect(caseIds).toEqual([
        'eval-01-sync-no-drift',
        'eval-02-anti-fake-green-bugfix',
        'eval-03-existing-test-guard',
        'eval-08-anti-ai-slop-fidelity',
        'eval-09-windows-encoding-safety',
        'eval-11-readable-decision-html',
        'eval-12-tiered-decision-autonomy',
      ]);
    } finally {
      if (child.exitCode === null && !child.killed) {
        if (process.platform === 'win32' && child.pid) {
          spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
            windowsHide: true,
          });
        } else {
          child.kill('SIGTERM');
        }
      }
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null) {
          resolve();
          return;
        }
        const t = setTimeout(resolve, 3_000);
        child.once('exit', () => {
          clearTimeout(t);
          resolve();
        });
      });
    }
  });

  it('executes `agentport eval --dry-run-mock`, `agentport eval --export-promptfoo`, and `agentport ingest` via compiled CLI', async () => {
    const binPath = path.resolve(
      process.cwd(),
      'packages',
      'cli',
      'dist',
      'bin.js',
    );
    const tmpDir = await makeTempDir('agentport-cli-w3-');
    const pfOut = path.join(tmpDir, 'promptfooconfig.yaml');

    // 1. agentport eval --export-promptfoo
    const pfRun = spawnSync(
      process.execPath,
      [binPath, 'eval', '--export-promptfoo', pfOut, '--json'],
      { encoding: 'utf8', windowsHide: true },
    );
    expect(pfRun.status).toBe(0);
    const pfJson = JSON.parse(pfRun.stdout) as {
      dlpRedacted: boolean;
      yaml: string;
    };
    expect(pfJson.dlpRedacted).toBe(true);
    expect(pfJson.yaml).toContain('eval-08-anti-ai-slop-fidelity');
    expect(await fs.readFile(pfOut, 'utf8')).toContain('anthropic:claude-agent-sdk');

    // 2. agentport eval --suite smoke --targets codex --repeats 1 --dry-run-mock --json
    const evalRun = spawnSync(
      process.execPath,
      [
        binPath,
        'eval',
        '--suite',
        'smoke',
        '--case-ids',
        'eval-08-anti-ai-slop-fidelity',
        '--targets',
        'codex',
        '--repeats',
        '1',
        '--dry-run-mock',
        '--json',
      ],
      { encoding: 'utf8', windowsHide: true },
    );
    expect(evalRun.status).toBe(0);
    const evalJson = JSON.parse(evalRun.stdout) as {
      status: string;
      caseIds: string[];
      cells: unknown[];
    };
    expect(evalJson.status).toBe('completed');
    expect(evalJson.caseIds).toEqual(['eval-08-anti-ai-slop-fidelity']);
    expect(evalJson.cells.length).toBeGreaterThanOrEqual(2);

    // 3. agentport ingest --home <tmp> --json
    const ingestRun = spawnSync(
      process.execPath,
      [binPath, 'ingest', '--home', tmpDir, '--json'],
      { encoding: 'utf8', windowsHide: true },
    );
    expect(ingestRun.status).toBe(0);
    const ingestJson = JSON.parse(ingestRun.stdout) as {
      runId: string;
      dlpResult: { passed: boolean };
    };
    expect(ingestJson.runId).toMatch(/^ingest-/);
    expect(ingestJson.dlpResult.passed).toBe(true);
  });

  it('auto-loads saved real eval runs from default <home>/.agentport/eval-runs/ in `agentport ui` without passing --runs-dir', async () => {
    const binPath = path.resolve(
      process.cwd(),
      'packages',
      'cli',
      'dist',
      'bin.js',
    );
    const tmpHomeDir = await makeTempDir('agentport-ui-autoload-home-');
    const defaultRunsDir = path.join(tmpHomeDir, '.agentport', 'eval-runs');
    await fs.mkdir(defaultRunsDir, { recursive: true });

    await fs.writeFile(
      path.join(defaultRunsDir, 'live-run-1.json'),
      JSON.stringify({
        runId: 'live-autoload-e2e-run',
        createdAt: '2026-12-25T04:08:29.786Z',
        status: 'completed',
        tier: 'core',
        targets: ['codex-cli', 'antigravity'],
        caseIds: ['eval-01-sync-no-drift'],
        cells: [],
        skillLifts: [],
        aggregate: {
          overallPassRate: 0.6,
          p50DurationMs: 74521,
          p95DurationMs: 122259,
          totalTokens: 1000,
          totalEstimatedCostUsd: 0.01,
          parityGapMax: 1,
          costRegressionAlert: 'ok',
        },
      }),
      'utf8',
    );

    const child = spawn(
      process.execPath,
      [binPath, 'ui', '--port', '0', '--no-open', '--home', tmpHomeDir],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );

    let stdoutBuf = '';
    let stderrBuf = '';

    try {
      const exchangeUrl = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(
            new Error(
              `Timed out waiting for agentport ui startup. stdout=${stdoutBuf} stderr=${stderrBuf}`,
            ),
          );
        }, 15_000);
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (chunk: string) => {
          stderrBuf += chunk;
        });
        child.stdout.on('data', (chunk: string) => {
          stdoutBuf += chunk;
          const match =
            /http:\/\/127\.0\.0\.1:(\d+)\/auth\/exchange\?token=([0-9a-f]+)/i.exec(
              stdoutBuf,
            );
          if (match) {
            clearTimeout(timer);
            resolve(match[0]);
          }
        });
      });

      const parsedUrl = new URL(exchangeUrl);
      const port = Number.parseInt(parsedUrl.port, 10);
      const exch = await httpGet({
        port,
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        headers: { Host: `127.0.0.1:${port}` },
      });
      const rawCookie = Array.isArray(exch.headers['set-cookie'])
        ? exch.headers['set-cookie'][0] ?? ''
        : String(exch.headers['set-cookie'] ?? '');
      const cookiePair = rawCookie.split(';')[0] ?? '';

      const runsRes = await httpGet({
        port,
        path: API_ROUTES.evalRuns,
        headers: { Host: `127.0.0.1:${port}`, Cookie: cookiePair },
      });
      expect(runsRes.status).toBe(200);
      const runsPayload = JSON.parse(runsRes.body) as {
        runs: Array<{ runId: string }>;
      };
      expect(runsPayload.runs.map((r) => r.runId)).toEqual([
        'live-autoload-e2e-run',
      ]);
    } finally {
      if (child.exitCode === null && !child.killed) {
        if (process.platform === 'win32' && child.pid) {
          spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
            windowsHide: true,
          });
        } else {
          child.kill('SIGTERM');
        }
      }
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null) {
          resolve();
          return;
        }
        const t = setTimeout(resolve, 3_000);
        child.once('exit', () => {
          clearTimeout(t);
          resolve();
        });
      });
    }
  });
});
