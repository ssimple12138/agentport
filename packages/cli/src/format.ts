import pc from 'picocolors';
import type {
  DlpScanResult,
  EvalRunSummary,
  IngestRunResponse,
  RollbackResult,
} from '@agentport/core';
import type {
  CapabilityLevel,
  DegradationEntry,
  ScanFinding,
  ScanReport,
} from '@agentport/adapters';
import type { PreflightReport } from './preflight.js';
import type { SyncReport } from './sync.js';

function colorLevel(level: CapabilityLevel): string {
  switch (level) {
    case 'Native':
      return pc.green(level.padEnd(11));
    case 'Adapted':
      return pc.cyan(level.padEnd(11));
    case 'Emulated':
      return pc.yellow(level.padEnd(11));
    case 'Unsupported':
      return pc.red(pc.bold(level.padEnd(11)));
  }
}

function colorSeverity(severity: ScanFinding['severity']): string {
  switch (severity) {
    case 'critical':
      return pc.bgRed(pc.white(' CRITICAL '));
    case 'error':
      return pc.red(pc.bold('  ERROR   '));
    case 'warn':
      return pc.yellow('   WARN   ');
    case 'info':
      return pc.cyan('   INFO   ');
  }
}

export function formatPreflightReport(report: PreflightReport): string {
  const lines: string[] = [
    pc.bold('agentport preflight — Local CLI & Headless Capability Probe'),
    pc.dim(`Platform: ${report.platform} | Node: ${report.nodeVersion}`),
    '',
  ];

  for (const cli of report.clis) {
    const status = cli.installed ? pc.green('FOUND  ') : pc.dim('MISSING');
    const headless = cli.headlessSupported
      ? pc.green('[headless JSONL ready]')
      : pc.dim('[no headless runner]');
    const authTag =
      cli.authStatus !== 'not-applicable'
        ? pc.cyan(`[auth:${cli.authStatus}]`)
        : '';
    const ver = cli.version ? pc.dim(`(${cli.version})`) : '';
    lines.push(
      `  ${status}  ${cli.id.padEnd(13)} ${cli.command.padEnd(16)} ${headless} ${authTag} ${ver}`,
    );
    if (cli.notes) {
      lines.push(`           ${pc.dim(cli.notes)}`);
    }
  }

  lines.push(
    '',
    pc.bold(
      `Ready headless agent CLIs: ${report.readyHeadlessAgentCount}`,
    ),
  );
  return lines.join('\n');
}

export function formatScanReport(report: ScanReport): string {
  const lines: string[] = [
    pc.bold('agentport scan — 30-Second Read-Only Cross-Agent Health Audit'),
    pc.dim(
      `Platform: ${report.platform} | Detected clients: ${report.summary.detectedClients.join(', ') || 'none'} | Duration: ${report.durationMs}ms`,
    ),
    '',
    `Summary: ${pc.red(`${report.summary.critical} critical`)} | ${pc.red(`${report.summary.error} error`)} | ${pc.yellow(`${report.summary.warn} warn`)} | ${pc.cyan(`${report.summary.info} info`)} (total: ${report.summary.total})`,
    '',
  ];

  if (report.findings.length === 0) {
    lines.push(pc.green('No cross-agent configuration faults detected.'));
    return lines.join('\n');
  }

  for (const finding of report.findings) {
    lines.push(
      `${colorSeverity(finding.severity)} ${pc.bold(finding.id)} [${finding.target}] ${pc.bold(finding.title)}`,
    );
    if (finding.path) {
      lines.push(`           ${pc.dim(`Path: ${finding.path}`)}`);
    }
    lines.push(`           ${finding.detail}`);
    lines.push(`           ${pc.green('Fix:')} ${finding.recommendation}`);
    lines.push('');
  }

  return lines.join('\n');
}

export function formatDegradationTable(entries: DegradationEntry[]): string {
  if (entries.length === 0) return '';
  const lines: string[] = [
    pc.bold('Explicit Capability & Degradation Matrix:'),
  ];
  for (const entry of entries) {
    lines.push(
      `  ${entry.target.padEnd(12)} | ${colorLevel(entry.level)} | ${entry.capability.padEnd(36)} | ${entry.summary}`,
    );
  }
  return lines.join('\n');
}

export function formatSyncReport(report: SyncReport): string {
  const lines: string[] = [
    pc.bold(
      `agentport sync (${report.mode.toUpperCase()}) — Profile "${report.profileName}"`,
    ),
    pc.dim(`Targets: ${report.targets.join(', ')}`),
    '',
  ];

  if (report.blockedByDlp && report.dlpResult) {
    lines.push(
      pc.red(
        pc.bold(
          `BLOCKED BY FAIL-CLOSED DLP GATE (${report.dlpResult.blockedCount} finding(s)):`,
        ),
      ),
    );
    lines.push(formatDlpReport(report.dlpResult));
    return lines.join('\n');
  }

  lines.push(formatDegradationTable(report.degradationMatrix), '');

  for (const compiled of report.compileResults) {
    if (compiled.conflicts.length > 0) {
      lines.push(
        pc.yellow(
          pc.bold(`Supersedes Conflicts (${compiled.target}):`),
        ),
      );
      for (const c of compiled.conflicts) {
        lines.push(
          `  - "${c.newSkill}" supersedes active "${c.supersededSkill}" -> ${c.action}`,
        );
      }
      lines.push('');
    }
    if (compiled.warnings.length > 0) {
      lines.push(pc.yellow(`Warnings (${compiled.target}):`));
      for (const w of compiled.warnings) {
        lines.push(`  [${w.code}] ${w.message}`);
      }
      lines.push('');
    }
    if (compiled.errors.length > 0) {
      lines.push(pc.red(pc.bold(`Blocking Errors (${compiled.target}):`)));
      for (const e of compiled.errors) {
        lines.push(`  [${e.code}] ${e.message}`);
        if (e.recommendation) {
          lines.push(`    -> ${e.recommendation}`);
        }
      }
      lines.push('');
    }
  }

  lines.push(pc.bold('File Diff Preview:'));
  for (const diff of report.diffs) {
    const tag =
      diff.status === 'create'
        ? pc.green('[CREATE]')
        : diff.status === 'update'
          ? pc.yellow('[UPDATE]')
          : pc.dim('[UNCHANGED]');
    lines.push(`  ${tag} (${diff.target}) ${diff.relativePath}`);
    if (diff.patch) {
      const coloredPatch = diff.patch
        .split('\n')
        .slice(0, 40)
        .map((line) => {
          if (line.startsWith('+') && !line.startsWith('+++')) return pc.green(line);
          if (line.startsWith('-') && !line.startsWith('---')) return pc.red(line);
          if (line.startsWith('@@')) return pc.cyan(line);
          return pc.dim(line);
        })
        .join('\n');
      lines.push(coloredPatch);
    }
  }

  if (report.mode === 'apply' && report.snapshotId) {
    lines.push(
      '',
      pc.green(pc.bold('Sync applied successfully.')),
      `Snapshot ID: ${pc.bold(report.snapshotId)}`,
      pc.dim(`Rollback command: agentport rollback --snapshot ${report.snapshotId}`),
    );
    for (const app of report.appliedResults) {
      lines.push(
        `  [${app.target}] written=${app.reconcile.written.length}, unchanged=${app.reconcile.unchanged.length}, deletedRetired=${app.reconcile.deletedRetired.length}, preservedUserModified=${app.reconcile.preservedUserModified.length}`,
      );
    }
  } else if (report.mode === 'dry-run' && !report.blockedByCompileErrors) {
    lines.push('', pc.dim('Dry-run complete. Re-run with --apply to write changes.'));
  }

  return lines.join('\n');
}

export function formatRollbackReport(result: RollbackResult): string {
  return [
    pc.green(pc.bold(`Rollback complete for snapshot ${result.snapshotId}`)),
    `  Restored existing files: ${result.restoredFiles.length}`,
    `  Removed newly created files: ${result.removedCreatedFiles.length}`,
    `  Byte-level SHA-256 verification: ${result.verifiedBytes ? pc.green('PASS') : pc.red('MISMATCH')}`,
  ].join('\n');
}

export function formatDlpReport(result: DlpScanResult): string {
  const lines: string[] = [
    pc.bold('agentport dlp-check — Five-Layer Fail-Closed DLP Gate'),
    pc.dim(
      `Scanned files: ${result.scannedFiles} | Blocked: ${result.blockedCount} | Allowlisted: ${result.suppressedCount} | Stale allowlist entries: ${result.staleAllowlistEntries.length}`,
    ),
    '',
  ];

  if (result.staleAllowlistEntries.length > 0) {
    lines.push(pc.yellow(pc.bold('Invalidated Allowlist Entries (hash mismatch):')));
    for (const stale of result.staleAllowlistEntries) {
      lines.push(`  - ${stale.entry.file}: ${stale.reason}`);
    }
    lines.push('');
  }

  if (result.passed) {
    lines.push(pc.green(pc.bold('PASS — Zero blocking DLP findings.')));
    return lines.join('\n');
  }

  lines.push(pc.red(pc.bold(`FAIL — ${result.blockedCount} blocking finding(s):`)));
  for (const f of result.findings) {
    const loc = f.line ? `${f.file}:${f.line}` : f.file;
    const enc = f.encoding !== 'plain' ? ` [${f.encoding}]` : '';
    lines.push(
      `  ${pc.red('BLOCK')} [${f.ruleId}]${enc} ${loc} -> ${f.maskedMatch}`,
    );
    lines.push(`        ${f.message}`);
  }

  if (result.templateSuggestions.length > 0) {
    lines.push('', pc.cyan(pc.bold('Template Variable Separation Suggestions:')));
    for (const sug of result.templateSuggestions.slice(0, 10)) {
      lines.push(
        `  - ${sug.file}: replace ${sug.originalMasked} with ${sug.placeholder} (${sug.reason})`,
      );
    }
  }

  return lines.join('\n');
}

export function formatIngestReport(report: IngestRunResponse): string {
  const lines: string[] = [
    pc.bold('agentport ingest — Local Habit & Git Pattern Extraction (Read-Only)'),
    pc.dim(
      `Run ID: ${report.runId} | Duration: ${report.durationMs}ms | Workspace: ${report.workspaceDirRedacted ?? 'none'}`,
    ),
    '',
    `Sources: history=${report.stats.claudeHistoryEntries} | auto-memory=${report.stats.autoMemoryFiles} | git-commits=${report.stats.gitCommitsScanned} | fix+regression=${report.stats.fixWithRegressionCount}/${report.stats.fixCommitCount} (${Math.round(report.stats.fixWithRegressionRatio * 100)}%) | rapid-corrections=${report.stats.repeatCorrectionCount}`,
  ];

  if (report.stats.topSkills.length > 0) {
    lines.push(
      `Top Skills: ${report.stats.topSkills
        .slice(0, 6)
        .map((s) => `${s.name}(${s.count})`)
        .join(', ')}`,
    );
  }

  lines.push(
    `DLP Gate: ${report.dlpResult.passed ? pc.green('PASS') : pc.yellow(`${report.dlpResult.blockedCount} redacted/flagged`)} | Candidates: ${pc.bold(String(report.candidates.length))}`,
    '',
  );

  for (const cand of report.candidates) {
    const tierBadge =
      cand.recommendedTier === 'L1-public'
        ? pc.green('[L1-public]')
        : cand.recommendedTier === 'L2-private'
          ? pc.yellow('[L2-private]')
          : pc.cyan('[L3-workspace]');
    lines.push(
      `  ${tierBadge} ${pc.bold(cand.id)} (${cand.kind}, conf=${Math.round(cand.confidence * 100)}%, ${cand.estimatedBytes} B) — ${cand.title}`,
    );
    lines.push(`           ${pc.dim(cand.summary)}`);
    lines.push(`           ${pc.dim(`Target: ${cand.targetFile}`)}`);
  }

  return lines.join('\n');
}

export function formatEvalReport(summary: EvalRunSummary): string {
  const lines: string[] = [
    pc.bold(`agentport eval — Cross-Agent Behavioral Parity (${summary.tier})`),
    pc.dim(
      `Run ID: ${summary.runId} | Status: ${summary.status} | Targets: ${summary.targets.join(', ')} | Cases: ${summary.caseIds.length}`,
    ),
    '',
    `Aggregate: passRate=${pc.bold(`${Math.round(summary.aggregate.overallPassRate * 100)}%`)} | p50=${summary.aggregate.p50DurationMs}ms | p95=${summary.aggregate.p95DurationMs}ms | tokens=${summary.aggregate.totalTokens.toLocaleString()} | estCost=$${summary.aggregate.totalEstimatedCostUsd.toFixed(4)} | costAlert=${summary.aggregate.costRegressionAlert}`,
    '',
  ];

  if (summary.cells.length > 0) {
    lines.push(pc.bold('Evaluation Matrix:'));
    for (const cell of summary.cells) {
      const rateStr = `${Math.round(cell.passRate * 100)}% (${cell.passCount}/${cell.repeatsRun})`;
      const coloredRate =
        cell.passRate >= 0.8
          ? pc.green(rateStr)
          : cell.passRate >= 0.5
            ? pc.yellow(rateStr)
            : pc.red(rateStr);
      lines.push(
        `  ${cell.caseId.padEnd(32)} | ${cell.target.padEnd(11)} | ${cell.variant.padEnd(10)} | ${coloredRate.padEnd(18)} | med=${cell.medianDurationMs}ms | tok=${cell.totalTokens}`,
      );
    }
    lines.push('');
  }

  if (summary.skillLifts.length > 0) {
    lines.push(pc.bold('Skill Lift (With-Skill minus No-Skill):'));
    for (const lift of summary.skillLifts) {
      const pct = `${lift.skillLift >= 0 ? '+' : ''}${Math.round(lift.skillLift * 100)}%`;
      const badge =
        lift.alert === 'ok' ? pc.green(pct) : pc.red(`${pct} [ALERT]`);
      lines.push(
        `  ${lift.caseId.padEnd(32)} | ${lift.target.padEnd(11)} | ${Math.round(lift.noSkillPassRate * 100)}% -> ${Math.round(lift.withSkillPassRate * 100)}% | Lift=${badge}`,
      );
    }
  }

  return lines.join('\n');
}
