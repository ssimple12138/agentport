#!/usr/bin/env node
/**
 * End-to-end isolated local Daemon, 4-layer security model, Web UI assets,
 * and self-contained HTML evidence report verification script.
 *
 * Strictly manages ONLY its own spawned PID, verifies TCP port release after shutdown,
 * cleans up temporary directories, and verifies evidence persists in --evidence-dir.
 *
 * Usage:
 *   node .agents/skills/verify-agentport/scripts/verify-daemon-and-ui.mjs --evidence-dir <dir> [--json]
 */

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..', '..', '..');
const BIN_PATH = path.join(REPO_ROOT, 'packages', 'cli', 'dist', 'bin.js');

function parseArgs(argv) {
  let evidenceDir = null;
  let wantJson = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      wantJson = true;
    } else if (arg === '--evidence-dir') {
      evidenceDir = argv[i + 1] ?? null;
      i += 1;
    } else if (arg.startsWith('--evidence-dir=')) {
      evidenceDir = arg.slice('--evidence-dir='.length);
    }
  }
  return { evidenceDir, wantJson };
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

async function pathExists(p) {
  try {
    await fs.access(p);
    return true;
  } catch (err) {
    if (err && err.code === 'ENOENT') return false;
    throw err;
  }
}

function httpRequest({ port, method = 'GET', reqPath, headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path: reqPath,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.setTimeout(30_000, () => {
      req.destroy(new Error(`HTTP timeout on ${method} ${reqPath}`));
    });
    req.on('error', reject);
    if (body !== undefined) {
      req.write(body);
    }
    req.end();
  });
}

function isPortListening(port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    const done = (listening) => {
      socket.destroy();
      resolve(listening);
    };
    socket.setTimeout(1_000);
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.once('timeout', () => done(false));
  });
}

async function waitForPortRelease(port, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await isPortListening(port))) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return !(await isPortListening(port));
}

async function terminateOwnedChild(child) {
  if (!child || child.exitCode !== null) return;
  const pid = child.pid;
  if (pid) {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        shell: false,
      });
    } else {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        // Process already exited
      }
    }
  }
  await new Promise((resolve) => {
    if (child.exitCode !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      if (process.platform !== 'win32' && pid && child.exitCode === null) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // Process already exited
        }
      }
      resolve();
    }, 3_000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function assertSecurityHeaders(headers, label) {
  assert(
    headers['referrer-policy'] === 'no-referrer',
    `${label}: missing Referrer-Policy: no-referrer`,
  );
  assert(
    headers['x-content-type-options'] === 'nosniff',
    `${label}: missing X-Content-Type-Options: nosniff`,
  );
  assert(
    headers['x-frame-options'] === 'DENY',
    `${label}: missing X-Frame-Options: DENY`,
  );
  assert(
    typeof headers['content-security-policy'] === 'string' &&
      headers['content-security-policy'].includes("frame-ancestors 'none'"),
    `${label}: missing strict Content-Security-Policy`,
  );
}

async function main() {
  const { evidenceDir: rawEvidenceDir, wantJson } = parseArgs(process.argv.slice(2));
  const resolvedEvidenceDir = rawEvidenceDir
    ? path.resolve(rawEvidenceDir)
    : path.join(os.tmpdir(), `agentport-verify-evidence-${Date.now()}`);

  assert(
    await pathExists(BIN_PATH),
    `Compiled CLI missing at ${BIN_PATH}. Run "pnpm build" first.`,
  );

  const realTmp = await fs.realpath(os.tmpdir());
  const tempRoot = await fs.mkdtemp(path.join(realTmp, 'agentport-verify-daemon-'));
  const runsDir = path.join(tempRoot, 'eval-runs');
  const fakeHomeDir = path.join(tempRoot, 'home');
  const workspaceDir = path.join(tempRoot, 'workspace');
  const reportOutPath = path.join(tempRoot, 'report', 'evidence-report.html');

  await fs.mkdir(runsDir, { recursive: true });
  await fs.mkdir(fakeHomeDir, { recursive: true });
  await fs.mkdir(workspaceDir, { recursive: true });

  const checks = [];
  let child = null;
  let boundPort = null;
  let ownedPid = null;
  let portReleased = false;
  let passed = false;
  let failureMessage = null;

  try {
    // 1. Produce one synthetic eval run JSON via CLI into temp runsDir (for /api/eval/runs + report)
    const evalRes = spawnSync(
      process.execPath,
      [
        BIN_PATH,
        'eval',
        '--suite',
        'smoke',
        '--case-ids',
        'eval-08-anti-ai-slop-fidelity',
        '--targets',
        'codex,antigravity',
        '--repeats',
        '1',
        '--dry-run-mock',
        '--runs-dir',
        runsDir,
        '--json',
      ],
      { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true, shell: false, timeout: 60_000 },
    );
    assert(
      evalRes.status === 0,
      `Seed dry-run-mock eval failed (exit ${evalRes.status}): ${evalRes.stderr}`,
    );
    const seedRun = JSON.parse(evalRes.stdout);
    const savedRunFiles = (await fs.readdir(runsDir)).filter((f) => f.endsWith('.json'));
    assert(savedRunFiles.length >= 1, 'Expected dry-run-mock eval to persist a JSON run file');
    const seedRunPath = path.join(runsDir, savedRunFiles[0]);
    checks.push({
      check: 'seed-eval-dry-run-mock',
      passed: true,
      runId: seedRun.runId,
      cellCount: seedRun.cells.length,
    });

    // 2. Spawn isolated `agentport ui --port 0 --no-open`
    child = spawn(
      process.execPath,
      [
        BIN_PATH,
        'ui',
        '--port',
        '0',
        '--no-open',
        '--runs-dir',
        runsDir,
        '--home',
        fakeHomeDir,
        '--workspace',
        workspaceDir,
      ],
      { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
    ownedPid = child.pid ?? null;

    let stdoutBuf = '';
    let stderrBuf = '';
    const exchangeUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for daemon auth URL. stderr=${stderrBuf}`));
      }, 20_000);
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => {
        stderrBuf += chunk;
      });
      child.stdout.on('data', (chunk) => {
        stdoutBuf += chunk;
        const m = /http:\/\/127\.0\.0\.1:(\d+)\/auth\/exchange\?token=([0-9a-f]+)/i.exec(stdoutBuf);
        if (m) {
          clearTimeout(timer);
          resolve(m[0]);
        }
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Daemon exited early (code=${code}). stderr=${stderrBuf}`));
      });
    });

    const parsedExchange = new URL(exchangeUrl);
    boundPort = Number.parseInt(parsedExchange.port, 10);
    assert(boundPort > 0, `Invalid bound port: ${boundPort}`);
    const validHost = `127.0.0.1:${boundPort}`;
    checks.push({ check: 'launch-isolated-daemon', passed: true, port: boundPort });

    // 3. 403 security negative probes
    const noCookie = await httpRequest({
      port: boundPort,
      reqPath: '/api/health',
      headers: { Host: validHost },
    });
    assert(noCookie.status === 403, `No-cookie probe expected 403, got ${noCookie.status}`);
    assertSecurityHeaders(noCookie.headers, 'no-cookie');

    const badHost = await httpRequest({
      port: boundPort,
      reqPath: '/api/health',
      headers: { Host: `evil.example:${boundPort}` },
    });
    assert(badHost.status === 403, `Invalid Host probe expected 403, got ${badHost.status}`);
    assertSecurityHeaders(badHost.headers, 'bad-host');

    const badOrigin = await httpRequest({
      port: boundPort,
      reqPath: '/api/health',
      headers: { Host: validHost, Origin: 'https://evil.example' },
    });
    assert(badOrigin.status === 403, `Cross-origin probe expected 403, got ${badOrigin.status}`);

    const crossSite = await httpRequest({
      port: boundPort,
      reqPath: '/api/health',
      headers: { Host: validHost, 'Sec-Fetch-Site': 'cross-site' },
    });
    assert(crossSite.status === 403, `Sec-Fetch-Site probe expected 403, got ${crossSite.status}`);

    checks.push({
      check: 'security-403-probes',
      passed: true,
      noCookieStatus: noCookie.status,
      badHostStatus: badHost.status,
      badOriginStatus: badOrigin.status,
      crossSiteStatus: crossSite.status,
    });

    // 4. One-time token exchange -> 302 + HttpOnly; SameSite=Strict cookie + replay 403
    const exchangeRes = await httpRequest({
      port: boundPort,
      reqPath: `${parsedExchange.pathname}${parsedExchange.search}`,
      headers: { Host: validHost },
    });
    assert(exchangeRes.status === 302, `Auth exchange expected 302, got ${exchangeRes.status}`);
    assert(exchangeRes.headers.location === '/', `Auth exchange Location expected /, got ${exchangeRes.headers.location}`);
    assertSecurityHeaders(exchangeRes.headers, 'auth-exchange');

    const setCookieRaw = Array.isArray(exchangeRes.headers['set-cookie'])
      ? exchangeRes.headers['set-cookie'][0] ?? ''
      : String(exchangeRes.headers['set-cookie'] ?? '');
    assert(setCookieRaw.includes('agentport_session='), 'Missing agentport_session cookie');
    assert(setCookieRaw.includes('HttpOnly'), 'Cookie missing HttpOnly');
    assert(setCookieRaw.includes('SameSite=Strict'), 'Cookie missing SameSite=Strict');
    const cookieHeader = setCookieRaw.split(';')[0];

    const replayRes = await httpRequest({
      port: boundPort,
      reqPath: `${parsedExchange.pathname}${parsedExchange.search}`,
      headers: { Host: validHost },
    });
    assert(replayRes.status === 403, `Token replay expected 403, got ${replayRes.status}`);

    checks.push({
      check: 'auth-exchange-and-anti-replay',
      passed: true,
      exchangeStatus: exchangeRes.status,
      cookieFlags: ['HttpOnly', 'SameSite=Strict'],
      replayStatus: replayRes.status,
    });

    // 5. Read-only API probes
    const authHeaders = { Host: validHost, Cookie: cookieHeader };

    const healthRes = await httpRequest({ port: boundPort, reqPath: '/api/health', headers: authHeaders });
    assert(healthRes.status === 200, `/api/health expected 200, got ${healthRes.status}`);
    const healthJson = JSON.parse(healthRes.body);
    assert(healthJson.ok === true && healthJson.dbReady === true, '/api/health not ok/dbReady');

    const preflightRes = await httpRequest({ port: boundPort, reqPath: '/api/preflight', headers: authHeaders });
    assert(preflightRes.status === 200, `/api/preflight expected 200, got ${preflightRes.status}`);
    const preflightJson = JSON.parse(preflightRes.body);
    assert(Array.isArray(preflightJson.clis) && preflightJson.clis.length >= 4, '/api/preflight clis missing');

    const scanBody = JSON.stringify({ workspaceDir, homeDir: fakeHomeDir });
    const scanRes = await httpRequest({
      port: boundPort,
      method: 'POST',
      reqPath: '/api/scan',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: scanBody,
    });
    assert(scanRes.status === 200, `POST /api/scan expected 200, got ${scanRes.status}`);
    const scanJson = JSON.parse(scanRes.body);
    assert(scanJson.summary && Array.isArray(scanJson.findings), 'POST /api/scan payload invalid');

    const casesRes = await httpRequest({ port: boundPort, reqPath: '/api/eval/cases', headers: authHeaders });
    assert(casesRes.status === 200, `/api/eval/cases expected 200, got ${casesRes.status}`);
    const casesJson = JSON.parse(casesRes.body);
    const caseIds = (casesJson.cases ?? []).map((c) => c.id).sort();
    assert(caseIds.length === 5, `Expected 5 benchmark cases, got ${caseIds.length}`);

    const runsRes = await httpRequest({ port: boundPort, reqPath: '/api/eval/runs', headers: authHeaders });
    assert(runsRes.status === 200, `/api/eval/runs expected 200, got ${runsRes.status}`);
    const runsJson = JSON.parse(runsRes.body);
    assert(
      (runsJson.runs ?? []).some((r) => r.runId === seedRun.runId),
      '/api/eval/runs did not return seeded run',
    );

    checks.push({
      check: 'readonly-api-endpoints',
      passed: true,
      healthOk: healthJson.ok,
      preflightReadyHeadlessCount: preflightJson.readyHeadlessAgentCount,
      scanFindingCount: scanJson.findings.length,
      evalCaseIds: caseIds,
      evalRunsLoadedCount: runsJson.runs.length,
    });

    // 6. Web UI HTML + referenced static assets
    const rootRes = await httpRequest({ port: boundPort, reqPath: '/', headers: authHeaders });
    assert(rootRes.status === 200, `GET / expected 200, got ${rootRes.status}`);
    assertSecurityHeaders(rootRes.headers, 'GET /');
    assert(rootRes.body.includes('<div id="root">'), 'Web UI HTML missing <div id="root">');
    assert(!rootRes.body.includes('Web UI dist not built yet'), 'Daemon served unbuilt fallback HTML');

    const assetPaths = [
      ...new Set(
        [...rootRes.body.matchAll(/(?:src|href)=["'](\/assets\/[^"']+)["']/g)].map((m) => m[1]),
      ),
    ];
    assert(assetPaths.length >= 2, `Expected at least 2 static assets in index.html, found ${assetPaths.length}`);
    const verifiedAssets = [];
    for (const assetPath of assetPaths) {
      const aRes = await httpRequest({ port: boundPort, reqPath: assetPath, headers: authHeaders });
      assert(aRes.status === 200 && aRes.body.length > 0, `Static asset failed: ${assetPath} (${aRes.status})`);
      verifiedAssets.push({ path: assetPath, status: aRes.status, bytes: Buffer.byteLength(aRes.body, 'utf8') });
    }
    checks.push({
      check: 'web-ui-html-and-static-assets',
      passed: true,
      htmlBytes: Buffer.byteLength(rootRes.body, 'utf8'),
      verifiedAssets,
    });

    // 7. Verify `agentport report` self-contained HTML report output
    const reportRes = spawnSync(
      process.execPath,
      [
        BIN_PATH,
        'report',
        '--run',
        seedRunPath,
        '--out',
        reportOutPath,
        '--title',
        'Verify AgentPort HTML Evidence Report',
        '--json',
      ],
      { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true, shell: false, timeout: 30_000 },
    );
    assert(
      reportRes.status === 0,
      `agentport report failed (exit ${reportRes.status}): ${reportRes.stderr}`,
    );
    const reportSummary = JSON.parse(reportRes.stdout);
    const reportHtml = await fs.readFile(reportOutPath, 'utf8');
    assert(reportHtml.includes('<!doctype html>'), 'Report HTML missing doctype');
    assert(reportHtml.includes('id="ap-report-data"'), 'Report HTML missing interactive payload script');
    assert(
      reportHtml.includes('编号与问题') &&
        reportHtml.includes('实测客观评级') &&
        reportHtml.includes('证据形态') &&
        reportHtml.includes('核心实测数字') &&
        reportHtml.includes('决策建议'),
      'Report HTML missing 5-column issues table headers',
    );
    assert(
      !/https?:\/\/(?:cdn\.|unpkg\.|fonts\.googleapis|cdnjs\.)/i.test(reportHtml),
      'Report HTML unexpectedly referenced an external CDN',
    );
    checks.push({
      check: 'html-evidence-report',
      passed: true,
      runId: reportSummary.runId,
      cellCount: reportSummary.cellCount,
      htmlBytes: reportSummary.bytes,
      zeroCdnVerified: true,
    });

    passed = true;
  } catch (err) {
    failureMessage = err instanceof Error ? err.message : String(err);
  } finally {
    // Strictly kill ONLY the daemon PID launched by this script
    await terminateOwnedChild(child);
    if (boundPort !== null) {
      portReleased = await waitForPortRelease(boundPort, 5_000);
    } else {
      portReleased = true;
    }

    await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    const tempRemoved = !(await pathExists(tempRoot));

    await fs.mkdir(resolvedEvidenceDir, { recursive: true });
    const evidenceFile = path.join(resolvedEvidenceDir, 'verify-daemon-and-ui.evidence.json');

    const finalPassed = passed && portReleased && tempRemoved;
    const evidence = {
      script: 'verify-daemon-and-ui.mjs',
      verifiedAt: new Date().toISOString(),
      platform: process.platform,
      nodeVersion: process.version,
      passed: finalPassed,
      failureMessage:
        failureMessage ??
        (!portReleased
          ? `Owned daemon port ${boundPort} remained open after shutdown`
          : !tempRemoved
            ? 'Temp directory cleanup left residual files'
            : null),
      ownedDaemonPidTerminated: ownedPid !== null,
      portReleased,
      tempDirRemoved: tempRemoved,
      checks,
      unverifiedBoundaries: [
        'Verifies HTTP/cookie/API/static bundle delivery and HTML report generation; interactive browser layout rendering and ReactFlow canvas geometry require driving a live browser/CDP session.',
        'Uses --dry-run-mock eval run JSON to seed /api/eval/runs and agentport report; does not invoke live billable external AI CLIs.',
      ],
    };

    await fs.writeFile(evidenceFile, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');

    // Verify evidence file survived cleanup intact
    const verifiedSaved = JSON.parse(await fs.readFile(evidenceFile, 'utf8'));
    if (verifiedSaved.script !== 'verify-daemon-and-ui.mjs') {
      throw new Error('Evidence persistence check failed after cleanup.');
    }

    if (wantJson) {
      process.stdout.write(`${JSON.stringify({ ...evidence, evidenceFile }, null, 2)}\n`);
    } else {
      process.stdout.write(
        `[verify-daemon-and-ui] ${finalPassed ? 'PASS' : 'FAIL'} (${checks.length} checks, portReleased=${portReleased}, tempRemoved=${tempRemoved})\n`,
      );
      for (const c of checks) {
        process.stdout.write(`  - ${c.check}: ok\n`);
      }
      process.stdout.write(`  Evidence retained: ${evidenceFile}\n`);
      if (evidence.failureMessage) {
        process.stderr.write(`  Error: ${evidence.failureMessage}\n`);
      }
    }

    if (!finalPassed) {
      process.exitCode = 1;
    }
  }
}

main().catch((err) => {
  process.stderr.write(`[verify-daemon-and-ui] FATAL: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
