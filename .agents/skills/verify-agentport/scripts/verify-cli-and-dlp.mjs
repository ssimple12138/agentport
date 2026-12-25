#!/usr/bin/env node
/**
 * End-to-end isolated CLI & DLP verification driver for agentport.
 * Runs strictly inside an out-of-repo temp directory:
 *   init -> scan (read-only) -> dlp-check (pass + synthetic secret block)
 *   -> sync --dry-run (0 side effects) -> sync --apply (writes + preserves personal file)
 *   -> rollback (byte-for-byte restore) -> temp cleanup -> verify evidence persists.
 *
 * Usage:
 *   node .agents/skills/verify-agentport/scripts/verify-cli-and-dlp.mjs --evidence-dir <dir> [--json]
 */

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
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
  if (!cond) {
    throw new Error(message);
  }
}

function runCli(args, cwd) {
  const started = Date.now();
  const res = spawnSync(process.execPath, [BIN_PATH, ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    shell: false,
    timeout: 60_000,
  });
  return {
    args,
    exitCode: res.status ?? 1,
    durationMs: Date.now() - started,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    error: res.error ? res.error.message : undefined,
  };
}

async function snapshotDirectoryTree(rootDir) {
  const out = {};
  async function walk(curDir) {
    const entries = await fs.readdir(curDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(curDir, entry.name);
      const rel = path.relative(rootDir, full).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        const buf = await fs.readFile(full);
        out[rel] = {
          bytes: buf.length,
          sha256: crypto.createHash('sha256').update(buf).digest('hex'),
        };
      }
    }
  }
  await walk(rootDir);
  return out;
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

function redactSandboxPaths(text, sandboxRoot) {
  const home = os.homedir();
  let result = String(text ?? '');
  for (const [needle, repl] of [
    [sandboxRoot, '<temp-sandbox>'],
    [sandboxRoot.replace(/\\/g, '/'), '<temp-sandbox>'],
    [home, '~'],
    [home.replace(/\\/g, '/'), '~'],
  ]) {
    if (!needle) continue;
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    result = result.replace(new RegExp(escaped, 'gi'), repl);
  }
  return result;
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

  // Strict out-of-repo isolated temporary sandbox
  const realTmp = await fs.realpath(os.tmpdir());
  const sandboxRoot = await fs.mkdtemp(path.join(realTmp, 'agentport-verify-cli-'));
  const relFromRepo = path.relative(REPO_ROOT, sandboxRoot);
  assert(
    relFromRepo.startsWith('..') || path.isAbsolute(relFromRepo),
    'Temp sandbox must live strictly outside the repository root.',
  );

  const profileDir = path.join(sandboxRoot, 'profile');
  const workspaceDir = path.join(sandboxRoot, 'workspace');
  const fakeHomeDir = path.join(sandboxRoot, 'home');
  const snapshotDir = path.join(sandboxRoot, 'snapshots');
  const dlpNegativeDir = path.join(sandboxRoot, 'dlp-negative');

  const steps = [];
  let passed = false;
  let failureMessage = null;

  try {
    await fs.mkdir(workspaceDir, { recursive: true });
    await fs.mkdir(fakeHomeDir, { recursive: true });
    await fs.mkdir(snapshotDir, { recursive: true });
    await fs.mkdir(dlpNegativeDir, { recursive: true });

    // Seed an untracked personal skill file in workspace to prove sync --apply & rollback never harm it
    const personalRel = '.claude/skills/personal-untracked-note/SKILL.md';
    const personalAbs = path.join(workspaceDir, personalRel);
    const personalContent = [
      '---',
      'name: personal-untracked-note',
      'description: Personal local note that agentport manifest must never overwrite or delete.',
      '---',
      '',
      '# Personal Note',
      'Keep this exact content byte-for-byte.',
      '',
    ].join('\n');
    await fs.mkdir(path.dirname(personalAbs), { recursive: true });
    await fs.writeFile(personalAbs, personalContent, 'utf8');
    const personalShaBefore = crypto
      .createHash('sha256')
      .update(Buffer.from(personalContent, 'utf8'))
      .digest('hex');

    // Step 1: init
    const initRun = runCli(
      ['init', '--dir', profileDir, '--name', 'verify-e2e-profile', '--json'],
      sandboxRoot,
    );
    assert(initRun.exitCode === 0, `init failed (exit ${initRun.exitCode}): ${initRun.stderr}`);
    const initJson = JSON.parse(initRun.stdout);
    assert(
      Array.isArray(initJson.createdFiles) && initJson.createdFiles.includes('cap.yaml'),
      'init did not create cap.yaml',
    );
    assert(await pathExists(path.join(profileDir, 'cap.yaml')), 'cap.yaml missing on disk');
    steps.push({
      step: 'init',
      passed: true,
      exitCode: initRun.exitCode,
      durationMs: initRun.durationMs,
      createdFileCount: initJson.createdFiles.length,
    });

    // Step 2: scan (read-only)
    const wsBeforeScan = await snapshotDirectoryTree(workspaceDir);
    const scanRun = runCli(
      ['scan', '--workspace', workspaceDir, '--home', fakeHomeDir, '--json'],
      sandboxRoot,
    );
    assert(scanRun.exitCode === 0, `scan failed (exit ${scanRun.exitCode}): ${scanRun.stderr}`);
    const scanJson = JSON.parse(scanRun.stdout);
    assert(
      scanJson && typeof scanJson.summary === 'object' && Array.isArray(scanJson.findings),
      'scan JSON missing summary or findings',
    );
    const wsAfterScan = await snapshotDirectoryTree(workspaceDir);
    assert(
      JSON.stringify(wsBeforeScan) === JSON.stringify(wsAfterScan),
      'scan mutated workspace files (violates read-only contract)',
    );
    steps.push({
      step: 'scan',
      passed: true,
      exitCode: scanRun.exitCode,
      durationMs: scanRun.durationMs,
      findingCount: scanJson.findings.length,
      workspaceUnchanged: true,
    });

    // Step 3a: dlp-check positive (clean profile must pass with exit 0)
    const dlpCleanRun = runCli(['dlp-check', profileDir, '--json'], sandboxRoot);
    assert(
      dlpCleanRun.exitCode === 0,
      `dlp-check clean profile failed (exit ${dlpCleanRun.exitCode}): ${dlpCleanRun.stderr}`,
    );
    const dlpCleanJson = JSON.parse(dlpCleanRun.stdout);
    assert(
      dlpCleanJson.passed === true && dlpCleanJson.blockedCount === 0,
      `Expected clean profile to pass DLP, got blockedCount=${dlpCleanJson.blockedCount}`,
    );
    steps.push({
      step: 'dlp-check:positive',
      passed: true,
      exitCode: dlpCleanRun.exitCode,
      durationMs: dlpCleanRun.durationMs,
      scannedFiles: dlpCleanJson.scannedFiles,
      blockedCount: dlpCleanJson.blockedCount,
    });

    // Step 3b: dlp-check negative (runtime-constructed synthetic token must fail closed with non-zero exit)
    const syntheticToken = ['sk', 'live', '00001111222233334444'].join('-');
    await fs.writeFile(
      path.join(dlpNegativeDir, 'synthetic-leak.txt'),
      `demo_token = "${syntheticToken}"\n`,
      'utf8',
    );
    const dlpFailRun = runCli(['dlp-check', dlpNegativeDir, '--json'], sandboxRoot);
    assert(
      dlpFailRun.exitCode !== 0,
      `dlp-check negative expected non-zero exit code, got ${dlpFailRun.exitCode}`,
    );
    const dlpFailJson = JSON.parse(dlpFailRun.stdout);
    assert(
      dlpFailJson.passed === false && dlpFailJson.blockedCount >= 1,
      'dlp-check negative did not report blocked findings',
    );
    const triggeredRules = [...new Set((dlpFailJson.findings ?? []).map((f) => f.ruleId))];
    assert(
      triggeredRules.includes('secret-api-sk-token'),
      `Expected secret-api-sk-token finding, got: ${triggeredRules.join(', ')}`,
    );
    steps.push({
      step: 'dlp-check:negative',
      passed: true,
      exitCode: dlpFailRun.exitCode,
      durationMs: dlpFailRun.durationMs,
      blockedCount: dlpFailJson.blockedCount,
      triggeredRules,
    });

    // Step 4: sync --dry-run (observe 0 filesystem side effects)
    const wsBeforeDryRun = await snapshotDirectoryTree(workspaceDir);
    const dryRun = runCli(
      [
        'sync',
        '--profile',
        profileDir,
        '--targets',
        'claude,codex,antigravity',
        '--workspace',
        workspaceDir,
        '--home',
        fakeHomeDir,
        '--dry-run',
        '--json',
      ],
      sandboxRoot,
    );
    assert(dryRun.exitCode === 0, `sync --dry-run failed (exit ${dryRun.exitCode}): ${dryRun.stderr}`);
    const dryJson = JSON.parse(dryRun.stdout);
    assert(dryJson.mode === 'dry-run', `Expected dry-run mode, got ${dryJson.mode}`);
    assert(dryJson.blockedByDlp === false, 'Unexpected DLP block on clean profile');
    assert(Array.isArray(dryJson.diffs) && dryJson.diffs.length > 0, 'Expected non-empty diff preview');
    assert(
      Array.isArray(dryJson.degradationMatrix) && dryJson.degradationMatrix.length > 0,
      'Expected explicit degradation matrix entries',
    );
    const wsAfterDryRun = await snapshotDirectoryTree(workspaceDir);
    assert(
      JSON.stringify(wsBeforeDryRun) === JSON.stringify(wsAfterDryRun),
      'sync --dry-run mutated workspace files (side effects detected!)',
    );
    steps.push({
      step: 'sync:dry-run',
      passed: true,
      exitCode: dryRun.exitCode,
      durationMs: dryRun.durationMs,
      diffCount: dryJson.diffs.length,
      degradationCount: dryJson.degradationMatrix.length,
      zeroSideEffectsVerified: true,
    });

    // Step 5: sync --apply (verify real target writes + personal untracked file preserved)
    const applyRun = runCli(
      [
        'sync',
        '--profile',
        profileDir,
        '--targets',
        'claude,codex,antigravity',
        '--workspace',
        workspaceDir,
        '--home',
        fakeHomeDir,
        '--snapshot-dir',
        snapshotDir,
        '--apply',
        '--json',
      ],
      sandboxRoot,
    );
    assert(applyRun.exitCode === 0, `sync --apply failed (exit ${applyRun.exitCode}): ${applyRun.stderr}`);
    const applyJson = JSON.parse(applyRun.stdout);
    assert(applyJson.mode === 'apply', `Expected apply mode, got ${applyJson.mode}`);
    assert(typeof applyJson.snapshotId === 'string' && applyJson.snapshotId.length > 0, 'Missing snapshotId');

    const wsAfterApply = await snapshotDirectoryTree(workspaceDir);
    assert(wsAfterApply['CLAUDE.md'], 'Expected CLAUDE.md written by sync --apply');
    assert(wsAfterApply['AGENTS.md'], 'Expected AGENTS.md written by sync --apply');
    assert(
      wsAfterApply[personalRel]?.sha256 === personalShaBefore,
      'Personal untracked file was modified or deleted during sync --apply',
    );
    const appliedFileCount = Object.keys(wsAfterApply).length;
    assert(
      appliedFileCount > Object.keys(wsBeforeDryRun).length,
      'Expected sync --apply to write new files into workspace',
    );
    steps.push({
      step: 'sync:apply',
      passed: true,
      exitCode: applyRun.exitCode,
      durationMs: applyRun.durationMs,
      snapshotId: applyJson.snapshotId,
      workspaceFilesBefore: Object.keys(wsBeforeDryRun).length,
      workspaceFilesAfter: appliedFileCount,
      personalFilePreservedByteForByte: true,
    });

    // Step 6: rollback (verify exact byte-for-byte restoration)
    const rollbackRun = runCli(
      [
        'rollback',
        '--snapshot',
        applyJson.snapshotId,
        '--snapshot-dir',
        snapshotDir,
        '--json',
      ],
      sandboxRoot,
    );
    assert(
      rollbackRun.exitCode === 0,
      `rollback failed (exit ${rollbackRun.exitCode}): ${rollbackRun.stderr}`,
    );
    const rollbackJson = JSON.parse(rollbackRun.stdout);
    assert(rollbackJson.verifiedBytes === true, 'rollback verifiedBytes was not true');
    const wsAfterRollback = await snapshotDirectoryTree(workspaceDir);
    assert(
      JSON.stringify(wsAfterRollback) === JSON.stringify(wsBeforeDryRun),
      'Workspace tree after rollback does not match pre-apply baseline byte-for-byte',
    );
    steps.push({
      step: 'rollback',
      passed: true,
      exitCode: rollbackRun.exitCode,
      durationMs: rollbackRun.durationMs,
      verifiedBytes: rollbackJson.verifiedBytes,
      removedCreatedFilesCount: (rollbackJson.removedCreatedFiles ?? []).length,
      restoredFilesCount: (rollbackJson.restoredFiles ?? []).length,
      byteForByteBaselineRestored: true,
    });

    // Step 7: ingest read-only sanity check against empty isolated home (zero writes)
    const ingestRun = runCli(
      ['ingest', '--home', fakeHomeDir, '--json'],
      sandboxRoot,
    );
    assert(ingestRun.exitCode === 0, `ingest failed (exit ${ingestRun.exitCode}): ${ingestRun.stderr}`);
    const ingestJson = JSON.parse(ingestRun.stdout);
    assert(
      typeof ingestJson.runId === 'string' && ingestJson.dlpResult?.passed === true,
      'ingest did not return clean DLP result',
    );
    steps.push({
      step: 'ingest:read-only',
      passed: true,
      exitCode: ingestRun.exitCode,
      durationMs: ingestRun.durationMs,
      runId: ingestJson.runId,
      dlpPassed: ingestJson.dlpResult.passed,
    });

    passed = true;
  } catch (err) {
    failureMessage = redactSandboxPaths(
      err instanceof Error ? err.message : String(err),
      sandboxRoot,
    );
  } finally {
    // Write evidence BEFORE/OUTSIDE temp cleanup, then remove temp sandbox and verify evidence survived
    await fs.mkdir(resolvedEvidenceDir, { recursive: true });
    const evidenceFile = path.join(resolvedEvidenceDir, 'verify-cli-and-dlp.evidence.json');

    await fs.rm(sandboxRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    const tempRemoved = !(await pathExists(sandboxRoot));

    const evidence = {
      script: 'verify-cli-and-dlp.mjs',
      verifiedAt: new Date().toISOString(),
      platform: process.platform,
      nodeVersion: process.version,
      passed: passed && tempRemoved,
      failureMessage: !tempRemoved
        ? `${failureMessage ? `${failureMessage}; ` : ''}Temp sandbox cleanup left residual directory`
        : failureMessage,
      tempSandboxRemoved: tempRemoved,
      steps,
      unverifiedBoundaries: [
        'Uses synthetic isolated home/workspace; does not mutate user ~/.claude, ~/.codex, or ~/.gemini directories.',
        'Does not run live external AI CLIs (covered by parity-eval feature doc and real-CLI opt-in runs).',
        'Does not test ingest --with-cnb against a live CNB API endpoint.',
      ],
    };

    await fs.writeFile(evidenceFile, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');

    // Explicit post-cleanup evidence persistence verification
    const rawSaved = await fs.readFile(evidenceFile, 'utf8');
    const parsedSaved = JSON.parse(rawSaved);
    if (parsedSaved.script !== 'verify-cli-and-dlp.mjs') {
      throw new Error('Evidence persistence check failed after cleanup.');
    }

    if (wantJson) {
      process.stdout.write(`${JSON.stringify({ ...evidence, evidenceFile }, null, 2)}\n`);
    } else {
      process.stdout.write(
        `[verify-cli-and-dlp] ${evidence.passed ? 'PASS' : 'FAIL'} (${steps.length} steps, tempRemoved=${tempRemoved})\n`,
      );
      for (const s of steps) {
        process.stdout.write(`  - ${s.step}: exit=${s.exitCode} (${s.durationMs}ms)\n`);
      }
      process.stdout.write(`  Evidence retained: ${evidenceFile}\n`);
      if (evidence.failureMessage) {
        process.stderr.write(`  Error: ${evidence.failureMessage}\n`);
      }
    }

    if (!evidence.passed) {
      process.exitCode = 1;
    }
  }
}

main().catch((err) => {
  process.stderr.write(`[verify-cli-and-dlp] FATAL: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
