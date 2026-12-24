import { describe, expect, it } from 'vitest';
import {
  ANTIGRAVITY_MAX_RULE_BYTES,
  CapConfigSchema,
  McpServerSchema,
  RuleDefinitionSchema,
  checkRuleBudgets,
  checkRuleHijacking,
  normalizeTargetId,
} from '../src/index.js';

describe('CAP Schema & Rule Budget / Hijack Checkers', () => {
  it('validates CAP config, L1 paths constraint, and MCP launch vs attach_endpoint', () => {
    const parsed = CapConfigSchema.parse({ name: 'starter-profile' });
    expect(parsed.version).toBe(1);
    expect(parsed.budgets.maxSingleRuleBytes).toBe(24_000);
    expect(normalizeTargetId('agy')).toBe('antigravity');
    expect(normalizeTargetId('claude')).toBe('claude-code');

    // L1 rule without paths must fail schema validation
    expect(() =>
      RuleDefinitionSchema.parse({
        id: 'missing-paths',
        layer: 'L1',
        file: 'rules/L1-scoped/bad.md',
        content: '# Bad L1',
      }),
    ).toThrow(/paths/);

    // MCP attach_endpoint without endpoint must fail
    expect(() =>
      McpServerSchema.parse({
        name: 'cdp',
        mode: 'attach_endpoint',
      }),
    ).toThrow(/endpoint/);

    // MCP launch without command must fail
    expect(() =>
      McpServerSchema.parse({
        name: 'fs-tool',
        mode: 'launch',
      }),
    ).toThrow(/command/);
  });

  it('flags single rule file exceeding Antigravity 24,000 B cap with split suggestions', () => {
    const bigSectionA = `## Architecture Reference Index\n${'Reference entry line with metadata.\n'.repeat(420)}`;
    const bigSectionB = `## Windows Shell Notes\n${'Windows rule detail line.\n'.repeat(420)}`;
    const oversized = `# Workspace Rules\n\n${bigSectionA}\n\n${bigSectionB}`;
    expect(Buffer.byteLength(oversized, 'utf8')).toBeGreaterThan(
      ANTIGRAVITY_MAX_RULE_BYTES,
    );

    const report = checkRuleBudgets([
      {
        id: 'workspace-agents',
        file: 'AGENTS.md',
        content: oversized,
        layer: 'L0',
        alwaysOn: true,
      },
    ]);

    expect(report.passed).toBe(false);
    expect(report.files[0]?.severity).toBe('error');
    expect(report.files[0]?.code).toBe('RULE_SINGLE_FILE_EXCEEDED');
    expect(report.files[0]?.overflowBytes).toBeGreaterThan(0);
    expect(report.files[0]?.splitSuggestions.length).toBeGreaterThanOrEqual(2);
    expect(
      report.files[0]?.splitSuggestions.some(
        (s) => s.recommendedTarget === 'references/',
      ),
    ).toBe(true);
  });

  it('flags aggregate always-on rules exceeding 20,000 tokens', () => {
    // Three ~16 KB CJK-heavy rules stay under 24 KB each, but combined exceed 20,000 tokens
    const cjkChunk = '这是一段用于测试跨端规则总预算上限的中文工程约束文本。\n'.repeat(210);
    expect(Buffer.byteLength(cjkChunk, 'utf8')).toBeLessThan(24_000);

    const report = checkRuleBudgets([
      { id: 'r1', file: 'rules/a.md', content: cjkChunk, layer: 'L0' },
      { id: 'r2', file: 'rules/b.md', content: cjkChunk, layer: 'L0' },
      { id: 'r3', file: 'rules/c.md', content: cjkChunk, layer: 'L0' },
    ]);

    expect(report.passed).toBe(false);
    expect(report.aggregateSeverity).toBe('error');
    expect(report.totalAlwaysOnTokens).toBeGreaterThan(20_000);
  });

  it('detects always-on rule hijacking a disable-model-invocation skill while ignoring explicit exemptions', () => {
    const findings = checkRuleHijacking(
      [
        {
          id: 'L0-core',
          file: 'AGENTS.md',
          layer: 'L0',
          alwaysOn: true,
          content: [
            '# Routing Table',
            '| Bugfix | 必须调用 /heavy-debug-flow 走完整七步流程 |',
            '| Retired | 不再强制调用 /heavy-debug-flow 流程 |',
            '| Manual | Explicit only: /manual-audit should never invoke automatically |',
          ].join('\n'),
        },
      ],
      [
        {
          name: 'heavy-debug-flow',
          frontmatter: {
            name: 'heavy-debug-flow',
            description: 'Heavy workflow',
            disableModelInvocation: true,
            supersedes: [],
            tags: [],
            layer: 'L2',
            overrides: undefined,
          },
        },
        {
          name: 'manual-audit',
          frontmatter: {
            name: 'manual-audit',
            description: 'Manual audit',
            disableModelInvocation: true,
            supersedes: [],
            tags: [],
            layer: 'L2',
            overrides: undefined,
          },
        },
      ],
    );

    expect(findings.length).toBe(1);
    expect(findings[0]?.skillName).toBe('heavy-debug-flow');
    expect(findings[0]?.line).toBe(2);
    expect(findings[0]?.code).toBe('RULE_HIJACKS_DISABLED_SKILL');
  });
});
