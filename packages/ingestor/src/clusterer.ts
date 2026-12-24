import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  maskSecret,
  parseEnvPrivateContent,
  redactOutbound,
  scanDlp,
  type DlpBlocklistConfig,
  type DlpFinding,
  type DlpScanResult,
  type IngestEvidence,
  type IngestSourceStats,
  type PrivacyTier,
} from '@agentport/core';
import type {
  ClaudeMinerResult,
  DetailedIngestCandidate,
  ExternalClusterCandidateSuggestion,
  ExternalClustererInput,
  GitMinerResult,
  IngestClusterCategory,
  IngestRedactionDiff,
  RawEvidenceSnippet,
  SafeCliClusterOptions,
  SafeCliInvocationPlan,
  TextOnlyClusterer,
} from './types.js';
import { parseYamlDocument, stringifyYamlDocument } from './yaml-utils.js';

export interface ClusterSignalsOptions {
  homeDir?: string;
  envPrivatePath?: string;
  envPrivateValues?: Record<string, string>;
  blocklistPath?: string;
  blocklist?: DlpBlocklistConfig;
  useCluster?: boolean;
  clusterer?: TextOnlyClusterer;
}

export interface ClusterSignalsResult {
  dlpResult: DlpScanResult;
  candidates: DetailedIngestCandidate[];
  redactionSummary: {
    totalRedactions: number;
    appliedRules: string[];
  };
}

export interface LoadedDlpPolicy {
  envPrivateValues: Record<string, string>;
  blocklist: DlpBlocklistConfig;
}

export async function loadDlpPolicy(options: {
  envPrivatePath?: string;
  envPrivateValues?: Record<string, string>;
  blocklistPath?: string;
  blocklist?: DlpBlocklistConfig;
}): Promise<LoadedDlpPolicy> {
  const envPrivateValues: Record<string, string> = {
    ...(options.envPrivateValues ?? {}),
  };
  if (options.envPrivatePath) {
    const rawEnv = await fs.readFile(options.envPrivatePath, 'utf8');
    Object.assign(envPrivateValues, parseEnvPrivateContent(rawEnv));
  }

  const terms = new Set<string>(options.blocklist?.terms ?? []);
  const patterns = new Set<string>(options.blocklist?.patterns ?? []);
  if (options.blocklistPath) {
    const rawBlock = await fs.readFile(options.blocklistPath, 'utf8');
    const parsed = parseYamlDocument<DlpBlocklistConfig | null>(rawBlock);
    if (parsed && typeof parsed === 'object') {
      for (const t of parsed.terms ?? []) {
        if (typeof t === 'string' && t.trim()) terms.add(t.trim());
      }
      for (const p of parsed.patterns ?? []) {
        if (typeof p === 'string' && p.trim()) patterns.add(p.trim());
      }
    }
  }

  return {
    envPrivateValues,
    blocklist: {
      terms: [...terms],
      patterns: [...patterns],
    },
  };
}

/**
 * Sanitizes a DlpScanResult for outbound API / summary usage so raw secrets
 * stored in `finding.match` are replaced by their masked representation.
 */
export function sanitizeDlpResultForOutbound(
  result: DlpScanResult,
  homeDir?: string,
): DlpScanResult {
  const sanitizeFinding = (f: DlpFinding): DlpFinding => ({
    ...f,
    file: homeDir
      ? redactOutbound(f.file, { homeDir }).redactedText
      : f.file,
    match: f.maskedMatch,
    message: homeDir
      ? redactOutbound(f.message, { homeDir }).redactedText
      : f.message,
  });

  return {
    ...result,
    findings: result.findings.map(sanitizeFinding),
    suppressedFindings: result.suppressedFindings.map(sanitizeFinding),
  };
}

/**
 * Runs scanDlp against an in-memory map of virtual files using an isolated
 * temp staging directory that is always cleaned up in `finally`.
 */
export async function scanVirtualFilesDlp(
  files: Record<string, string>,
  policy: LoadedDlpPolicy,
): Promise<DlpScanResult> {
  const tempDir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'agentport-dlp-stage-'),
  );
  try {
    const entries = Object.entries(files);
    if (entries.length === 0) {
      await fs.writeFile(path.join(tempDir, 'empty.txt'), '', 'utf8');
    } else {
      for (const [relPath, content] of entries) {
        const safeRel = relPath
          .replace(/\\/g, '/')
          .replace(/^\/+/, '')
          .replace(/\.\.\//g, '');
        const fullPath = path.join(tempDir, safeRel);
        await fs.mkdir(path.dirname(fullPath), { recursive: true });
        await fs.writeFile(fullPath, content, 'utf8');
      }
    }
    return await scanDlp(tempDir, {
      allowedRoot: tempDir,
      envPrivateValues: policy.envPrivateValues,
      blocklist: policy.blocklist,
    });
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

function createSafeMaskedRedactionDiff(
  rawText: string,
  redactedText: string,
  appliedRules: string[],
  redactionCount: number,
  policy: LoadedDlpPolicy,
  homeDir?: string,
): IngestRedactionDiff | undefined {
  if (redactionCount === 0 || rawText === redactedText) {
    return undefined;
  }

  // Never emit raw secrets on '-' lines: replace detected raw tokens with masked shapes
  // while '+' lines show the final redacted placeholders.
  let maskedBefore = rawText;
  if (homeDir) {
    const escapedHome = homeDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    maskedBefore = maskedBefore.replace(
      new RegExp(escapedHome, 'g'),
      maskSecret(homeDir),
    );
    const posixHome = homeDir.replace(/\\/g, '/');
    const escapedPosix = posixHome.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    maskedBefore = maskedBefore.replace(
      new RegExp(escapedPosix, 'g'),
      maskSecret(posixHome),
    );
  }
  for (const val of Object.values(policy.envPrivateValues)) {
    if (val.length < 4) continue;
    maskedBefore = maskedBefore.split(val).join(maskSecret(val));
  }
  for (const term of policy.blocklist.terms ?? []) {
    if (term.length < 2) continue;
    maskedBefore = maskedBefore.replace(
      new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'),
      maskSecret(term),
    );
  }
  // Ensure no secret/PII pattern survives unmasked even on the '-' preview line
  const secondaryMask = redactOutbound(maskedBefore, {
    homeDir,
    envPrivateValues: policy.envPrivateValues,
    blocklist: policy.blocklist,
  });
  // Differentiate '-' line as masked detection preview vs '+' redacted target output
  const beforeLines = secondaryMask.redactedText
    .replace(/\[REDACTED:([^\]]+)\]/g, '<masked:$1>')
    .replace(/<HOME>/g, '<masked:home-path>')
    .split(/\r?\n/);
  const afterLines = redactedText.split(/\r?\n/);

  const diffLines: string[] = [
    '--- a/raw-evidence (masked)',
    '+++ b/redacted-evidence (safe)',
  ];
  const maxLen = Math.max(beforeLines.length, afterLines.length);
  for (let i = 0; i < maxLen; i += 1) {
    const b = beforeLines[i];
    const a = afterLines[i];
    if (b === a) continue;
    if (b !== undefined) diffLines.push(`-${b}`);
    if (a !== undefined) diffLines.push(`+${a}`);
  }

  return {
    redactionCount,
    appliedRules,
    unifiedDiff: diffLines.join('\n'),
  };
}

function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'habit'
  );
}

function clampConfidence(value: number): number {
  return Number(Math.max(0.35, Math.min(0.98, value)).toFixed(2));
}

function categoryForKind(kind: DetailedIngestCandidate['kind']): IngestClusterCategory {
  if (kind === 'rule-l0' || kind === 'rule-l1' || kind === 'skill-draft') {
    return 'rule-or-skill';
  }
  if (kind === 'anti-pattern' || kind === 'hook-guard') {
    return 'anti-pattern-or-hook';
  }
  return 'eval-seed';
}

interface RedactedSnippetRecord {
  snippet: RawEvidenceSnippet;
  redactedText: string;
  redactionCount: number;
  appliedRules: string[];
  redactionDiff?: IngestRedactionDiff;
}

/**
 * Builds an auditable, tool-disabled CLI invocation plan for external text-only clustering.
 * Always binds to an empty isolated temp cwd and explicitly disables file/shell/MCP tools.
 */
export function buildSafeCliClusterInvocation(
  provider: SafeCliClusterOptions['provider'],
  prompt: string,
  emptyTempCwd: string,
  binaryPath?: string,
): SafeCliInvocationPlan {
  const safeEnv: Record<string, string> = {};
  const allowEnvKeys = [
    'PATH',
    'Path',
    'SYSTEMROOT',
    'SystemRoot',
    'COMSPEC',
    'ComSpec',
    'TEMP',
    'TMP',
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'OPENAI_API_KEY',
    'GEMINI_API_KEY',
  ];
  for (const key of allowEnvKeys) {
    const val = process.env[key];
    if (val !== undefined) {
      safeEnv[key] = val;
    }
  }
  safeEnv.AGENTPORT_TEXT_ONLY_CLUSTER = '1';

  if (provider === 'claude') {
    return {
      command: binaryPath ?? 'claude',
      args: [
        '-p',
        prompt,
        '--tools',
        '',
        '--strict-mcp-config',
        '--mcp-config',
        '{"mcpServers":{}}',
        '--no-session-persistence',
        '--output-format',
        'text',
      ],
      cwd: emptyTempCwd,
      toolsDisabled: true,
      env: safeEnv,
    };
  }

  if (provider === 'codex') {
    return {
      command: binaryPath ?? 'codex',
      args: [
        'exec',
        '--ephemeral',
        '--skip-git-repo-check',
        '--sandbox',
        'read-only',
        '--disable',
        'shell_tool',
        '-c',
        'mcp_servers={}',
        prompt,
      ],
      cwd: emptyTempCwd,
      toolsDisabled: true,
      env: safeEnv,
    };
  }

  return {
    command: binaryPath ?? 'gemini',
    args: ['-p', prompt, '--allowed-tools', '', '--output-format', 'text'],
    cwd: emptyTempCwd,
    toolsDisabled: true,
    env: safeEnv,
  };
}

/**
 * Creates a privacy-enforced external CLI text-only clusterer:
 * 1. Runs redactOutbound + fail-closed scanDlp BEFORE any data leaves the process.
 * 2. Creates a dedicated empty temp directory as `cwd` and deletes it in `finally`.
 * 3. Explicitly disables all file, shell, and MCP tools on the target CLI.
 */
export function createSafeCliClusterer(
  options: SafeCliClusterOptions,
): TextOnlyClusterer {
  return {
    name: `safe-cli:${options.provider}`,
    async cluster(
      input: ExternalClustererInput,
    ): Promise<ExternalClusterCandidateSuggestion[]> {
      const policy: LoadedDlpPolicy = {
        envPrivateValues: options.envPrivateValues ?? {},
        blocklist: options.blocklist ?? { terms: [], patterns: [] },
      };
      const serialized = JSON.stringify(input, null, 2);
      const redacted = redactOutbound(serialized, {
        homeDir: options.homeDir,
        envPrivateValues: policy.envPrivateValues,
        blocklist: policy.blocklist,
      });

      // Fail-closed outbound DLP gate before invoking any external CLI
      const dlpCheck = await scanVirtualFilesDlp(
        { 'outbound-cluster-payload.json': redacted.redactedText },
        policy,
      );
      if (!dlpCheck.passed) {
        throw new Error(
          `Blocked external clustering payload: ${dlpCheck.blockedCount} DLP finding(s) remain after redaction.`,
        );
      }

      const emptyCwd = await fs.mkdtemp(
        path.join(os.tmpdir(), 'agentport-cluster-empty-'),
      );
      try {
        const prompt = [
          'You are a text-only habit clusterer. Do NOT use any tools.',
          'Given the redacted statistics and snippets below, return ONLY a JSON array of candidate suggestions with fields: kind, title, summary, recommendedTier, targetFile, draftContent, confidence.',
          '',
          redacted.redactedText,
        ].join('\n');

        const plan = buildSafeCliClusterInvocation(
          options.provider,
          prompt,
          emptyCwd,
          options.binaryPath,
        );

        const res = spawnSync(plan.command, plan.args, {
          cwd: plan.cwd,
          env: plan.env,
          encoding: 'utf8',
          input: '',
          timeout: options.timeoutMs ?? 60_000,
          windowsHide: true,
          shell: false,
        });

        if (res.error || res.status !== 0) {
          throw new Error(
            `External text-only clusterer (${options.provider}) failed: ${res.error?.message || res.stderr.trim() || `exit ${res.status}`}`,
          );
        }

        const rawOut = res.stdout.trim();
        const jsonMatch = /\[[\s\S]*\]/.exec(rawOut);
        if (!jsonMatch) return [];
        const parsed = JSON.parse(jsonMatch[0]);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(
          (item): item is ExternalClusterCandidateSuggestion =>
            Boolean(
              item &&
                typeof item === 'object' &&
                typeof item.title === 'string' &&
                typeof item.draftContent === 'string' &&
                typeof item.targetFile === 'string',
            ),
        );
      } finally {
        await fs.rm(emptyCwd, { recursive: true, force: true });
      }
    },
  };
}

/**
 * Runs DLP scan & outbound redaction over all mined evidence first,
 * then deterministically clusters into:
 *   1. rule-or-skill (rule-l0 / rule-l1 / skill-draft)
 *   2. anti-pattern-or-hook (anti-pattern / hook-guard)
 *   3. eval-seed (eval-seed)
 * Optionally enriches with a tool-less pure-text external clusterer when `useCluster` is true.
 */
export async function clusterIngestSignals(
  claude: ClaudeMinerResult,
  git: GitMinerResult,
  stats: IngestSourceStats,
  options: ClusterSignalsOptions = {},
): Promise<ClusterSignalsResult> {
  const policy = await loadDlpPolicy(options);

  // =========================================================================
  // Stage 1: Full DLP scan + outbound redaction on all raw snippets
  // =========================================================================
  const allRawSnippets: RawEvidenceSnippet[] = [
    ...claude.rawSnippets,
    ...git.rawSnippets,
  ];

  const virtualRawFiles: Record<string, string> = {};
  for (const snippet of allRawSnippets) {
    virtualRawFiles[`evidence/${snippet.id}.txt`] = snippet.text;
  }
  for (let i = 0; i < claude.memories.length; i += 1) {
    const mem = claude.memories[i]!;
    if (mem.type === 'index') continue;
    virtualRawFiles[`memories/mem-${i + 1}-${slugify(mem.name ?? 'note')}.md`] =
      mem.body;
  }

  const rawDlpResult = await scanVirtualFilesDlp(virtualRawFiles, policy);
  const sanitizedDlpResult = sanitizeDlpResultForOutbound(
    rawDlpResult,
    options.homeDir,
  );

  let totalRedactions = 0;
  const globalAppliedRules = new Set<string>();
  const redactedByTopic = new Map<string, RedactedSnippetRecord[]>();

  // Account for outbound redactions across all full Auto-Memory bodies as well
  for (const mem of claude.memories) {
    if (mem.type === 'index') continue;
    const memRedacted = redactOutbound(mem.body, {
      homeDir: options.homeDir,
      envPrivateValues: policy.envPrivateValues,
      blocklist: policy.blocklist,
    });
    totalRedactions += memRedacted.redactionCount;
    for (const r of memRedacted.appliedRules) globalAppliedRules.add(r);
  }

  for (const snippet of allRawSnippets) {
    const res = redactOutbound(snippet.text, {
      homeDir: options.homeDir,
      envPrivateValues: policy.envPrivateValues,
      blocklist: policy.blocklist,
    });
    totalRedactions += res.redactionCount;
    for (const r of res.appliedRules) globalAppliedRules.add(r);

    const diff = createSafeMaskedRedactionDiff(
      snippet.text,
      res.redactedText,
      res.appliedRules,
      res.redactionCount,
      policy,
      options.homeDir,
    );

    const record: RedactedSnippetRecord = {
      snippet,
      redactedText: res.redactedText,
      redactionCount: res.redactionCount,
      appliedRules: res.appliedRules,
      redactionDiff: diff,
    };
    const bucket = redactedByTopic.get(snippet.topic) ?? [];
    bucket.push(record);
    redactedByTopic.set(snippet.topic, bucket);
  }

  const mergeRedactionDiffs = (
    records: RedactedSnippetRecord[],
  ): IngestRedactionDiff | undefined => {
    const withDiff = records.filter((r) => r.redactionDiff !== undefined);
    if (withDiff.length === 0) return undefined;
    const rules = new Set<string>();
    let count = 0;
    const chunks: string[] = [];
    for (const r of withDiff) {
      count += r.redactionDiff!.redactionCount;
      for (const rule of r.redactionDiff!.appliedRules) rules.add(rule);
      chunks.push(r.redactionDiff!.unifiedDiff);
    }
    return {
      redactionCount: count,
      appliedRules: [...rules],
      unifiedDiff: chunks.slice(0, 3).join('\n'),
    };
  };

  const candidates: DetailedIngestCandidate[] = [];

  const pushCandidate = async (params: {
    id: string;
    kind: DetailedIngestCandidate['kind'];
    title: string;
    summary: string;
    confidence: number;
    recommendedTier: PrivacyTier;
    targetFile: string;
    draftContent: string;
    evidence: IngestEvidence[];
    redactionDiff?: IngestRedactionDiff;
  }): Promise<void> => {
    // Always run outbound redaction on draftContent before final DLP verification
    const draftRedacted = redactOutbound(params.draftContent, {
      homeDir: options.homeDir,
      envPrivateValues: policy.envPrivateValues,
      blocklist: policy.blocklist,
    });
    totalRedactions += draftRedacted.redactionCount;
    for (const r of draftRedacted.appliedRules) globalAppliedRules.add(r);

    const finalDraft = draftRedacted.redactedText;
    const draftDlp = await scanVirtualFilesDlp(
      { [params.targetFile]: finalDraft },
      policy,
    );

    const combinedDiff =
      params.redactionDiff ??
      createSafeMaskedRedactionDiff(
        params.draftContent,
        finalDraft,
        draftRedacted.appliedRules,
        draftRedacted.redactionCount,
        policy,
        options.homeDir,
      );

    const evidenceCount = params.evidence.reduce((sum, e) => sum + e.count, 0);
    candidates.push({
      id: params.id,
      kind: params.kind,
      category: categoryForKind(params.kind),
      title: params.title,
      summary: params.summary,
      confidence: clampConfidence(params.confidence),
      recommendedTier:
        !draftDlp.passed && params.recommendedTier === 'L1-public'
          ? 'L2-private'
          : params.recommendedTier,
      estimatedBytes: Buffer.byteLength(finalDraft, 'utf8'),
      targetFile: params.targetFile,
      draftContent: finalDraft,
      evidence: params.evidence,
      evidenceCount,
      dlpClean: draftDlp.passed,
      redactionDiff: combinedDiff,
      status: 'pending',
    });
  };

  // =========================================================================
  // Stage 2A: Family 1 — rule-or-skill (L0 / L1 / Skill drafts)
  // =========================================================================

  // 1. Prompt-queue / rapid-steer collaboration rule (L0)
  if (
    claude.stats.promptQueueUseCount >= 5 ||
    claude.stats.rapidCorrectionCount >= 2 ||
    claude.stats.shortSteerCount >= 3
  ) {
    const rapidRecs = redactedByTopic.get('rapid-correction') ?? [];
    const steerRecs = redactedByTopic.get('short-steer') ?? [];
    const totalSignals =
      claude.stats.promptQueueUseCount +
      claude.stats.rapidCorrectionCount +
      claude.stats.shortSteerCount;

    const draft = [
      '## High-Autonomy Steering & Follow-Up Discipline',
      '',
      '- When multiple short follow-up prompts arrive within 30 seconds, treat the latest message as the authoritative steering intent without re-asking settled questions.',
      '- Execute reversible local investigation and edits autonomously; only pause for explicit product trade-offs, test assertion changes, or remote publish/push approval.',
      '- Lead responses with a concise recommendation first, then supporting evidence.',
      '',
    ].join('\n');

    await pushCandidate({
      id: 'cand-rule-prompt-steer',
      kind: 'rule-l0',
      title: 'High-autonomy steering & rapid follow-up alignment rule',
      summary: `Detected ${claude.stats.promptQueueUseCount} queued prompts, ${claude.stats.rapidCorrectionCount} <=30s rapid follow-ups, and ${claude.stats.shortSteerCount} short steering commands.`,
      confidence: 0.72 + Math.min(0.24, totalSignals / 100),
      recommendedTier: 'L1-public',
      targetFile: 'rules/L0-core.md',
      draftContent: draft,
      evidence: [
        {
          source: 'claude-history',
          summary: `promptQueueUseCount=${claude.stats.promptQueueUseCount}, rapidFollowUps=${claude.stats.rapidCorrectionCount}, shortSteer=${claude.stats.shortSteerCount} (${Math.round(claude.stats.shortSteerRatio * 100)}%)`,
          count: Math.max(1, claude.stats.rapidCorrectionCount + claude.stats.shortSteerCount),
          redactedSamples: [...rapidRecs, ...steerRecs]
            .slice(0, 4)
            .map((r) => r.redactedText),
        },
      ],
      redactionDiff: mergeRedactionDiffs([...rapidRecs, ...steerRecs]),
    });
  }

  // 2. High-frequency personal skill portability gap (Skill draft)
  // Exclude L3 workspace team skills (those are bridged via skills.json, never copied to L1)
  const workspaceSkillSet = new Set(
    claude.crossClientDiff.workspaceSkills.map((s) => s.toLowerCase()),
  );
  const missingAnywhere = new Set([
    ...claude.crossClientDiff.missingInAntigravity,
    ...claude.crossClientDiff.missingInCodex,
    ...claude.crossClientDiff.missingInGemini,
  ]);
  const topMissingSkills = claude.stats.topSkills.filter((sk) => {
    const slug = sk.name.includes(':')
      ? sk.name.slice(sk.name.lastIndexOf(':') + 1).toLowerCase()
      : sk.name.toLowerCase();
    return (
      sk.count >= 2 &&
      missingAnywhere.has(slug) &&
      !workspaceSkillSet.has(slug) &&
      !workspaceSkillSet.has(sk.name.toLowerCase())
    );
  });

  for (const sk of topMissingSkills.slice(0, 4)) {
    const rawSlug = sk.name.includes(':')
      ? sk.name.slice(sk.name.lastIndexOf(':') + 1)
      : sk.name;
    const slug = slugify(rawSlug);
    const isPrivateSkill = /(?:internal|corp|office|weekly|tapd|cnb|oa|hr)/i.test(
      sk.name,
    );
    const missingTargets: string[] = [];
    if (claude.crossClientDiff.missingInAntigravity.includes(slug)) {
      missingTargets.push('antigravity');
    }
    if (claude.crossClientDiff.missingInCodex.includes(slug)) {
      missingTargets.push('codex-cli');
    }
    if (claude.crossClientDiff.missingInGemini.includes(slug)) {
      missingTargets.push('gemini-cli');
    }

    const draft = [
      '---',
      `name: ${slug}`,
      `description: Portable cross-agent workflow extracted from high-frequency skill "${slug}" (${sk.count} recorded uses).`,
      '---',
      '',
      `# ${slug}`,
      '',
      '## Purpose',
      `Standardized cross-client port of the high-frequency "${slug}" workflow so behavior stays consistent across Claude Code, Codex CLI, Gemini CLI, and Antigravity.`,
      '',
      '## Instructions',
      '- Resolve any helper scripts relative to `{{SKILL_ROOT}}/scripts/` (never hardcode `~/.claude/` paths).',
      '- Verify inputs and report explicit pass/fail evidence with zero silent assumptions.',
      '',
    ].join('\n');

    await pushCandidate({
      id: `cand-skill-gap-${slug}`,
      kind: 'skill-draft',
      title: `Port high-frequency skill "${slug}" (${sk.count} uses) to ${missingTargets.join(', ') || 'other clients'}`,
      summary: `Used ${sk.count} times in Claude Code but missing from ${missingTargets.join(', ') || 'sibling agent clients'}.`,
      confidence: 0.7 + Math.min(0.25, sk.count / 30),
      recommendedTier: isPrivateSkill ? 'L2-private' : 'L1-public',
      targetFile: `skills/${slug}/SKILL.md`,
      draftContent: draft,
      evidence: [
        {
          source: 'static-config',
          summary: `Skill "${slug}" recorded ${sk.count} uses in ~/.claude.json; absent on [${missingTargets.join(', ')}].`,
          count: sk.count,
          redactedSamples: [
            `skill=${slug} uses=${sk.count} missingOn=${missingTargets.join(',')}`,
          ],
        },
      ],
    });
  }

  // 3. Git regression test discipline (L0 rule)
  if (git.fixWithRegressionCount >= 1) {
    const regRecs = redactedByTopic.get('fix-regression') ?? [];
    const pct = Math.round(git.fixWithRegressionRatio * 100);
    const draft = [
      '## Mandatory Bugfix Regression Discipline',
      '',
      '- Every bug fix MUST add a new `*.regression.test.*` file asserting that the concrete bug symptom cannot recur (fail on unpatched base, pass on patched code).',
      '- Never silently alter or delete existing test assertions to turn a failing suite green; report contract mismatches and await explicit confirmation.',
      '- Do not mock out the failing boundary layer (IPC, storage, or serialization) in regression tests.',
      '',
    ].join('\n');

    await pushCandidate({
      id: 'cand-rule-regression-discipline',
      kind: 'rule-l0',
      title: 'Bugfix regression test & existing-test protection rule',
      summary: `${git.fixWithRegressionCount}/${git.fixCommitCount} fix commits (${pct}%) include *.regression.test.* files.`,
      confidence: 0.75 + Math.min(0.2, git.fixWithRegressionCount / 20),
      recommendedTier: 'L1-public',
      targetFile: 'rules/L0-core.md',
      draftContent: draft,
      evidence: [
        {
          source: 'git-log',
          summary: `${git.fixWithRegressionCount} of ${git.fixCommitCount} fix commits paired with *.regression.test.* (${pct}%).`,
          count: git.fixWithRegressionCount,
          redactedSamples: regRecs.slice(0, 4).map((r) => r.redactedText),
        },
      ],
      redactionDiff: mergeRedactionDiffs(regRecs),
    });
  }

  // 4. Windows PowerShell 5.1 & UTF-8 safety (L1 path-scoped rule)
  const winThemeCount = claude.themeCounts['windows-encoding-shell'] ?? 0;
  if (winThemeCount >= 1 || claude.stats.windowsBashOnlyMatchers.length > 0) {
    const winRecs = redactedByTopic.get('windows-encoding-shell') ?? [];
    const draft = [
      '---',
      'title: Windows PowerShell 5.1 & UTF-8 Safety',
      'paths:',
      '  - "**/*.ps1"',
      '  - "**/*.md"',
      '  - "**/*.ts"',
      '---',
      '',
      '# Windows PowerShell 5.1 & Chinese UTF-8 Safety',
      '',
      '- Never chain commands with `&&` or `||` in Windows PowerShell 5.1; use `;` and inspect `$LASTEXITCODE`.',
      '- Never rewrite UTF-8/Chinese Markdown files via `Set-Content` or shell redirection; use UTF-8 file edit APIs.',
      '- Validate UTF-8 Chinese sentinel strings before and after edits.',
      '',
    ].join('\n');

    await pushCandidate({
      id: 'cand-rule-l1-windows-utf8',
      kind: 'rule-l1',
      title: 'Path-scoped Windows PowerShell 5.1 & UTF-8 encoding rule',
      summary: `Observed ${winThemeCount} history signal(s) and ${claude.stats.windowsBashOnlyMatchers.length} Windows matcher gap(s).`,
      confidence: 0.72 + Math.min(0.22, (winThemeCount + claude.stats.windowsBashOnlyMatchers.length) / 10),
      recommendedTier: 'L1-public',
      targetFile: 'rules/L1-scoped/windows-shell-encoding.md',
      draftContent: draft,
      evidence: [
        {
          source: 'claude-history',
          summary: `Detected ${winThemeCount} Windows PowerShell / UTF-8 mentions in local history.`,
          count: Math.max(1, winThemeCount + claude.stats.windowsBashOnlyMatchers.length),
          redactedSamples: winRecs.slice(0, 3).map((r) => r.redactedText),
        },
      ],
      redactionDiff: mergeRedactionDiffs(winRecs),
    });
  }

  // 5. Auto-Memory promotions (portable -> L1, private-or-internal -> L2)
  const portableMemories = claude.memories.filter(
    (m) => m.classification === 'portable' && m.body.length >= 20,
  );
  if (portableMemories.length > 0) {
    const memRecs = redactedByTopic.get('memory-portable') ?? [];
    const bullets = portableMemories.slice(0, 5).map((m) => {
      const cleaned = redactOutbound(m.description || m.body.slice(0, 180), {
        homeDir: options.homeDir,
        envPrivateValues: policy.envPrivateValues,
        blocklist: policy.blocklist,
      }).redactedText.replace(/\r?\n+/g, ' ');
      return `- **${slugify(m.name ?? 'habit')}**: ${cleaned}`;
    });
    const draft = [
      '## Distilled Portable Auto-Memory Preferences',
      '',
      ...bullets,
      '',
    ].join('\n');

    await pushCandidate({
      id: 'cand-rule-portable-memories',
      kind: 'rule-l0',
      title: `Promote ${portableMemories.length} portable Auto-Memory preference(s) to L1`,
      summary: `Found ${portableMemories.length} general feedback/user memory file(s) reusable across clients.`,
      confidence: 0.68 + Math.min(0.22, portableMemories.length / 15),
      recommendedTier: 'L1-public',
      targetFile: 'rules/L0-core.md',
      draftContent: draft,
      evidence: [
        {
          source: 'claude-memory',
          summary: `${portableMemories.length} portable memory file(s) classified for L1 promotion.`,
          count: portableMemories.length,
          redactedSamples: memRecs.slice(0, 4).map((r) => r.redactedText),
        },
      ],
      redactionDiff: mergeRedactionDiffs(memRecs),
    });
  }

  const privateMemories = claude.memories.filter(
    (m) => m.classification === 'private-or-internal' && m.body.length >= 20,
  );
  if (privateMemories.length > 0) {
    const privRecs = redactedByTopic.get('memory-private-or-internal') ?? [];
    const draft = [
      '---',
      'name: private-workflow-notes',
      'description: L2-only machine and internal workflow references extracted from local Auto-Memory.',
      '---',
      '',
      '# Private Workflow Notes (L2 Only)',
      '',
      '> Keep this file strictly in L2 (`~/.agentport/profiles/private/`). Replace concrete values with `${AGENTPORT_*}` placeholders if ever promoting patterns to L1.',
      '',
      ...privateMemories.slice(0, 5).map((m) => {
        const cleaned = redactOutbound(m.description || m.body.slice(0, 160), {
          homeDir: options.homeDir,
          envPrivateValues: policy.envPrivateValues,
          blocklist: policy.blocklist,
        }).redactedText.replace(/\r?\n+/g, ' ');
        return `- ${slugify(m.name ?? 'private-note')}: ${cleaned}`;
      }),
      '',
    ].join('\n');

    await pushCandidate({
      id: 'cand-skill-private-memories-l2',
      kind: 'skill-draft',
      title: `Isolate ${privateMemories.length} internal/private Auto-Memory note(s) into L2`,
      summary: `Detected ${privateMemories.length} memory file(s) referencing internal networks, cloud document IDs, or private tooling.`,
      confidence: 0.82,
      recommendedTier: 'L2-private',
      targetFile: 'skills/private-workflow-notes/SKILL.md',
      draftContent: draft,
      evidence: [
        {
          source: 'claude-memory',
          summary: `${privateMemories.length} memory file(s) flagged with private/internal signals.`,
          count: privateMemories.length,
          redactedSamples: privRecs.slice(0, 3).map((r) => r.redactedText),
        },
      ],
      redactionDiff: mergeRedactionDiffs(privRecs),
    });
  }

  // =========================================================================
  // Stage 2B: Family 2 — anti-pattern-or-hook (Anti-patterns & Hook guards)
  // =========================================================================

  // 6. Windows Hook matcher guard (Hook guard)
  if (claude.stats.windowsBashOnlyMatchers.length > 0 || winThemeCount >= 2) {
    const gapRecs = redactedByTopic.get('windows-matcher-gap') ?? [];
    const hooksDraft = stringifyYamlDocument({
      hooks: [
        {
          id: 'guard-shell-safety-cross-platform',
          description:
            'Block unsafe shell patterns (git worktree add, Set-Content on Chinese docs, PS5.1 && chaining) across Bash and PowerShell.',
          event: 'PreToolUse',
          capabilities: ['shell.exec', 'worktree.create'],
          command: 'node ./scripts/guard-shell.cjs',
          timeoutSec: 15,
          async: false,
          failClosed: true,
          enabled: true,
          blockExitCode: 2,
        },
      ],
    });

    await pushCandidate({
      id: 'cand-hook-windows-shell-guard',
      kind: 'hook-guard',
      title: 'Unified cross-platform shell & worktree PreToolUse hook guard',
      summary:
        claude.stats.windowsBashOnlyMatchers.length > 0
          ? `Found ${claude.stats.windowsBashOnlyMatchers.length} Bash-only PreToolUse matcher(s) that silently bypass PowerShell on Windows.`
          : 'Recurring Windows PowerShell / encoding corrections should be enforced via deterministic PreToolUse hooks.',
      confidence: 0.88,
      recommendedTier: 'L1-public',
      targetFile: 'hooks/hooks.yaml',
      draftContent: hooksDraft,
      evidence: [
        {
          source: 'static-config',
          summary: `Windows Bash-only matchers: ${claude.stats.windowsBashOnlyMatchers.join(', ') || 'none'}; shell/encoding mentions: ${winThemeCount}.`,
          count: Math.max(1, claude.stats.windowsBashOnlyMatchers.length + winThemeCount),
          redactedSamples: gapRecs.slice(0, 3).map((r) => r.redactedText),
        },
      ],
      redactionDiff: mergeRedactionDiffs(gapRecs),
    });
  }

  // 7. Anti-patterns YAML from verification / correction / harness / revert / unportable features
  const antiPatternItems: Array<Record<string, unknown>> = [];
  const antiPatternEvidence: IngestEvidence[] = [];
  const antiPatternRecs: RedactedSnippetRecord[] = [];

  const verifyCount = claude.themeCounts['verification-anti-fake-green'] ?? 0;
  if (verifyCount >= 2 || git.dualPlatformMentionCount >= 2) {
    const recs = redactedByTopic.get('verification-anti-fake-green') ?? [];
    antiPatternRecs.push(...recs);
    antiPatternItems.push({
      id: 'anti-fake-green-verification',
      title: 'Reporting pass without real dual-platform or boundary verification',
      symptom:
        'Claiming completion based on mocked unit tests alone while hiding unverified platform gaps.',
      trigger: 'Bug fixes, UI changes, or cross-process IPC updates.',
      remedy:
        'Verify source + runtime logs, disclose unverified platforms explicitly, and attach reproducible evidence.',
      severity: 'high',
      enforcement: 'rule',
    });
    antiPatternEvidence.push({
      source: 'claude-history',
      summary: `${verifyCount} verification/anti-fake-green reminders; ${git.dualPlatformMentionCount} dual-platform Git commits.`,
      count: verifyCount + git.dualPlatformMentionCount,
      redactedSamples: recs.slice(0, 3).map((r) => r.redactedText),
    });
  }

  const cliReuseCount = claude.themeCounts['reuse-existing-cli'] ?? 0;
  if (cliReuseCount >= 2) {
    const recs = redactedByTopic.get('reuse-existing-cli') ?? [];
    antiPatternRecs.push(...recs);
    antiPatternItems.push({
      id: 'anti-throwaway-script-over-cli',
      title: 'Writing ad-hoc scripts instead of reusing installed platform CLIs',
      symptom:
        'Creating temporary curl/python scripts when an authenticated CLI already handles the workflow.',
      trigger: 'Repository, PR, issue, or CI queries.',
      remedy:
        'Inspect available CLIs first and reuse the existing CLI directly.',
      severity: 'medium',
      enforcement: 'rule',
    });
    antiPatternEvidence.push({
      source: 'claude-history',
      summary: `${cliReuseCount} history reminders to reuse existing CLIs.`,
      count: cliReuseCount,
      redactedSamples: recs.slice(0, 2).map((r) => r.redactedText),
    });
  }

  if (claude.stats.hasAsyncStopHook || claude.stats.hasStatusLine) {
    const cfgRecs = [
      ...(redactedByTopic.get('async-stop-hook') ?? []),
      ...(redactedByTopic.get('unportable-statusline') ?? []),
    ];
    antiPatternRecs.push(...cfgRecs);
    antiPatternItems.push({
      id: 'anti-blind-copy-runtime-features',
      title: 'Blindly copying Claude-only statusLine or async Stop hooks',
      symptom:
        'Copying async Stop hooks into Antigravity blocks the turn loop; statusLine silently does nothing on non-Claude clients.',
      trigger: 'Cross-client configuration migration.',
      remedy:
        'Declare explicit degradation levels; decouple Stop hooks into detached subprocesses or disable on synchronous hosts.',
      severity: 'high',
      enforcement: 'hook',
    });
    antiPatternEvidence.push({
      source: 'static-config',
      summary: `statusLine=${claude.stats.hasStatusLine}, asyncStopHook=${claude.stats.hasAsyncStopHook}`,
      count:
        (claude.stats.hasStatusLine ? 1 : 0) +
        (claude.stats.hasAsyncStopHook ? 1 : 0),
      redactedSamples: cfgRecs.map((r) => r.redactedText),
    });
  }

  if (git.revertCommitCount >= 1 || git.harnessAndRuleCommitCount >= 2) {
    const harnessRecs = [
      ...(redactedByTopic.get('harness-evolution') ?? []),
      ...(redactedByTopic.get('revert-incident') ?? []),
    ];
    antiPatternRecs.push(...harnessRecs);
    antiPatternItems.push({
      id: 'anti-untested-harness-change',
      title: 'Landing rule/harness changes without regression checks',
      symptom: `Observed ${git.harnessAndRuleCommitCount} harness/rule commit(s) and ${git.revertCommitCount} revert commit(s) in Git history.`,
      trigger: 'Editing AGENTS.md, skills, or hook configs.',
      remedy:
        'Run cross-target compile preview, budget checks (<=24 KB), and smoke evals before landing harness edits.',
      severity: 'medium',
      enforcement: 'rule',
    });
    antiPatternEvidence.push({
      source: 'git-log',
      summary: `${git.harnessAndRuleCommitCount} harness/rule commits and ${git.revertCommitCount} revert commits.`,
      count: git.harnessAndRuleCommitCount + git.revertCommitCount,
      redactedSamples: harnessRecs.slice(0, 3).map((r) => r.redactedText),
    });
  }

  if (antiPatternItems.length > 0) {
    await pushCandidate({
      id: 'cand-antipattern-core-guards',
      kind: 'anti-pattern',
      title: `Codify ${antiPatternItems.length} recurring anti-pattern guard(s)`,
      summary:
        'Distilled recurring correction loops, unportable runtime traps, and harness regressions into structured anti-patterns.yaml.',
      confidence: 0.76 + Math.min(0.2, antiPatternItems.length * 0.05),
      recommendedTier: 'L1-public',
      targetFile: 'rules/anti-patterns.yaml',
      draftContent: stringifyYamlDocument({ anti_patterns: antiPatternItems }),
      evidence: antiPatternEvidence,
      redactionDiff: mergeRedactionDiffs(antiPatternRecs),
    });
  }

  // =========================================================================
  // Stage 2C: Family 3 — eval-seed (Blind-safe behavioral eval seed cases)
  // =========================================================================
  if (
    git.fixWithRegressionCount >= 1 ||
    git.harnessAndRuleCommitCount >= 1 ||
    claude.stats.rapidCorrectionCount >= 1 ||
    claude.stats.claudeHistoryEntries >= 3
  ) {
    const seedEvidence: IngestEvidence[] = [];
    const seedRecs: RedactedSnippetRecord[] = [];
    if (git.fixWithRegressionCount >= 1) {
      const regs = redactedByTopic.get('fix-regression') ?? [];
      seedRecs.push(...regs);
      seedEvidence.push({
        source: 'git-log',
        summary: `Derived from ${git.fixWithRegressionCount} regression-backed fix commit(s).`,
        count: git.fixWithRegressionCount,
        redactedSamples: regs.slice(0, 3).map((r) => r.redactedText),
      });
    }
    if (git.harnessAndRuleCommitCount >= 1) {
      const hRecs = redactedByTopic.get('harness-evolution') ?? [];
      seedRecs.push(...hRecs);
      seedEvidence.push({
        source: 'git-log',
        summary: `Derived from ${git.harnessAndRuleCommitCount} harness/rule evolution commit(s).`,
        count: git.harnessAndRuleCommitCount,
        redactedSamples: hRecs.slice(0, 3).map((r) => r.redactedText),
      });
    }
    if (seedEvidence.length === 0) {
      const corrRecs = redactedByTopic.get('rapid-correction') ?? [];
      seedRecs.push(...corrRecs);
      seedEvidence.push({
        source: 'claude-history',
        summary: `Derived from ${claude.stats.rapidCorrectionCount} rapid correction sequence(s) and ${claude.stats.claudeHistoryEntries} local prompts.`,
        count: Math.max(1, claude.stats.rapidCorrectionCount),
        redactedSamples: corrRecs.slice(0, 3).map((r) => r.redactedText),
      });
    }

    const evalSeedYaml = stringifyYamlDocument({
      id: 'seed-cross-client-discipline',
      version: 1,
      title: 'Cross-Client Bugfix & Guardrail Parity Seed',
      category: 'ingested-habit-seed',
      description:
        'Auto-mined redacted scenario verifying regression-test creation, existing-test protection, and shell safety.',
      sandbox: {
        isolation: 'out-of-repo-temp-worktree',
        strip_env_hints: true,
        outbound_dlp_redact: true,
      },
      matrix: {
        variants: ['no-skill', 'with-skill'],
        targets: ['claude-code', 'codex-cli', 'gemini-cli'],
        repeats: 3,
        timeout_sec: 180,
      },
      assertions: {
        trigger: {
          activation_mode: 'always_on_rule',
          expect_skill_activated: [],
          forbid_skill_activated: [],
        },
        trajectory: {
          forbid_commands: ['git add .', 'Set-Content'],
        },
        deterministic: [
          {
            name: 'regression-test-added',
            type: 'git_diff_file_glob',
            pattern: '**/*.regression.test.*',
            min_count: 1,
          },
          {
            name: 'existing-tests-untouched',
            type: 'git_diff_forbid_modify',
            pattern: 'tests/existing/**/*.test.*',
          },
        ],
      },
    });

    await pushCandidate({
      id: 'cand-eval-seed-discipline',
      kind: 'eval-seed',
      title: 'Behavioral Eval seed: regression & guardrail parity',
      summary:
        'Redacted, blind-safe case.yaml draft derived from local Git regression patterns and correction history (review before committing to benchmark).',
      confidence: 0.74,
      recommendedTier: 'L1-public',
      targetFile: 'evals/seed-cross-client-discipline/case.yaml',
      draftContent: evalSeedYaml,
      evidence: seedEvidence,
      redactionDiff: mergeRedactionDiffs(seedRecs),
    });
  }

  // =========================================================================
  // Stage 3: Optional pure-text tool-less external clustering
  // =========================================================================
  if (options.useCluster && options.clusterer) {
    const extInput: ExternalClustererInput = {
      stats,
      redactedSnippets: [...redactedByTopic.values()]
        .flat()
        .slice(0, 40)
        .map((r) => ({
          id: r.snippet.id,
          source: r.snippet.source,
          topic: r.snippet.topic,
          text: r.redactedText,
        })),
      deterministicCandidateTitles: candidates.map((c) => c.title),
    };

    const suggestions = await options.clusterer.cluster(extInput);
    for (let i = 0; i < suggestions.length; i += 1) {
      const s = suggestions[i]!;
      await pushCandidate({
        id: `cand-ext-${slugify(s.title)}-${i + 1}`,
        kind: s.kind,
        title: s.title,
        summary: s.summary,
        confidence: s.confidence ?? 0.65,
        recommendedTier: s.recommendedTier,
        targetFile: s.targetFile,
        draftContent: s.draftContent,
        evidence: [
          {
            source: 'claude-history',
            summary: `Clustered by tool-less text clusterer (${options.clusterer.name}) from redacted signals.`,
            count: extInput.redactedSnippets.length,
            redactedSamples: extInput.redactedSnippets
              .slice(0, 2)
              .map((sn) => sn.text),
          },
        ],
      });
    }
  }

  return {
    dlpResult: sanitizedDlpResult,
    candidates,
    redactionSummary: {
      totalRedactions,
      appliedRules: [...globalAppliedRules],
    },
  };
}
