import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { redactOutbound, type IngestSourceStats } from '@agentport/core';
import { mineClaudeLocal } from './claude-miner.js';
import { clusterIngestSignals } from './clusterer.js';
import { mineGitHistory } from './git-miner.js';
import type { RunIngestOptions, RunIngestResult } from './types.js';

export const INGESTOR_PACKAGE_VERSION = '0.1.0';

export * from './types.js';
export * from './yaml-utils.js';
export * from './claude-miner.js';
export * from './git-miner.js';
export * from './clusterer.js';
export * from './approver.js';

/**
 * Pure read-only local habit & Git extraction pipeline:
 * 1. Mines ~/.claude (history.jsonl, .claude.json, Auto-Memory, settings.json) & cross-client diffs.
 * 2. Mines local Git commit history (multi-branch deduplicated) & optional read-only CNB probe.
 * 3. Runs @agentport/core DLP scan + outbound redaction across all extracted signals.
 * 4. Deterministically clusters into rule-or-skill, anti-pattern-or-hook, and eval-seed candidates
 *    with evidence counts, confidence scores, L1/L2 recommendations, and safe masked redaction diffs.
 */
export async function runIngest(
  options: RunIngestOptions = {},
): Promise<RunIngestResult> {
  const startedAt = Date.now();
  const runId = `ingest-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const homeDir = path.resolve(options.homeDir ?? os.homedir());
  const workspaceDir = options.workspaceDir
    ? path.resolve(options.workspaceDir)
    : undefined;

  options.onProgress?.('Scanning local Claude history, memory, and cross-client diffs', 15);
  const claude = await mineClaudeLocal({
    homeDir,
    workspaceDir,
    maxHistoryEntries: options.maxHistoryEntries,
  });

  options.onProgress?.('Mining read-only Git commit history and regression patterns', 45);
  const git = await mineGitHistory({
    workspaceDir,
    maxCommits: options.maxCommits,
    includeCnb: options.includeCnb ?? options.withCnb,
    withCnb: options.withCnb ?? options.includeCnb,
  });

  const stats: IngestSourceStats = {
    claudeHistoryEntries: claude.stats.claudeHistoryEntries,
    autoMemoryFiles: claude.stats.autoMemoryFiles,
    gitCommitsScanned: git.gitCommitsScanned,
    fixCommitCount: git.fixCommitCount,
    fixWithRegressionCount: git.fixWithRegressionCount,
    fixWithRegressionRatio: git.fixWithRegressionRatio,
    topSkills: claude.stats.topSkills,
    repeatCorrectionCount: claude.stats.rapidCorrectionCount,
    cnbPrsScanned: git.cnbProbe?.available ? git.cnbProbe.prsScanned : undefined,
  };

  options.onProgress?.('Running Fail-Closed DLP redaction and deterministic clustering', 75);
  const clustered = await clusterIngestSignals(claude, git, stats, {
    homeDir,
    envPrivatePath: options.envPrivatePath,
    envPrivateValues: options.envPrivateValues,
    blocklistPath: options.blocklistPath,
    blocklist: options.blocklist,
    useCluster: options.useCluster,
    clusterer: options.clusterer,
  });

  const workspaceDirRedacted = workspaceDir
    ? redactOutbound(workspaceDir, { homeDir }).redactedText
    : undefined;

  const warnings = [...claude.warnings, ...git.warnings].map(
    (w) => redactOutbound(w, { homeDir }).redactedText,
  );

  options.onProgress?.('Completed habit extraction', 100);

  const { rawSnippets: _ignoredGitSnippets, ...gitStats } = git;

  return {
    runId,
    ranAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    workspaceDirRedacted,
    dlpResult: clustered.dlpResult,
    stats,
    candidates: clustered.candidates,
    claudeStats: claude.stats,
    crossClientDiff: claude.crossClientDiff,
    gitStats,
    redactionSummary: clustered.redactionSummary,
    warnings,
  };
}
