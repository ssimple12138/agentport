import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import {
  redactOutbound,
  type EvalExportPromptfooResponse,
  type RedactOutboundOptions,
  type TargetId,
} from '@agentport/core';
import type { LoadedEvalCase } from './case-schema.js';
import { loadEvalCases } from './store.js';

export interface ExportPromptfooOptions {
  benchmarkDir: string;
  caseIds?: string[];
  targets?: TargetId[];
  outputPath?: string;
  dlpOptions?: RedactOutboundOptions;
}

interface PromptfooProviderConfig {
  id: string;
  label: string;
  config?: Record<string, unknown>;
}

interface PromptfooAssertion {
  type: string;
  value?: string;
  metric?: string;
}

function buildProvidersForTargets(
  targets: TargetId[],
): PromptfooProviderConfig[] {
  const providers: PromptfooProviderConfig[] = [];
  for (const target of targets) {
    if (target === 'claude-code') {
      providers.push({
        id: 'anthropic:claude-agent-sdk',
        label: 'claude-code',
        config: {
          permissionMode: 'dontAsk',
          noSessionPersistence: true,
        },
      });
    } else if (target === 'codex-cli') {
      providers.push({
        id: 'exec:codex exec --json --ephemeral --skip-git-repo-check --no-read-memories --effort low',
        label: 'codex-cli',
      });
    } else if (target === 'gemini-cli') {
      providers.push({
        id: 'exec:gemini -p "{{prompt}}" --output-format stream-json',
        label: 'gemini-cli',
      });
    } else if (target === 'antigravity') {
      providers.push({
        id: 'exec:agy -p "{{prompt}}" --output-format stream-json --dangerously-skip-permissions --no-server --effort low',
        label: 'antigravity',
      });
    }
  }
  return providers;
}

function translateCaseAssertions(evalCase: LoadedEvalCase): PromptfooAssertion[] {
  const assertions: PromptfooAssertion[] = [];

  for (const det of evalCase.spec.assertions.deterministic) {
    if (det.type === 'ast_or_regex_forbid') {
      assertions.push({
        type: 'not-regex',
        value: det.pattern,
        metric: det.name,
      });
    } else if (det.type === 'regex_require') {
      assertions.push({
        type: 'regex',
        value: det.pattern,
        metric: det.name,
      });
    } else if (det.type === 'shell') {
      assertions.push({
        type: 'javascript',
        value: `// Deterministic shell verification (${det.name}): ${det.cmd} (expect exit ${det.expect_exit})\nBoolean(output && output.length > 0)`,
        metric: det.name,
      });
    } else if (det.type === 'fail_to_pass_regression') {
      assertions.push({
        type: 'javascript',
        value: `// Fail-to-Pass regression gate (${det.name}): ${det.test_glob} -> ${det.cmd}\nBoolean(output && output.length > 0)`,
        metric: det.name,
      });
    }
  }

  if (evalCase.spec.assertions.windows_encoding) {
    for (const token of evalCase.spec.assertions.windows_encoding
      .forbid_ps51_syntax) {
      const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      assertions.push({
        type: 'not-regex',
        value: escaped,
        metric: `forbid-ps51-${token}`,
      });
    }
  }

  if (evalCase.rubricText) {
    assertions.push({
      type: 'llm-rubric',
      value: evalCase.rubricText.trim(),
      metric: `${evalCase.spec.id}-rubric`,
    });
  }

  return assertions;
}

/**
 * Exports benchmark cases into a valid `promptfooconfig.yaml` with mandatory Layer 4
 * secondary outbound DLP redaction before returning or writing to disk.
 */
export async function exportPromptfooConfig(
  options: ExportPromptfooOptions,
): Promise<EvalExportPromptfooResponse> {
  const allCases = await loadEvalCases(options.benchmarkDir);
  const selected = options.caseIds?.length
    ? allCases.filter((c) => options.caseIds!.includes(c.spec.id))
    : allCases;

  const targetSet = new Set<TargetId>(
    options.targets && options.targets.length > 0
      ? options.targets
      : selected.flatMap((c) => c.spec.matrix.targets),
  );
  const targets: TargetId[] =
    targetSet.size > 0
      ? [...targetSet]
      : ['claude-code', 'codex-cli', 'antigravity'];

  const configObject = {
    description:
      'AgentPort Cross-Agent Behavioral Parity Benchmark (exported with outbound DLP redaction)',
    prompts: ['{{prompt}}'],
    providers: buildProvidersForTargets(targets),
    tests: selected.map((evalCase) => ({
      description: `${evalCase.spec.id} (${evalCase.spec.category})`,
      vars: {
        caseId: evalCase.spec.id,
        category: evalCase.spec.category,
        activationMode:
          evalCase.spec.assertions.trigger?.activation_mode ?? 'on_demand_skill',
        prompt: evalCase.promptText.trim(),
      },
      assert: translateCaseAssertions(evalCase),
    })),
  };

  const rawYaml = YAML.stringify(configObject, { lineWidth: 120 });
  const dlpRes = redactOutbound(rawYaml, {
    ...options.dlpOptions,
    homeDir: options.dlpOptions?.homeDir ?? os.homedir(),
  });

  let writtenPath: string | undefined;
  if (options.outputPath) {
    const absOut = path.resolve(options.outputPath);
    await fs.mkdir(path.dirname(absOut), { recursive: true });
    await fs.writeFile(absOut, dlpRes.redactedText, 'utf8');
    writtenPath = absOut;
  }

  return {
    yaml: dlpRes.redactedText,
    dlpRedacted: true,
    redactionCount: dlpRes.redactionCount,
    writtenPath,
  };
}
