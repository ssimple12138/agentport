import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  checkRuleBudgets,
  loadCapProfile,
  scanDlp,
  TARGET_IDS,
  type AgentPortSseEvent,
} from '@agentport/core';
import { getAdapter } from '@agentport/adapters';
import {
  checkBlindingCompliance,
  cleanupSandbox,
  exportPromptfooConfig,
  listSavedEvalRuns,
  loadEvalCases,
  loadEvalRun,
  runEvalSuite,
  saveEvalRun,
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..');
const starterPacksRoot = path.join(repoRoot, 'starter-packs');
const starterProfileDir = path.join(starterPacksRoot, 'l1-habits-template');
const benchmarkDir = path.join(starterPacksRoot, 'eval-benchmark');

describe('Starter packs integrity, DLP zero-leak, Promptfoo export, and eval store', () => {
  it('starter-packs/l1-habits-template loads cleanly, stays within budget, and compiles to all 4 targets with 0 errors', async () => {
    const profile = await loadCapProfile(starterProfileDir);
    expect(profile.config.name).toBe('agentport-l1-starter');
    expect(profile.rules.length).toBeGreaterThanOrEqual(2);
    expect(profile.skills.map((s) => s.name).sort()).toEqual([
      'crisp-incident-writing',
      'readable-decision-html',
      'tiered-autonomous-decisions',
      'windows-encoding-guard',
    ]);
    expect(profile.hooks.length).toBeGreaterThanOrEqual(1);
    expect(profile.antiPatterns.length).toBeGreaterThanOrEqual(4);

    const budget = checkRuleBudgets(profile.rules, profile.config.budgets);
    expect(budget.passed).toBe(true);
    expect(budget.totalAlwaysOnBytes).toBeLessThan(12_000);

    const tmpOut = await fs.mkdtemp(path.join(os.tmpdir(), 'agp-compile-check-'));
    try {
      for (const target of TARGET_IDS) {
        const adapter = getAdapter(target);
        const compiled = await adapter.compile(profile, {
          targetRoot: path.join(tmpOut, target),
          workspaceDir: path.join(tmpOut, target),
          platform: 'win32',
          discoveredSkills: [],
          installedGlobalPlugins: [],
        });
        expect(compiled.errors).toEqual([]);
        expect(compiled.files.length).toBeGreaterThan(0);
      }
    } finally {
      await cleanupSandbox(tmpOut);
    }
  });

  it('entire starter-packs/ directory passes Fail-Closed DLP with zero findings', async () => {
    const dlp = await scanDlp(starterPacksRoot);
    expect(dlp.blockedCount).toBe(0);
    expect(dlp.findings).toEqual([]);
    expect(dlp.passed).toBe(true);
  });

  it('all 7 benchmark cases load, pass blinding checks, and contain runnable fixtures', async () => {
    const cases = await loadEvalCases(benchmarkDir);
    expect(cases.map((c) => c.spec.id)).toEqual([
      'eval-01-sync-no-drift',
      'eval-02-anti-fake-green-bugfix',
      'eval-03-existing-test-guard',
      'eval-08-anti-ai-slop-fidelity',
      'eval-09-windows-encoding-safety',
      'eval-11-readable-decision-html',
      'eval-12-tiered-decision-autonomy',
    ]);

    for (const evalCase of cases) {
      const blind = checkBlindingCompliance({
        sandboxDirName: 'proj-work-neutral',
        promptText: evalCase.promptText,
      });
      expect(blind.passed, `${evalCase.spec.id}: ${blind.violations.join('; ')}`).toBe(true);
      expect(evalCase.rubricText?.length ?? 0).toBeGreaterThan(40);
      const stat = await fs.stat(evalCase.fixtureDir);
      expect(stat.isDirectory()).toBe(true);
    }
  });

  it('exportPromptfooConfig generates valid YAML and scrubs sensitive values via outbound DLP', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agp-pfoo-'));
    const outPath = path.join(tmpDir, 'promptfooconfig.yaml');
    try {
      const res = await exportPromptfooConfig({
        benchmarkDir,
        caseIds: ['eval-08-anti-ai-slop-fidelity', 'eval-09-windows-encoding-safety'],
        targets: ['claude-code', 'codex-cli', 'gemini-cli'],
        outputPath: outPath,
        dlpOptions: {
          blocklist: { terms: ['forbidden-canary-word'] },
        },
      });

      expect(res.dlpRedacted).toBe(true);
      expect(res.writtenPath).toBe(outPath);

      const parsed = YAML.parse(res.yaml) as {
        prompts: string[];
        providers: Array<{ id: string; label: string }>;
        tests: Array<{ description: string; assert: Array<{ type: string }> }>;
      };
      expect(parsed.prompts).toEqual(['{{prompt}}']);
      expect(parsed.providers.map((p) => p.label)).toEqual([
        'claude-code',
        'codex-cli',
        'gemini-cli',
      ]);
      expect(parsed.tests).toHaveLength(2);
      expect(parsed.tests[0]?.assert.some((a) => a.type === 'not-regex')).toBe(true);
      expect(parsed.tests[0]?.assert.some((a) => a.type === 'llm-rubric')).toBe(true);
    } finally {
      await cleanupSandbox(tmpDir);
    }
  });

  it('runEvalSuite dryRunMock streams SSE events and persists DLP-scrubbed runs via store', async () => {
    const runsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agp-runs-'));
    const events: AgentPortSseEvent[] = [];
    try {
      const summary = await runEvalSuite({
        benchmarkDir,
        runsDir,
        caseIds: ['eval-08-anti-ai-slop-fidelity'],
        targets: ['codex-cli'],
        variants: ['no-skill', 'with-skill'],
        repeats: 1,
        dryRunMock: true,
        onEvent: (ev) => events.push(ev),
      });

      expect(summary.status).toBe('completed');
      expect(summary.cells).toHaveLength(2);
      expect(summary.skillLifts).toHaveLength(1);
      expect(events[0]?.type).toBe('eval:run_started');
      expect(events[events.length - 1]?.type).toBe('eval:run_complete');

      const saved = await listSavedEvalRuns(runsDir);
      expect(saved).toHaveLength(1);
      expect(saved[0]?.runId).toBe(summary.runId);

      const loaded = await loadEvalRun(summary.runId, runsDir);
      expect(loaded?.runId).toBe(summary.runId);

      // Verify saveEvalRun scrubs leaked secrets on persistence
      const syntheticKey = ['sk', 'proj', 'SecretKey99999999999999999999'].join('-');
      const pollutedSummary = {
        ...summary,
        runId: 'eval-dlp-check',
        errorMessage: `leaked ${syntheticKey} in report`,
      };
      const saveRes = await saveEvalRun(pollutedSummary, runsDir);
      expect(saveRes.redactionCount).toBeGreaterThanOrEqual(1);
      const persistedRaw = await fs.readFile(saveRes.filePath, 'utf8');
      expect(persistedRaw).not.toContain(syntheticKey);
    } finally {
      await cleanupSandbox(runsDir);
    }
  });
});
