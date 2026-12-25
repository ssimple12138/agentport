import { describe, expect, it } from 'vitest';
import { parsePatch } from 'diff';
import { DEMO_EVAL_RUNS, DEMO_SCAN, DEMO_SYNC_PREVIEW } from '../src/lib/mock-data.js';
import { buildRowsFromPatch } from '../src/lib/diff-parser.js';
import { extractScanBudgetMetrics } from '../src/lib/scan-budget.js';
import type { ScanResponse } from '../src/lib/types.js';

describe('Web UI regression checks', () => {
  it('all unified diff patches in DEMO_SYNC_PREVIEW and DEMO_EVAL_RUNS parse cleanly with diff.parsePatch', () => {
    expect(DEMO_SYNC_PREVIEW.diffs.length).toBeGreaterThan(0);

    for (const diffItem of DEMO_SYNC_PREVIEW.diffs) {
      const parsed = parsePatch(diffItem.patch);
      expect(parsed.length).toBeGreaterThan(0);
      expect(parsed.some((p) => p.hunks.length > 0)).toBe(true);

      const safe = buildRowsFromPatch(diffItem.patch);
      expect(safe.fallbackMode).toBe(false);
      expect(safe.rows.length).toBeGreaterThan(0);
    }

    const traceDiffs = DEMO_EVAL_RUNS.flatMap((run) =>
      run.cells.flatMap((cell) =>
        cell.traces.map((t) => t.gitDiff).filter((d): d is string => Boolean(d)),
      ),
    );
    expect(traceDiffs.length).toBeGreaterThan(0);

    for (const gitDiff of traceDiffs) {
      const parsed = parsePatch(gitDiff);
      expect(parsed.length).toBeGreaterThan(0);
      expect(parsed.some((p) => p.hunks.length > 0)).toBe(true);

      const safe = buildRowsFromPatch(gitDiff);
      expect(safe.fallbackMode).toBe(false);
      expect(safe.rows.length).toBeGreaterThan(0);
    }
  });

  it('buildRowsFromPatch safely degrades malformed hunk headers without throwing', () => {
    const brokenPatch = `--- a/.gemini/config/hooks.json
+++ b/.gemini/config/hooks.json
@@ -1,10 +1,22 @@
 {
-  "PreToolUse": [
+  "preToolUse": [
     {
+      "matcher": "run_command"
     }
   ]
 }`;

    expect(() => parsePatch(brokenPatch)).toThrow();

    const result = buildRowsFromPatch(brokenPatch);
    expect(result.fallbackMode).toBe(true);
    expect(result.rows.some((r) => r.kind === 'hunk')).toBe(true);
    expect(result.rows.some((r) => r.kind === 'add' && r.text.includes('preToolUse'))).toBe(true);
    expect(result.rows.some((r) => r.kind === 'remove' && r.text.includes('PreToolUse'))).toBe(true);
  });

  it('extractScanBudgetMetrics parses real POST /api/scan rule-budget-overflow findings accurately', () => {
    const realScan: ScanResponse = {
      scannedAt: '2026-12-25T02:00:00.000Z',
      durationMs: 185,
      platform: 'win32',
      homeDirRedacted: '~',
      workspaceDirRedacted: 'sample-repo',
      summary: {
        total: 2,
        critical: 1,
        error: 1,
        warn: 0,
        info: 0,
        detectedClients: ['claude-code', 'codex-cli', 'antigravity'],
      },
      findings: [
        {
          id: 'AP-001',
          category: 'rule-budget-overflow',
          severity: 'critical',
          target: 'antigravity',
          title:
            'Rule file exceeds Antigravity 24,000 B cap (28,141 B, +4,141 B truncated)',
          path: '<workspace>/AGENTS.md',
          detail: 'Single rule file exceeds 24,000 B cap.',
          recommendation: 'Split oversized sections into L2 skills.',
          evidence: {
            bytes: 28_141,
            overflowBytes: 4_141,
            limitBytes: 24_000,
            estimatedTokens: 9_800,
          },
        },
        {
          id: 'AP-002',
          category: 'rule-budget-overflow',
          severity: 'error',
          target: 'antigravity',
          title:
            'Aggregate always-on rules exceed 20,000-token budget (~51,039 tokens)',
          detail: 'Aggregate always-on rules exceed 20,000-token budget.',
          recommendation: 'Move secondary global rules to L1/L2.',
          evidence: {
            totalAlwaysOnTokens: 51_039,
            totalAlwaysOnBytes: 158_420,
          },
        },
      ],
    };

    const metrics = extractScanBudgetMetrics(realScan);
    expect(metrics.singleFileBytes).toBe(28_141);
    expect(metrics.truncatedBytes).toBe(4_141);
    expect(metrics.bytesRatio).toBe(117);
    expect(metrics.singleFileName).toBe('AGENTS.md');
    expect(metrics.totalRuleTokens).toBe(51_039);
    expect(metrics.overflowTokens).toBe(31_039);
    expect(metrics.tokensRatio).toBe(255);
    expect(metrics.singleFileStatus).toBe('overflow');
    expect(metrics.totalTokensStatus).toBe('overflow');
    expect(metrics.overallStatus).toBe('overflow');
  });

  it('extractScanBudgetMetrics extracts values from finding text even without evidence object and returns healthy null on clean scans', () => {
    const textOnlyScan: ScanResponse = {
      scannedAt: '2026-12-25T02:00:00.000Z',
      durationMs: 90,
      platform: 'win32',
      homeDirRedacted: '~',
      summary: {
        total: 2,
        critical: 1,
        error: 1,
        warn: 0,
        info: 0,
        detectedClients: ['antigravity'],
      },
      findings: [
        {
          id: 'AP-001',
          category: 'rule-budget-overflow',
          severity: 'critical',
          target: 'antigravity',
          title:
            'Rule file exceeds Antigravity 24,000 B cap (28,141 B, +4,141 B truncated)',
          path: '<workspace>/AGENTS.md',
          detail: '28,141 B (+4,141 B truncated)',
          recommendation: 'Split rules.',
        },
        {
          id: 'AP-002',
          category: 'rule-budget-overflow',
          severity: 'error',
          target: 'antigravity',
          title:
            'Aggregate always-on rules exceed 20,000-token budget (~51,039 tokens)',
          detail: 'Exceeds budget.',
          recommendation: 'Trim rules.',
        },
      ],
    };

    const parsed = extractScanBudgetMetrics(textOnlyScan);
    expect(parsed.singleFileBytes).toBe(28_141);
    expect(parsed.truncatedBytes).toBe(4_141);
    expect(parsed.totalRuleTokens).toBe(51_039);

    const demoMetrics = extractScanBudgetMetrics(DEMO_SCAN);
    expect(demoMetrics.singleFileBytes).toBe(28_160);
    expect(demoMetrics.totalRuleTokens).toBe(17_420);
    expect(demoMetrics.overallStatus).toBe('overflow');

    const cleanScan: ScanResponse = {
      ...textOnlyScan,
      summary: { ...textOnlyScan.summary, total: 0, critical: 0, error: 0 },
      findings: [],
    };
    const cleanMetrics = extractScanBudgetMetrics(cleanScan);
    expect(cleanMetrics.singleFileBytes).toBeNull();
    expect(cleanMetrics.totalRuleTokens).toBeNull();
    expect(cleanMetrics.overallStatus).toBe('ok');
  });
});
