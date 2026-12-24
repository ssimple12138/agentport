import type {
  CapProfile,
  ReconcileResult,
  TargetId,
} from '@agentport/core';

export type CapabilityLevel = 'Native' | 'Adapted' | 'Emulated' | 'Unsupported';

export interface DegradationEntry {
  capability: string;
  target: TargetId;
  level: CapabilityLevel;
  severity: 'ok' | 'info' | 'warn' | 'error';
  summary: string;
  detail?: string;
  recommendation?: string;
}

export interface CompiledFile {
  /** Normalized POSIX path relative to the target root. */
  relativePath: string;
  /** Absolute path where the compiled file will be written. */
  targetPath: string;
  /** Rendered UTF-8 content (for json-merge, JSON string of partial overlay OR merged result). */
  content: string;
  /** Whether to overwrite file or deep-merge into existing JSON file. */
  mode: 'write' | 'json-merge';
  /** Top-level keys managed by agentport when mode is json-merge. */
  managedKeys?: string[];
  executable?: boolean;
  description?: string;
}

export interface CompileWarning {
  code: string;
  severity: 'info' | 'warn' | 'error';
  message: string;
  file?: string;
  recommendation?: string;
}

export interface SupersedesConflict {
  newSkill: string;
  supersededSkill: string;
  conflictingPath: string;
  target: TargetId;
  action: string;
}

export interface DiscoveredSkillInfo {
  name: string;
  skillFile: string;
  dir: string;
  source: string;
  description: string;
  disableModelInvocation: boolean;
  supersedes: string[];
  rawContent: string;
}

export interface DiscoveredTargetAssets {
  target: TargetId;
  detected: boolean;
  ruleFiles: string[];
  skills: DiscoveredSkillInfo[];
  hookFiles: string[];
  mcpFiles: string[];
  plugins: string[];
}

export interface CompileContext {
  /** Target output root directory (e.g. workspaceDir or per-target test root). */
  targetRoot: string;
  /** Optional home directory used to check existing skills/plugins for conflicts (read-only). */
  homeDir?: string;
  /** Optional workspace directory for macro expansion & team bridge detection. */
  workspaceDir?: string;
  /** Target OS platform ('win32' | 'darwin' | 'linux'). Defaults to process.platform. */
  platform?: NodeJS.Platform;
  /** Pre-discovered skills across target roots (optional; auto-discovered if omitted). */
  discoveredSkills?: DiscoveredSkillInfo[];
  /** Pre-discovered global browser plugins (optional; auto-discovered if omitted). */
  installedGlobalPlugins?: string[];
}

export interface CompileResult {
  target: TargetId;
  targetRoot: string;
  files: CompiledFile[];
  degradation: DegradationEntry[];
  warnings: CompileWarning[];
  errors: CompileWarning[];
  conflicts: SupersedesConflict[];
}

export interface ApplyOptions {
  manifestPath?: string;
}

export interface ApplyResult {
  target: TargetId;
  reconcile: ReconcileResult;
}

export interface TargetAdapter {
  readonly id: TargetId;
  readonly displayName: string;
  discover(env: ScanEnvironmentInput): Promise<DiscoveredTargetAssets>;
  checkDegradation(profile: CapProfile, ctx: CompileContext): DegradationEntry[];
  compile(profile: CapProfile, ctx: CompileContext): Promise<CompileResult>;
  apply(
    profile: CapProfile,
    result: CompileResult,
    opts?: ApplyOptions,
  ): Promise<ApplyResult>;
}

export interface ScanEnvironmentInput {
  homeDir: string;
  workspaceDir?: string;
  platform?: NodeJS.Platform;
}

export type ScanFaultCategory =
  | 'rule-budget-overflow'
  | 'rule-hijacking'
  | 'windows-matcher-missing'
  | 'missing-safety-hooks'
  | 'hook-fail-open-risk'
  | 'hardcoded-host-path'
  | 'nonstandard-plugin-rule'
  | 'duplicate-or-competing-skill'
  | 'unbridged-team-skills'
  | 'stale-skill-mirror'
  | 'unscoped-rule-pollution'
  | 'mcp-cdp-conflict'
  | 'unportable-capability';

export interface ScanFinding {
  id: string;
  category: ScanFaultCategory;
  severity: 'critical' | 'error' | 'warn' | 'info';
  target: TargetId | 'cross-target';
  title: string;
  path?: string;
  detail: string;
  recommendation: string;
  evidence?: Record<string, unknown>;
}

export interface ScanReport {
  scannedAt: string;
  durationMs: number;
  platform: NodeJS.Platform;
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
  findings: ScanFinding[];
}
