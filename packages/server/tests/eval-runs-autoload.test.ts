import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { API_ROUTES, type EvalRunSummary } from '@agentport/core';
import {
  startServer,
  type RunningAgentPortServer,
} from '../src/index.js';

const tempDirs: string[] = [];
const runningServers: RunningAgentPortServer[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function httpGet(params: {
  port: number;
  path: string;
  headers?: Record<string, string>;
}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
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

function makeMinimalRun(runId: string, createdAt: string, secret?: string): EvalRunSummary {
  return {
    runId,
    createdAt,
    finishedAt: createdAt,
    status: 'completed',
    tier: 'core',
    targets: ['codex-cli', 'antigravity'],
    caseIds: ['eval-01-sync-no-drift'],
    cells: [
      {
        caseId: 'eval-01-sync-no-drift',
        target: 'antigravity',
        variant: 'with-skill',
        repeatsRun: 1,
        passCount: 1,
        passRate: 1,
        majorityAt3Passed: true,
        passCubedPassed: true,
        hardRedlineViolations: 0,
        medianDurationMs: 1200,
        maxDurationMs: 1200,
        totalTokens: 2000,
        estimatedCostUsd: 0.01,
        assertions: [
          {
            name: 'cli-execution-succeeded',
            layer: 'L3-outcome',
            type: 'execution_success',
            passed: true,
            detail: secret ? `Saw ${secret}` : 'ok',
          },
        ],
        traces: [],
      },
    ],
    skillLifts: [],
    aggregate: {
      overallPassRate: 1,
      p50DurationMs: 1200,
      p95DurationMs: 1200,
      totalTokens: 2000,
      totalEstimatedCostUsd: 0.01,
      parityGapMax: 0,
      costRegressionAlert: 'ok',
    },
  };
}

afterEach(async () => {
  while (runningServers.length > 0) {
    const srv = runningServers.pop()!;
    await srv.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('@agentport/server automatic ~/.agentport/eval-runs loading', () => {
  it('loads saved EvalRunSummary JSON files from default <homeDir>/.agentport/eval-runs sorted newest-first (supporting BOM and wrapped { summary } files) with outbound DLP redaction', async () => {
    const fakeHome = await makeTempDir('agentport-autoload-home-');
    const runsDir = path.join(fakeHome, '.agentport', 'eval-runs');
    await fs.mkdir(runsDir, { recursive: true });

    const leakedSecret = 'sk-live-AutoloadRunSecret556677889900';
    const olderRun = makeMinimalRun(
      'eval-older-run',
      '2026-12-24T10:00:00.000Z',
    );
    const newerWrappedRun = {
      meta: { generatedAt: '2026-12-25T04:08:29.786Z' },
      comparison: [],
      summary: makeMinimalRun(
        'eval-newer-wrapped-run',
        '2026-12-25T03:37:18.793Z',
        leakedSecret,
      ),
    };

    // Write older raw JSON with UTF-8 BOM
    await fs.writeFile(
      path.join(runsDir, 'older.json'),
      `\uFEFF${JSON.stringify(olderRun, null, 2)}`,
      'utf8',
    );
    // Write newer wrapped JSON
    await fs.writeFile(
      path.join(runsDir, 'newer-wrapped.json'),
      JSON.stringify(newerWrappedRun, null, 2),
      'utf8',
    );
    // Write malformed file to verify resilience
    await fs.writeFile(path.join(runsDir, 'corrupt.json'), '{not-valid', 'utf8');

    // Start server WITHOUT passing evalRunsDir -> must default to <defaultHomeDir>/.agentport/eval-runs
    const server = await startServer({
      host: '127.0.0.1',
      port: 0,
      defaultHomeDir: fakeHome,
      sseHeartbeatMs: 0,
    });
    runningServers.push(server);

    const exch = await httpGet({
      port: server.port,
      path: `${API_ROUTES.authExchange}?token=${encodeURIComponent(server.bootstrapToken)}`,
      headers: { Host: `127.0.0.1:${server.port}` },
    });
    expect(exch.status).toBe(302);
    const rawCookie = Array.isArray(exch.headers['set-cookie'])
      ? exch.headers['set-cookie'][0] ?? ''
      : String(exch.headers['set-cookie'] ?? '');
    const cookiePair = rawCookie.split(';')[0] ?? '';

    const runsRes = await httpGet({
      port: server.port,
      path: API_ROUTES.evalRuns,
      headers: {
        Host: `127.0.0.1:${server.port}`,
        Cookie: cookiePair,
      },
    });

    expect(runsRes.status).toBe(200);
    expect(runsRes.body).not.toContain(leakedSecret);
    expect(runsRes.body).toContain('[REDACTED:secret-api-sk-token]');

    const payload = JSON.parse(runsRes.body) as { runs: EvalRunSummary[] };
    expect(payload.runs.map((r) => r.runId)).toEqual([
      'eval-newer-wrapped-run',
      'eval-older-run',
    ]);
  });
});
