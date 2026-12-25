import os from 'node:os';
import path from 'node:path';
import { Command } from 'commander';
import pc from 'picocolors';
import {
  parseTargetList,
  rollbackSnapshot,
  scanDlp,
  type EvalSuiteTier,
} from '@agentport/core';
import { scanEnvironment } from '@agentport/adapters';
import {
  exportPromptfooConfig,
  getDefaultEvalRunsDir,
  runEvalSuite,
} from '@agentport/eval';
import { runIngest } from '@agentport/ingestor';
import {
  resolveDefaultBenchmarkDir,
  resolveDefaultProfileDir,
} from '@agentport/server';
import {
  formatDlpReport,
  formatEvalReport,
  formatIngestReport,
  formatPreflightReport,
  formatRollbackReport,
  formatScanReport,
  formatSyncReport,
} from './format.js';
import { runInit } from './init.js';
import { runPreflight } from './preflight.js';
import { runReport } from './report.js';
import { defaultSnapshotDir, runSync } from './sync.js';
import { startUiServer } from './ui.js';

export * from './preflight.js';
export * from './init.js';
export * from './report.js';
export * from './sync.js';
export * from './ui.js';
export * from './format.js';

export function createProgram(): Command {
  const program = new Command();

  program
    .name('agentport')
    .description(
      'Extract, sanitize, compile, and verify coding-agent habits across Claude Code, Codex CLI, Gemini CLI, and Antigravity.',
    )
    .version('0.1.0');

  program
    .command('preflight')
    .description(
      'Probe locally installed coding-agent CLIs, versions, and headless JSONL capabilities',
    )
    .option('--json', 'Output structured JSON')
    .action((opts: { json?: boolean }) => {
      const report = runPreflight();
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      } else {
        process.stdout.write(`${formatPreflightReport(report)}\n`);
      }
    });

  program
    .command('scan')
    .description(
      'Run a 30-second read-only diagnostic across Claude, Codex, Gemini, Antigravity, and workspace configs',
    )
    .option('-w, --workspace <dir>', 'Workspace repository directory to inspect')
    .option('--home <dir>', 'Override home directory (read-only)')
    .option('--json', 'Output structured JSON')
    .action(
      async (opts: { workspace?: string; home?: string; json?: boolean }) => {
        const report = await scanEnvironment({
          homeDir: opts.home ? path.resolve(opts.home) : os.homedir(),
          workspaceDir: opts.workspace
            ? path.resolve(opts.workspace)
            : undefined,
        });
        if (opts.json) {
          process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
        } else {
          process.stdout.write(`${formatScanReport(report)}\n`);
        }
      },
    );

  program
    .command('ingest')
    .description(
      'Read-only extraction of personal AI habits, Auto-Memory, and Git patterns with DLP redaction',
    )
    .option('-w, --workspace <dir>', 'Workspace Git repository to mine')
    .option('--home <dir>', 'Override home directory (read-only)')
    .option('--with-cnb', 'Include optional read-only CNB CLI probe')
    .option('--max-commits <n>', 'Maximum deduplicated Git commits to scan')
    .option('--env-private <file>', 'Path to L2 .env.private exact-value blacklist')
    .option('--blocklist <file>', 'Path to local dlp-blocklist.local.yaml')
    .option('--json', 'Output structured JSON')
    .action(
      async (opts: {
        workspace?: string;
        home?: string;
        withCnb?: boolean;
        maxCommits?: string;
        envPrivate?: string;
        blocklist?: string;
        json?: boolean;
      }) => {
        const maxCommits = opts.maxCommits
          ? Number.parseInt(opts.maxCommits, 10)
          : undefined;
        const result = await runIngest({
          homeDir: opts.home ? path.resolve(opts.home) : os.homedir(),
          workspaceDir: opts.workspace
            ? path.resolve(opts.workspace)
            : undefined,
          withCnb: Boolean(opts.withCnb),
          includeCnb: Boolean(opts.withCnb),
          maxCommits: Number.isFinite(maxCommits) ? maxCommits : undefined,
          envPrivatePath: opts.envPrivate
            ? path.resolve(opts.envPrivate)
            : undefined,
          blocklistPath: opts.blocklist
            ? path.resolve(opts.blocklist)
            : undefined,
        });
        if (opts.json) {
          process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        } else {
          process.stdout.write(`${formatIngestReport(result)}\n`);
        }
      },
    );

  program
    .command('init')
    .description('Scaffold a Canonical Agent Profile (CAP) starter directory')
    .option('-d, --dir <path>', 'Target profile directory', './agentport-profile')
    .option('-n, --name <name>', 'Profile name')
    .option('-f, --force', 'Overwrite existing cap.yaml')
    .option('--json', 'Output structured JSON')
    .action(
      async (opts: {
        dir: string;
        name?: string;
        force?: boolean;
        json?: boolean;
      }) => {
        const result = await runInit({
          dir: opts.dir,
          name: opts.name,
          force: opts.force,
        });
        if (opts.json) {
          process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        } else {
          process.stdout.write(
            `Initialized CAP profile at ${result.rootDir} (${result.createdFiles.length} files created).\n`,
          );
        }
      },
    );

  program
    .command('sync')
    .description(
      'Compile CAP profile to target agents with explicit degradation report, diff preview, and snapshot backup',
    )
    .requiredOption('-p, --profile <dir>', 'Path to CAP profile directory')
    .option(
      '-t, --targets <list>',
      'Comma-separated targets: claude,codex,gemini,antigravity',
    )
    .option('-w, --workspace <dir>', 'Target workspace root to compile into')
    .option('--home <dir>', 'Home directory used for read-only conflict discovery')
    .option('--snapshot-dir <dir>', 'Directory where rollback snapshots are stored')
    .option(
      '--dry-run',
      'Preview explicit degradation and file diffs without writing (default)',
    )
    .option(
      '--apply',
      'Write compiled files and record manifest + rollback snapshot',
    )
    .option('--skip-dlp', 'Skip DLP check (only for local private debugging)')
    .option('--env-private <file>', 'Path to L2 .env.private file for dynamic DLP check')
    .option('--blocklist <file>', 'Path to local dlp-blocklist.local.yaml')
    .option('--json', 'Output structured JSON')
    .action(
      async (opts: {
        profile: string;
        targets?: string;
        workspace?: string;
        home?: string;
        snapshotDir?: string;
        dryRun?: boolean;
        apply?: boolean;
        skipDlp?: boolean;
        envPrivate?: string;
        blocklist?: string;
        json?: boolean;
      }) => {
        const shouldApply = Boolean(opts.apply) && !opts.dryRun;
        const report = await runSync({
          profileDir: opts.profile,
          targets: opts.targets,
          workspaceDir: opts.workspace,
          targetRoot: opts.workspace,
          homeDir: opts.home,
          snapshotDir: opts.snapshotDir,
          apply: shouldApply,
          skipDlp: opts.skipDlp,
          envPrivatePath: opts.envPrivate,
          blocklistPath: opts.blocklist,
        });

        if (opts.json) {
          process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
        } else {
          process.stdout.write(`${formatSyncReport(report)}\n`);
        }

        if (report.blockedByDlp || report.blockedByCompileErrors) {
          process.exitCode = 2;
        }
      },
    );

  program
    .command('rollback')
    .description('Restore files byte-for-byte from a sync snapshot')
    .requiredOption(
      '-s, --snapshot <id>',
      'Snapshot ID returned by agentport sync --apply',
    )
    .option('--snapshot-dir <dir>', 'Snapshot root directory')
    .option('--json', 'Output structured JSON')
    .action(
      async (opts: {
        snapshot: string;
        snapshotDir?: string;
        json?: boolean;
      }) => {
        const snapRoot = opts.snapshotDir
          ? path.resolve(opts.snapshotDir)
          : defaultSnapshotDir();
        const result = await rollbackSnapshot(snapRoot, opts.snapshot);
        if (opts.json) {
          process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        } else {
          process.stdout.write(`${formatRollbackReport(result)}\n`);
        }
        if (!result.verifiedBytes) {
          process.exitCode = 1;
        }
      },
    );

  program
    .command('dlp-check')
    .description(
      'Run five-layer fail-closed DLP gate on one or more files/directories (exits non-zero on findings)',
    )
    .argument('<paths...>', 'One or more files or directories to scan')
    .option('--env-private <file>', 'Path to L2 .env.private exact-value blacklist')
    .option('--blocklist <file>', 'Path to local dlp-blocklist.local.yaml')
    .option('--allowlist <file>', 'Path to hash-pinned allowlist YAML/JSON')
    .option('--json', 'Output structured JSON')
    .action(
      async (
        targetPaths: string[],
        opts: {
          envPrivate?: string;
          blocklist?: string;
          allowlist?: string;
          json?: boolean;
        },
      ) => {
        const results = [];
        for (const tp of targetPaths) {
          results.push(
            await scanDlp(tp, {
              envPrivatePath: opts.envPrivate,
              blocklistPath: opts.blocklist,
              allowlistPath: opts.allowlist,
            }),
          );
        }

        const merged =
          results.length === 1
            ? results[0]!
            : {
                passed: results.every((r) => r.passed),
                scannedFiles: results.reduce((s, r) => s + r.scannedFiles, 0),
                blockedCount: results.reduce((s, r) => s + r.blockedCount, 0),
                suppressedCount: results.reduce(
                  (s, r) => s + r.suppressedCount,
                  0,
                ),
                findings: results.flatMap((r) => r.findings),
                suppressedFindings: results.flatMap((r) => r.suppressedFindings),
                staleAllowlistEntries: results.flatMap(
                  (r) => r.staleAllowlistEntries,
                ),
                templateSuggestions: results.flatMap(
                  (r) => r.templateSuggestions,
                ),
              };

        if (opts.json) {
          process.stdout.write(`${JSON.stringify(merged, null, 2)}\n`);
        } else {
          process.stdout.write(`${formatDlpReport(merged)}\n`);
        }
        if (!merged.passed) {
          process.exitCode = 2;
        }
      },
    );

  program
    .command('eval')
    .description(
      'Run cross-agent behavioral parity evaluations (No-Skill vs With-Skill) or export Promptfoo YAML',
    )
    .option(
      '--suite <tier>',
      'Suite tier: smoke | core | full | custom',
      'smoke',
    )
    .option('--cases <dir>', 'Benchmark directory containing <case-id>/case.yaml')
    .option(
      '--case-ids <list>',
      'Comma-separated case IDs to run',
    )
    .option('--profile <dir>', 'CAP profile directory to inject for with-skill variant')
    .option(
      '-t, --targets <list>',
      'Comma-separated targets: claude,codex,gemini,antigravity',
    )
    .option(
      '--variants <list>',
      'Comma-separated variants: no-skill,with-skill',
    )
    .option('--repeats <n>', 'Number of repeats per cell')
    .option(
      '--timeout <sec>',
      'Override per-case timeout in seconds (defaults to each case.yaml timeout_sec, min 180s)',
    )
    .option(
      '--effort <level>',
      'Reasoning effort for Codex/Antigravity (low | medium | high)',
    )
    .option('--runs-dir <dir>', 'Directory to persist sanitized JSON eval run reports')
    .option('--dry-run-mock', 'Run synthetic dry-run mock without invoking external AI CLIs')
    .option(
      '--export-promptfoo <file>',
      'Export Promptfoo config YAML (use "-" for stdout) with outbound DLP redaction',
    )
    .option('--json', 'Output structured JSON')
    .action(
      async (opts: {
        suite?: string;
        cases?: string;
        caseIds?: string;
        profile?: string;
        targets?: string;
        variants?: string;
        repeats?: string;
        timeout?: string;
        effort?: string;
        runsDir?: string;
        dryRunMock?: boolean;
        exportPromptfoo?: string;
        json?: boolean;
      }) => {
        const benchmarkDir = opts.cases
          ? path.resolve(opts.cases)
          : resolveDefaultBenchmarkDir();
        const profileDir = opts.profile
          ? path.resolve(opts.profile)
          : resolveDefaultProfileDir();
        const targets = opts.targets ? parseTargetList(opts.targets) : undefined;
        const variants = opts.variants
          ? opts.variants
              .split(',')
              .map((s) => s.trim())
              .filter(
                (v): v is 'no-skill' | 'with-skill' =>
                  v === 'no-skill' || v === 'with-skill',
              )
          : undefined;
        const caseIds = opts.caseIds
          ? opts.caseIds
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined;

        if (opts.exportPromptfoo) {
          const outPath =
            opts.exportPromptfoo === '-'
              ? undefined
              : path.resolve(opts.exportPromptfoo);
          const exported = await exportPromptfooConfig({
            benchmarkDir,
            caseIds,
            targets,
            outputPath: outPath,
          });
          if (opts.json) {
            process.stdout.write(`${JSON.stringify(exported, null, 2)}\n`);
          } else if (outPath) {
            process.stdout.write(
              `Exported DLP-redacted Promptfoo config to ${outPath} (redactions: ${exported.redactionCount}).\n`,
            );
          } else {
            process.stdout.write(exported.yaml);
          }
          return;
        }

        const tierRaw = (opts.suite ?? 'smoke').toLowerCase();
        const tier: EvalSuiteTier =
          tierRaw === 'smoke' ||
          tierRaw === 'core' ||
          tierRaw === 'full' ||
          tierRaw === 'custom'
            ? tierRaw
            : 'smoke';
        const repeats = opts.repeats
          ? Number.parseInt(opts.repeats, 10)
          : undefined;
        const timeoutOverride = opts.timeout
          ? Number.parseInt(opts.timeout, 10)
          : undefined;
        const effortRaw = opts.effort?.toLowerCase();
        const effort =
          effortRaw === 'low' || effortRaw === 'medium' || effortRaw === 'high'
            ? effortRaw
            : undefined;

        const summary = await runEvalSuite({
          benchmarkDir,
          profileDir,
          caseIds,
          tier,
          targets,
          variants: variants && variants.length > 0 ? variants : undefined,
          repeats: Number.isFinite(repeats) ? repeats : undefined,
          timeoutSecOverride:
            timeoutOverride !== undefined &&
            Number.isFinite(timeoutOverride) &&
            timeoutOverride > 0
              ? timeoutOverride
              : undefined,
          codexEffort: effort,
          agyEffort: effort,
          runsDir: opts.runsDir
            ? path.resolve(opts.runsDir)
            : opts.dryRunMock
              ? undefined
              : getDefaultEvalRunsDir(),
          dryRunMock: Boolean(opts.dryRunMock),
        });

        if (opts.json) {
          process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
        } else {
          process.stdout.write(`${formatEvalReport(summary)}\n`);
        }
      },
    );

  program
    .command('report')
    .description(
      'Generate a self-contained, zero-CDN HTML verification evidence report from an eval run JSON',
    )
    .requiredOption(
      '--run <file>',
      'Path to EvalRunSummary JSON (or wrapped { summary } report JSON)',
    )
    .requiredOption('--out <file>', 'Destination HTML report file path')
    .option(
      '--meta <file>',
      'Optional JSON file providing structured issues, verifications, KPIs, and screenshot paths',
    )
    .option('--title <text>', 'Override report HTML title')
    .option('--json', 'Output structured JSON summary')
    .action(
      async (opts: {
        run: string;
        out: string;
        meta?: string;
        title?: string;
        json?: boolean;
      }) => {
        const result = await runReport({
          runPath: opts.run,
          outPath: opts.out,
          metaPath: opts.meta,
          title: opts.title,
        });
        if (opts.json) {
          process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        } else {
          process.stdout.write(
            [
              pc.bold('AgentPort HTML Evidence Report Generated'),
              `  Output: ${result.outPath} (${(result.bytes / 1024).toFixed(1)} KB)`,
              `  Run ID: ${result.runId} (${result.cellCount} cells)`,
              `  Verifications: ${result.verificationCount} · Screenshots embedded: ${result.embeddedScreenshots}${result.skippedScreenshots > 0 ? ` (skipped ${result.skippedScreenshots})` : ''}`,
            ].join('\n') + '\n',
          );
        }
      },
    );

  program
    .command('ui')
    .description(
      'Launch the hardened local AgentPort Web UI daemon (127.0.0.1 + one-time token cookie exchange)',
    )
    .option('-p, --port <n>', 'TCP port on 127.0.0.1 (use 0 for ephemeral random port)', '4318')
    .option('--no-open', 'Do not attempt to open the browser automatically')
    .option('-w, --workspace <dir>', 'Default workspace repository directory')
    .option('--profile <dir>', 'Default CAP profile directory')
    .option('--cases <dir>', 'Benchmark directory for Eval views')
    .option('--runs-dir <dir>', 'Directory storing local JSON eval snapshots')
    .option('--web-dist <dir>', 'Override static web build directory')
    .option('--home <dir>', 'Override home directory (read-only)')
    .action(
      async (opts: {
        port: string;
        open: boolean;
        workspace?: string;
        profile?: string;
        cases?: string;
        runsDir?: string;
        webDist?: string;
        home?: string;
      }) => {
        const parsedPort = Number.parseInt(opts.port, 10);
        if (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535) {
          throw new Error(`Invalid port "${opts.port}". Expected integer 0-65535.`);
        }

        const server = await startUiServer({
          port: parsedPort,
          noOpen: !opts.open,
          workspaceDir: opts.workspace,
          profileDir: opts.profile,
          benchmarkDir: opts.cases,
          evalRunsDir: opts.runsDir,
          webDistDir: opts.webDist,
          homeDir: opts.home,
        });

        process.stdout.write(
          [
            pc.bold('AgentPort Local Workbench Daemon'),
            `  Listening: ${server.url}`,
            `  Auth URL (one-time token, printed once): ${server.exchangeUrl}`,
            pc.dim('  Press Ctrl+C to stop cleanly.'),
          ].join('\n') + '\n',
        );

        await new Promise<void>((resolve) => {
          let closing = false;
          const shutdown = (): void => {
            if (closing) return;
            closing = true;
            server
              .close()
              .catch(() => {
                // Ignore close error on process exit
              })
              .finally(() => resolve());
          };
          process.once('SIGINT', shutdown);
          process.once('SIGTERM', shutdown);
        });
      },
    );

  return program;
}
