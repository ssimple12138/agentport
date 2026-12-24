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
  const raw = await fs.readFile(filePath, 'utf8');
  return JSON.parse(raw) as EvalRunSummary;
}

export async function listSavedEvalRuns(
  runsDir: string,
): Promise<EvalRunSummary[]> {
  const absDir = path.resolve(runsDir);
  if (!(await pathExists(absDir))) return [];

  const entries = (await fs.readdir(absDir, { withFileTypes: true }))
    .filter((e) => e.isFile() && e.name.endsWith('.json'));

  const runs: EvalRunSummary[] = [];
  for (const entry of entries) {
    try {
      const raw = await fs.readFile(path.join(absDir, entry.name), 'utf8');
      const parsed = JSON.parse(raw) as EvalRunSummary;
      if (parsed && typeof parsed.runId === 'string') {
        runs.push(parsed);
      }
    } catch {
      // Skip malformed JSON snapshot
    }
  }

  return runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
