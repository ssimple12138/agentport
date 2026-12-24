import type {
  DlpBlocklistConfig,
  DlpScanResult,
  IngestApproveDecision,
  IngestApproveRequest,
  IngestApproveResponse,
  IngestCandidate,
  IngestCandidateKind,
  IngestEvidence,
  IngestRunRequest,
  IngestRunResponse,
  IngestSourceStats,
  PrivacyTier,
} from '@agentport/core';

export type {
  DlpBlocklistConfig,
  DlpScanResult,
  IngestApproveDecision,
  IngestApproveRequest,
  IngestApproveResponse,
  IngestCandidate,
  IngestCandidateKind,
  IngestEvidence,
  IngestRunRequest,
  IngestRunResponse,
  IngestSourceStats,
  PrivacyTier,
};

export type IngestClusterCategory =
  | 'rule-or-skill'
  | 'anti-pattern-or-hook'
  | 'eval-seed';

export interface IngestRedactionDiff {
  redactionCount: number;
  appliedRules: string[];
  unifiedDiff: string;
}

export interface DetailedIngestCandidate extends IngestCandidate {
  category: IngestClusterCategory;
  evidenceCount: number;
  redactionDiff?: IngestRedactionDiff;
}

export interface RawEvidenceSnippet {
  id: string;
  source: IngestEvidence['source'];
  topic: string;
  text: string;
  file?: string;
  timestampMs?: number;
  containsPrivateSignal?: boolean;
}

export interface ClaudeMemorySummary {
  file: string;
  projectSlug: string;
  type: string;
  name?: string;
  description?: string;
  classification: 'portable' | 'private-or-internal' | 'project-specific';
  body: string;
  bytes: number;
}

export interface CrossClientDiffSummary {
  claudeSkills: string[];
  codexSkills: string[];
  geminiSkills: string[];
  agentsSkills: string[];
  workspaceSkills: string[];
  missingInCodex: string[];
  missingInGemini: string[];
  missingInAntigravity: string[];
  workspaceCodexCount: number;
  workspaceClaudeCount: number;
  ruleFilesPresent: {
    claude: boolean;
    codex: boolean;
    gemini: boolean;
    workspaceAgents: boolean;
  };
}

export interface ClaudeMinerStats {
  claudeHistoryEntries: number;
  uniqueSessions: number;
  activeDays: number;
  promptQueueUseCount: number;
  numStartups: number;
  rapidCorrectionCount: number;
  shortSteerCount: number;
  shortSteerRatio: number;
  autoMemoryFiles: number;
  topSkills: Array<{ name: string; count: number }>;
  topPlugins: Array<{ name: string; count: number }>;
  hasStatusLine: boolean;
  hasAsyncStopHook: boolean;
  windowsBashOnlyMatchers: string[];
  enabledPlugins: string[];
  parseErrors: number;
}

export interface ClaudeMinerResult {
  stats: ClaudeMinerStats;
  memories: ClaudeMemorySummary[];
  crossClientDiff: CrossClientDiffSummary;
  themeCounts: Record<string, number>;
  rawSnippets: RawEvidenceSnippet[];
  warnings: string[];
}

export interface CoAuthoredByStats {
  claude: number;
  codex: number;
  gemini: number;
  antigravity: number;
  otherAi: number;
  totalAi: number;
  multiAgentRatio: number;
}

export interface CnbProbeSummary {
  attempted: boolean;
  available: boolean;
  prsScanned: number;
  verificationSectionCount: number;
  reason?: string;
}

export interface GitMinerResult {
  isGitRepo: boolean;
  gitCommitsScanned: number;
  fixCommitCount: number;
  fixWithTestCount: number;
  fixWithRegressionCount: number;
  fixWithRegressionRatio: number;
  harnessAndRuleCommitCount: number;
  revertCommitCount: number;
  coAuthoredBy: CoAuthoredByStats;
  commitTypes: Record<string, number>;
  dualPlatformMentionCount: number;
  cnbProbe?: CnbProbeSummary;
  rawSnippets: RawEvidenceSnippet[];
  warnings: string[];
}

export interface ExternalClusterCandidateSuggestion {
  kind: IngestCandidateKind;
  title: string;
  summary: string;
  recommendedTier: PrivacyTier;
  targetFile: string;
  draftContent: string;
  confidence?: number;
}

export interface ExternalClustererInput {
  stats: IngestSourceStats;
  redactedSnippets: Array<{
    id: string;
    source: IngestEvidence['source'];
    topic: string;
    text: string;
  }>;
  deterministicCandidateTitles: string[];
}

export interface TextOnlyClusterer {
  readonly name: string;
  cluster(
    input: ExternalClustererInput,
  ): Promise<ExternalClusterCandidateSuggestion[]>;
}

export type ExternalCliProvider = 'claude' | 'codex' | 'gemini';

export interface SafeCliClusterOptions {
  provider: ExternalCliProvider;
  binaryPath?: string;
  timeoutMs?: number;
  envPrivateValues?: Record<string, string>;
  blocklist?: DlpBlocklistConfig;
  homeDir?: string;
}

export interface SafeCliInvocationPlan {
  command: string;
  args: string[];
  cwd: string;
  toolsDisabled: true;
  env: Record<string, string>;
}

export interface RunIngestOptions extends IngestRunRequest {
  /** Alias for `withCnb` for callers that prefer `includeCnb`. */
  includeCnb?: boolean;
  envPrivateValues?: Record<string, string>;
  blocklist?: DlpBlocklistConfig;
  maxHistoryEntries?: number;
  clusterer?: TextOnlyClusterer;
  onProgress?: (stage: string, percent: number) => void;
}

export interface RunIngestResult extends IngestRunResponse {
  candidates: DetailedIngestCandidate[];
  claudeStats: ClaudeMinerStats;
  crossClientDiff: CrossClientDiffSummary;
  gitStats: Omit<GitMinerResult, 'rawSnippets'>;
  redactionSummary: {
    totalRedactions: number;
    appliedRules: string[];
  };
  warnings: string[];
}

export interface ApproveCandidatesOptions extends IngestApproveRequest {
  candidates: IngestCandidate[];
  homeDir?: string;
  envPrivateValues?: Record<string, string>;
  blocklist?: DlpBlocklistConfig;
}

export interface ApproveCandidatesResult extends IngestApproveResponse {
  blockedReasons: string[];
}
