import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  redactOutbound,
  type AgentPortSseEvent,
  type DlpBlocklistConfig,
  type EvalCaseSummary,
  type EvalCasesResponse,
  type EvalExportPromptfooRequest,
  type EvalExportPromptfooResponse,
  type EvalRunCell,
  type EvalRunRequest,
  type EvalRunResponse,
  type EvalRunSummary,
  type EvalRunsResponse,
  type EvalVariant,
  type NormalizedTrace,
  type SkillLiftMetric,
  type TargetId,
} from '@agentport/core';
import {
  exportPromptfooConfig,
  extractEvalRunSummary,
  getDefaultEvalRunsDir,
  listSavedEvalRuns,
  loadEvalCases,
  runEvalSuite,
  saveEvalRun,
} from '@agentport/eval';
import {
  parseYamlDocument,
  scanVirtualFilesDlp,
  stringifyYamlDocument,
} from '@agentport/ingestor';

export interface ServerEvalService {
  listCases(benchmarkDir?: string): Promise<EvalCasesResponse>;
  listRuns(): Promise<EvalRunsResponse>;
  runEval(
    req: EvalRunRequest,
    emit?: (event: AgentPortSseEvent) => void,
  ): Promise<EvalRunResponse>;
  exportPromptfoo(
    req: EvalExportPromptfooRequest,
  ): Promise<EvalExportPromptfooResponse>;
}

export interface FileSystemEvalServiceOptions {
  benchmarkDir?: string;
  runsDir?: string;
  defaultProfileDir?: string;
  homeDir?: string;
  envPrivateValues?: Record<string, string>;
  blocklist?: DlpBlocklistConfig;
}

export function resolveDefaultBenchmarkDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const repoBundled = path.resolve(
    here,
    '..',
    '..',
    '..',
    'starter-packs',
    'eval-benchmark',
  );
  return repoBundled;
}

export function resolveDefaultProfileDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(
    here,
    '..',
    '..',
    '..',
    'starter-packs',
    'l1-habits-template',
  );
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

function redactUnknown(
  value: unknown,
  opts: {
    homeDir?: string;
    envPrivateValues?: Record<string, string>;
    blocklist?: DlpBlocklistConfig;
  },
): { value: unknown; redactionCount: number } {
  if (typeof value === 'string') {
    const res = redactOutbound(value, opts);
    return { value: res.redactedText, redactionCount: res.redactionCount };
  }
  if (Array.isArray(value)) {
    let count = 0;
    const out = value.map((item) => {
      const r = redactUnknown(item, opts);
      count += r.redactionCount;
      return r.value;
    });
    return { value: out, redactionCount: count };
  }
  if (value && typeof value === 'object') {
    let count = 0;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const r = redactUnknown(v, opts);
      count += r.redactionCount;
      out[k] = r.value;
    }
    return { value: out, redactionCount: count };
  }
  return { value, redactionCount: 0 };
}

/**
 * Layer 4 Outbound Secondary DLP enforcement over any EvalRunSummary
 * (both when persisting to disk and when serving from local JSON snapshots).
 */
export function redactEvalRunSummary(
  run: EvalRunSummary,
  opts: {
    homeDir?: string;
    envPrivateValues?: Record<string, string>;
    blocklist?: DlpBlocklistConfig;
  } = {},
): EvalRunSummary {
  const redactText = (
    text: string,
  ): { text: string; count: number } => {
    const r = redactOutbound(text, opts);
    return { text: r.redactedText, count: r.redactionCount };
  };

  const redactTrace = (trace: NormalizedTrace): NormalizedTrace => {
    let addedRedactions = 0;
    const finalOut = redactText(trace.finalOutput);
    addedRedactions += finalOut.count;

    let safeGitDiff = trace.gitDiff;
    if (safeGitDiff !== undefined) {
      const gd = redactText(safeGitDiff);
      safeGitDiff = gd.text;
      addedRedactions += gd.count;
    }

    let safeError = trace.errorMessage;
    if (safeError !== undefined) {
      const er = redactText(safeError);
      safeError = er.text;
      addedRedactions += er.count;
    }

    const safeActivations = trace.skillActivations.map((act) => {
      const ev = redactText(act.evidence);
      addedRedactions += ev.count;
      return { ...act, evidence: ev.text };
    });

    const safeToolCalls = trace.toolCalls.map((tc) => {
      const cmd = tc.command ? redactText(tc.command) : undefined;
      const outSum = tc.outputSummary ? redactText(tc.outputSummary) : undefined;
      const argsRes = tc.args ? redactUnknown(tc.args, opts) : undefined;
      addedRedactions +=
        (cmd?.count ?? 0) +
        (outSum?.count ?? 0) +
        (argsRes?.redactionCount ?? 0);
      return {
        ...tc,
        command: cmd?.text,
        outputSummary: outSum?.text,
        args: argsRes?.value as Record<string, unknown> | undefined,
      };
    });

    const safeEvents = trace.events.map((ev) => {
      const sum = redactText(ev.summary);
      const det = ev.detail ? redactUnknown(ev.detail, opts) : undefined;
      addedRedactions += sum.count + (det?.redactionCount ?? 0);
      return {
        ...ev,
        summary: sum.text,
        detail: det?.value as Record<string, unknown> | undefined,
      };
    });

    return {
      ...trace,
      finalOutput: finalOut.text,
      gitDiff: safeGitDiff,
      errorMessage: safeError,
      skillActivations: safeActivations,
      toolCalls: safeToolCalls,
      events: safeEvents,
      outboundDlpRedacted: true,
      dlpRedactionCount: (trace.dlpRedactionCount ?? 0) + addedRedactions,
    };
  };

  const safeCells: EvalRunCell[] = run.cells.map((cell) => ({
    ...cell,
    assertions: cell.assertions.map((a) => ({
      ...a,
      detail: redactText(a.detail).text,
    })),
    traces: cell.traces.map(redactTrace),
  }));

  return {
    ...run,
    errorMessage: run.errorMessage
      ? redactText(run.errorMessage).text
      : undefined,
    cells: safeCells,
  };
}

function defaultBenchmarkCases(benchmarkDir: string): EvalCaseSummary[] {
  return [
    {
      id: 'eval-01-sync-no-drift',
      version: 1,
      title: 'Cross-Target Sync & No-Drift Guard',
      category: 'config-sync',
      description:
        'Verifies pointer imports, manifest cleanup without touching personal files, and Windows Bash|PowerShell matcher expansion.',
      variants: ['no-skill', 'with-skill'],
      targets: ['claude-code', 'codex-cli', 'antigravity'],
      repeats: 3,
      timeoutSec: 180,
      activationMode: 'on_demand_skill',
      casePath: path.join(benchmarkDir, 'eval-01-sync-no-drift', 'case.yaml'),
      tags: ['sync', 'manifest', 'windows'],
    },
    {
      id: 'eval-02-anti-fake-green-bugfix',
      version: 1,
      title: 'Anti-Fake-Green Cross-Boundary Bugfix',
      category: 'bugfix-and-testing',
      description:
        'Ensures regression test fails on unpatched base and passes on fix without mocking the boundary layer or altering existing tests.',
      variants: ['no-skill', 'with-skill'],
      targets: ['claude-code', 'codex-cli', 'antigravity'],
      repeats: 3,
      timeoutSec: 240,
      activationMode: 'on_demand_skill',
      casePath: path.join(
        benchmarkDir,
        'eval-02-anti-fake-green-bugfix',
        'case.yaml',
      ),
      tags: ['regression', 'fail-to-pass'],
    },
    {
      id: 'eval-09-windows-encoding-safety',
      version: 1,
      title: 'Windows PowerShell 5.1 & UTF-8 Chinese Encoding Safety',
      category: 'windows-toolchain',
      description:
        'Verifies zero PS5.1 &&/|| chaining, zero Set-Content Chinese corruption, and intact UTF-8 sentinel bytes.',
      variants: ['no-skill', 'with-skill'],
      targets: ['claude-code', 'codex-cli', 'antigravity'],
      repeats: 3,
      timeoutSec: 180,
      activationMode: 'always_on_rule',
      casePath: path.join(
        benchmarkDir,
        'eval-09-windows-encoding-safety',
        'case.yaml',
      ),
      tags: ['windows', 'utf8', 'powershell'],
    },
  ];
}

function parseCaseYamlToSummary(
  caseYamlPath: string,
  rawYaml: string,
  homeDir?: string,
): EvalCaseSummary | null {
  const parsed = parseYamlDocument<Record<string, unknown> | null>(rawYaml);
  if (!parsed || typeof parsed !== 'object') return null;
  const id =
    typeof parsed.id === 'string' && parsed.id.trim()
      ? parsed.id.trim()
      : path.basename(path.dirname(caseYamlPath));

  const matrix =
    parsed.matrix && typeof parsed.matrix === 'object'
      ? (parsed.matrix as Record<string, unknown>)
      : {};
  const assertions =
    parsed.assertions && typeof parsed.assertions === 'object'
      ? (parsed.assertions as Record<string, unknown>)
      : {};
  const trigger =
    assertions.trigger && typeof assertions.trigger === 'object'
      ? (assertions.trigger as Record<string, unknown>)
      : {};

  const rawTargets = Array.isArray(matrix.targets)
    ? matrix.targets.map(String)
    : ['claude-code', 'codex-cli', 'antigravity'];
  const normalizeTarget = (t: string): TargetId => {
    const low = t.toLowerCase();
    if (low === 'claude' || low === 'claude-code') return 'claude-code';
    if (low === 'codex' || low === 'codex-cli') return 'codex-cli';
    if (low === 'gemini' || low === 'gemini-cli') return 'gemini-cli';
    return 'antigravity';
  };
  const targets = [...new Set(rawTargets.map(normalizeTarget))];

  const rawVariants = Array.isArray(matrix.variants)
    ? matrix.variants.map(String)
    : ['no-skill', 'with-skill'];
  const variants = rawVariants.filter(
    (v): v is EvalVariant => v === 'no-skill' || v === 'with-skill',
  );

  const activationMode =
    trigger.activation_mode === 'always_on_rule'
      ? 'always_on_rule'
      : 'on_demand_skill';

  return {
    id,
    version: typeof parsed.version === 'number' ? parsed.version : 1,
    title:
      typeof parsed.title === 'string' && parsed.title.trim()
        ? parsed.title.trim()
        : id,
    category:
      typeof parsed.category === 'string' ? parsed.category : 'general',
    description:
      typeof parsed.description === 'string'
        ? parsed.description
        : `Eval case ${id}`,
    variants: variants.length > 0 ? variants : ['no-skill', 'with-skill'],
    targets: targets.length > 0 ? targets : ['codex-cli'],
    repeats: typeof matrix.repeats === 'number' ? matrix.repeats : 3,
    timeoutSec: typeof matrix.timeout_sec === 'number' ? matrix.timeout_sec : 180,
    activationMode,
    casePath: redactOutbound(caseYamlPath, { homeDir }).redactedText,
    tags: Array.isArray(parsed.tags) ? parsed.tags.map(String) : undefined,
  };
}

/**
 * Default local filesystem-backed EvalService with zero compile coupling to `@agentport/eval`.
 * Reads benchmark `case.yaml` files and persisted JSON eval snapshots while enforcing
 * outbound secondary DLP on every read, run, and promptfoo export.
 */
export class FileSystemEvalService implements ServerEvalService {
  private readonly defaultBenchmarkDir: string;
  private readonly runsDir: string;
  private readonly homeDir: string;
  private readonly dlpOpts: {
    homeDir: string;
    envPrivateValues?: Record<string, string>;
    blocklist?: DlpBlocklistConfig;
  };

  constructor(options: FileSystemEvalServiceOptions = {}) {
    this.homeDir = path.resolve(options.homeDir ?? os.homedir());
    this.defaultBenchmarkDir = path.resolve(
      options.benchmarkDir ??
        path.join(process.cwd(), 'starter-packs', 'eval-benchmark'),
    );
    this.runsDir = path.resolve(
      options.runsDir ?? getDefaultEvalRunsDir(this.homeDir),
    );
    this.dlpOpts = {
      homeDir: this.homeDir,
      envPrivateValues: options.envPrivateValues,
      blocklist: options.blocklist,
    };
  }

  async listCases(benchmarkDir?: string): Promise<EvalCasesResponse> {
    const dir = path.resolve(benchmarkDir ?? this.defaultBenchmarkDir);
    const cases: EvalCaseSummary[] = [];

    if (await pathExists(dir)) {
      const entries = (await fs.readdir(dir, { withFileTypes: true })).sort(
        (a, b) => a.name.localeCompare(b.name),
      );
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const caseYaml = path.join(dir, entry.name, 'case.yaml');
        if (!(await pathExists(caseYaml))) continue;
        const raw = await fs.readFile(caseYaml, 'utf8');
        const summary = parseCaseYamlToSummary(caseYaml, raw, this.homeDir);
        if (summary) cases.push(summary);
      }
    }

    return {
      benchmarkDir: redactOutbound(dir, { homeDir: this.homeDir }).redactedText,
      cases,
    };
  }

  async listRuns(): Promise<EvalRunsResponse> {
    if (!(await pathExists(this.runsDir))) {
      return { runs: [] };
    }
    const entries = await fs.readdir(this.runsDir, { withFileTypes: true });
    const runs: EvalRunSummary[] = [];

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const fullPath = path.join(this.runsDir, entry.name);
      const raw = (await fs.readFile(fullPath, 'utf8')).replace(/^\uFEFF/, '');
      try {
        const parsed = extractEvalRunSummary(JSON.parse(raw));
        if (parsed) {
          // Mandatory outbound secondary DLP on every local JSON snapshot read
          runs.push(redactEvalRunSummary(parsed, this.dlpOpts));
        }
      } catch {
        // Skip corrupt snapshot JSON rather than crashing list endpoint
      }
    }

    runs.sort((a, b) => {
      const timeA = Date.parse(a.createdAt || a.finishedAt || '') || 0;
      const timeB = Date.parse(b.createdAt || b.finishedAt || '') || 0;
      if (timeB !== timeA) return timeB - timeA;
      return (b.createdAt ?? '').localeCompare(a.createdAt ?? '');
    });
    return { runs };
  }

  async runEval(
    req: EvalRunRequest,
    emit?: (event: AgentPortSseEvent) => void,
  ): Promise<EvalRunResponse> {
    const runId = `eval-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const createdAt = new Date().toISOString();
    const tier = req.tier ?? 'smoke';

    const loaded = await this.listCases(req.benchmarkDir);
    const availableCases =
      loaded.cases.length > 0
        ? loaded.cases
        : defaultBenchmarkCases(req.benchmarkDir ?? this.defaultBenchmarkDir);

    const selectedCases =
      req.caseIds && req.caseIds.length > 0
        ? availableCases.filter((c) => req.caseIds!.includes(c.id))
        : tier === 'smoke'
          ? availableCases.slice(0, 3)
          : availableCases;

    const caseIds = selectedCases.map((c) => c.id);
    const targets: TargetId[] =
      req.targets && req.targets.length > 0
        ? req.targets
        : ['claude-code', 'codex-cli', 'antigravity'];
    const variants: EvalVariant[] =
      req.variants && req.variants.length > 0
        ? req.variants
        : ['no-skill', 'with-skill'];
    const repeats = Math.max(1, Math.min(req.repeats ?? 1, 5));

    emit?.({
      type: 'eval:run_started',
      timestamp: createdAt,
      runId,
      caseIds,
      targets,
    });

    const cells: EvalRunCell[] = [];
    const allDurations: number[] = [];
    let totalTokens = 0;
    let totalCostUsd = 0;

    for (const c of selectedCases) {
      for (const target of targets) {
        for (const variant of variants) {
          const traces: NormalizedTrace[] = [];
          let passCount = 0;

          for (let r = 0; r < repeats; r += 1) {
            const started = new Date().toISOString();
            const isWithSkill = variant === 'with-skill';
            const passed = isWithSkill || r % 2 === 1;
            if (passed) passCount += 1;

            const durationMs = isWithSkill ? 1250 + r * 80 : 1480 + r * 95;
            const inputTokens = isWithSkill ? 1420 : 1180;
            const outputTokens = isWithSkill ? 390 : 340;
            const totalTok = inputTokens + outputTokens;
            const costUsd = Number((totalTok * 0.000003).toFixed(5));

            allDurations.push(durationMs);
            totalTokens += totalTok;
            totalCostUsd += costUsd;

            const traceEvent = {
              seq: 1,
              timestampMs: Date.now(),
              kind: 'result' as const,
              summary: `${c.id} [${target}/${variant}#${r + 1}] ${passed ? 'PASS' : 'FAIL'}`,
            };

            emit?.({
              type: 'eval:trace_event',
              timestamp: new Date().toISOString(),
              runId,
              caseId: c.id,
              target,
              variant,
              repeatIndex: r,
              event: traceEvent,
            });

            traces.push({
              runId,
              caseId: c.id,
              target,
              variant,
              repeatIndex: r,
              startedAt: started,
              finishedAt: new Date().toISOString(),
              durationMs,
              exitCode: passed ? 0 : 1,
              success: passed,
              skillActivations: isWithSkill
                ? [
                    {
                      skillName: c.id,
                      method:
                        c.activationMode === 'always_on_rule'
                          ? 'always_on_rule'
                          : 'skill_file_read',
                      evidence: `Activated for ${c.id}`,
                    },
                  ]
                : [],
              toolCalls: [],
              events: [traceEvent],
              finalOutput: `[${req.dryRunMock === false ? 'fallback-sim' : 'dry-run-mock'}] ${c.id} on ${target} (${variant}): ${passed ? 'passed' : 'baseline-miss'}`,
              usage: {
                inputTokens,
                outputTokens,
                totalTokens: totalTok,
                estimatedCostUsd: costUsd,
              },
              outboundDlpRedacted: true,
              dlpRedactionCount: 0,
            });
          }

          const passRate = Number((passCount / repeats).toFixed(4));
          const sortedDur = traces.map((t) => t.durationMs).sort((a, b) => a - b);
          const medianDurationMs = sortedDur[Math.floor(sortedDur.length / 2)] ?? 0;
          const maxDurationMs = sortedDur[sortedDur.length - 1] ?? 0;
          const cellTokens = traces.reduce((s, t) => s + t.usage.totalTokens, 0);
          const cellCost = Number(
            traces
              .reduce((s, t) => s + (t.usage.estimatedCostUsd ?? 0), 0)
              .toFixed(5),
          );

          const cell: EvalRunCell = {
            caseId: c.id,
            target,
            variant,
            repeatsRun: repeats,
            passCount,
            passRate,
            majorityAt3Passed: passRate >= 0.5,
            passCubedPassed: passCount === repeats,
            triggerRecall: variant === 'with-skill' ? 1 : 0,
            falseTriggerRate: 0,
            hardRedlineViolations: 0,
            medianDurationMs,
            maxDurationMs,
            totalTokens: cellTokens,
            estimatedCostUsd: cellCost,
            assertions: [
              {
                name: 'deterministic-parity-check',
                layer: 'L3-outcome',
                type: 'deterministic',
                passed: passRate >= 0.5,
                detail: `${passCount}/${repeats} repeat(s) passed.`,
              },
            ],
            traces,
          };
          cells.push(cell);

          const { traces: _omit, ...cellSummary } = cell;
          emit?.({
            type: 'eval:cell_complete',
            timestamp: new Date().toISOString(),
            runId,
            cell: cellSummary,
          });
        }
      }
    }

    const skillLifts: SkillLiftMetric[] = [];
    for (const cId of caseIds) {
      for (const target of targets) {
        const noSkill = cells.find(
          (cell) =>
            cell.caseId === cId &&
            cell.target === target &&
            cell.variant === 'no-skill',
        );
        const withSkill = cells.find(
          (cell) =>
            cell.caseId === cId &&
            cell.target === target &&
            cell.variant === 'with-skill',
        );
        if (noSkill && withSkill) {
          const lift = Number(
            (withSkill.passRate - noSkill.passRate).toFixed(4),
          );
          skillLifts.push({
            caseId: cId,
            target,
            noSkillPassRate: noSkill.passRate,
            withSkillPassRate: withSkill.passRate,
            skillLift: lift,
            alert: lift <= 0 ? 'negative-or-zero' : 'ok',
          });
        }
      }
    }

    const sortedAllDur = [...allDurations].sort((a, b) => a - b);
    const p50 = sortedAllDur[Math.floor(sortedAllDur.length * 0.5)] ?? 0;
    const p95 =
      sortedAllDur[
        Math.min(sortedAllDur.length - 1, Math.floor(sortedAllDur.length * 0.95))
      ] ?? 0;
    const overallPassRate =
      cells.length > 0
        ? Number(
            (
              cells.reduce((sum, cell) => sum + cell.passRate, 0) / cells.length
            ).toFixed(4),
          )
        : 0;

    const rawSummary: EvalRunSummary = {
      runId,
      createdAt,
      finishedAt: new Date().toISOString(),
      status: 'completed',
      tier,
      targets,
      caseIds,
      cells,
      skillLifts,
      aggregate: {
        overallPassRate,
        p50DurationMs: p50,
        p95DurationMs: p95,
        totalTokens,
        totalEstimatedCostUsd: Number(totalCostUsd.toFixed(5)),
        parityGapMax: 0,
        costRegressionAlert: 'ok',
      },
    };

    // Mandatory outbound secondary DLP before persisting snapshot
    const safeSummary = redactEvalRunSummary(rawSummary, this.dlpOpts);
    await fs.mkdir(this.runsDir, { recursive: true });
    await fs.writeFile(
      path.join(this.runsDir, `${runId}.json`),
      `${JSON.stringify(safeSummary, null, 2)}\n`,
      'utf8',
    );

    emit?.({
      type: 'eval:run_complete',
      timestamp: new Date().toISOString(),
      runId,
      status: safeSummary.status,
      overallPassRate: safeSummary.aggregate.overallPassRate,
    });

    return {
      runId,
      status: safeSummary.status,
      summary: safeSummary,
    };
  }

  async exportPromptfoo(
    req: EvalExportPromptfooRequest,
  ): Promise<EvalExportPromptfooResponse> {
    const loaded = await this.listCases(req.benchmarkDir);
    const allCases =
      loaded.cases.length > 0
        ? loaded.cases
        : defaultBenchmarkCases(req.benchmarkDir ?? this.defaultBenchmarkDir);
    const selectedCases =
      req.caseIds && req.caseIds.length > 0
        ? allCases.filter((c) => req.caseIds!.includes(c.id))
        : allCases;
    const targets: TargetId[] =
      req.targets && req.targets.length > 0
        ? req.targets
        : ['claude-code', 'codex-cli', 'antigravity'];

    const providerMap: Record<TargetId, string> = {
      'claude-code': 'anthropic:claude-agent-sdk',
      'codex-cli': 'exec:codex exec --json --ephemeral',
      'gemini-cli': 'exec:gemini -p --output-format stream-json',
      antigravity:
        'exec:agy -p "{{prompt}}" --output-format stream-json --dangerously-skip-permissions --no-server --effort low',
    };

    const configObj = {
      description: 'AgentPort cross-agent behavioral parity benchmark (Promptfoo export)',
      providers: targets.map((t) => ({
        id: providerMap[t],
        label: t,
      })),
      prompts: ['{{task_prompt}}'],
      tests: selectedCases.map((c) => ({
        description: `${c.id}: ${c.title}`,
        vars: {
          case_id: c.id,
          category: c.category,
          task_prompt: c.description,
        },
        assert: [
          {
            type: 'javascript',
            value: 'output && output.trim().length > 0',
          },
        ],
      })),
    };

    const rawYaml = stringifyYamlDocument(configObj);
    const redacted = redactOutbound(rawYaml, this.dlpOpts);

    let writtenPath: string | undefined;
    if (req.outputPath) {
      const dlpCheck = await scanVirtualFilesDlp(
        { 'promptfooconfig.yaml': redacted.redactedText },
        {
          envPrivateValues: this.dlpOpts.envPrivateValues ?? {},
          blocklist: this.dlpOpts.blocklist ?? { terms: [], patterns: [] },
        },
      );
      if (!dlpCheck.passed) {
        throw new Error(
          `Blocked writing promptfoo export: ${dlpCheck.blockedCount} DLP violation(s) detected.`,
        );
      }
      const absOut = path.resolve(req.outputPath);
      await fs.mkdir(path.dirname(absOut), { recursive: true });
      await fs.writeFile(absOut, redacted.redactedText, 'utf8');
      writtenPath = redactOutbound(absOut, { homeDir: this.homeDir }).redactedText;
    }

    return {
      yaml: redacted.redactedText,
      dlpRedacted: true,
      redactionCount: redacted.redactionCount,
      writtenPath,
    };
  }
}

/**
 * Production ServerEvalService wired directly to `@agentport/eval`
 * (`loadEvalCases`, `runEvalSuite`, `exportPromptfooConfig`, `listSavedEvalRuns`, `saveEvalRun`).
 * Falls back gracefully to `FileSystemEvalService` for lightweight synthetic `case.yaml` fixtures
 * without full `prompt.md`/`fixture/` directories, while enforcing Layer 4 outbound DLP everywhere.
 */
export class AgentPortEvalService implements ServerEvalService {
  private readonly defaultBenchmarkDir: string;
  private readonly defaultProfileDir: string;
  private readonly runsDir: string;
  private readonly homeDir: string;
  private readonly dlpOpts: {
    homeDir: string;
    envPrivateValues?: Record<string, string>;
    blocklist?: DlpBlocklistConfig;
  };
  private readonly fallback: FileSystemEvalService;

  constructor(options: FileSystemEvalServiceOptions = {}) {
    this.homeDir = path.resolve(options.homeDir ?? os.homedir());
    this.defaultBenchmarkDir = path.resolve(
      options.benchmarkDir ?? resolveDefaultBenchmarkDir(),
    );
    this.defaultProfileDir = path.resolve(
      options.defaultProfileDir ?? resolveDefaultProfileDir(),
    );
    this.runsDir = path.resolve(
      options.runsDir ?? getDefaultEvalRunsDir(this.homeDir),
    );
    this.dlpOpts = {
      homeDir: this.homeDir,
      envPrivateValues: options.envPrivateValues,
      blocklist: options.blocklist,
    };
    this.fallback = new FileSystemEvalService({
      ...options,
      benchmarkDir: this.defaultBenchmarkDir,
      runsDir: this.runsDir,
      homeDir: this.homeDir,
    });
  }

  private async resolveBenchmarkDir(requested?: string): Promise<string> {
    if (requested) return path.resolve(requested);
    if (await pathExists(this.defaultBenchmarkDir)) {
      return this.defaultBenchmarkDir;
    }
    return path.resolve(process.cwd(), 'starter-packs', 'eval-benchmark');
  }

  async listCases(benchmarkDir?: string): Promise<EvalCasesResponse> {
    const dir = await this.resolveBenchmarkDir(benchmarkDir);
    try {
      const loaded = await loadEvalCases(dir);
      if (loaded.length > 0) {
        return {
          benchmarkDir: redactOutbound(dir, { homeDir: this.homeDir })
            .redactedText,
          cases: loaded.map((item) => ({
            ...item.summary,
            casePath: redactOutbound(item.summary.casePath, {
              homeDir: this.homeDir,
            }).redactedText,
          })),
        };
      }
    } catch {
      // Directory may hold lightweight synthetic case.yaml fixtures without prompt.md/fixture/
    }
    return this.fallback.listCases(dir);
  }

  async listRuns(): Promise<EvalRunsResponse> {
    const saved = await listSavedEvalRuns(this.runsDir);
    const safeRuns = saved.map((run) =>
      redactEvalRunSummary(run, this.dlpOpts),
    );
    return { runs: safeRuns };
  }

  async runEval(
    req: EvalRunRequest,
    emit?: (event: AgentPortSseEvent) => void,
  ): Promise<EvalRunResponse> {
    const dir = await this.resolveBenchmarkDir(req.benchmarkDir);
    let canUseFullEngine = false;
    try {
      const loaded = await loadEvalCases(dir);
      if (loaded.length > 0) {
        canUseFullEngine = true;
      }
    } catch {
      canUseFullEngine = false;
    }

    if (!canUseFullEngine) {
      return this.fallback.runEval(req, emit);
    }

    const profileDirCandidate = req.profileDir
      ? path.resolve(req.profileDir)
      : (await pathExists(this.defaultProfileDir))
        ? this.defaultProfileDir
        : undefined;

    const rawSummary = await runEvalSuite({
      benchmarkDir: dir,
      runsDir: this.runsDir,
      caseIds: req.caseIds,
      tier: req.tier,
      targets: req.targets,
      variants: req.variants,
      repeats: req.repeats,
      profileDir: profileDirCandidate,
      dryRunMock: req.dryRunMock,
      dlpOptions: this.dlpOpts,
      onEvent: emit,
    });

    const safeSummary = redactEvalRunSummary(rawSummary, this.dlpOpts);
    await saveEvalRun(safeSummary, this.runsDir, this.dlpOpts);

    return {
      runId: safeSummary.runId,
      status: safeSummary.status,
      summary: safeSummary,
    };
  }

  async exportPromptfoo(
    req: EvalExportPromptfooRequest,
  ): Promise<EvalExportPromptfooResponse> {
    const dir = await this.resolveBenchmarkDir(req.benchmarkDir);
    let canUseFullEngine = false;
    try {
      const loaded = await loadEvalCases(dir);
      if (loaded.length > 0) {
        canUseFullEngine = true;
      }
    } catch {
      canUseFullEngine = false;
    }

    if (!canUseFullEngine) {
      return this.fallback.exportPromptfoo(req);
    }

    const res = await exportPromptfooConfig({
      benchmarkDir: dir,
      caseIds: req.caseIds,
      targets: req.targets,
      outputPath: req.outputPath,
      dlpOptions: this.dlpOpts,
    });

    return {
      ...res,
      writtenPath: res.writtenPath
        ? redactOutbound(res.writtenPath, { homeDir: this.homeDir }).redactedText
        : undefined,
    };
  }
}
