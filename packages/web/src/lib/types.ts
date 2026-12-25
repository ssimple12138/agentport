import type {
  AgentPortSseEvent,
  ApiAuthStatus,
  ApiCapabilityLevel,
  ApiCliProbeResult,
  ApiDegradationEntry,
  ApiFileDiff,
  ApiScanFinding,
  ApiSupersedesConflict,
  EvalAssertionLayer,
  EvalAssertionResult,
  EvalCaseSummary,
  EvalCasesResponse,
  EvalExportPromptfooRequest,
  EvalExportPromptfooResponse,
  EvalRunCell,
  EvalRunRequest,
  EvalRunResponse,
  EvalRunSummary,
  EvalRunsResponse,
  EvalSuiteTier,
  EvalVariant,
  HealthResponse,
  IngestApproveDecision,
  IngestApproveRequest,
  IngestApproveResponse,
  IngestCandidate,
  IngestCandidateKind,
  IngestEvidence,
  IngestRunRequest,
  IngestRunResponse,
  IngestSourceStats,
  NormalizedSkillActivation,
  NormalizedToolCall,
  NormalizedTrace,
  NormalizedTraceEvent,
  NormalizedUsage,
  PreflightResponse,
  ScanRequest,
  ScanResponse,
  SkillLiftMetric,
  SyncApplyRequest,
  SyncApplyResponse,
  SyncPreviewRequest,
  SyncPreviewResult,
  SyncRollbackRequest,
  SyncRollbackResponse,
} from '@agentport/core/api';

export { API_ROUTES } from '@agentport/core/api';

export type {
  AgentPortSseEvent,
  ApiAuthStatus,
  ApiCapabilityLevel,
  ApiCliProbeResult,
  ApiDegradationEntry,
  ApiFileDiff,
  ApiScanFinding,
  ApiSupersedesConflict,
  EvalAssertionLayer,
  EvalAssertionResult,
  EvalCaseSummary,
  EvalCasesResponse,
  EvalExportPromptfooRequest,
  EvalExportPromptfooResponse,
  EvalRunCell,
  EvalRunRequest,
  EvalRunResponse,
  EvalRunSummary,
  EvalRunsResponse,
  EvalSuiteTier,
  EvalVariant,
  HealthResponse,
  IngestApproveDecision,
  IngestApproveRequest,
  IngestApproveResponse,
  IngestCandidate,
  IngestCandidateKind,
  IngestEvidence,
  IngestRunRequest,
  IngestRunResponse,
  IngestSourceStats,
  NormalizedSkillActivation,
  NormalizedToolCall,
  NormalizedTrace,
  NormalizedTraceEvent,
  NormalizedUsage,
  PreflightResponse,
  ScanRequest,
  ScanResponse,
  SkillLiftMetric,
  SyncApplyRequest,
  SyncApplyResponse,
  SyncPreviewRequest,
  SyncPreviewResult,
  SyncRollbackRequest,
  SyncRollbackResponse,
};

// Browser-safe derived aliases (strictly inferred from @agentport/core/api, zero node:* imports)
export type TargetId = SyncPreviewResult['targets'][number];
export type PrivacyTier = IngestCandidate['recommendedTier'];
export type DlpScanResult = IngestRunResponse['dlpResult'];
export type DlpFinding = DlpScanResult['findings'][number];
export type RollbackResult = SyncRollbackResponse;

export type WorkbenchViewId = 'scan' | 'ingest' | 'sync' | 'eval' | 'trace';
export type ConnectionMode = 'daemon' | 'demo';
export type SseStatus = 'connected' | 'connecting' | 'disconnected' | 'demo';
export type ThemeMode = 'dark' | 'light';

export const ALL_TARGETS: readonly TargetId[] = [
  'claude-code',
  'codex-cli',
  'antigravity',
  'gemini-cli',
] as const;

export const PRIMARY_EVAL_TARGETS: readonly TargetId[] = [
  'claude-code',
  'codex-cli',
  'antigravity',
] as const;

export const TARGET_META: Record<
  TargetId,
  { label: string; short: string; configHint: string; legacy?: boolean }
> = {
  'claude-code': {
    label: 'Claude Code',
    short: 'Claude',
    configHint: '.claude/ · CLAUDE.md',
  },
  'codex-cli': {
    label: 'Codex CLI',
    short: 'Codex',
    configHint: '~/.codex/ · AGENTS.md',
  },
  antigravity: {
    label: 'Antigravity (agy)',
    short: 'AGY',
    configHint: '~/.gemini/antigravity-cli · AGENTS.md',
  },
  'gemini-cli': {
    label: 'Gemini CLI (Legacy)',
    short: 'Gemini',
    configHint: '~/.gemini/ · GEMINI.md (Legacy)',
    legacy: true,
  },
};

export interface TraceSelectionIntent {
  caseId: string;
  target: TargetId;
  variant?: EvalVariant;
}
