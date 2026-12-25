import type { ApiScanFinding, ScanResponse } from './types';

export interface ScanBudgetMetrics {
  /** Largest detected single rule file in bytes, or null when no budget finding was emitted (healthy). */
  singleFileBytes: number | null;
  maxSingleFileBytes: number;
  truncatedBytes: number;
  singleFileName: string;
  singleFilePath?: string;
  /** Aggregate always-on rule tokens (exact from scanner or sum of reported files), or null when healthy. */
  totalRuleTokens: number | null;
  totalTokensIsLowerBound: boolean;
  maxTotalRuleTokens: number;
  overflowTokens: number;
  bytesRatio: number | null;
  tokensRatio: number | null;
  singleFileStatus: 'ok' | 'warn' | 'overflow';
  totalTokensStatus: 'ok' | 'warn' | 'overflow';
  overallStatus: 'ok' | 'warn' | 'overflow';
  hasBudgetFinding: boolean;
}

const DEFAULT_MAX_SINGLE_FILE_BYTES = 24_000;
const SINGLE_FILE_WARN_BYTES = 18_000;
const DEFAULT_MAX_TOTAL_RULE_TOKENS = 20_000;
const TOTAL_TOKENS_WARN_THRESHOLD = 16_000;

function asFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return value;
  }
  if (typeof value === 'string') {
    const cleaned = value.replace(/,/g, '').trim();
    if (/^\d+(?:\.\d+)?$/.test(cleaned)) {
      const parsed = Number(cleaned);
      if (Number.isFinite(parsed) && parsed >= 0) return parsed;
    }
  }
  return null;
}

function parseFormattedInt(raw: string | undefined): number | null {
  if (!raw) return null;
  const n = Number.parseInt(raw.replace(/,/g, ''), 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function isBudgetFinding(f: ApiScanFinding): boolean {
  const cat = f.category.toLowerCase();
  if (cat.includes('budget')) return true;
  if (f.id.toLowerCase().includes('budget')) return true;
  const ev = f.evidence;
  if (ev) {
    if (
      'singleFileBytes' in ev ||
      'limitBytes' in ev ||
      'overflowBytes' in ev ||
      'totalAlwaysOnTokens' in ev ||
      'totalRuleTokens' in ev
    ) {
      return true;
    }
  }
  return false;
}

function extractFileLabel(filePath: string | undefined): string {
  if (!filePath) return 'AGENTS.md';
  const parts = filePath.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts[parts.length - 1] ?? filePath;
}

function parseSingleFileFromText(finding: ApiScanFinding): {
  bytes: number | null;
  overflowBytes: number | null;
} {
  const text = `${finding.title} ${finding.detail}`;
  // Real scanner format: "(28,141 B, +4,141 B truncated)" or "(19,500 B)" or "28,141 B (+4,141 B truncated)"
  const capMatch =
    /(?:cap|limit)\s*\(\s*([\d,]+)\s*B(?:,\s*\+([\d,]+)\s*B\s*truncated)?\s*\)/i.exec(
      text,
    ) ??
    /([\d,]+)\s*B\s*\(\+([\d,]+)\s*B\s*truncated\)/i.exec(text) ??
    /文件大小为\s*([\d,]+)\s*B/i.exec(text);

  if (capMatch) {
    return {
      bytes: parseFormattedInt(capMatch[1]),
      overflowBytes: parseFormattedInt(capMatch[2]),
    };
  }
  return { bytes: null, overflowBytes: null };
}

function parseAggregateTokensFromText(finding: ApiScanFinding): number | null {
  const text = `${finding.title} ${finding.detail}`;
  // Real scanner format: "exceed 20,000-token budget (~51,039 tokens)"
  const match =
    /~\s*([\d,]+)\s*tokens/i.exec(text) ??
    /budget\s*\(\s*~?([\d,]+)\s*tokens\s*\)/i.exec(text);
  return parseFormattedInt(match?.[1]);
}

/**
 * Extracts live rule-budget metrics from either real `@agentport/adapters` scan
 * findings (`rule-budget-overflow`, split single-file + aggregate findings) or
 * demo findings (`rule-budget`), without falling back to stale fake numbers.
 */
export function extractScanBudgetMetrics(
  scan: ScanResponse | null,
): ScanBudgetMetrics {
  const budgetFindings = (scan?.findings ?? []).filter(isBudgetFinding);

  let maxSingleBytes: number | null = null;
  let maxSingleLimit = DEFAULT_MAX_SINGLE_FILE_BYTES;
  let maxSingleOverflow: number | null = null;
  let singleFilePath: string | undefined;

  let aggregateTokens: number | null = null;
  let maxTotalTokensLimit = DEFAULT_MAX_TOTAL_RULE_TOKENS;
  let sumEstimatedTokens = 0;
  let estimatedTokenFindingCount = 0;

  for (const finding of budgetFindings) {
    const ev = finding.evidence ?? {};

    // 1. Single-file byte budget extraction (supports both real scanner & demo keys)
    const evBytes =
      asFiniteNumber(ev.singleFileBytes) ?? asFiniteNumber(ev.bytes);
    const textSingle =
      evBytes === null ? parseSingleFileFromText(finding) : null;
    const candidateBytes = evBytes ?? textSingle?.bytes ?? null;

    if (
      candidateBytes !== null &&
      (maxSingleBytes === null || candidateBytes > maxSingleBytes)
    ) {
      maxSingleBytes = candidateBytes;
      maxSingleLimit =
        asFiniteNumber(ev.maxSingleFileBytes) ??
        asFiniteNumber(ev.limitBytes) ??
        DEFAULT_MAX_SINGLE_FILE_BYTES;
      maxSingleOverflow =
        asFiniteNumber(ev.truncatedBytes) ??
        asFiniteNumber(ev.overflowBytes) ??
        textSingle?.overflowBytes ??
        Math.max(0, candidateBytes - maxSingleLimit);
      singleFilePath = finding.path;
    }

    // 2. Aggregate always-on token budget extraction
    const evAggTokens =
      asFiniteNumber(ev.totalAlwaysOnTokens) ??
      asFiniteNumber(ev.totalRuleTokens);
    const textAggTokens =
      evAggTokens === null ? parseAggregateTokensFromText(finding) : null;
    const candidateAggTokens = evAggTokens ?? textAggTokens ?? null;

    if (
      candidateAggTokens !== null &&
      (aggregateTokens === null || candidateAggTokens > aggregateTokens)
    ) {
      aggregateTokens = candidateAggTokens;
      maxTotalTokensLimit =
        asFiniteNumber(ev.maxTotalRuleTokens) ??
        asFiniteNumber(ev.limitTokens) ??
        DEFAULT_MAX_TOTAL_RULE_TOKENS;
    }

    // Track per-file estimatedTokens as fallback lower bound if no aggregate finding exists
    const estTokens = asFiniteNumber(ev.estimatedTokens);
    if (estTokens !== null) {
      sumEstimatedTokens += estTokens;
      estimatedTokenFindingCount += 1;
    }
  }

  const totalRuleTokens =
    aggregateTokens !== null
      ? aggregateTokens
      : estimatedTokenFindingCount > 0
        ? sumEstimatedTokens
        : null;
  const totalTokensIsLowerBound =
    aggregateTokens === null && estimatedTokenFindingCount > 0;

  const truncatedBytes =
    maxSingleBytes !== null
      ? Math.max(
          maxSingleOverflow ?? 0,
          Math.max(0, maxSingleBytes - maxSingleLimit),
        )
      : 0;
  const overflowTokens =
    totalRuleTokens !== null
      ? Math.max(0, totalRuleTokens - maxTotalTokensLimit)
      : 0;

  const bytesRatio =
    maxSingleBytes !== null && maxSingleLimit > 0
      ? Math.round((maxSingleBytes / maxSingleLimit) * 100)
      : null;
  const tokensRatio =
    totalRuleTokens !== null && maxTotalTokensLimit > 0
      ? Math.round((totalRuleTokens / maxTotalTokensLimit) * 100)
      : null;

  const singleFileStatus: ScanBudgetMetrics['singleFileStatus'] =
    maxSingleBytes === null
      ? 'ok'
      : maxSingleBytes > maxSingleLimit
        ? 'overflow'
        : maxSingleBytes > SINGLE_FILE_WARN_BYTES
          ? 'warn'
          : 'ok';

  const totalTokensStatus: ScanBudgetMetrics['totalTokensStatus'] =
    totalRuleTokens === null
      ? 'ok'
      : totalRuleTokens > maxTotalTokensLimit
        ? 'overflow'
        : totalRuleTokens > TOTAL_TOKENS_WARN_THRESHOLD
          ? 'warn'
          : 'ok';

  const overallStatus: ScanBudgetMetrics['overallStatus'] =
    singleFileStatus === 'overflow' || totalTokensStatus === 'overflow'
      ? 'overflow'
      : singleFileStatus === 'warn' || totalTokensStatus === 'warn'
        ? 'warn'
        : 'ok';

  return {
    singleFileBytes: maxSingleBytes,
    maxSingleFileBytes: maxSingleLimit,
    truncatedBytes,
    singleFileName: extractFileLabel(singleFilePath),
    singleFilePath,
    totalRuleTokens,
    totalTokensIsLowerBound,
    maxTotalRuleTokens: maxTotalTokensLimit,
    overflowTokens,
    bytesRatio,
    tokensRatio,
    singleFileStatus,
    totalTokensStatus,
    overallStatus,
    hasBudgetFinding: budgetFindings.length > 0,
  };
}
