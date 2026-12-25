import crypto from 'node:crypto';
import type {
  AgentPortSseEvent,
  EvalRunCell,
  EvalRunRequest,
  EvalRunSummary,
  EvalSuiteTier,
  EvalVariant,
  NormalizedTrace,
  RedactOutboundOptions,
  TargetId,
} from '@agentport/core';
import {
  aggregateEvalRun,
  buildEvalRunCell,
  gradeSingleTrace,
} from './graders.js';
import { redactTrace } from './parsers.js';
import {
  runHeadlessCli,
  type CliRunnerFn,
  type HeadlessRunResult,
  type HeadlessRunnerOptions,
} from './runners.js';
import {
  cleanupSandbox,
  collectSandboxDiff,
  prepareSandbox,
} from './sandbox.js';
import { loadEvalCases, saveEvalRun } from './store.js';

export const EVAL_PACKAGE_VERSION = '0.1.0';

/** Minimum default per-case timeout (seconds) when user does not explicitly pass `--timeout`. */
export const DEFAULT_MIN_CASE_TIMEOUT_SEC = 180;

/**
 * Resolves the effective timeout for an eval case:
 * - If the caller passed an explicit override (`--timeout`), respect it verbatim.
 * - Otherwise respect `case.yaml`'s native `timeout_sec` with a floor of 180s
 *   so multi-step cases are never prematurely truncated at 120s.
 */
export function resolveEffectiveTimeoutSec(
  caseTimeoutSec: number,
  timeoutSecOverride?: number,
): number {
  if (
    typeof timeoutSecOverride === 'number' &&
    Number.isFinite(timeoutSecOverride) &&
    timeoutSecOverride > 0
  ) {
    return Math.round(timeoutSecOverride);
  }
  const nativeTimeout =
    typeof caseTimeoutSec === 'number' && Number.isFinite(caseTimeoutSec) && caseTimeoutSec > 0
      ? Math.round(caseTimeoutSec)
      : DEFAULT_MIN_CASE_TIMEOUT_SEC;
  return Math.max(DEFAULT_MIN_CASE_TIMEOUT_SEC, nativeTimeout);
}

export * from './case-schema.js';
export * from './parsers.js';
export * from './sandbox.js';
export * from './runners.js';
export * from './graders.js';
export * from './promptfoo.js';
export * from './store.js';
export * from './report-html.js';

export type { EvalRunSummary, NormalizedTrace };

export interface RunEvalSuiteOptions extends EvalRunRequest {
  /** Directory containing `<case-id>/case.yaml` subdirectories. */
  benchmarkDir: string;
  /** Optional directory where sanitized run JSON results will be persisted. */
  runsDir?: string;
  /** Optional override for timeout in seconds (overrides case.yaml timeout_sec). */
  timeoutSecOverride?: number;
  /** Optional golden baseline summary for Layer 4 cost (+30%) & latency (+40%) regression alerts. */
  baselineSummary?: EvalRunSummary;
  /** Optional secondary outbound DLP options (envPrivateValues, blocklist, homeDir). */
  dlpOptions?: RedactOutboundOptions;
  /** Optional SSE / progress event sink. */
  onEvent?: (event: AgentPortSseEvent) => void;
  /** Optional injected runner for deterministic testing or custom CLI execution. */
  runnerOverride?: CliRunnerFn;
  /** Optional Codex CLI tuning flags. */
  codexEffort?: 'low' | 'medium' | 'high';
  codexSandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access';
  codexBypassHookTrust?: boolean;
  /** Optional Claude budget cap. */
  claudeMaxBudgetUsd?: number;
  /** Optional Antigravity (`agy`) reasoning effort and model slug. */
  agyEffort?: 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  agyModel?: string;
  /** Construct an isolated CLI home for `no-skill` runs (default true). */
  isolateNoSkillHome?: boolean;
  /** Force isolated CLI home across all variants (strips host global guidance even for with-skill). */
  isolateCliHome?: boolean;
  /** Keep sandboxes on disk for debugging instead of deleting after grading (default false). */
  keepSandbox?: boolean;
}

function buildDryRunMockRunner(): CliRunnerFn {
  return async (opts: HeadlessRunnerOptions): Promise<HeadlessRunResult> => {
    const startedAt = new Date().toISOString();
    const durationMs = opts.variant === 'with-skill' ? 120 : 95;
    const finishedAt = new Date(Date.now() + durationMs).toISOString();

    const trace = redactTrace(
      {
        runId: opts.runId,
        caseId: opts.caseId,
        target: opts.target,
        variant: opts.variant,
        repeatIndex: opts.repeatIndex,
        startedAt,
        finishedAt,
        durationMs,
        exitCode: 0,
        success: true,
        skillActivations:
          opts.variant === 'with-skill'
            ? [
                {
                  skillName: 'dry-run-mock-skill',
                  method: 'skill_file_read',
                  evidence: 'dry-run mock activation',
                },
              ]
            : [],
        toolCalls: [],
        events: [
          {
            seq: 1,
            timestampMs: 0,
            kind: 'init',
            summary: `Dry-run mock (${opts.target}, ${opts.variant})`,
          },
          {
            seq: 2,
            timestampMs: durationMs,
            kind: 'result',
            summary: 'Dry-run completed',
          },
        ],
        finalOutput: `[dry-run-mock] Completed ${opts.caseId} on ${opts.target} (${opts.variant}).`,
        gitDiff: '',
        usage: {
          inputTokens: 800,
          cachedInputTokens: 200,
          outputTokens: 120,
          totalTokens: 920,
          estimatedCostUsd: 0.002,
        },
        outboundDlpRedacted: false,
        dlpRedactionCount: 0,
      },
      opts.dlpOptions,
    );

    return {
      trace,
      rawExecution: {
        stdout: '',
        stderr: '',
        exitCode: 0,
        durationMs,
        startedAt,
        finishedAt,
        timedOut: false,
        terminatedAfterCompletion: false,
      },
    };
  };
}

/**
 * Executes a full cross-agent eval matrix (cases × targets × variants × repeats):
 * 1. Loads and validates cases from `benchmarkDir`
 * 2. Prepares out-of-repo isolated `os.tmpdir()` git sandboxes with static blinding check
 * 3. Compiles & injects CAP profile into `with-skill` sandboxes (kept out of `git diff`)
 * 4. Runs real headless CLIs (or injected runner / dryRunMock)
 * 5. Runs 4-layer anti-fake-green grading (`fail_to_pass_regression`, Windows UTF-8/BOM, trigger, trajectory, Hook)
 * 6. Aggregates `Skill Lift`, `Majority@k`, `Pass^k`, `median/max`, `p50/p95`, and cost/latency alerts
 * 7. Applies outbound DLP scrubbing and optionally persists sanitized JSON run report
 */
export async function runEvalSuite(
  options: RunEvalSuiteOptions,
): Promise<EvalRunSummary> {
  const runId = `eval-${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`;
  const createdAt = new Date().toISOString();
  const tier: EvalSuiteTier = options.tier ?? 'custom';

  const allCases = await loadEvalCases(options.benchmarkDir);
  let selectedCases = allCases;
  if (options.caseIds && options.caseIds.length > 0) {
    selectedCases = allCases.filter((c) => options.caseIds!.includes(c.spec.id));
  } else if (options.tier === 'smoke') {
    const smokeCases = allCases.filter((c) => c.spec.tier === 'smoke');
    selectedCases = smokeCases.length > 0 ? smokeCases : allCases.slice(0, 3);
  } else if (options.tier === 'core') {
    selectedCases = allCases.filter(
      (c) => c.spec.tier === 'smoke' || c.spec.tier === 'core',
    );
  }

  const caseIds = selectedCases.map((c) => c.spec.id);
  const targets: TargetId[] =
    options.targets && options.targets.length > 0
      ? [...options.targets]
      : [...new Set(selectedCases.flatMap((c) => c.spec.matrix.targets))];

  options.onEvent?.({
    type: 'eval:run_started',
    timestamp: createdAt,
    runId,
    caseIds,
    targets,
  });

  const runner: CliRunnerFn =
    options.runnerOverride ??
    (options.dryRunMock ? buildDryRunMockRunner() : runHeadlessCli);

  const cells: EvalRunCell[] = [];

  for (const evalCase of selectedCases) {
    const caseTargets =
      options.targets && options.targets.length > 0
        ? options.targets
        : evalCase.spec.matrix.targets;
    const caseVariants: EvalVariant[] =
      options.variants && options.variants.length > 0
        ? options.variants
        : evalCase.spec.matrix.variants;
    const repeats = options.repeats ?? evalCase.spec.matrix.repeats;
    const timeoutSec = resolveEffectiveTimeoutSec(
      evalCase.spec.matrix.timeout_sec,
      options.timeoutSecOverride,
    );

    for (const target of caseTargets) {
      for (const variant of caseVariants) {
        const repeatResults: Array<{
          trace: NormalizedTrace;
          grade: Awaited<ReturnType<typeof gradeSingleTrace>>;
        }> = [];

        for (let repeatIndex = 0; repeatIndex < repeats; repeatIndex += 1) {
          const sandbox = await prepareSandbox({
            evalCase,
            target,
            variant,
            profileDir: options.profileDir,
            forbiddenParentDir: options.benchmarkDir,
          });

          try {
            const runRes = await runner({
              runId,
              caseId: evalCase.spec.id,
              target,
              variant,
              repeatIndex,
              sandbox,
              prompt: evalCase.promptText,
              timeoutSec,
              stripEnvHints: evalCase.spec.sandbox.strip_env_hints,
              dlpOptions: options.dlpOptions,
              codexEffort: options.codexEffort,
              codexSandboxMode: options.codexSandboxMode,
              codexBypassHookTrust:
                options.codexBypassHookTrust ??
                (variant === 'with-skill' &&
                  (evalCase.spec.hooks_under_test.length > 0 ||
                    sandbox.injectedFiles.some(
                      (f) => f.replace(/\\/g, '/') === '.codex/hooks.json',
                    ))),
              claudeMaxBudgetUsd: options.claudeMaxBudgetUsd,
              agyEffort: options.agyEffort,
              agyModel: options.agyModel,
              isolateNoSkillHome: options.isolateNoSkillHome,
              isolateCliHome: options.isolateCliHome,
              onTraceEvent: options.onEvent
                ? (ev) =>
                    options.onEvent!({
                      type: 'eval:trace_event',
                      timestamp: new Date().toISOString(),
                      runId,
                      caseId: evalCase.spec.id,
                      target,
                      variant,
                      repeatIndex,
                      event: ev,
                    })
                : undefined,
            });

            const diff = await collectSandboxDiff(
              sandbox.sandboxDir,
              sandbox.baseCommitSha,
              sandbox.injectedFiles,
              options.dlpOptions,
            );

            const grade = await gradeSingleTrace({
              spec: evalCase.spec,
              trace: runRes.trace,
              sandboxDir: sandbox.sandboxDir,
              baseCommitSha: sandbox.baseCommitSha,
              diff,
              variant,
            });

            repeatResults.push({
              trace: runRes.trace,
              grade,
            });
          } finally {
            if (!options.keepSandbox) {
              await cleanupSandbox(sandbox.sandboxDir);
            }
          }
        }

        const cell = buildEvalRunCell({
          caseId: evalCase.spec.id,
          target,
          variant,
          results: repeatResults,
        });
        cells.push(cell);

        if (options.onEvent) {
          const { traces: _traces, ...cellWithoutTraces } = cell;
          options.onEvent({
            type: 'eval:cell_complete',
            timestamp: new Date().toISOString(),
            runId,
            cell: cellWithoutTraces,
          });
        }
      }
    }
  }

  const finishedAt = new Date().toISOString();
  const summary = aggregateEvalRun({
    runId,
    createdAt,
    finishedAt,
    tier,
    targets,
    caseIds,
    cells,
    baselineSummary: options.baselineSummary,
  });

  if (options.runsDir) {
    await saveEvalRun(summary, options.runsDir, options.dlpOptions);
  }

  options.onEvent?.({
    type: 'eval:run_complete',
    timestamp: finishedAt,
    runId,
    status: summary.status,
    overallPassRate: summary.aggregate.overallPassRate,
  });

  return summary;
}
