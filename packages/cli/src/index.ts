import os from 'node:os';
import path from 'node:path';
import { Command } from 'commander';
import {
  rollbackSnapshot,
  scanDlp,
} from '@agentport/core';
import { scanEnvironment } from '@agentport/adapters';
import {
  formatDlpReport,
  formatPreflightReport,
  formatRollbackReport,
  formatScanReport,
  formatSyncReport,
} from './format.js';
import { runInit } from './init.js';
import { runPreflight } from './preflight.js';
import { defaultSnapshotDir, runSync } from './sync.js';

export * from './preflight.js';
export * from './init.js';
export * from './sync.js';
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
    .description('Probe locally installed coding-agent CLIs, versions, and headless JSONL capabilities')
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
    .description('Run a 30-second read-only diagnostic across Claude, Codex, Gemini, Antigravity, and workspace configs')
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
    .description('Compile CAP profile to target agents with explicit degradation report, diff preview, and snapshot backup')
    .requiredOption('-p, --profile <dir>', 'Path to CAP profile directory')
    .option(
      '-t, --targets <list>',
      'Comma-separated targets: claude,codex,gemini,antigravity',
    )
    .option('-w, --workspace <dir>', 'Target workspace root to compile into')
    .option('--home <dir>', 'Home directory used for read-only conflict discovery')
    .option('--snapshot-dir <dir>', 'Directory where rollback snapshots are stored')
    .option('--dry-run', 'Preview explicit degradation and file diffs without writing (default)')
    .option('--apply', 'Write compiled files and record manifest + rollback snapshot')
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
    .requiredOption('-s, --snapshot <id>', 'Snapshot ID returned by agentport sync --apply')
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
    .description('Run five-layer fail-closed DLP gate on a file or directory (exits non-zero on findings)')
    .argument('<path>', 'File or directory to scan')
    .option('--env-private <file>', 'Path to L2 .env.private exact-value blacklist')
    .option('--blocklist <file>', 'Path to local dlp-blocklist.local.yaml')
    .option('--allowlist <file>', 'Path to hash-pinned allowlist YAML/JSON')
    .option('--json', 'Output structured JSON')
    .action(
      async (
        targetPath: string,
        opts: {
          envPrivate?: string;
          blocklist?: string;
          allowlist?: string;
          json?: boolean;
        },
      ) => {
        const result = await scanDlp(targetPath, {
          envPrivatePath: opts.envPrivate,
          blocklistPath: opts.blocklist,
          allowlistPath: opts.allowlist,
        });
        if (opts.json) {
          process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        } else {
          process.stdout.write(`${formatDlpReport(result)}\n`);
        }
        if (!result.passed) {
          process.exitCode = 2;
        }
      },
    );

  return program;
}
