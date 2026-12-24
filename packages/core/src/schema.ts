import { z } from 'zod';

export const TARGET_IDS = [
  'claude-code',
  'codex-cli',
  'gemini-cli',
  'antigravity',
] as const;

export const TargetIdSchema = z.enum(TARGET_IDS);
export type TargetId = z.infer<typeof TargetIdSchema>;

const TARGET_ALIASES: Record<string, TargetId> = {
  claude: 'claude-code',
  'claude-code': 'claude-code',
  codex: 'codex-cli',
  'codex-cli': 'codex-cli',
  gemini: 'gemini-cli',
  'gemini-cli': 'gemini-cli',
  agy: 'antigravity',
  antigravity: 'antigravity',
};

export function normalizeTargetId(input: string): TargetId {
  const normalized = TARGET_ALIASES[input.trim().toLowerCase()];
  if (!normalized) {
    throw new Error(
      `Unsupported target "${input}". Expected one of: claude, codex, gemini, antigravity (or full IDs: ${TARGET_IDS.join(', ')}).`,
    );
  }
  return normalized;
}

export function parseTargetList(input?: string | string[]): TargetId[] {
  if (!input) {
    return [...TARGET_IDS];
  }
  const rawList = Array.isArray(input)
    ? input
    : input
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
  if (rawList.length === 0) {
    return [...TARGET_IDS];
  }
  const unique = new Set<TargetId>();
  for (const item of rawList) {
    unique.add(normalizeTargetId(item));
  }
  return [...unique];
}

export const RuleLayerSchema = z.enum(['L0', 'L1', 'L2', 'L3']);
export type RuleLayer = z.infer<typeof RuleLayerSchema>;

export const PrivacyTierSchema = z.enum([
  'L1-public',
  'L2-private',
  'L3-workspace',
]);
export type PrivacyTier = z.infer<typeof PrivacyTierSchema>;

export const RuleDefinitionSchema = z
  .object({
    id: z.string().min(1),
    layer: RuleLayerSchema,
    title: z.string().optional(),
    file: z.string().min(1),
    content: z.string(),
    paths: z.array(z.string().min(1)).optional(),
    alwaysOn: z.boolean().optional(),
    description: z.string().optional(),
  })
  .superRefine((rule, ctx) => {
    if (rule.layer === 'L1' && (!rule.paths || rule.paths.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['paths'],
        message: `L1 scoped rule "${rule.id}" must declare at least one glob in "paths" to avoid always-on context pollution.`,
      });
    }
  });
export type RuleDefinition = z.infer<typeof RuleDefinitionSchema>;

export const SkillTargetOverrideSchema = z.object({
  description: z.string().min(1).max(1024).optional(),
});

function partialTargetRecord<T extends z.ZodTypeAny>(valueSchema: T) {
  return z
    .object({
      'claude-code': valueSchema.optional(),
      'codex-cli': valueSchema.optional(),
      'gemini-cli': valueSchema.optional(),
      antigravity: valueSchema.optional(),
    })
    .strict();
}

export const SkillFrontmatterSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(64)
      .regex(
        /^[a-z0-9][a-z0-9-]*$/,
        'Skill name must be lowercase alphanumeric with hyphens (agentskills.io specification).',
      ),
    description: z.string().min(1).max(1024),
    'disable-model-invocation': z.boolean().optional(),
    disableModelInvocation: z.boolean().optional(),
    supersedes: z.array(z.string().min(1)).optional(),
    tags: z.array(z.string().min(1)).optional(),
    layer: z.enum(['L1', 'L2', 'L3']).optional(),
    overrides: partialTargetRecord(SkillTargetOverrideSchema).optional(),
  })
  .transform((val) => ({
    name: val.name,
    description: val.description,
    disableModelInvocation:
      val.disableModelInvocation ?? val['disable-model-invocation'] ?? false,
    supersedes: val.supersedes ?? [],
    tags: val.tags ?? [],
    layer: val.layer ?? 'L2',
    overrides: val.overrides,
  }));
export type SkillFrontmatter = z.infer<typeof SkillFrontmatterSchema>;

export const SkillDefinitionSchema = z.object({
  name: z.string().min(1),
  dir: z.string().min(1),
  skillFile: z.string().min(1),
  frontmatter: SkillFrontmatterSchema,
  body: z.string(),
  rawContent: z.string(),
  scripts: z.array(z.string()).default([]),
  references: z.array(z.string()).default([]),
  evals: z.array(z.string()).default([]),
});
export type SkillDefinition = z.infer<typeof SkillDefinitionSchema>;

export const HookEventSchema = z.enum([
  'SessionStart',
  'PreToolUse',
  'PostToolUse',
  'PreInvocation',
  'PostInvocation',
  'Stop',
]);
export type HookEvent = z.infer<typeof HookEventSchema>;

export const HookCapabilitySchema = z.enum([
  'shell.exec',
  'file.edit',
  'file.write',
  'file.read',
  'worktree.create',
  'cdp.navigate',
  'mcp.call',
  'any',
]);
export type HookCapability = z.infer<typeof HookCapabilitySchema>;

export const UnifiedHookSchema = z.object({
  id: z.string().min(1),
  description: z.string().optional(),
  event: HookEventSchema,
  capabilities: z.array(HookCapabilitySchema).default(['any']),
  matcherOverride: partialTargetRecord(z.string().min(1)).optional(),
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  timeoutSec: z.number().int().positive().max(600).default(30),
  async: z.boolean().default(false),
  failClosed: z.boolean().default(true),
  enabled: z.boolean().default(true),
  blockExitCode: z.number().int().min(1).max(255).default(2),
  statusMessage: z.string().optional(),
});
export type UnifiedHook = z.infer<typeof UnifiedHookSchema>;

export const HooksFileSchema = z.object({
  hooks: z.array(UnifiedHookSchema).default([]),
});
export type HooksFile = z.infer<typeof HooksFileSchema>;

export const ModelTierSchema = z.enum(['fast', 'inherit', 'strong']);
export type ModelTier = z.infer<typeof ModelTierSchema>;

export const SandboxModeSchema = z.enum([
  'read-only',
  'workspace-write',
  'danger-full-access',
]);
export type SandboxMode = z.infer<typeof SandboxModeSchema>;

export const SubagentSchema = z.object({
  name: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9-_]*$/, 'Subagent name must be lowercase alphanumeric/hyphen/underscore.'),
  description: z.string().min(1),
  instructions: z.string().min(1),
  model_tier: ModelTierSchema.default('inherit'),
  model_overrides: partialTargetRecord(z.string().min(1)).optional(),
  tools: z.array(z.string().min(1)).optional(),
  sandbox_mode: SandboxModeSchema.default('read-only'),
});
export type SubagentDefinition = z.infer<typeof SubagentSchema>;

export const McpModeSchema = z.enum(['launch', 'attach_endpoint']);
export type McpMode = z.infer<typeof McpModeSchema>;

export const McpServerSchema = z
  .object({
    name: z.string().min(1),
    mode: McpModeSchema,
    command: z.string().min(1).optional(),
    args: z.array(z.string()).default([]),
    endpoint: z.string().url().optional(),
    env: z.record(z.string(), z.string()).default({}),
    browserConflictCheck: z.boolean().default(false),
    enabled: z.boolean().default(true),
    description: z.string().optional(),
  })
  .superRefine((server, ctx) => {
    if (server.mode === 'launch' && !server.command) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['command'],
        message: `MCP server "${server.name}" in "launch" mode requires a "command".`,
      });
    }
    if (server.mode === 'attach_endpoint' && !server.endpoint) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['endpoint'],
        message: `MCP server "${server.name}" in "attach_endpoint" mode requires an explicit "endpoint" URL.`,
      });
    }
  });
export type McpServerDefinition = z.infer<typeof McpServerSchema>;

export const McpServersFileSchema = z.object({
  servers: z.array(McpServerSchema).default([]),
});
export type McpServersFile = z.infer<typeof McpServersFileSchema>;

export const AntiPatternSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  symptom: z.string().min(1),
  trigger: z.string().min(1),
  remedy: z.string().min(1),
  severity: z.enum(['high', 'medium', 'low']).default('medium'),
  enforcement: z.enum(['hook', 'rule']).default('rule'),
  pattern: z.string().optional(),
});
export type AntiPattern = z.infer<typeof AntiPatternSchema>;

export const AntiPatternsFileSchema = z.object({
  anti_patterns: z.array(AntiPatternSchema).default([]),
});
export type AntiPatternsFile = z.infer<typeof AntiPatternsFileSchema>;

export const BudgetConfigSchema = z.object({
  maxSingleRuleBytes: z.number().int().positive().default(24_000),
  warnSingleRuleBytes: z.number().int().positive().default(18_000),
  maxL0CoreBytes: z.number().int().positive().default(12_000),
  maxTotalRuleTokens: z.number().int().positive().default(20_000),
  warnTotalRuleTokens: z.number().int().positive().default(16_000),
});
export type BudgetConfig = z.infer<typeof BudgetConfigSchema>;

export const TargetModelMapSchema = z.object({
  fast: z.string().min(1),
  inherit: z.string().min(1),
  strong: z.string().min(1),
});
export type TargetModelMap = z.infer<typeof TargetModelMapSchema>;

export const DEFAULT_MODEL_REGISTRY: Record<TargetId, TargetModelMap> = {
  'claude-code': {
    fast: 'claude-haiku-4-5',
    inherit: 'inherit',
    strong: 'claude-opus-4-6',
  },
  'codex-cli': {
    fast: 'gpt-5-mini',
    inherit: 'gpt-5.3-codex',
    strong: 'gpt-5.4',
  },
  'gemini-cli': {
    fast: 'gemini-2.5-flash',
    inherit: 'gemini-2.5-pro',
    strong: 'gemini-2.5-pro',
  },
  antigravity: {
    fast: 'gemini-2.5-flash',
    inherit: 'auto',
    strong: 'gemini-2.5-pro',
  },
};

export const FeaturesConfigSchema = z.object({
  statusLine: z
    .object({
      enabled: z.boolean().default(false),
      script: z.string().optional(),
    })
    .optional(),
  promptQueueSteer: z.boolean().default(true),
  teamSkillBridge: z.array(z.string().min(1)).default([]),
});

export const CapConfigSchema = z.object({
  version: z.literal(1).default(1),
  name: z.string().min(1),
  description: z.string().optional(),
  privacy_tier: PrivacyTierSchema.default('L1-public'),
  targets: z.array(TargetIdSchema).default([...TARGET_IDS]),
  budgets: BudgetConfigSchema.default({}),
  model_registry: partialTargetRecord(TargetModelMapSchema).default({}),
  allowed_models: partialTargetRecord(z.array(z.string().min(1))).optional(),
  features: FeaturesConfigSchema.default({}),
});
export type CapConfig = z.infer<typeof CapConfigSchema>;

export interface CapProfile {
  rootDir: string;
  config: CapConfig;
  rules: RuleDefinition[];
  skills: SkillDefinition[];
  hooks: UnifiedHook[];
  subagents: SubagentDefinition[];
  mcpServers: McpServerDefinition[];
  antiPatterns: AntiPattern[];
}
