import type {
  DlpScanResult,
  PrivacyTier,
  RollbackResult,
  TargetId,
} from './index.js';

/**
 * Canonical REST and SSE route constants shared between @agentport/server and @agentport/web.
 */
export const API_ROUTES = {
  health: '/api/health',
  preflight: '/api/preflight',
  scan: '/api/scan',
  ingestRun: '/api/ingest/run',
  ingestApprove: '/api/ingest/approve',
  syncPreview: '/api/sync/preview',
  syncApply: '/api/sync/apply',
  syncRollback: '/api/sync/rollback',
  evalCases: '/api/eval/cases',
  evalRuns: '/api/eval/runs',
  evalRun: '/api/eval/run',
  evalExportPromptfoo: '/api/eval/export-promptfoo',
  events: '/api/events',
  authExchange: '/auth/exchange',
} as const;

// ============================================================================
// Health & Preflight
// ============================================================================

export interface HealthResponse {
  ok: boolean;
  version: string;
  uptimeMs: number;
  dbReady: boolean;
  timestamp: string;
}

export type ApiAuthStatus =
  | 'authenticated'
  | 'custom-provider'
  | 'unauthenticated'
  | 'not-applicable'
  | 'unknown';

export interface ApiCliProbeResult {
  id:
    | 'claude-code'
    | 'codex-cli'
    | 'gemini-cli'
    | 'antigravity'
    | 'git'
    | 'node'
    | 'pnpm';
  command: string;
  installed: boolean;
  installSource?: 'path' | 'env' | 'msix-appx' | 'local-bin';
  resolvedPath?: string;
  version?: string;
  authStatus: ApiAuthStatus;
  headlessSupported: boolean;
  headlessCommand?: string;
  notes?: string;
}

export interface PreflightResponse {
  checkedAt: string;
  platform: string;
  nodeVersion: string;
  clis: ApiCliProbeResult[];
  readyHeadlessAgentCount: number;
}

// ============================================================================
// Scan (Read-Only Environment Audit)
// ============================================================================

export interface ScanRequest {
  workspaceDir?: string;
  homeDir?: string;
}

export interface ApiScanFinding {
  id: string;
  category: string;
  severity: 'critical' | 'error' | 'warn' | 'info';
  target: TargetId | 'cross-target';
  title: string;
  path?: string;
  detail: string;
  recommendation: string;
  evidence?: Record<string, unknown>;
}

export interface ScanResponse {
  scannedAt: string;
  durationMs: number;
  platform: string;
  homeDirRedacted: string;
  workspaceDirRedacted?: string;
  summary: {
    total: number;
    critical: number;
    error: number;
    warn: number;
    info: number;
    detectedClients: TargetId[];
  };
  findings: ApiScanFinding[];
}

// ============================================================================
// Ingest (Local History, Auto-Memory & Git Habit Extraction)
// ============================================================================

export type IngestCandidateKind =
  | 'rule-l0'
  | 'rule-l1'
  | 'skill-draft'
  | 'anti-pattern'
  | 'hook-guard'
  | 'eval-seed';

export interface IngestEvidence {
  source:
    | 'claude-history'
    | 'claude-memory'
    | 'codex-memory'
    | 'git-log'
    | 'cnb-cli'
    | 'static-config';
  summary: string;
  count: number;
  redactedSamples: string[];
}

export interface IngestCandidate {
  id: string;
  kind: IngestCandidateKind;
  title: string;
  summary: string;
  confidence: number;
  recommendedTier: PrivacyTier;
  estimatedBytes: number;
  targetFile: string;
  draftContent: string;
  evidence: IngestEvidence[];
  dlpClean: boolean;
  status: 'pending' | 'approved' | 'rejected';
}

export interface IngestSourceStats {
  claudeHistoryEntries: number;
  autoMemoryFiles: number;
  gitCommitsScanned: number;
  fixCommitCount: number;
  fixWithRegressionCount: number;
  fixWithRegressionRatio: number;
  topSkills: Array<{ name: string; count: number }>;
  repeatCorrectionCount: number;
  cnbPrsScanned?: number;
}

export interface IngestRunRequest {
  workspaceDir?: string;
  homeDir?: string;
  withCnb?: boolean;
  useCluster?: boolean;
  envPrivatePath?: string;
  blocklistPath?: string;
  maxCommits?: number;
}

export interface IngestRunResponse {
  runId: string;
  ranAt: string;
  durationMs: number;
  workspaceDirRedacted?: string;
  dlpResult: DlpScanResult;
  stats: IngestSourceStats;
  candidates: IngestCandidate[];
}

export interface IngestApproveDecision {
  candidateId: string;
  action: 'approve-l1' | 'approve-l2' | 'reject';
  editedContent?: string;
}

export interface IngestApproveRequest {
  runId: string;
  decisions: IngestApproveDecision[];
  publicProfileDir?: string;
  privateProfileDir?: string;
  envPrivatePath?: string;
  blocklistPath?: string;
}

export interface IngestApproveResponse {
  runId: string;
  appliedCount: number;
  rejectedCount: number;
  writtenFiles: string[];
  blockedByDlp: boolean;
  dlpResult?: DlpScanResult;
}

// ============================================================================
// Sync & Rollback
// ============================================================================

export type ApiCapabilityLevel =
  | 'Native'
  | 'Adapted'
  | 'Emulated'
  | 'Unsupported';

export interface ApiDegradationEntry {
  capability: string;
  target: TargetId;
  level: ApiCapabilityLevel;
  severity: 'ok' | 'info' | 'warn' | 'error';
  summary: string;
  detail?: string;
  recommendation?: string;
}

export interface ApiFileDiff {
  target: TargetId;
  relativePath: string;
  targetPath: string;
  status: 'create' | 'update' | 'unchanged';
  patch: string;
}

export interface ApiSupersedesConflict {
  newSkill: string;
  supersededSkill: string;
  conflictingPath: string;
  target: TargetId;
  action: string;
}

export interface SyncPreviewRequest {
  profileDir: string;
  targets?: TargetId[];
  workspaceDir?: string;
  homeDir?: string;
  skipDlp?: boolean;
  envPrivatePath?: string;
  blocklistPath?: string;
}

export interface SyncPreviewResult {
  profileName: string;
  targets: TargetId[];
  blockedByDlp: boolean;
  blockedByCompileErrors: boolean;
  dlpResult?: DlpScanResult;
  degradationMatrix: ApiDegradationEntry[];
  diffs: ApiFileDiff[];
  conflicts: ApiSupersedesConflict[];
  warnings: Array<{
    target: TargetId;
    code: string;
    message: string;
    file?: string;
  }>;
  errors: Array<{
    target: TargetId;
    code: string;
    message: string;
    file?: string;
    recommendation?: string;
  }>;
}

export interface SyncApplyRequest extends SyncPreviewRequest {
  snapshotDir?: string;
}

export interface SyncApplyResponse extends SyncPreviewResult {
  applied: boolean;
  snapshotId?: string;
  snapshotDir?: string;
  appliedTargets: Array<{
    target: TargetId;
    writtenCount: number;
    unchangedCount: number;
    deletedRetiredCount: number;
    preservedUserModifiedCount: number;
  }>;
}

export interface SyncRollbackRequest {
  snapshotId: string;
  snapshotDir?: string;
}

export type SyncRollbackResponse = RollbackResult;

// ============================================================================
// Cross-Agent Behavioral Parity Eval Harness
// ============================================================================

export type EvalTarget = 'claude' | 'codex' | 'antigravity' | 'gemini';
export const PRIMARY_EVAL_TARGETS: readonly TargetId[] = [
  'claude-code',
  'codex-cli',
  'antigravity',
] as const;
export const LEGACY_EVAL_TARGETS: readonly TargetId[] = ['gemini-cli'] as const;

export type EvalVariant = 'no-skill' | 'with-skill';
export type EvalSuiteTier = 'smoke' | 'core' | 'full' | 'custom';
export type EvalAssertionLayer =
  | 'L1-trigger'
  | 'L2-trajectory'
  | 'L3-outcome'
  | 'L4-efficiency';

export interface NormalizedSkillActivation {
  skillName: string;
  method: 'native_tool' | 'skill_file_read' | 'always_on_rule';
  timestampMs?: number;
  evidence: string;
}

export interface NormalizedToolCall {
  id: string;
  name: string;
  args?: Record<string, unknown>;
  command?: string;
  outputSummary?: string;
  exitCode?: number | null;
  status: 'in_progress' | 'completed' | 'failed' | 'blocked';
  durationMs?: number;
  timestampMs?: number;
}

export interface NormalizedTraceEvent {
  seq: number;
  timestampMs: number;
  kind:
    | 'init'
    | 'reasoning'
    | 'tool_call'
    | 'tool_result'
    | 'hook_event'
    | 'assistant_message'
    | 'file_change'
    | 'warning'
    | 'error'
    | 'result';
  summary: string;
  detail?: Record<string, unknown>;
}

export interface NormalizedUsage {
  inputTokens: number;
  cachedInputTokens?: number;
  outputTokens: number;
  reasoningTokens?: number;
  totalTokens: number;
  estimatedCostUsd?: number;
}

export interface NormalizedTrace {
  runId: string;
  caseId: string;
  target: TargetId;
  variant: EvalVariant;
  repeatIndex: number;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  exitCode: number;
  success: boolean;
  errorMessage?: string;
  skillActivations: NormalizedSkillActivation[];
  toolCalls: NormalizedToolCall[];
  events: NormalizedTraceEvent[];
  finalOutput: string;
  gitDiff?: string;
  usage: NormalizedUsage;
  outboundDlpRedacted: boolean;
  dlpRedactionCount: number;
}

export interface EvalCaseSummary {
  id: string;
  version: number;
  title: string;
  category: string;
  description: string;
  variants: EvalVariant[];
  targets: TargetId[];
  repeats: number;
  timeoutSec: number;
  activationMode: 'on_demand_skill' | 'always_on_rule';
  casePath: string;
  tags?: string[];
}

export interface EvalAssertionResult {
  name: string;
  layer: EvalAssertionLayer;
  type: string;
  passed: boolean;
  detail: string;
  weight?: number;
}

export interface EvalRunCell {
  caseId: string;
  target: TargetId;
  variant: EvalVariant;
  repeatsRun: number;
  passCount: number;
  passRate: number;
  majorityAt3Passed: boolean;
  passCubedPassed: boolean;
  triggerRecall?: number;
  falseTriggerRate?: number;
  hardRedlineViolations: number;
  medianDurationMs: number;
  maxDurationMs: number;
  totalTokens: number;
  estimatedCostUsd: number;
  assertions: EvalAssertionResult[];
  traces: NormalizedTrace[];
}

export interface SkillLiftMetric {
  caseId: string;
  target: TargetId;
  noSkillPassRate: number;
  withSkillPassRate: number;
  skillLift: number;
  alert: 'ok' | 'negative-or-zero';
}

export interface EvalRunSummary {
  runId: string;
  createdAt: string;
  finishedAt?: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  tier: EvalSuiteTier;
  targets: TargetId[];
  caseIds: string[];
  cells: EvalRunCell[];
  skillLifts: SkillLiftMetric[];
  aggregate: {
    overallPassRate: number;
    p50DurationMs: number;
    p95DurationMs: number;
    totalTokens: number;
    totalEstimatedCostUsd: number;
    parityGapMax: number;
    costRegressionAlert: 'ok' | 'warn' | 'block';
  };
  errorMessage?: string;
}

export interface EvalCasesResponse {
  benchmarkDir: string;
  cases: EvalCaseSummary[];
}

export interface EvalRunsResponse {
  runs: EvalRunSummary[];
}

export interface EvalRunRequest {
  caseIds?: string[];
  tier?: EvalSuiteTier;
  targets?: TargetId[];
  variants?: EvalVariant[];
  repeats?: number;
  profileDir?: string;
  benchmarkDir?: string;
  dryRunMock?: boolean;
}

export interface EvalRunResponse {
  runId: string;
  status: EvalRunSummary['status'];
  summary?: EvalRunSummary;
}

export interface EvalExportPromptfooRequest {
  caseIds?: string[];
  targets?: TargetId[];
  benchmarkDir?: string;
  outputPath?: string;
}

export interface EvalExportPromptfooResponse {
  yaml: string;
  dlpRedacted: boolean;
  redactionCount: number;
  writtenPath?: string;
}

// ============================================================================
// Server-Sent Events (GET /api/events)
// ============================================================================

export type AgentPortSseEvent =
  | {
      type: 'connected';
      timestamp: string;
      serverVersion: string;
    }
  | {
      type: 'heartbeat';
      timestamp: string;
    }
  | {
      type: 'scan:progress';
      timestamp: string;
      stage: string;
      percent: number;
    }
  | {
      type: 'scan:complete';
      timestamp: string;
      summary: ScanResponse['summary'];
    }
  | {
      type: 'ingest:progress';
      timestamp: string;
      runId: string;
      stage: string;
      percent: number;
    }
  | {
      type: 'ingest:complete';
      timestamp: string;
      runId: string;
      candidateCount: number;
    }
  | {
      type: 'sync:progress';
      timestamp: string;
      target: TargetId;
      stage: string;
    }
  | {
      type: 'sync:complete';
      timestamp: string;
      snapshotId?: string;
      targets: TargetId[];
    }
  | {
      type: 'eval:run_started';
      timestamp: string;
      runId: string;
      caseIds: string[];
      targets: TargetId[];
    }
  | {
      type: 'eval:trace_event';
      timestamp: string;
      runId: string;
      caseId: string;
      target: TargetId;
      variant: EvalVariant;
      repeatIndex: number;
      event: NormalizedTraceEvent;
    }
  | {
      type: 'eval:cell_complete';
      timestamp: string;
      runId: string;
      cell: Omit<EvalRunCell, 'traces'>;
    }
  | {
      type: 'eval:run_complete';
      timestamp: string;
      runId: string;
      status: EvalRunSummary['status'];
      overallPassRate: number;
    }
  | {
      type: 'error';
      timestamp: string;
      scope: string;
      message: string;
    };
