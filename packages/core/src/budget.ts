import type { BudgetConfig, RuleDefinition, SkillDefinition } from './schema.js';

export const ANTIGRAVITY_MAX_RULE_BYTES = 24_000;
export const ANTIGRAVITY_WARN_RULE_BYTES = 18_000;
export const L0_CORE_RECOMMENDED_BYTES = 12_000;
export const ANTIGRAVITY_MAX_TOTAL_TOKENS = 20_000;
export const ANTIGRAVITY_WARN_TOTAL_TOKENS = 16_000;

export interface RuleBudgetInput {
  id: string;
  file: string;
  content: string;
  layer: 'L0' | 'L1' | 'L2' | 'L3';
  alwaysOn?: boolean;
}

export interface SplitSuggestion {
  heading: string;
  bytes: number;
  estimatedTokens: number;
  recommendedTarget: 'L1-scoped' | 'L2-skills' | 'references/';
}

export interface RuleFileBudgetFinding {
  id: string;
  file: string;
  layer: RuleBudgetInput['layer'];
  bytes: number;
  estimatedTokens: number;
  severity: 'ok' | 'warn' | 'error';
  code:
    | 'OK'
    | 'RULE_SINGLE_FILE_EXCEEDED'
    | 'RULE_SINGLE_FILE_WARNING'
    | 'L0_CORE_SOFT_LIMIT';
  message: string;
  overflowBytes: number;
  splitSuggestions: SplitSuggestion[];
}

export interface RuleBudgetReport {
  passed: boolean;
  totalAlwaysOnBytes: number;
  totalAlwaysOnTokens: number;
  aggregateSeverity: 'ok' | 'warn' | 'error';
  aggregateMessage: string;
  files: RuleFileBudgetFinding[];
  limits: BudgetConfig;
}

export interface RuleHijackFinding {
  severity: 'error';
  code: 'RULE_HIJACKS_DISABLED_SKILL';
  ruleFile: string;
  ruleId: string;
  line: number;
  skillName: string;
  snippet: string;
  suggestion: string;
}

const CJK_REGEX = /[\u3400-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]/g;

/**
 * Conservative BPE-like token estimate for mixed CJK + Latin Markdown text.
 * Ensures CJK-heavy rules are not underestimated against the 20,000-token cap.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  const cjkMatches = text.match(CJK_REGEX);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const nonCjkCount = Math.max(0, text.length - cjkCount);
  // CJK characters typically average ~1.1-1.3 tokens in modern tokenizers; ASCII ~0.25 tokens/char.
  return Math.ceil(cjkCount * 1.2 + nonCjkCount / 4);
}

/**
 * Inspects Markdown headings (## / ###) to recommend concrete large sections to offload.
 */
export function generateSplitSuggestions(
  content: string,
  maxSuggestions = 5,
): SplitSuggestion[] {
  const lines = content.split(/\r?\n/);
  interface Section {
    heading: string;
    lines: string[];
  }
  const sections: Section[] = [];
  let current: Section | null = null;

  for (const line of lines) {
    const headingMatch = /^(#{2,3})\s+(.+)$/.exec(line);
    if (headingMatch) {
      if (current) {
        sections.push(current);
      }
      current = { heading: headingMatch[2]!.trim(), lines: [line] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  if (current) {
    sections.push(current);
  }

  const scored = sections
    .map((sec) => {
      const text = sec.lines.join('\n');
      const bytes = Buffer.byteLength(text, 'utf8');
      const estimatedTokens = estimateTokens(text);
      const lowerHeading = sec.heading.toLowerCase();
      let recommendedTarget: SplitSuggestion['recommendedTarget'] = 'L2-skills';
      if (
        /索引|index|目录|reference|历史|example|范例|表|matrix|log|附录/.test(
          lowerHeading,
        )
      ) {
        recommendedTarget = 'references/';
      } else if (
        /windows|android|electron|ui|css|token|test|git|path/.test(lowerHeading)
      ) {
        recommendedTarget = 'L1-scoped';
      }
      return {
        heading: sec.heading,
        bytes,
        estimatedTokens,
        recommendedTarget,
      };
    })
    .filter((s) => s.bytes >= 512)
    .sort((a, b) => b.bytes - a.bytes);

  return scored.slice(0, maxSuggestions);
}

export function checkRuleBudgets(
  rules: RuleBudgetInput[],
  customLimits?: Partial<BudgetConfig>,
): RuleBudgetReport {
  const limits: BudgetConfig = {
    maxSingleRuleBytes:
      customLimits?.maxSingleRuleBytes ?? ANTIGRAVITY_MAX_RULE_BYTES,
    warnSingleRuleBytes:
      customLimits?.warnSingleRuleBytes ?? ANTIGRAVITY_WARN_RULE_BYTES,
    maxL0CoreBytes: customLimits?.maxL0CoreBytes ?? L0_CORE_RECOMMENDED_BYTES,
    maxTotalRuleTokens:
      customLimits?.maxTotalRuleTokens ?? ANTIGRAVITY_MAX_TOTAL_TOKENS,
    warnTotalRuleTokens:
      customLimits?.warnTotalRuleTokens ?? ANTIGRAVITY_WARN_TOTAL_TOKENS,
  };

  const files: RuleFileBudgetFinding[] = [];
  let totalAlwaysOnBytes = 0;
  let totalAlwaysOnTokens = 0;
  let hasError = false;

  for (const rule of rules) {
    const bytes = Buffer.byteLength(rule.content, 'utf8');
    const estimatedTokens = estimateTokens(rule.content);
    const isAlwaysOn = rule.alwaysOn ?? rule.layer === 'L0';

    if (isAlwaysOn) {
      totalAlwaysOnBytes += bytes;
      totalAlwaysOnTokens += estimatedTokens;
    }

    if (bytes > limits.maxSingleRuleBytes) {
      hasError = true;
      const overflowBytes = bytes - limits.maxSingleRuleBytes;
      files.push({
        id: rule.id,
        file: rule.file,
        layer: rule.layer,
        bytes,
        estimatedTokens,
        severity: 'error',
        code: 'RULE_SINGLE_FILE_EXCEEDED',
        overflowBytes,
        message: `Rule "${rule.file}" is ${bytes.toLocaleString()} bytes, exceeding the ${limits.maxSingleRuleBytes.toLocaleString()}-byte limit by ${overflowBytes.toLocaleString()} bytes (tail content will be silently truncated in Antigravity).`,
        splitSuggestions: generateSplitSuggestions(rule.content),
      });
    } else if (bytes > limits.warnSingleRuleBytes) {
      files.push({
        id: rule.id,
        file: rule.file,
        layer: rule.layer,
        bytes,
        estimatedTokens,
        severity: 'warn',
        code: 'RULE_SINGLE_FILE_WARNING',
        overflowBytes: 0,
        message: `Rule "${rule.file}" is ${bytes.toLocaleString()} bytes (approaching the ${limits.maxSingleRuleBytes.toLocaleString()}-byte truncation limit).`,
        splitSuggestions: generateSplitSuggestions(rule.content),
      });
    } else if (rule.layer === 'L0' && bytes > limits.maxL0CoreBytes) {
      files.push({
        id: rule.id,
        file: rule.file,
        layer: rule.layer,
        bytes,
        estimatedTokens,
        severity: 'warn',
        code: 'L0_CORE_SOFT_LIMIT',
        overflowBytes: 0,
        message: `L0 core rule "${rule.file}" is ${bytes.toLocaleString()} bytes (exceeds recommended ${limits.maxL0CoreBytes.toLocaleString()}-byte L0 core budget; consider moving conditional detail into L1-scoped or L2-skills).`,
        splitSuggestions: generateSplitSuggestions(rule.content),
      });
    } else {
      files.push({
        id: rule.id,
        file: rule.file,
        layer: rule.layer,
        bytes,
        estimatedTokens,
        severity: 'ok',
        code: 'OK',
        overflowBytes: 0,
        message: `Rule "${rule.file}" is within budget (${bytes.toLocaleString()} bytes, ~${estimatedTokens.toLocaleString()} tokens).`,
        splitSuggestions: [],
      });
    }
  }

  let aggregateSeverity: RuleBudgetReport['aggregateSeverity'] = 'ok';
  let aggregateMessage = `Aggregate always-on rules: ${totalAlwaysOnBytes.toLocaleString()} bytes (~${totalAlwaysOnTokens.toLocaleString()} / ${limits.maxTotalRuleTokens.toLocaleString()} tokens).`;

  if (totalAlwaysOnTokens > limits.maxTotalRuleTokens) {
    aggregateSeverity = 'error';
    hasError = true;
    aggregateMessage = `Aggregate always-on rules (~${totalAlwaysOnTokens.toLocaleString()} tokens) exceed the ${limits.maxTotalRuleTokens.toLocaleString()}-token Antigravity budget; lower-priority rules will be demoted to file-path pointers.`;
  } else if (totalAlwaysOnTokens > limits.warnTotalRuleTokens) {
    aggregateSeverity = 'warn';
    aggregateMessage = `Aggregate always-on rules (~${totalAlwaysOnTokens.toLocaleString()} tokens) are approaching the ${limits.maxTotalRuleTokens.toLocaleString()}-token budget.`;
  }

  return {
    passed: !hasError,
    totalAlwaysOnBytes,
    totalAlwaysOnTokens,
    aggregateSeverity,
    aggregateMessage,
    files,
    limits,
  };
}

const FORCE_ROUTE_KEYWORDS = [
  '必须',
  '强制',
  '一律',
  '统一调用',
  '调用',
  '先走',
  '走',
  '路由',
  '触发',
  '执行',
  'must',
  'always',
  'mandatory',
  'invoke',
  'route to',
  'run',
  'trigger',
  'call',
  '->',
  '→',
];

const NEGATIVE_EXEMPT_KEYWORDS = [
  '不再强制',
  '不要调用',
  '禁止调用',
  '禁止自动',
  '不得调用',
  '仅手动',
  '显式调用',
  '不要自动',
  'do not auto',
  'never invoke',
  'explicit only',
  'manual only',
  'retired',
  'deprecated',
];

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Statically detects when always-on rules force-route to skills declared with
 * `disable-model-invocation: true` (Rule hijacking Skill invocation policy).
 */
export function checkRuleHijacking(
  rules: Pick<RuleDefinition, 'id' | 'file' | 'layer' | 'content' | 'alwaysOn'>[],
  skills: Pick<SkillDefinition, 'name' | 'frontmatter'>[],
): RuleHijackFinding[] {
  const disabledSkills = skills.filter(
    (skill) => skill.frontmatter.disableModelInvocation === true,
  );
  if (disabledSkills.length === 0) {
    return [];
  }

  const findings: RuleHijackFinding[] = [];

  for (const rule of rules) {
    const isAlwaysOn = rule.alwaysOn ?? rule.layer === 'L0';
    if (!isAlwaysOn) continue;

    const lines = rule.content.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx] ?? '';
      const lower = line.toLowerCase();

      // Skip explicit negations/exemptions stating the skill is NOT forced.
      if (NEGATIVE_EXEMPT_KEYWORDS.some((kw) => lower.includes(kw))) {
        continue;
      }

      for (const skill of disabledSkills) {
        const nameEscaped = escapeRegExp(skill.name);
        const slashPattern = new RegExp(`(^|[^a-zA-Z0-9_-])/${nameEscaped}(?![a-zA-Z0-9_-])`, 'i');
        const barePattern = new RegExp(`(^|[^a-zA-Z0-9_-])${nameEscaped}(?![a-zA-Z0-9_-])`, 'i');

        const mentionsSlash = slashPattern.test(line);
        const mentionsBare = barePattern.test(line);
        if (!mentionsSlash && !mentionsBare) continue;

        const isTableRoutingRow = line.trim().startsWith('|') && line.includes('|');
        const hasForceVerb = FORCE_ROUTE_KEYWORDS.some((kw) => lower.includes(kw));

        if (hasForceVerb || (mentionsSlash && isTableRoutingRow)) {
          findings.push({
            severity: 'error',
            code: 'RULE_HIJACKS_DISABLED_SKILL',
            ruleFile: rule.file,
            ruleId: rule.id,
            line: idx + 1,
            skillName: skill.name,
            snippet: line.trim().slice(0, 180),
            suggestion: `Remove automatic routing to "/${skill.name}" from always-on rule "${rule.file}" (line ${idx + 1}), or remove "disable-model-invocation: true" from the skill if automatic invocation is genuinely desired.`,
          });
        }
      }
    }
  }

  return findings;
}
