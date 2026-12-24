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
  'gemini-cli',
  'antigravity',
] as const;

export const TARGET_META: Record<
  TargetId,
  { label: string; short: string; configHint: string }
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
  'gemini-cli': {
    label: 'Gemini CLI',
    short: 'Gemini',
    configHint: '~/.gemini/ · GEMINI.md',
  },
  antigravity: {
    label: 'Antigravity',
    short: 'AGY',
    configHint: 'skills.json · hooks.json',
  },
};

export interface TraceSelectionIntent {
  caseId: string;
  target: TargetId;
  variant?: EvalVariant;
}
