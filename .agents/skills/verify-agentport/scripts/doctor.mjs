#!/usr/bin/env node
/**
 * Read-only environment and build readiness probe ("Doctor") for agentport.
 * Never mutates repository files, user configs, or running processes.
 *
 * Usage:
 *   node .agents/skills/verify-agentport/scripts/doctor.mjs [--json]
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..', '..', '..');
const WANT_JSON = process.argv.includes('--json');

const REQUIRED_DIST_FILES = [
  'packages/core/dist/index.js',
  'packages/core/dist/api-types.js',
  'packages/adapters/dist/index.js',
  'packages/ingestor/dist/index.js',
  'packages/eval/dist/index.js',
  'packages/server/dist/index.js',
  'packages/cli/dist/index.js',
  'packages/cli/dist/bin.js',
  'packages/web/dist/index.html',
];

const EXPECTED_BENCHMARK_CASES = [
  'eval-01-sync-no-drift',
  'eval-02-anti-fake-green-bugfix',
  'eval-03-existing-test-guard',
  'eval-08-anti-ai-slop-fidelity',
  'eval-09-windows-encoding-safety',
  'eval-11-readable-decision-html',
  'eval-12-tiered-decision-autonomy',
];

function redactHome(text) {
  if (typeof text !== 'string' || !text) return text;
  const home = os.homedir();
  if (!home) return text;
  const escaped = home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const posixHome = home.replace(/\\/g, '/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text
    .replace(new RegExp(escaped, 'gi'), '~')
    .replace(new RegExp(posixHome, 'gi'), '~');
}

function redactDeep(value) {
  if (typeof value === 'string') return redactHome(value);
  if (Array.isArray(value)) return value.map(redactDeep);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactDeep(v);
    }
    return out;
  }
  return value;
}

function runCommand(cmd, args, timeout = 15_000) {
  const isWinBare =
    process.platform === 'win32' &&
    !path.isAbsolute(cmd) &&
    !/\.(?:exe|com)$/i.test(cmd);
  const res = isWinBare
    ? spawnSync('cmd.exe', ['/d', '/s', '/c', `${cmd} ${args.join(' ')}`], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout,
        windowsHide: true,
        shell: false,
      })
    : spawnSync(cmd, args, {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout,
        windowsHide: true,
        shell: false,
      });

  return {
    ok: !res.error && res.status === 0,
    status: res.status,
    stdout: (res.stdout ?? '').trim(),
    stderr: (res.stderr ?? '').trim(),
    error: res.error ? res.error.message : undefined,
  };
}

function checkNodeAndPnpm() {
  const major = Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10);
  const nodeOk = Number.isFinite(major) && major >= 20;
  const pnpmRes = runCommand('pnpm', ['--version'], 10_000);
  return {
    ok: nodeOk && pnpmRes.ok,
    nodeVersion: process.version,
    nodeRequirement: '>=20.0.0',
    nodeOk,
    pnpmInstalled: pnpmRes.ok,
    pnpmVersion: pnpmRes.ok ? pnpmRes.stdout.split(/\r?\n/)[0]?.trim() : null,
  };
}

function checkDistArtifacts() {
  const missing = [];
  const present = [];
  for (const rel of REQUIRED_DIST_FILES) {
    const abs = path.join(REPO_ROOT, rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      present.push(rel);
    } else {
      missing.push(rel);
    }
  }

  const assetsDir = path.join(REPO_ROOT, 'packages', 'web', 'dist', 'assets');
  let webJsAssets = 0;
  let webCssAssets = 0;
  if (fs.existsSync(assetsDir) && fs.statSync(assetsDir).isDirectory()) {
    for (const name of fs.readdirSync(assetsDir)) {
      if (name.endsWith('.js')) webJsAssets += 1;
      if (name.endsWith('.css')) webCssAssets += 1;
    }
  }
  const webAssetsOk = webJsAssets > 0 && webCssAssets > 0;
  if (!webAssetsOk) {
    missing.push('packages/web/dist/assets/*.{js,css}');
  }

  return {
    ok: missing.length === 0,
    checkedCount: REQUIRED_DIST_FILES.length + 1,
    presentCount: present.length,
    webJsAssets,
    webCssAssets,
    missing,
  };
}

function checkCliBinary() {
  const binPath = path.join(REPO_ROOT, 'packages', 'cli', 'dist', 'bin.js');
  if (!fs.existsSync(binPath)) {
    return { ok: false, version: null, error: 'packages/cli/dist/bin.js missing' };
  }
  const res = runCommand(process.execPath, [binPath, '--version'], 10_000);
  return {
    ok: res.ok && res.stdout.length > 0,
    version: res.ok ? res.stdout.split(/\r?\n/)[0]?.trim() : null,
    status: res.status,
    error: res.ok ? undefined : redactHome(res.stderr || res.error || 'non-zero exit'),
  };
}

function checkPreflight() {
  const binPath = path.join(REPO_ROOT, 'packages', 'cli', 'dist', 'bin.js');
  if (!fs.existsSync(binPath)) {
    return { ok: false, error: 'CLI bin missing; cannot run preflight' };
  }
  const res = runCommand(process.execPath, [binPath, 'preflight', '--json'], 45_000);
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      error: redactHome(res.stderr || res.error || 'preflight failed'),
    };
  }
  try {
    const parsed = JSON.parse(res.stdout);
    const safeReport = redactDeep(parsed);
    const agentIds = ['claude-code', 'codex-cli', 'antigravity', 'gemini-cli'];
    const agents = (safeReport.clis ?? [])
      .filter((c) => agentIds.includes(c.id))
      .map((c) => ({
        id: c.id,
        installed: Boolean(c.installed),
        authStatus: c.authStatus,
        headlessSupported: Boolean(c.headlessSupported),
        installSource: c.installSource ?? null,
        version: c.version ?? null,
        notes: c.notes ?? null,
      }));
    return {
      ok: true,
      platform: safeReport.platform,
      readyHeadlessAgentCount: safeReport.readyHeadlessAgentCount ?? 0,
      agents,
    };
  } catch (err) {
    return {
      ok: false,
      error: `Failed to parse preflight JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function checkDefaultConfigs() {
  const capPath = path.join(REPO_ROOT, 'starter-packs', 'l1-habits-template', 'cap.yaml');
  const capExists = fs.existsSync(capPath) && fs.statSync(capPath).isFile();

  const benchmarkRoot = path.join(REPO_ROOT, 'starter-packs', 'eval-benchmark');
  const missingCases = [];
  const validCases = [];

  for (const caseId of EXPECTED_BENCHMARK_CASES) {
    const caseDir = path.join(benchmarkRoot, caseId);
    const hasCaseYaml = fs.existsSync(path.join(caseDir, 'case.yaml'));
    const hasPrompt = fs.existsSync(path.join(caseDir, 'prompt.md'));
    const hasFixture = fs.existsSync(path.join(caseDir, 'fixture'));
    if (hasCaseYaml && hasPrompt && hasFixture) {
      validCases.push(caseId);
    } else {
      missingCases.push(caseId);
    }
  }

  const defaultRunsDir = path.join(os.homedir(), '.agentport', 'eval-runs');
  let defaultRunsCount = 0;
  let defaultRunsExists = false;
  if (fs.existsSync(defaultRunsDir) && fs.statSync(defaultRunsDir).isDirectory()) {
    defaultRunsExists = true;
    defaultRunsCount = fs
      .readdirSync(defaultRunsDir)
      .filter((name) => name.endsWith('.json')).length;
  }

  return {
    ok: capExists && missingCases.length === 0,
    starterProfileReady: capExists,
    benchmarkCaseCount: validCases.length,
    expectedBenchmarkCaseCount: EXPECTED_BENCHMARK_CASES.length,
    missingCases,
    defaultEvalRunsDir: '~/.agentport/eval-runs',
    defaultEvalRunsDirExists: defaultRunsExists,
    savedEvalRunJsonCount: defaultRunsCount,
  };
}

function main() {
  const checkedAt = new Date().toISOString();
  const runtime = checkNodeAndPnpm();
  const dist = checkDistArtifacts();
  const cli = checkCliBinary();
  const preflight = checkPreflight();
  const configs = checkDefaultConfigs();

  const blockers = [];
  const warnings = [];

  if (!runtime.nodeOk) blockers.push(`Node ${runtime.nodeVersion} does not satisfy ${runtime.nodeRequirement}`);
  if (!runtime.pnpmInstalled) blockers.push('pnpm is not available on PATH');
  if (!dist.ok) blockers.push(`Missing build artifacts: ${dist.missing.join(', ')} (run "pnpm build")`);
  if (!cli.ok) blockers.push(`CLI bin check failed: ${cli.error ?? 'unknown error'}`);
  if (!preflight.ok) blockers.push(`Preflight probe failed: ${preflight.error ?? 'unknown error'}`);
  if (!configs.ok) blockers.push(`Default starter-packs incomplete (missing cases: ${configs.missingCases.join(', ') || 'cap.yaml'})`);

  if (preflight.ok) {
    for (const agent of preflight.agents) {
      if (agent.id === 'gemini-cli') {
        if (!agent.installed) {
          warnings.push('gemini-cli (legacy target) is not installed; prefer antigravity (agy).');
        }
        continue;
      }
      if (!agent.installed) {
        warnings.push(`${agent.id} is not installed; live headless eval for ${agent.id} is unreachable.`);
      } else if (!agent.headlessSupported) {
        warnings.push(`${agent.id} is installed but authStatus=${agent.authStatus}; live headless eval requires login/API key.`);
      }
    }
    if (preflight.readyHeadlessAgentCount === 0) {
      warnings.push('No live headless AI CLIs are authenticated; CLI/Daemon/UI and --dry-run-mock eval remain verifiable.');
    }
  }

  const report = {
    ok: blockers.length === 0,
    checkedAt,
    platform: process.platform,
    runtime,
    dist,
    cli,
    preflight,
    configs,
    blockers,
    warnings,
  };

  if (WANT_JSON) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`[verify-agentport doctor] ${report.ok ? 'READY' : 'BLOCKED'} (${report.platform})\n`);
    process.stdout.write(`  Runtime : Node ${runtime.nodeVersion}, pnpm ${runtime.pnpmVersion ?? 'missing'}\n`);
    process.stdout.write(`  Build   : ${dist.presentCount}/${REQUIRED_DIST_FILES.length} dist files, web assets ${dist.webJsAssets} JS / ${dist.webCssAssets} CSS\n`);
    process.stdout.write(`  CLI     : agentport ${cli.version ?? 'unavailable'}\n`);
    process.stdout.write(`  Starter : cap.yaml=${configs.starterProfileReady ? 'ok' : 'missing'}, benchmarks=${configs.benchmarkCaseCount}/${configs.expectedBenchmarkCaseCount}, ~/.agentport/eval-runs=${configs.savedEvalRunJsonCount} file(s)\n`);
    if (preflight.ok) {
      process.stdout.write(`  Agents  : ${preflight.readyHeadlessAgentCount} headless-ready\n`);
      for (const a of preflight.agents) {
        process.stdout.write(
          `    - ${a.id.padEnd(12)} installed=${String(a.installed).padEnd(5)} auth=${String(a.authStatus).padEnd(15)} headless=${a.headlessSupported}\n`,
        );
      }
    }
    if (warnings.length > 0) {
      process.stdout.write('  Warnings:\n');
      for (const w of warnings) process.stdout.write(`    ! ${w}\n`);
    }
    if (blockers.length > 0) {
      process.stdout.write('  Blockers:\n');
      for (const b of blockers) process.stdout.write(`    x ${b}\n`);
    }
  }

  if (!report.ok) {
    process.exitCode = 1;
  }
}

main();
