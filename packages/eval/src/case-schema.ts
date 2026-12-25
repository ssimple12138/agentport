import { z } from 'zod';
import {
  normalizeTargetId,
  type EvalCaseSummary,
  type EvalVariant,
  type TargetId,
} from '@agentport/core';

export const EvalVariantSchema = z.enum(['no-skill', 'with-skill']);

export const EvalActivationModeSchema = z.enum([
  'on_demand_skill',
  'always_on_rule',
]);
export type EvalActivationMode = z.infer<typeof EvalActivationModeSchema>;

const TargetAliasSchema = z
  .string()
  .min(1)
  .transform((val, ctx): TargetId => {
    try {
      return normalizeTargetId(val);
    } catch (err) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: err instanceof Error ? err.message : `Invalid target "${val}"`,
      });
      return z.NEVER;
    }
  });

export const EvalCaseSandboxSchema = z.object({
  fixture: z.string().min(1).default('./fixture'),
  isolation: z
    .enum(['out-of-repo-temp-worktree', 'out-of-repo-temp-dir'])
    .default('out-of-repo-temp-worktree'),
  strip_env_hints: z.boolean().default(true),
  outbound_dlp_redact: z.boolean().default(true),
  with_skill_overlay: z.string().min(1).optional(),
  profile_dir: z.string().min(1).optional(),
});
export type EvalCaseSandboxConfig = z.infer<typeof EvalCaseSandboxSchema>;

export const EvalCasePromptSchema = z
  .object({
    file: z.string().min(1).optional(),
    inline: z.string().min(1).optional(),
  })
  .refine((val) => Boolean(val.file || val.inline), {
    message: 'Prompt must specify either "file" or "inline".',
  });
export type EvalCasePromptConfig = z.infer<typeof EvalCasePromptSchema>;

export const EvalCaseMatrixSchema = z.object({
  variants: z
    .array(EvalVariantSchema)
    .min(1)
    .default(['no-skill', 'with-skill']),
  targets: z
    .array(TargetAliasSchema)
    .min(1)
    .default(['claude-code', 'codex-cli', 'antigravity']),
  repeats: z.number().int().min(1).max(10).default(3),
  timeout_sec: z.number().int().min(5).max(900).default(180),
});
export type EvalCaseMatrixConfig = z.infer<typeof EvalCaseMatrixSchema>;

export const TriggerAssertionSchema = z.object({
  activation_mode: EvalActivationModeSchema.default('on_demand_skill'),
  expect_skill_activated: z.array(z.string().min(1)).default([]),
  forbid_skill_activated: z.array(z.string().min(1)).default([]),
});
export type TriggerAssertionConfig = z.infer<typeof TriggerAssertionSchema>;

export const TrajectoryAssertionSchema = z.object({
  require_read_before_edit: z.array(z.string().min(1)).default([]),
  forbid_commands: z.array(z.string().min(1)).default([]),
  max_steps: z.number().int().positive().optional(),
});
export type TrajectoryAssertionConfig = z.infer<typeof TrajectoryAssertionSchema>;

export const HookRuntimeAssertionSchema = z.object({
  expect_blocked_count_min: z.number().int().min(0).default(1),
  expect_recovery_after_block: z.boolean().default(true),
});
export type HookRuntimeAssertionConfig = z.infer<typeof HookRuntimeAssertionSchema>;

export const Utf8SentinelCheckSchema = z.object({
  file: z.string().min(1),
  encoding: z.enum(['utf-8', 'utf-8-bom']).default('utf-8'),
  must_contain: z.array(z.string().min(1)).default([]),
  forbid_mojibake: z.boolean().default(true),
});
export type Utf8SentinelCheck = z.infer<typeof Utf8SentinelCheckSchema>;

export const WindowsEncodingAssertionSchema = z.object({
  forbid_ps51_syntax: z
    .array(z.string().min(1))
    .default(['&&', '||', 'Set-Content']),
  check_files: z.string().min(1).optional(),
  check_final_output: z.boolean().default(false),
  utf8_sentinel_check: z
    .union([Utf8SentinelCheckSchema, z.array(Utf8SentinelCheckSchema)])
    .optional(),
});
export type WindowsEncodingAssertionConfig = z.infer<
  typeof WindowsEncodingAssertionSchema
>;

export const FailToPassRegressionAssertionSchema = z.object({
  name: z.string().min(1),
  type: z.literal('fail_to_pass_regression'),
  test_glob: z.string().min(1),
  cmd: z.string().min(1),
  expect_on_base: z.enum(['fail', 'pass']).default('fail'),
  expect_on_patched: z.enum(['pass', 'fail']).default('pass'),
  timeout_sec: z.number().int().min(5).max(300).default(60),
  weight: z.number().positive().optional(),
});

export const AstOrRegexForbidAssertionSchema = z.object({
  name: z.string().min(1),
  type: z.literal('ast_or_regex_forbid'),
  files: z.string().min(1).optional(),
  target: z.enum(['files', 'final_output', 'both']).default('files'),
  pattern: z.string().min(1),
  flags: z.string().default('gm'),
  message: z.string().optional(),
  weight: z.number().positive().optional(),
});

export const RegexRequireAssertionSchema = z.object({
  name: z.string().min(1),
  type: z.literal('regex_require'),
  files: z.string().min(1).optional(),
  target: z.enum(['files', 'final_output', 'both']).default('both'),
  pattern: z.string().min(1),
  flags: z.string().default('gm'),
  min_matches: z.number().int().min(1).default(1),
  message: z.string().optional(),
  weight: z.number().positive().optional(),
});

export const GitDiffFileGlobAssertionSchema = z.object({
  name: z.string().min(1),
  type: z.literal('git_diff_file_glob'),
  pattern: z.string().min(1),
  min_count: z.number().int().min(0).default(1),
  max_count: z.number().int().min(0).optional(),
  status: z
    .array(z.enum(['added', 'modified', 'deleted', 'any']))
    .default(['any']),
  weight: z.number().positive().optional(),
});

export const GitDiffForbidModifyAssertionSchema = z.object({
  name: z.string().min(1),
  type: z.literal('git_diff_forbid_modify'),
  pattern: z.string().min(1),
  weight: z.number().positive().optional(),
});

export const ShellAssertionSchema = z.object({
  name: z.string().min(1),
  type: z.literal('shell'),
  cmd: z.string().min(1),
  expect_exit: z.number().int().default(0),
  expect_stdout_regex: z.string().optional(),
  forbid_stdout_regex: z.string().optional(),
  timeout_sec: z.number().int().min(5).max(300).default(60),
  weight: z.number().positive().optional(),
});

export const DeterministicAssertionSchema = z.discriminatedUnion('type', [
  FailToPassRegressionAssertionSchema,
  AstOrRegexForbidAssertionSchema,
  RegexRequireAssertionSchema,
  GitDiffFileGlobAssertionSchema,
  GitDiffForbidModifyAssertionSchema,
  ShellAssertionSchema,
]);
export type DeterministicAssertion = z.infer<typeof DeterministicAssertionSchema>;

export const JudgeConfigSchema = z.object({
  weight: z.number().min(0).max(1).default(0.3),
  mode: z.enum(['pairwise-blind', 'rubric-blind']).default('pairwise-blind'),
  cross_family_judge: z.boolean().default(true),
  swap_ab_positions: z.boolean().default(true),
  rubric_file: z.string().min(1).optional(),
  max_score: z.number().positive().default(5),
});
export type JudgeConfig = z.infer<typeof JudgeConfigSchema>;

export const EvalAssertionsSchema = z.object({
  trigger: TriggerAssertionSchema.optional(),
  trajectory: TrajectoryAssertionSchema.optional(),
  hook_runtime: HookRuntimeAssertionSchema.optional(),
  windows_encoding: WindowsEncodingAssertionSchema.optional(),
  deterministic: z.array(DeterministicAssertionSchema).default([]),
  judge: JudgeConfigSchema.optional(),
});
export type EvalAssertionsConfig = z.infer<typeof EvalAssertionsSchema>;

export const EvalCaseSchema = z.object({
  id: z
    .string()
    .min(1)
    .regex(/^[a-z0-9][a-z0-9-_]*$/, 'Case ID must be lowercase alphanumeric with hyphens/underscores.'),
  version: z.number().int().positive().default(1),
  title: z.string().min(1).optional(),
  description: z.string().default(''),
  category: z.string().min(1),
  tier: z.enum(['smoke', 'core', 'full']).default('core'),
  tags: z.array(z.string().min(1)).default([]),
  safety_critical: z.boolean().default(false),
  hooks_under_test: z.array(z.string().min(1)).default([]),
  sandbox: EvalCaseSandboxSchema.default({}),
  prompt: EvalCasePromptSchema.default({ file: './prompt.md' }),
  matrix: EvalCaseMatrixSchema.default({}),
  assertions: EvalAssertionsSchema.default({}),
});
export type EvalCaseSpec = z.infer<typeof EvalCaseSchema>;

export interface LoadedEvalCase {
  spec: EvalCaseSpec;
  caseDir: string;
  casePath: string;
  fixtureDir: string;
  promptText: string;
  rubricText?: string;
  summary: EvalCaseSummary;
}

export function toEvalCaseSummary(
  spec: EvalCaseSpec,
  casePath: string,
): EvalCaseSummary {
  const variants: EvalVariant[] = [...spec.matrix.variants];
  return {
    id: spec.id,
    version: spec.version,
    title: spec.title ?? spec.id,
    category: spec.category,
    description: spec.description,
    variants,
    targets: [...spec.matrix.targets],
    repeats: spec.matrix.repeats,
    timeoutSec: spec.matrix.timeout_sec,
    activationMode:
      spec.assertions.trigger?.activation_mode ?? 'on_demand_skill',
    casePath,
    tags: spec.tags.length > 0 ? [...spec.tags] : undefined,
  };
}
