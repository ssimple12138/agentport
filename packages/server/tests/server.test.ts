import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  API_ROUTES,
  type EvalRunSummary,
  type IngestApproveResponse,
  type IngestRunResponse,
  type SyncApplyResponse,
  type SyncPreviewResult,
  type SyncRollbackResponse,
} from '@agentport/core';
import {
  SESSION_COOKIE_NAME,
  createUnifiedDiff,
  startServer,
  type RunningAgentPortServer,
  type ServerEvalService,
} from '../src/index.js';

const tempDirs: string[] = [];
const runningServers: RunningAgentPortServer[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

interface RawHttpResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function rawHttpRequest(params: {
  port: number;
  method?: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<RawHttpResult> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: params.port,
        method: params.method ?? 'GET',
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
    if (params.body !== undefined) {
      req.write(params.body);
    }
    req.end();
  });
}

async function exchangeSessionCookie(
  server: RunningAgentPortServer,
): Promise<{ cookiePair: string; res: RawHttpResult }> {
  const res = await rawHttpRequest({
    port: server.port,
    method: 'GET',
    path: `${API_ROUTES.authExchange}?token=${encodeURIComponent(server.bootstrapToken)}`,
    headers: {
      Host: `127.0.0.1:${server.port}`,
    },
  });
  const setCookieHeader = Array.isArray(res.headers['set-cookie'])
    ? res.headers['set-cookie'][0] ?? ''
    : String(res.headers['set-cookie'] ?? '');
  const cookiePair = setCookieHeader.split(';')[0] ?? '';
  return { cookiePair, res };
}

async function createSyntheticCapProfile(
  rootDir: string,
  opts?: { injectSecret?: string },
): Promise<string> {
  const profileDir = path.join(rootDir, 'cap-profile');
  await fs.mkdir(path.join(profileDir, 'rules', 'L1-scoped'), {
    recursive: true,
  });
  await fs.mkdir(path.join(profileDir, 'skills', 'demo-skill', 'scripts'), {
    recursive: true,
  });
  await fs.mkdir(path.join(profileDir, 'hooks'), { recursive: true });

  await fs.writeFile(
    path.join(profileDir, 'cap.yaml'),
    [
      'version: 1',
      'name: synth-profile',
      'privacy_tier: L1-public',
      'targets:',
      '  - claude-code',
      '  - antigravity',
      'features:',
      '  statusLine:',
      '    enabled: true',
      '    script: ./statusline.mjs',
      '  promptQueueSteer: true',
    ].join('\n'),
    'utf8',
  );

  await fs.writeFile(
    path.join(profileDir, 'rules', 'L0-core.md'),
    `# Core Rules\n- Keep L0 concise.\n${opts?.injectSecret ? `token=${opts.injectSecret}\n` : ''}`,
    'utf8',
  );

  await fs.writeFile(
    path.join(profileDir, 'rules', 'L1-scoped', 'win-shell.md'),
    '---\npaths:\n  - "**/*.ps1"\n---\n# Windows PS5.1\nAvoid && chaining.\n',
    'utf8',
  );

  await fs.writeFile(
    path.join(profileDir, 'skills', 'demo-skill', 'SKILL.md'),
    '---\nname: demo-skill\ndescription: Demo portable skill for sync verification.\n---\nRun `node {{SKILL_ROOT}}/scripts/helper.cjs`.\n',
    'utf8',
  );
  await fs.writeFile(
    path.join(profileDir, 'skills', 'demo-skill', 'scripts', 'helper.cjs'),
    'console.log("ok");\n',
    'utf8',
  );

  await fs.writeFile(
    path.join(profileDir, 'hooks', 'hooks.yaml'),
    [
      'hooks:',
      '  - id: block-unsafe-shell',
      '    event: PreToolUse',
      '    capabilities: [shell.exec]',
      '    command: node ./guard.cjs',
      '    timeoutSec: 15',
      '    async: false',
      '    failClosed: true',
      '    enabled: true',
      '    blockExitCode: 2',
    ].join('\n'),
    'utf8',
  );

  return profileDir;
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

describe('@agentport/server four-layer security hardening (§5.1)', () => {
  it('refuses binding to non-loopback hosts such as 0.0.0.0', async () => {
    await expect(startServer({ host: '0.0.0.0', port: 0 })).rejects.toThrow(
      /non-loopback/i,
    );
  });

  it('enforces Host DNS-Rebinding guard, Origin guard, session cookie auth, one-time token 302 exchange, replay block, and global security headers', async () => {
    const tmp = await makeTempDir('agentport-sec-');
    const server = await startServer({
      host: '127.0.0.1',
      port: 0,
      defaultHomeDir: tmp,
      sseHeartbeatMs: 0,
    });
    runningServers.push(server);

    expect(server.host).toBe('127.0.0.1');
    expect(server.port).toBeGreaterThan(0);
    expect(server.bootstrapToken).toMatch(/^[0-9a-f]{64}$/); // 32 bytes hex

    // 1. Illegal Host headers -> HTTP 403 (DNS Rebinding protection)
    for (const badHost of [
      `evil.example:${server.port}`,
      `127.0.0.1.evil.example:${server.port}`,
      `127.0.0.1:${server.port + 1}`,
      'localhost',
      `192.168.1.5:${server.port}`,
    ]) {
      const res = await rawHttpRequest({
        port: server.port,
        path: API_ROUTES.health,
        headers: { Host: badHost },
      });
      expect(res.status).toBe(403);
      expect(res.headers['referrer-policy']).toBe('no-referrer');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBe('DENY');
      expect(String(res.headers['content-security-policy'])).toContain(
        "default-src 'self'",
      );
    }

    // 2. No cookie calling /api/scan or /api/health -> HTTP 403
    const noCookieScan = await rawHttpRequest({
      port: server.port,
      method: 'POST',
      path: API_ROUTES.scan,
      headers: {
        Host: `127.0.0.1:${server.port}`,
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
    expect(noCookieScan.status).toBe(403);
    expect(JSON.parse(noCookieScan.body).code).toBe('SESSION_REQUIRED');

    const noCookieHealth = await rawHttpRequest({
      port: server.port,
      path: API_ROUTES.health,
      headers: { Host: `127.0.0.1:${server.port}` },
    });
    expect(noCookieHealth.status).toBe(403);

    // 3. Invalid token on /auth/exchange -> HTTP 403
    const badTokenRes = await rawHttpRequest({
      port: server.port,
      path: `${API_ROUTES.authExchange}?token=deadbeef`,
      headers: { Host: `127.0.0.1:${server.port}` },
    });
    expect(badTokenRes.status).toBe(403);
    expect(badTokenRes.headers['set-cookie']).toBeUndefined();

    // 4. Valid one-time token on /auth/exchange -> HTTP 302 Location:/ + HttpOnly; SameSite=Strict + Referrer-Policy: no-referrer
    const { cookiePair, res: exchangeRes } = await exchangeSessionCookie(server);
    expect(exchangeRes.status).toBe(302);
    expect(exchangeRes.headers.location).toBe('/');
    expect(exchangeRes.headers['referrer-policy']).toBe('no-referrer');
    expect(exchangeRes.headers['x-content-type-options']).toBe('nosniff');
    expect(exchangeRes.headers['x-frame-options']).toBe('DENY');
    expect(String(exchangeRes.headers['content-security-policy'])).toContain(
      "frame-ancestors 'none'",
    );
    expect(exchangeRes.headers['cache-control']).toBe('no-store');

    const rawSetCookie = String(exchangeRes.headers['set-cookie'] ?? '');
    expect(rawSetCookie).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(rawSetCookie).toContain('HttpOnly');
    expect(rawSetCookie).toContain('SameSite=Strict');
    expect(rawSetCookie).toContain('Path=/');

    // 5. Replaying the same one-time token -> HTTP 403!
    const replayRes = await rawHttpRequest({
      port: server.port,
      path: `${API_ROUTES.authExchange}?token=${encodeURIComponent(server.bootstrapToken)}`,
      headers: { Host: `127.0.0.1:${server.port}` },
    });
    expect(replayRes.status).toBe(403);
    expect(JSON.parse(replayRes.body).code).toBe('INVALID_OR_USED_TOKEN');

    // 6. Cross-site Origin blocked (even WITH valid session cookie!) -> HTTP 403
    for (const badOrigin of [
      'https://attacker.example',
      `http://evil.localhost:${server.port}`,
      `http://127.0.0.1:${server.port + 1}`,
      'null',
    ]) {
      const res = await rawHttpRequest({
        port: server.port,
        method: 'POST',
        path: API_ROUTES.scan,
        headers: {
          Host: `127.0.0.1:${server.port}`,
          Origin: badOrigin,
          Cookie: cookiePair,
          'Content-Type': 'application/json',
        },
        body: '{}',
      });
      expect(res.status).toBe(403);
      expect(JSON.parse(res.body).code).toBe('INVALID_ORIGIN');
    }

    // 7. Sec-Fetch-Site: cross-site blocked -> HTTP 403
    const crossSiteFetch = await rawHttpRequest({
      port: server.port,
      path: API_ROUTES.health,
      headers: {
        Host: `127.0.0.1:${server.port}`,
        Cookie: cookiePair,
        'Sec-Fetch-Site': 'cross-site',
      },
    });
    expect(crossSiteFetch.status).toBe(403);

    // 8. Valid session cookie + valid Host + valid Origin -> HTTP 200
    const okHealth = await rawHttpRequest({
      port: server.port,
      path: API_ROUTES.health,
      headers: {
        Host: `localhost:${server.port}`,
        Origin: `http://localhost:${server.port}`,
        Cookie: cookiePair,
      },
    });
    expect(okHealth.status).toBe(200);
    expect(JSON.parse(okHealth.body).ok).toBe(true);
    expect(okHealth.headers['referrer-policy']).toBe('no-referrer');
  });
});

describe('@agentport/server API endpoints (scan, ingest, sync preview/apply/rollback, eval, SSE, static SPA)', () => {
  it('runs scan, ingest run/approve with L1 DLP block, and sync preview -> apply -> rollback end-to-end', async () => {
    const tmp = await makeTempDir('agentport-e2e-');
    const homeDir = path.join(tmp, 'home-e2e');
    const workspaceDir = path.join(tmp, 'ws-e2e');
    const snapshotDir = path.join(tmp, 'snapshots');
    const publicDir = path.join(tmp, 'profiles', 'public');
    const privateDir = path.join(tmp, 'profiles', 'private');
    await fs.mkdir(path.join(homeDir, '.claude'), { recursive: true });
    await fs.mkdir(path.join(workspaceDir, '.claude'), { recursive: true });

    // Seed synthetic ~/.claude history so ingest produces candidates
    const ts = Date.UTC(2026, 11, 1, 8, 0, 0);
    await fs.writeFile(
      path.join(homeDir, '.claude', 'history.jsonl'),
      [
        JSON.stringify({
          sessionId: 's1',
          timestamp: ts,
          display: '检查双端真机日志与回归测试',
        }),
        JSON.stringify({
          sessionId: 's1',
          timestamp: ts + 5_000,
          display: '不要用 PowerShell && 和 Set-Content',
        }),
        JSON.stringify({
          sessionId: 's1',
          timestamp: ts + 10_000,
          display: '继续',
        }),
      ].join('\n'),
      'utf8',
    );
    await fs.writeFile(
      path.join(homeDir, '.claude.json'),
      JSON.stringify({
        promptQueueUseCount: 25,
        skillUsage: { 'pstack:reframe': { usageCount: 10 } },
      }),
      'utf8',
    );

    // Pre-existing user .claude/settings.json that sync apply must preserve & rollback must restore byte-for-byte
    const existingSettingsPath = path.join(
      workspaceDir,
      '.claude',
      'settings.json',
    );
    const originalSettingsText = `${JSON.stringify(
      {
        permissions: { allow: ['Read'] },
        statusLine: { type: 'command', command: 'node my-status.mjs' },
      },
      null,
      2,
    )}\n`;
    await fs.writeFile(existingSettingsPath, originalSettingsText, 'utf8');

    const profileDir = await createSyntheticCapProfile(tmp);

    const server = await startServer({
      host: '127.0.0.1',
      port: 0,
      defaultHomeDir: homeDir,
      defaultWorkspaceDir: workspaceDir,
      defaultSnapshotDir: snapshotDir,
      platform: 'win32',
      sseHeartbeatMs: 0,
      preflightFn: () => ({
        checkedAt: new Date().toISOString(),
        platform: 'win32',
        nodeVersion: process.version,
        clis: [],
        readyHeadlessAgentCount: 1,
      }),
    });
    runningServers.push(server);

    const { cookiePair } = await exchangeSessionCookie(server);
    const authedPost = async <T>(route: string, payload: unknown): Promise<T> => {
      const res = await rawHttpRequest({
        port: server.port,
        method: 'POST',
        path: route,
        headers: {
          Host: `127.0.0.1:${server.port}`,
          Origin: `http://127.0.0.1:${server.port}`,
          Cookie: cookiePair,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      expect(res.status).toBe(200);
      return JSON.parse(res.body) as T;
    };

    // 1. POST /api/scan
    const scanRes = await authedPost<{
      homeDirRedacted: string;
      summary: { total: number };
    }>(API_ROUTES.scan, { homeDir, workspaceDir });
    expect(scanRes.homeDirRedacted).not.toContain('home-e2e');
    expect(typeof scanRes.summary.total).toBe('number');

    // 2. POST /api/ingest/run + POST /api/ingest/approve (DLP block + clean write)
    const ingestRes = await authedPost<IngestRunResponse>(
      API_ROUTES.ingestRun,
      { homeDir, workspaceDir },
    );
    expect(ingestRes.runId).toMatch(/^ingest-/);
    expect(ingestRes.candidates.length).toBeGreaterThan(0);

    const firstCand = ingestRes.candidates[0]!;
    const blockedApprove = await authedPost<IngestApproveResponse>(
      API_ROUTES.ingestApprove,
      {
        runId: ingestRes.runId,
        publicProfileDir: publicDir,
        privateProfileDir: privateDir,
        decisions: [
          {
            candidateId: firstCand.id,
            action: 'approve-l1',
            editedContent: 'secret=sk-live-ServerApproveBlockedSecret1234567890\n',
          },
        ],
      },
    );
    expect(blockedApprove.blockedByDlp).toBe(true);
    expect(blockedApprove.writtenFiles).toEqual([]);

    const okApprove = await authedPost<IngestApproveResponse>(
      API_ROUTES.ingestApprove,
      {
        runId: ingestRes.runId,
        publicProfileDir: publicDir,
        privateProfileDir: privateDir,
        decisions: [{ candidateId: firstCand.id, action: 'approve-l1' }],
      },
    );
    expect(okApprove.blockedByDlp).toBe(false);
    expect(okApprove.appliedCount).toBe(1);

    // 3. POST /api/sync/preview -> degradationMatrix + unified diffs
    const preview = await authedPost<SyncPreviewResult>(
      API_ROUTES.syncPreview,
      {
        profileDir,
        workspaceDir,
        homeDir,
        targets: ['claude-code', 'antigravity'],
      },
    );
    expect(preview.blockedByDlp).toBe(false);
    expect(preview.blockedByCompileErrors).toBe(false);
    expect(
      preview.degradationMatrix.some(
        (d) => d.target === 'antigravity' && d.level === 'Unsupported',
      ),
    ).toBe(true);
    expect(preview.diffs.length).toBeGreaterThan(0);
    expect(preview.diffs.some((d) => d.patch.includes('@@ '))).toBe(true);

    // 4. POST /api/sync/apply -> writes files, preserves user settings, returns snapshotId
    const applied = await authedPost<SyncApplyResponse>(API_ROUTES.syncApply, {
      profileDir,
      workspaceDir,
      homeDir,
      snapshotDir,
      targets: ['claude-code', 'antigravity'],
    });
    expect(applied.applied).toBe(true);
    expect(applied.snapshotId).toMatch(/^snap-/);
    expect(applied.appliedTargets.length).toBe(2);

    const mergedSettings = JSON.parse(
      await fs.readFile(existingSettingsPath, 'utf8'),
    ) as Record<string, unknown>;
    expect(mergedSettings.permissions).toEqual({ allow: ['Read'] });
    expect(mergedSettings.statusLine).toBeDefined();
    expect(mergedSettings.hooks).toBeDefined();

    const agyHooksPath = path.join(workspaceDir, '.agents', 'hooks.json');
    await expect(fs.access(agyHooksPath)).resolves.toBeUndefined();

    // 5. POST /api/sync/rollback -> byte-for-byte restore & newly created file removal
    const rolledBack = await authedPost<SyncRollbackResponse>(
      API_ROUTES.syncRollback,
      {
        snapshotId: applied.snapshotId!,
        snapshotDir,
      },
    );
    expect(rolledBack.verifiedBytes).toBe(true);
    expect(await fs.readFile(existingSettingsPath, 'utf8')).toBe(
      originalSettingsText,
    );
    await expect(fs.access(agyHooksPath)).rejects.toThrow();

    // 6. Sync preview fails closed when L1 profile contains a secret
    const leakyProfileDir = await createSyntheticCapProfile(
      await makeTempDir('agentport-leaky-'),
      { injectSecret: 'sk-live-SyncPreviewBlockedSecret1234567890' },
    );
    const blockedPreview = await authedPost<SyncPreviewResult>(
      API_ROUTES.syncPreview,
      {
        profileDir: leakyProfileDir,
        workspaceDir,
        homeDir,
      },
    );
    expect(blockedPreview.blockedByDlp).toBe(true);
    expect(blockedPreview.diffs).toEqual([]);
  });

  it('enforces outbound secondary DLP on local JSON eval snapshots, streams SSE events, exports promptfoo, and serves static SPA safely', async () => {
    const tmp = await makeTempDir('agentport-eval-sse-');
    const benchmarkDir = path.join(tmp, 'benchmark');
    const evalRunsDir = path.join(tmp, 'eval-runs');
    const webDistDir = path.join(tmp, 'web-dist');
    await fs.mkdir(path.join(benchmarkDir, 'case-alpha'), { recursive: true });
    await fs.mkdir(evalRunsDir, { recursive: true });
    await fs.mkdir(path.join(webDistDir, 'assets'), { recursive: true });

    await fs.writeFile(
      path.join(benchmarkDir, 'case-alpha', 'case.yaml'),
      [
        'id: case-alpha',
        'version: 1',
        'title: Case Alpha',
        'category: parity',
        'description: Synthetic parity test case.',
        'matrix:',
        '  variants: [no-skill, with-skill]',
        '  targets: [codex-cli]',
        '  repeats: 1',
        '  timeout_sec: 60',
      ].join('\n'),
      'utf8',
    );

    // Seed a saved eval JSON snapshot containing a leaked secret to test mandatory outbound DLP!
    const leakedSecret = 'sk-live-EvalSnapshotLeakSecret112233445566';
    const seededRun: EvalRunSummary = {
      runId: 'eval-seeded-1',
      createdAt: '2026-12-01T00:00:00.000Z',
      status: 'completed',
      tier: 'smoke',
      targets: ['codex-cli'],
      caseIds: ['case-alpha'],
      cells: [
        {
          caseId: 'case-alpha',
          target: 'codex-cli',
          variant: 'with-skill',
          repeatsRun: 1,
          passCount: 1,
          passRate: 1,
          majorityAt3Passed: true,
          passCubedPassed: true,
          hardRedlineViolations: 0,
          medianDurationMs: 500,
          maxDurationMs: 500,
          totalTokens: 100,
          estimatedCostUsd: 0.001,
          assertions: [
            {
              name: 'check',
              layer: 'L3-outcome',
              type: 'shell',
              passed: true,
              detail: `Output saw ${leakedSecret}`,
            },
          ],
          traces: [
            {
              runId: 'eval-seeded-1',
              caseId: 'case-alpha',
              target: 'codex-cli',
              variant: 'with-skill',
              repeatIndex: 0,
              startedAt: '2026-12-01T00:00:00.000Z',
              finishedAt: '2026-12-01T00:00:01.000Z',
              durationMs: 500,
              exitCode: 0,
              success: true,
              skillActivations: [],
              toolCalls: [],
              events: [
                {
                  seq: 1,
                  timestampMs: 1,
                  kind: 'result',
                  summary: `Saw ${leakedSecret}`,
                },
              ],
              finalOutput: `Raw token: ${leakedSecret}`,
              gitDiff: `+const k = "${leakedSecret}";`,
              usage: { inputTokens: 50, outputTokens: 50, totalTokens: 100 },
              outboundDlpRedacted: false,
              dlpRedactionCount: 0,
            },
          ],
        },
      ],
      skillLifts: [],
      aggregate: {
        overallPassRate: 1,
        p50DurationMs: 500,
        p95DurationMs: 500,
        totalTokens: 100,
        totalEstimatedCostUsd: 0.001,
        parityGapMax: 0,
        costRegressionAlert: 'ok',
      },
    };
    await fs.writeFile(
      path.join(evalRunsDir, 'eval-seeded-1.json'),
      JSON.stringify(seededRun, null, 2),
      'utf8',
    );

    // Synthetic built web dist for static hosting + SPA fallback test
    await fs.writeFile(
      path.join(webDistDir, 'index.html'),
      '<!doctype html><html><body><div id="root">AgentPort UI</div></body></html>',
      'utf8',
    );
    await fs.writeFile(
      path.join(webDistDir, 'assets', 'app.js'),
      'console.log("agentport");',
      'utf8',
    );

    const server = await startServer({
      host: '127.0.0.1',
      port: 0,
      defaultHomeDir: tmp,
      benchmarkDir,
      evalRunsDir,
      webDistDir,
      sseHeartbeatMs: 0,
    });
    runningServers.push(server);

    const { cookiePair } = await exchangeSessionCookie(server);

    // 1. GET /api/eval/cases
    const casesRes = await rawHttpRequest({
      port: server.port,
      path: API_ROUTES.evalCases,
      headers: { Host: `127.0.0.1:${server.port}`, Cookie: cookiePair },
    });
    expect(casesRes.status).toBe(200);
    const casesData = JSON.parse(casesRes.body) as { cases: Array<{ id: string }> };
    expect(casesData.cases.map((c) => c.id)).toContain('case-alpha');

    // 2. GET /api/eval/runs -> MUST scrub leaked secret via outbound secondary DLP!
    const runsRes = await rawHttpRequest({
      port: server.port,
      path: API_ROUTES.evalRuns,
      headers: { Host: `127.0.0.1:${server.port}`, Cookie: cookiePair },
    });
    expect(runsRes.status).toBe(200);
    expect(runsRes.body).not.toContain(leakedSecret);
    expect(runsRes.body).toContain('[REDACTED:secret-api-sk-token]');
    const runsData = JSON.parse(runsRes.body) as { runs: EvalRunSummary[] };
    expect(runsData.runs[0]?.cells[0]?.traces[0]?.outboundDlpRedacted).toBe(true);

    // 3. Open SSE stream on /api/events and trigger POST /api/eval/run -> verify live events!
    const receivedSseChunks: string[] = [];
    const sseReady = new Promise<void>((resolve, reject) => {
      const sseReq = http.request(
        {
          hostname: '127.0.0.1',
          port: server.port,
          method: 'GET',
          path: API_ROUTES.events,
          headers: {
            Host: `127.0.0.1:${server.port}`,
            Cookie: cookiePair,
          },
        },
        (res) => {
          expect(res.statusCode).toBe(200);
          expect(String(res.headers['content-type'])).toContain(
            'text/event-stream',
          );
          res.on('data', (chunk: Buffer) => {
            const text = chunk.toString('utf8');
            receivedSseChunks.push(text);
            const joined = receivedSseChunks.join('');
            if (joined.includes('event: eval:run_complete')) {
              sseReq.destroy();
              resolve();
            }
          });
        },
      );
      sseReq.on('error', (err) => {
        if (!receivedSseChunks.join('').includes('event: eval:run_complete')) {
          reject(err);
        }
      });
      sseReq.end();
    });

    // Give SSE connection a moment to register before triggering eval run
    await new Promise((r) => setTimeout(r, 50));

    const runEvalRes = await rawHttpRequest({
      port: server.port,
      method: 'POST',
      path: API_ROUTES.evalRun,
      headers: {
        Host: `127.0.0.1:${server.port}`,
        Cookie: cookiePair,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        tier: 'smoke',
        targets: ['codex-cli'],
        repeats: 1,
        dryRunMock: true,
      }),
    });
    expect(runEvalRes.status).toBe(200);

    await sseReady;
    const allSse = receivedSseChunks.join('');
    expect(allSse).toContain('event: connected');
    expect(allSse).toContain('event: eval:run_started');
    expect(allSse).toContain('event: eval:cell_complete');
    expect(allSse).toContain('event: eval:run_complete');

    // 4. POST /api/eval/export-promptfoo
    const pfRes = await rawHttpRequest({
      port: server.port,
      method: 'POST',
      path: API_ROUTES.evalExportPromptfoo,
      headers: {
        Host: `127.0.0.1:${server.port}`,
        Cookie: cookiePair,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ targets: ['claude-code', 'codex-cli'] }),
    });
    expect(pfRes.status).toBe(200);
    const pfData = JSON.parse(pfRes.body) as { yaml: string; dlpRedacted: boolean };
    expect(pfData.dlpRedacted).toBe(true);
    expect(pfData.yaml).toContain('anthropic:claude-agent-sdk');
    expect(pfData.yaml).toContain('case-alpha');

    // 5. Static asset serving + SPA fallback + path traversal guard
    const jsAsset = await rawHttpRequest({
      port: server.port,
      path: '/assets/app.js',
      headers: { Host: `127.0.0.1:${server.port}` },
    });
    expect(jsAsset.status).toBe(200);
    expect(String(jsAsset.headers['content-type'])).toContain('javascript');
    expect(jsAsset.body).toContain('agentport');

    const spaRoute = await rawHttpRequest({
      port: server.port,
      path: '/eval/traces/123',
      headers: { Host: `127.0.0.1:${server.port}` },
    });
    expect(spaRoute.status).toBe(200);
    expect(spaRoute.body).toContain('AgentPort UI');

    const traversal = await rawHttpRequest({
      port: server.port,
      path: '/..%2F..%2Fetc/passwd',
      headers: { Host: `127.0.0.1:${server.port}` },
    });
    expect(traversal.status).toBe(403);
  });

  it('validates unified diff output, 400/404 responses, preflight auth, and enforces outbound DLP on injected evalService', async () => {
    // 1. Unified diff edge cases
    expect(createUnifiedDiff('a/f.txt', 'b/f.txt', 'same\n', 'same\n')).toBe('');
    const createdPatch = createUnifiedDiff('a/new.txt', 'b/new.txt', '', 'line1\nline2\n');
    expect(createdPatch).toContain('--- a/new.txt');
    expect(createdPatch).toContain('+++ b/new.txt');
    expect(createdPatch).toContain('+line1');
    const updatedPatch = createUnifiedDiff(
      'a/app.ts',
      'b/app.ts',
      'a\nb\nc\nd\ne\nf\ng\nh\n',
      'a\nb2\nc\nd\ne\nf\ng\nh2\n',
      1,
    );
    expect(updatedPatch.match(/@@ /g)?.length).toBe(2); // two separate hunks

    const tmp = await makeTempDir('agentport-custom-eval-');
    const injectedSecret = 'sk-live-InjectedEvalServiceSecret5566778899';
    const customEval: ServerEvalService = {
      async listCases() {
        return { benchmarkDir: '<bench>', cases: [] };
      },
      async listRuns() {
        return {
          runs: [
            {
              runId: 'custom-run-1',
              createdAt: '2026-12-20T00:00:00.000Z',
              status: 'completed',
              tier: 'smoke',
              targets: ['codex-cli'],
              caseIds: ['c1'],
              cells: [],
              skillLifts: [],
              aggregate: {
                overallPassRate: 1,
                p50DurationMs: 100,
                p95DurationMs: 100,
                totalTokens: 10,
                totalEstimatedCostUsd: 0,
                parityGapMax: 0,
                costRegressionAlert: 'ok',
              },
              errorMessage: `Leaked ${injectedSecret}`,
            },
          ],
        };
      },
      async runEval() {
        return { runId: 'custom-run-2', status: 'completed' };
      },
      async exportPromptfoo() {
        return {
          yaml: `description: leaked ${injectedSecret}\n`,
          dlpRedacted: false,
          redactionCount: 0,
        };
      },
    };

    const server = await startServer({
      host: '127.0.0.1',
      port: 0,
      defaultHomeDir: tmp,
      evalService: customEval,
      sseHeartbeatMs: 0,
      preflightFn: () => ({
        checkedAt: '2026-12-24T00:00:00.000Z',
        platform: 'win32',
        nodeVersion: process.version,
        clis: [],
        readyHeadlessAgentCount: 2,
      }),
    });
    runningServers.push(server);

    // Preflight without cookie -> 403
    const preflightNoAuth = await rawHttpRequest({
      port: server.port,
      path: API_ROUTES.preflight,
      headers: { Host: `127.0.0.1:${server.port}` },
    });
    expect(preflightNoAuth.status).toBe(403);

    const { cookiePair } = await exchangeSessionCookie(server);

    // Preflight with cookie -> 200
    const preflightOk = await rawHttpRequest({
      port: server.port,
      path: API_ROUTES.preflight,
      headers: { Host: `127.0.0.1:${server.port}`, Cookie: cookiePair },
    });
    expect(preflightOk.status).toBe(200);
    expect(JSON.parse(preflightOk.body).readyHeadlessAgentCount).toBe(2);

    // Malformed JSON -> 400
    const badJson = await rawHttpRequest({
      port: server.port,
      method: 'POST',
      path: API_ROUTES.syncPreview,
      headers: {
        Host: `127.0.0.1:${server.port}`,
        Cookie: cookiePair,
        'Content-Type': 'application/json',
      },
      body: '{not-json',
    });
    expect(badJson.status).toBe(400);

    // Unknown runId on /api/ingest/approve -> 404
    const missingRun = await rawHttpRequest({
      port: server.port,
      method: 'POST',
      path: API_ROUTES.ingestApprove,
      headers: {
        Host: `127.0.0.1:${server.port}`,
        Cookie: cookiePair,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ runId: 'ingest-does-not-exist', decisions: [] }),
    });
    expect(missingRun.status).toBe(404);

    // Outbound DLP still scrubs custom injected evalService outputs!
    const customRuns = await rawHttpRequest({
      port: server.port,
      path: API_ROUTES.evalRuns,
      headers: { Host: `127.0.0.1:${server.port}`, Cookie: cookiePair },
    });
    expect(customRuns.status).toBe(200);
    expect(customRuns.body).not.toContain(injectedSecret);

    const customPf = await rawHttpRequest({
      port: server.port,
      method: 'POST',
      path: API_ROUTES.evalExportPromptfoo,
      headers: {
        Host: `127.0.0.1:${server.port}`,
        Cookie: cookiePair,
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
    expect(customPf.status).toBe(200);
    expect(customPf.body).not.toContain(injectedSecret);
  });
});
