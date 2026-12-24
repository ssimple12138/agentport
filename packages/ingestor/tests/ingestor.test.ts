import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  approveIngestCandidates,
  buildSafeCliClusterInvocation,
  createSafeCliClusterer,
  mineGitHistory,
  parseYamlDocument,
  runIngest,
  type TextOnlyClusterer,
} from '../src/index.js';

const perTestTempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  perTestTempDirs.push(dir);
  return dir;
}

function runGit(cwd: string, args: string[]): void {
  const res = spawnSync(
    'git',
    [
      '-C',
      cwd,
      '-c',
      'core.fsmonitor=false',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.autocrlf=false',
      ...args,
    ],
    {
      encoding: 'utf8',
      windowsHide: true,
      shell: false,
    },
  );
  if (res.error || res.status !== 0) {
    throw new Error(
      `git ${args.join(' ')} failed: ${res.error?.message || res.stderr || res.stdout}`,
    );
  }
}

interface SyntheticFixture {
  root: string;
  homeDir: string;
  workspaceDir: string;
  envPrivatePath: string;
  blocklistPath: string;
  secrets: {
    apiKey: string;
    email: string;
    envVal: string;
    blockTerm: string;
  };
}

let sharedFixture: SyntheticFixture;

beforeAll(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agentport-ingestor-shared-'));
  const homeDir = path.join(root, 'home-synth-user');
  const workspaceDir = path.join(root, 'workspace-synth');
  await fs.mkdir(path.join(homeDir, '.claude', 'projects', 'demo-app', 'memory'), {
    recursive: true,
  });
  await fs.mkdir(path.join(homeDir, '.claude', 'skills', 'cognitive-debt'), {
    recursive: true,
  });
  await fs.mkdir(path.join(homeDir, '.codex', 'skills'), { recursive: true });
  await fs.mkdir(path.join(homeDir, '.gemini', 'skills'), { recursive: true });
  await fs.mkdir(path.join(homeDir, '.agents', 'skills'), { recursive: true });
  await fs.mkdir(path.join(workspaceDir, '.codex', 'skills', 'team-release-flow'), {
    recursive: true,
  });

  const secrets = {
    apiKey: 'sk-live-SynthTestSecretKey9876543210abcd',
    email: 'synth.engineer@internal-example.corp',
    envVal: 'nebula_doc_id_445566',
    blockTerm: 'ProjectNebulaX',
  };

  // Workspace L3 team skill (must NOT be copied as personal L1 skill draft)
  await fs.writeFile(
    path.join(workspaceDir, '.codex', 'skills', 'team-release-flow', 'SKILL.md'),
    '---\nname: team-release-flow\ndescription: Workspace L3 release workflow.\n---\n# Release\n',
    'utf8',
  );

  // 1. ~/.claude/history.jsonl (rapid follow-ups <=30s, short steers, themes, + secrets to scrub)
  const baseTs = Date.UTC(2026, 10, 15, 10, 0, 0);
  const historyLines = [
    {
      sessionId: 'sess-1',
      timestamp: baseTs,
      display:
        'Please fix the IPC bug and double-check dual-platform Android and PC logs, do not modify existing tests.',
      project: workspaceDir,
    },
    {
      sessionId: 'sess-1',
      timestamp: baseTs + 12_000, // <=30s rapid follow-up!
      display: `不要用 Set-Content 写中文文档，也别用 PowerShell &&，参考 ${secrets.blockTerm}`,
      project: workspaceDir,
    },
    {
      sessionId: 'sess-1',
      timestamp: baseTs + 25_000, // <=30s rapid follow-up!
      display: '继续推进', // <=15 char short steer
      project: workspaceDir,
    },
    {
      sessionId: 'sess-1',
      timestamp: baseTs + 120_000, // >30s (NOT rapid)
      display: '直接改', // <=15 char short steer
      project: workspaceDir,
    },
    {
      sessionId: 'sess-2',
      timestamp: baseTs + 86_400_000,
      display: `复用已有 CLI 不要写一次性脚本，邮箱 ${secrets.email} 和 key ${secrets.apiKey} 不应泄露`,
      project: workspaceDir,
    },
    {
      sessionId: 'sess-2',
      timestamp: baseTs + 86_400_000 + 8_000, // <=30s rapid follow-up!
      display: '复用已有 CLI 检查双端真机未验证项并补回归测试',
      project: workspaceDir,
    },
    {
      sessionId: 'sess-2',
      timestamp: baseTs + 86_400_000 + 60_000,
      display: '看源码和日志', // <=15 char short steer
      project: workspaceDir,
    },
    {
      sessionId: 'sess-2',
      timestamp: baseTs + 86_400_000 + 120_000,
      display: `Check ${secrets.envVal} in ${path.join(homeDir, '.claude', 'notes.md')}`,
      project: workspaceDir,
    },
  ];
  await fs.writeFile(
    path.join(homeDir, '.claude', 'history.jsonl'),
    `${historyLines.map((l) => JSON.stringify(l)).join('\n')}\n{malformed-json-line\n`,
    'utf8',
  );

  // 2. ~/.claude.json
  await fs.writeFile(
    path.join(homeDir, '.claude.json'),
    JSON.stringify(
      {
        numStartups: 48,
        promptQueueUseCount: 120,
        skillUsage: {
          'pstack:in-your-own-words': { usageCount: 22, lastUsedAt: baseTs },
          'team-release-flow': { usageCount: 18, lastUsedAt: baseTs },
          'pstack:reframe': { usageCount: 14, lastUsedAt: baseTs },
          'cognitive-debt': { usageCount: 9, lastUsedAt: baseTs },
        },
        pluginUsage: {
          'pstack@cursor-plugins': { usageCount: 36, lastUsedAt: baseTs },
        },
      },
      null,
      2,
    ),
    'utf8',
  );

  // 3. ~/.claude/skills/cognitive-debt/SKILL.md
  await fs.writeFile(
    path.join(homeDir, '.claude', 'skills', 'cognitive-debt', 'SKILL.md'),
    '---\nname: cognitive-debt\ndescription: Reduce cognitive debt via interactive practice.\n---\n# Cognitive Debt\n',
    'utf8',
  );

  // 4. Auto-Memory files (index + portable + private/internal)
  const memDir = path.join(homeDir, '.claude', 'projects', 'demo-app', 'memory');
  await fs.writeFile(
    path.join(memDir, 'MEMORY.md'),
    '# Memory Index\n- feedback_verify.md\n',
    'utf8',
  );
  await fs.writeFile(
    path.join(memDir, 'feedback_verify.md'),
    [
      '---',
      'name: dual-source-verification',
      'description: Always verify both source code and runtime logs before claiming root cause.',
      'type: feedback',
      '---',
      '',
      'Always read architecture docs and runtime logs before fixing bugs; never mock the boundary layer.',
    ].join('\n'),
    'utf8',
  );
  await fs.writeFile(
    path.join(memDir, 'private_internal_portal.md'),
    [
      '---',
      'name: internal-portal-notes',
      'description: Internal tooling pointer for corporate portal.',
      'type: reference',
      '---',
      '',
      `Internal portal at https://portal.corp.internal/docs/${secrets.envVal} for ${secrets.blockTerm}.`,
    ].join('\n'),
    'utf8',
  );

  // 5. ~/.claude/settings.json
  await fs.writeFile(
    path.join(homeDir, '.claude', 'settings.json'),
    JSON.stringify(
      {
        env: {
          CLAUDE_CODE_USE_POWERSHELL_TOOL: '1',
        },
        statusLine: {
          type: 'command',
          command: 'node ~/.claude/statusline.mjs',
        },
        enabledPlugins: {
          'pstack@cursor-plugins': true,
        },
        hooks: {
          PreToolUse: [
            {
              matcher: 'Bash',
              hooks: [{ type: 'command', command: 'node guard.cjs' }],
            },
          ],
          Stop: [
            {
              hooks: [
                {
                  type: 'command',
                  command: 'node stop-sync.mjs',
                  async: true,
                },
              ],
            },
          ],
        },
      },
      null,
      2,
    ),
    'utf8',
  );

  // 6. Synthetic Git repo with 2 branches (testing deduplication & metrics)
  runGit(workspaceDir, ['init', '-b', 'main']);
  runGit(workspaceDir, ['config', 'user.name', 'Synth Dev']);
  runGit(workspaceDir, ['config', 'user.email', 'dev@example.com']);

  await fs.writeFile(
    path.join(workspaceDir, 'AGENTS.md'),
    '# Rules\nAlways write regression tests.\n',
    'utf8',
  );
  await fs.mkdir(path.join(workspaceDir, 'src'), { recursive: true });
  await fs.writeFile(
    path.join(workspaceDir, 'src', 'app.ts'),
    'export const ok = true;\n',
    'utf8',
  );
  runGit(workspaceDir, ['add', '.']);
  runGit(workspaceDir, [
    'commit',
    '--no-verify',
    '-m',
    'feat(core): initial workspace setup\n\nCo-Authored-By: Claude <noreply@example.com>',
  ]);

  await fs.writeFile(
    path.join(workspaceDir, 'src', 'app.ts'),
    'export const ok = true; export const v = 2;\n',
    'utf8',
  );
  await fs.writeFile(
    path.join(workspaceDir, 'src', 'ipc.regression.test.ts'),
    'export const tested = true;\n',
    'utf8',
  );
  runGit(workspaceDir, ['add', '.']);
  runGit(workspaceDir, [
    'commit',
    '--no-verify',
    '-m',
    'fix(ipc): preserve transport error across dual-platform Android and PC\n\nCo-Authored-By: Claude <noreply@example.com>',
  ]);

  runGit(workspaceDir, ['checkout', '-b', 'codex/feature-branch']);
  await fs.writeFile(
    path.join(workspaceDir, 'src', 'ui.ts'),
    'export const ui = 1;\n',
    'utf8',
  );
  runGit(workspaceDir, ['add', '.']);
  runGit(workspaceDir, [
    'commit',
    '--no-verify',
    '-m',
    'fix(ui): minor label alignment\n\nCo-Authored-By: Codex <noreply@example.com>',
  ]);

  await fs.mkdir(path.join(workspaceDir, '.codex', 'hooks'), { recursive: true });
  await fs.writeFile(
    path.join(workspaceDir, '.codex', 'hooks', 'guard.cjs'),
    'process.exit(0);\n',
    'utf8',
  );
  runGit(workspaceDir, ['add', '.']);
  runGit(workspaceDir, [
    'commit',
    '--no-verify',
    '-m',
    'fix(harness): enforce PowerShell matcher coverage\n\nCo-Authored-By: Antigravity <noreply@example.com>',
  ]);

  await fs.writeFile(
    path.join(workspaceDir, 'src', 'ui.ts'),
    'export const ui = 0;\n',
    'utf8',
  );
  runGit(workspaceDir, ['add', '.']);
  runGit(workspaceDir, [
    'commit',
    '--no-verify',
    '-m',
    'Revert "fix(ui): minor label alignment"',
  ]);

  runGit(workspaceDir, ['checkout', 'main']);

  // 7. Dynamic .env.private and dlp-blocklist.local.yaml
  const envPrivatePath = path.join(root, '.env.private');
  await fs.writeFile(
    envPrivatePath,
    `PRIVATE_DOC_ID=${secrets.envVal}\n`,
    'utf8',
  );
  const blocklistPath = path.join(root, 'dlp-blocklist.local.yaml');
  await fs.writeFile(
    blocklistPath,
    `terms:\n  - ${secrets.blockTerm}\n`,
    'utf8',
  );

  sharedFixture = {
    root,
    homeDir,
    workspaceDir,
    envPrivatePath,
    blocklistPath,
    secrets,
  };
}, 30_000);

afterEach(async () => {
  while (perTestTempDirs.length > 0) {
    const dir = perTestTempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

afterAll(async () => {
  if (sharedFixture?.root) {
    await fs.rm(sharedFixture.root, { recursive: true, force: true });
  }
});

describe('@agentport/ingestor end-to-end extraction & DLP gating', () => {
  it('mines synthetic ~/.claude + multi-branch Git repo, excludes L3 workspace skills from L1 personal drafts, clusters 3 families, and leaks ZERO raw secrets', async () => {
    const result = await runIngest({
      homeDir: sharedFixture.homeDir,
      workspaceDir: sharedFixture.workspaceDir,
      envPrivatePath: sharedFixture.envPrivatePath,
      blocklistPath: sharedFixture.blocklistPath,
      includeCnb: false,
    });

    // Claude miner stats
    expect(result.stats.claudeHistoryEntries).toBe(8);
    expect(result.claudeStats.parseErrors).toBe(1);
    expect(result.claudeStats.promptQueueUseCount).toBe(120);
    expect(result.stats.repeatCorrectionCount).toBe(3);
    expect(result.claudeStats.shortSteerCount).toBe(3);
    expect(result.stats.autoMemoryFiles).toBe(2);
    expect(result.stats.topSkills[0]?.name).toBe('pstack:in-your-own-words');
    expect(result.claudeStats.hasStatusLine).toBe(true);
    expect(result.claudeStats.hasAsyncStopHook).toBe(true);
    expect(result.claudeStats.windowsBashOnlyMatchers).toContain('Bash');
    expect(result.crossClientDiff.workspaceSkills).toContain('team-release-flow');
    expect(result.crossClientDiff.missingInAntigravity).toContain(
      'in-your-own-words',
    );
    expect(result.crossClientDiff.missingInCodex).toContain('cognitive-debt');

    // L3 workspace team skill MUST NOT be emitted as personal L1 skill-draft
    expect(
      result.candidates.some((c) => c.id === 'cand-skill-gap-team-release-flow'),
    ).toBe(false);
    expect(
      result.candidates.some((c) => c.id === 'cand-skill-gap-in-your-own-words'),
    ).toBe(true);

    // Git miner stats (5 unique commits across 2 branches, deduplicated)
    expect(result.gitStats.isGitRepo).toBe(true);
    expect(result.stats.gitCommitsScanned).toBe(5);
    expect(result.stats.fixCommitCount).toBe(3);
    expect(result.stats.fixWithRegressionCount).toBe(1);
    expect(result.stats.fixWithRegressionRatio).toBeCloseTo(1 / 3, 2);
    expect(result.gitStats.coAuthoredBy.claude).toBe(2);
    expect(result.gitStats.coAuthoredBy.codex).toBe(1);
    expect(result.gitStats.coAuthoredBy.antigravity).toBe(1);
    expect(result.gitStats.harnessAndRuleCommitCount).toBeGreaterThanOrEqual(2);
    expect(result.gitStats.revertCommitCount).toBe(1);

    // Three clustered candidate categories present
    const categories = new Set(result.candidates.map((c) => c.category));
    expect(categories.has('rule-or-skill')).toBe(true);
    expect(categories.has('anti-pattern-or-hook')).toBe(true);
    expect(categories.has('eval-seed')).toBe(true);

    // Private memory candidate recommended for L2-private
    const privateCand = result.candidates.find(
      (c) => c.id === 'cand-skill-private-memories-l2',
    );
    expect(privateCand?.recommendedTier).toBe('L2-private');

    // DLP scan caught raw issues AND redaction scrubbed all of them
    expect(result.dlpResult.blockedCount).toBeGreaterThan(0);
    expect(result.redactionSummary.totalRedactions).toBeGreaterThan(0);
    expect(
      result.candidates.some((c) => (c.redactionDiff?.redactionCount ?? 0) > 0),
    ).toBe(true);

    // ZERO raw sensitive values anywhere in serialized output
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(sharedFixture.secrets.apiKey);
    expect(serialized).not.toContain(sharedFixture.secrets.email);
    expect(serialized).not.toContain(sharedFixture.secrets.envVal);
    expect(serialized).not.toContain(sharedFixture.secrets.blockTerm);
    expect(serialized).not.toContain('home-synth-user');
  });

  it('enforces Fail-Closed DLP gate on L1 approval, merges L0/YAML idempotently, and permits L2 private writes', async () => {
    const ingest = await runIngest({
      homeDir: sharedFixture.homeDir,
      workspaceDir: sharedFixture.workspaceDir,
      envPrivatePath: sharedFixture.envPrivatePath,
      blocklistPath: sharedFixture.blocklistPath,
    });

    const publicDir = path.join(await makeTempDir('agentport-l1-'), 'public');
    const privateDir = path.join(await makeTempDir('agentport-l2-'), 'private');

    const l0Cand = ingest.candidates.find(
      (c) => c.id === 'cand-rule-prompt-steer',
    )!;
    const antiCand = ingest.candidates.find(
      (c) => c.id === 'cand-antipattern-core-guards',
    )!;
    const l2Cand = ingest.candidates.find(
      (c) => c.id === 'cand-skill-private-memories-l2',
    )!;
    expect(l0Cand).toBeDefined();
    expect(antiCand).toBeDefined();
    expect(l2Cand).toBeDefined();

    // 1. Attempt approving L1 with a leaked blocklist term + secret + .env.private value -> MUST BLOCK atomically!
    const blockedRes = await approveIngestCandidates({
      runId: ingest.runId,
      candidates: ingest.candidates,
      publicProfileDir: publicDir,
      privateProfileDir: privateDir,
      envPrivatePath: sharedFixture.envPrivatePath,
      blocklistPath: sharedFixture.blocklistPath,
      decisions: [
        { candidateId: l0Cand.id, action: 'approve-l1' },
        {
          candidateId: antiCand.id,
          action: 'approve-l1',
          editedContent: `# Leaked\nDo not leak ${sharedFixture.secrets.blockTerm} or ${sharedFixture.secrets.apiKey} or ${sharedFixture.secrets.envVal}\n`,
        },
      ],
    });

    expect(blockedRes.blockedByDlp).toBe(true);
    expect(blockedRes.appliedCount).toBe(0);
    expect(blockedRes.writtenFiles).toEqual([]);
    expect(blockedRes.blockedReasons.length).toBeGreaterThanOrEqual(3);
    expect(blockedRes.dlpResult?.passed).toBe(false);
    expect(JSON.stringify(blockedRes)).not.toContain(
      sharedFixture.secrets.apiKey,
    );
    expect(JSON.stringify(blockedRes)).not.toContain(
      sharedFixture.secrets.envVal,
    );
    await expect(fs.access(publicDir)).rejects.toThrow();

    // 2. Approve clean L1 (L0 + anti-patterns) + private L2 + reject one
    const regCand = ingest.candidates.find(
      (c) => c.id === 'cand-rule-regression-discipline',
    )!;
    const approvedRes = await approveIngestCandidates({
      runId: ingest.runId,
      candidates: ingest.candidates,
      publicProfileDir: publicDir,
      privateProfileDir: privateDir,
      envPrivatePath: sharedFixture.envPrivatePath,
      blocklistPath: sharedFixture.blocklistPath,
      decisions: [
        { candidateId: l0Cand.id, action: 'approve-l1' },
        { candidateId: regCand.id, action: 'approve-l1' },
        { candidateId: antiCand.id, action: 'approve-l1' },
        {
          candidateId: l2Cand.id,
          action: 'approve-l2',
          editedContent: `# Private L2\nInternal ref: ${sharedFixture.secrets.blockTerm}\n`,
        },
      ],
    });

    expect(approvedRes.blockedByDlp).toBe(false);
    expect(approvedRes.appliedCount).toBe(4);
    expect(approvedRes.writtenFiles.length).toBe(3); // L0 merged 2 candidates + anti-patterns + L2 skill

    // Re-approving the same L0 and anti-patterns candidate is idempotent (no duplicate entries)
    const repeatRes = await approveIngestCandidates({
      runId: ingest.runId,
      candidates: ingest.candidates,
      publicProfileDir: publicDir,
      privateProfileDir: privateDir,
      decisions: [
        { candidateId: l0Cand.id, action: 'approve-l1' },
        { candidateId: antiCand.id, action: 'approve-l1' },
      ],
    });
    expect(repeatRes.blockedByDlp).toBe(false);

    const l0Text = await fs.readFile(
      path.join(publicDir, 'rules', 'L0-core.md'),
      'utf8',
    );
    expect(l0Text.match(/agentport:cand-rule-prompt-steer:start/g)?.length).toBe(
      1,
    );
    const antiYaml = parseYamlDocument<{ anti_patterns: Array<{ id: string }> }>(
      await fs.readFile(
        path.join(publicDir, 'rules', 'anti-patterns.yaml'),
        'utf8',
      ),
    );
    const uniqueIds = new Set(antiYaml.anti_patterns.map((a) => a.id));
    expect(uniqueIds.size).toBe(antiYaml.anti_patterns.length);

    const writtenL2 = await fs.readFile(
      path.join(privateDir, l2Cand.targetFile),
      'utf8',
    );
    expect(writtenL2).toContain(sharedFixture.secrets.blockTerm);
  });

  it('rejects path traversal in targetFile during candidate approval and handles non-git directories gracefully', async () => {
    const nonGitDir = await makeTempDir('agentport-nongit-');
    const gitRes = await mineGitHistory({ workspaceDir: nonGitDir });
    expect(gitRes.isGitRepo).toBe(false);
    expect(gitRes.gitCommitsScanned).toBe(0);
    expect(gitRes.warnings.length).toBeGreaterThan(0);

    await expect(
      approveIngestCandidates({
        runId: 'run-trav',
        publicProfileDir: nonGitDir,
        candidates: [
          {
            id: 'evil-1',
            kind: 'rule-l0',
            title: 'Bad path',
            summary: 'Path escape test',
            confidence: 0.9,
            recommendedTier: 'L1-public',
            estimatedBytes: 10,
            targetFile: '../../escape.md',
            draftContent: 'escaped',
            evidence: [],
            dlpClean: true,
            status: 'pending',
          },
        ],
        decisions: [{ candidateId: 'evil-1', action: 'approve-l1' }],
      }),
    ).rejects.toThrow(/traversal/i);
  });

  it('constructs strict tool-disabled empty-cwd CLI invocations and enforces fail-closed outbound DLP in custom/CLI clusterers', async () => {
    const emptyDir = await makeTempDir('agentport-empty-cwd-');
    const claudePlan = buildSafeCliClusterInvocation('claude', 'hello', emptyDir);
    expect(claudePlan.cwd).toBe(emptyDir);
    expect(claudePlan.toolsDisabled).toBe(true);
    expect(claudePlan.args).toContain('--tools');
    expect(claudePlan.args).toContain('--strict-mcp-config');
    expect(claudePlan.args).toContain('{"mcpServers":{}}');

    const codexPlan = buildSafeCliClusterInvocation('codex', 'hello', emptyDir);
    expect(codexPlan.cwd).toBe(emptyDir);
    expect(codexPlan.args).toContain('shell_tool');
    expect(codexPlan.args).toContain('mcp_servers={}');

    const geminiPlan = buildSafeCliClusterInvocation('gemini', 'hello', emptyDir);
    expect(geminiPlan.cwd).toBe(emptyDir);
    expect(geminiPlan.args).toContain('--allowed-tools');

    let seenPayload = '';
    const mockClusterer: TextOnlyClusterer = {
      name: 'mock-text-only',
      async cluster(input) {
        seenPayload = JSON.stringify(input);
        return [
          {
            kind: 'anti-pattern',
            title: 'Avoid mocking IPC boundaries',
            summary: 'Synthesized by tool-less clusterer',
            recommendedTier: 'L1-public',
            targetFile: 'rules/anti-patterns.yaml',
            draftContent:
              'anti_patterns:\n  - id: no-ipc-mock\n    title: Do not mock IPC\n    symptom: Fake green\n    trigger: IPC fix\n    remedy: Test real serializer\n',
            confidence: 0.85,
          },
        ];
      },
    };

    const res = await runIngest({
      homeDir: sharedFixture.homeDir,
      workspaceDir: sharedFixture.workspaceDir,
      envPrivatePath: sharedFixture.envPrivatePath,
      blocklistPath: sharedFixture.blocklistPath,
      useCluster: true,
      clusterer: mockClusterer,
    });

    expect(seenPayload).not.toContain(sharedFixture.secrets.apiKey);
    expect(seenPayload).not.toContain(sharedFixture.secrets.blockTerm);
    expect(seenPayload).not.toContain(sharedFixture.secrets.envVal);
    expect(
      res.candidates.some((c) => c.title === 'Avoid mocking IPC boundaries'),
    ).toBe(true);

    const cliClusterer = createSafeCliClusterer({
      provider: 'claude',
      binaryPath: 'nonexistent-binary-never-called',
    });
    await expect(
      cliClusterer.cluster({
        stats: res.stats,
        redactedSnippets: [
          {
            id: 's1',
            source: 'claude-history',
            topic: 'test',
            text: 'opaque=A7x9Kp2Qm4Wz8Nv1Bc5Rt3Yf6Hj0Ld9Sg2Xk4Vm',
          },
        ],
        deterministicCandidateTitles: [],
      }),
    ).rejects.toThrow(/Blocked external clustering payload/i);
  });
});
