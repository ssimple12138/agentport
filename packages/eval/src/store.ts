import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import {
  redactOutbound,
  type EvalRunSummary,
  type RedactOutboundOptions,
} from '@agentport/core';
import {
  EvalCaseSchema,
  toEvalCaseSummary,
  type LoadedEvalCase,
} from './case-schema.js';

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

export async function loadEvalCase(caseDir: string): Promise<LoadedEvalCase> {
  const absDir = path.resolve(caseDir);
  const casePath = path.join(absDir, 'case.yaml');
  if (!(await pathExists(casePath))) {
    throw new Error(`Missing case.yaml in eval case directory: ${absDir}`);
  }

  const rawYaml = await fs.readFile(casePath, 'utf8');
  const spec = EvalCaseSchema.parse(YAML.parse(rawYaml));

  let promptText: string;
  if (spec.prompt.inline) {
    promptText = spec.prompt.inline;
  } else {
    const promptPath = path.resolve(absDir, spec.prompt.file ?? './prompt.md');
    promptText = await fs.readFile(promptPath, 'utf8');
  }

  let rubricText: string | undefined;
  if (spec.assertions.judge?.rubric_file) {
    const rubricPath = path.resolve(absDir, spec.assertions.judge.rubric_file);
    if (await pathExists(rubricPath)) {
      rubricText = await fs.readFile(rubricPath, 'utf8');
    }
  } else {
    const defaultRubricPath = path.join(absDir, 'rubric.md');
    if (await pathExists(defaultRubricPath)) {
      rubricText = await fs.readFile(defaultRubricPath, 'utf8');
    }
  }

  const fixtureDir = path.resolve(absDir, spec.sandbox.fixture);

  return {
    spec,
    caseDir: absDir,
    casePath,
    fixtureDir,
    promptText: promptText.replace(/^\uFEFF/, ''),
    rubricText: rubricText?.replace(/^\uFEFF/, ''),
    summary: toEvalCaseSummary(spec, casePath),
  };
}

export async function loadEvalCases(
  benchmarkDir: string,
): Promise<LoadedEvalCase[]> {
  const absRoot = path.resolve(benchmarkDir);
  if (!(await pathExists(absRoot))) {
    return [];
  }

  const entries = (await fs.readdir(absRoot, { withFileTypes: true }))
    .filter((e) => e.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));

  const loaded: LoadedEvalCase[] = [];
  for (const entry of entries) {
    const subDir = path.join(absRoot, entry.name);
    if (await pathExists(path.join(subDir, 'case.yaml'))) {
      loaded.push(await loadEvalCase(subDir));
    }
  }

  return loaded;
}

export function getDefaultEvalRunsDir(homeDir = os.homedir()): string {
  return path.join(homeDir, '.agentport', 'eval-runs');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Extracts and normalizes an `EvalRunSummary` from either a direct `EvalRunSummary`
 * JSON object or a wrapped comparison report `{ summary: EvalRunSummary }`.
 */
export function extractEvalRunSummary(raw: unknown): EvalRunSummary | null {
  if (!isRecord(raw)) return null;

  const candidate: Record<string, unknown> | null =
    typeof raw.runId === 'string' && Array.isArray(raw.cells)
      ? raw
      : isRecord(raw.summary) &&
          typeof raw.summary.runId === 'string' &&
          Array.isArray(raw.summary.cells)
        ? raw.summary
        : null;

  if (!candidate) return null;

  const cells = candidate.cells as EvalRunSummary['cells'];
  const targets =
    Array.isArray(candidate.targets) && candidate.targets.length > 0
      ? (candidate.targets as EvalRunSummary['targets'])
      : ([...new Set(cells.map((c) => c.target))] as EvalRunSummary['targets']);
  const caseIds =
    Array.isArray(candidate.caseIds) && candidate.caseIds.length > 0
      ? (candidate.caseIds as string[])
      : [...new Set(cells.map((c) => c.caseId))];
  const skillLifts = Array.isArray(candidate.skillLifts)
    ? (candidate.skillLifts as EvalRunSummary['skillLifts'])
    : [];

  const aggRaw = isRecord(candidate.aggregate) ? candidate.aggregate : null;
  const totalTokens =
    typeof aggRaw?.totalTokens === 'number'
      ? aggRaw.totalTokens
      : cells.reduce((s, c) => s + (c.totalTokens ?? 0), 0);
  const totalEstimatedCostUsd =
    typeof aggRaw?.totalEstimatedCostUsd === 'number'
      ? aggRaw.totalEstimatedCostUsd
      : Number(
          cells.reduce((s, c) => s + (c.estimatedCostUsd ?? 0), 0).toFixed(6),
        );
  const overallPassRate =
    typeof aggRaw?.overallPassRate === 'number'
      ? aggRaw.overallPassRate
      : cells.length > 0
        ? Number(
            (
              cells.reduce((s, c) => s + (c.passRate ?? 0), 0) / cells.length
            ).toFixed(4),
          )
        : 0;
  const durations = cells
    .map((c) => c.medianDurationMs ?? 0)
    .sort((a, b) => a - b);
  const p50DurationMs =
    typeof aggRaw?.p50DurationMs === 'number'
      ? aggRaw.p50DurationMs
      : (durations[Math.floor(durations.length * 0.5)] ?? 0);
  const p95DurationMs =
    typeof aggRaw?.p95DurationMs === 'number'
      ? aggRaw.p95DurationMs
      : (durations[
          Math.min(durations.length - 1, Math.floor(durations.length * 0.95))
        ] ?? 0);

  return {
    runId: String(candidate.runId),
    createdAt:
      typeof candidate.createdAt === 'string' && candidate.createdAt.trim()
        ? candidate.createdAt
        : typeof candidate.finishedAt === 'string'
          ? candidate.finishedAt
          : '',
    finishedAt:
      typeof candidate.finishedAt === 'string' ? candidate.finishedAt : undefined,
    status:
      candidate.status === 'queued' ||
      candidate.status === 'running' ||
      candidate.status === 'completed' ||
      candidate.status === 'failed'
        ? candidate.status
        : 'completed',
    tier:
      candidate.tier === 'smoke' ||
      candidate.tier === 'core' ||
      candidate.tier === 'full' ||
      candidate.tier === 'custom'
        ? candidate.tier
        : 'custom',
    targets,
    caseIds,
    cells,
    skillLifts,
    aggregate: {
      overallPassRate,
      p50DurationMs,
      p95DurationMs,
      totalTokens,
      totalEstimatedCostUsd,
      parityGapMax:
        typeof aggRaw?.parityGapMax === 'number' ? aggRaw.parityGapMax : 0,
      costRegressionAlert:
        aggRaw?.costRegressionAlert === 'warn' ||
        aggRaw?.costRegressionAlert === 'block'
          ? aggRaw.costRegressionAlert
          : 'ok',
    },
    errorMessage:
      typeof candidate.errorMessage === 'string'
        ? candidate.errorMessage
        : undefined,
  };
}

/**
 * Persists an `EvalRunSummary` as JSON after passing the full serialized payload
 * through Layer 4 outbound DLP redaction.
 */
export async function saveEvalRun(
  summary: EvalRunSummary,
  runsDir: string,
  dlpOptions: RedactOutboundOptions = {},
): Promise<{ filePath: string; redactionCount: number }> {
  const absDir = path.resolve(runsDir);
  await fs.mkdir(absDir, { recursive: true });
  const safeId = summary.runId.replace(/[^a-zA-Z0-9._-]/g, '_');
  const filePath = path.join(absDir, `${safeId}.json`);

  const rawJson = `${JSON.stringify(summary, null, 2)}\n`;
  const redacted = redactOutbound(rawJson, {
    ...dlpOptions,
    homeDir: dlpOptions.homeDir ?? os.homedir(),
  });

  await fs.writeFile(filePath, redacted.redactedText, 'utf8');
  return {
    filePath,
    redactionCount: redacted.redactionCount,
  };
}

export async function loadEvalRun(
  runId: string,
  runsDir: string,
): Promise<EvalRunSummary | null> {
  const safeId = runId.replace(/[^a-zA-Z0-9._-]/g, '_');
  const filePath = path.join(path.resolve(runsDir), `${safeId}.json`);
  if (!(await pathExists(filePath))) return null;
  const raw = (await fs.readFile(filePath, 'utf8')).replace(/^\uFEFF/, '');
  return extractEvalRunSummary(JSON.parse(raw));
}

export async function listSavedEvalRuns(
  runsDir: string,
): Promise<EvalRunSummary[]> {
  const absDir = path.resolve(runsDir);
  if (!(await pathExists(absDir))) return [];

  const entries = (await fs.readdir(absDir, { withFileTypes: true })).filter(
    (e) => e.isFile() && e.name.endsWith('.json'),
  );

  const runs: EvalRunSummary[] = [];
  for (const entry of entries) {
    try {
      const raw = (
        await fs.readFile(path.join(absDir, entry.name), 'utf8')
      ).replace(/^\uFEFF/, '');
      const parsed = extractEvalRunSummary(JSON.parse(raw));
      if (parsed) {
        runs.push(parsed);
      }
    } catch {
      // Skip malformed JSON snapshot
    }
  }

  return runs.sort((a, b) => {
    const timeA = Date.parse(a.createdAt || a.finishedAt || '') || 0;
    const timeB = Date.parse(b.createdAt || b.finishedAt || '') || 0;
    if (timeB !== timeA) return timeB - timeA;
    return (b.createdAt ?? '').localeCompare(a.createdAt ?? '');
  });
}
