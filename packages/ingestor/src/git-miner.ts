import { spawnSync } from 'node:child_process';
import path from 'node:path';
import type {
  CnbProbeSummary,
  GitMinerResult,
  RawEvidenceSnippet,
} from './types.js';

export interface MineGitOptions {
  workspaceDir?: string;
  maxCommits?: number;
  includeCnb?: boolean;
  withCnb?: boolean;
  timeoutMs?: number;
}

interface ParsedCommit {
  hash: string;
  authorDate: string;
  subject: string;
  body: string;
  files: string[];
}

const RECORD_SEP = '\x1e';
const FIELD_SEP = '\x1f';
const MAX_GIT_BUFFER_BYTES = 32 * 1024 * 1024;
const MAX_SNIPPETS_PER_TOPIC = 8;

const HARNESS_PATH_REGEX =
  /(?:^|\/)(?:\.codex|\.claude|\.gemini|\.agents|\.agent)\/|(?:^|\/)(?:AGENTS|CLAUDE|GEMINI)\.md$|(?:^|\/)scripts\/check-.*|(?:^|\/)hooks\//i;
const REGRESSION_TEST_REGEX = /\.regression\.test\.[^/]+$/i;
const ANY_TEST_REGEX = /(?:\.test\.|\.spec\.|__tests__\/)/i;
const CONVENTIONAL_TYPE_REGEX =
  /^([a-zA-Z]+)(?:\(([^)]+)\))?!?:\s*/;
const DUAL_PLATFORM_REGEX =
  /(?:android.*(?:pc|electron|desktop)|(?:pc|electron|desktop).*android|双端)/i;

function runReadOnlyCommand(
  cmd: string,
  args: string[],
  timeoutMs: number,
): { status: number | null; stdout: string; stderr: string; error?: Error } {
  const res = spawnSync(cmd, args, {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: MAX_GIT_BUFFER_BYTES,
    windowsHide: true,
    shell: false,
  });
  return {
    status: res.status,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    error: res.error,
  };
}

function emptyGitResult(warnings: string[] = []): GitMinerResult {
  return {
    isGitRepo: false,
    gitCommitsScanned: 0,
    fixCommitCount: 0,
    fixWithTestCount: 0,
    fixWithRegressionCount: 0,
    fixWithRegressionRatio: 0,
    harnessAndRuleCommitCount: 0,
    revertCommitCount: 0,
    coAuthoredBy: {
      claude: 0,
      codex: 0,
      gemini: 0,
      antigravity: 0,
      otherAi: 0,
      totalAi: 0,
      multiAgentRatio: 0,
    },
    commitTypes: {},
    dualPlatformMentionCount: 0,
    rawSnippets: [],
    warnings,
  };
}

function parseGitLogOutput(stdout: string): ParsedCommit[] {
  const seenHashes = new Set<string>();
  const commits: ParsedCommit[] = [];

  const records = stdout.split(RECORD_SEP);
  for (const rawRecord of records) {
    const trimmed = rawRecord.trim();
    if (!trimmed) continue;
    const fields = trimmed.split(FIELD_SEP);
    if (fields.length < 4) continue;

    const hash = (fields[0] ?? '').trim();
    if (!hash || seenHashes.has(hash)) continue;
    seenHashes.add(hash);

    const authorDate = (fields[1] ?? '').trim();
    const subject = (fields[2] ?? '').trim();
    const body = (fields[3] ?? '').trim();
    const fileBlock = fields.slice(4).join(FIELD_SEP);
    const files = fileBlock
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    commits.push({
      hash,
      authorDate,
      subject,
      body,
      files,
    });
  }

  return commits;
}

function probeCnbReadOnly(
  workspaceDir: string,
  timeoutMs: number,
  rawSnippets: RawEvidenceSnippet[],
  topicCounters: Map<string, number>,
): CnbProbeSummary {
  const versionRes = runReadOnlyCommand('cnb', ['--version'], Math.min(timeoutMs, 5_000));
  if (versionRes.error || versionRes.status !== 0) {
    return {
      attempted: true,
      available: false,
      prsScanned: 0,
      verificationSectionCount: 0,
      reason: 'cnb CLI not installed on PATH.',
    };
  }

  // Strictly read-only PR listing (never mutates remote state)
  const prListRes = runReadOnlyCommand(
    'cnb',
    ['pr', 'list', '--state', 'all', '--limit', '20', '--json'],
    Math.min(timeoutMs, 10_000),
  );
  if (prListRes.error || prListRes.status !== 0) {
    // Fallback check inside workspace cwd via env/args without failing ingest
    return {
      attempted: true,
      available: false,
      prsScanned: 0,
      verificationSectionCount: 0,
      reason: `cnb CLI unavailable or unauthenticated for ${path.basename(workspaceDir)} (exit=${prListRes.status ?? 'err'}).`,
    };
  }

  try {
    const parsed = JSON.parse(prListRes.stdout);
    const list: Array<Record<string, unknown>> = Array.isArray(parsed)
      ? (parsed as Array<Record<string, unknown>>)
      : [];
    let verificationSectionCount = 0;

    for (const pr of list) {
      const title = typeof pr.title === 'string' ? pr.title : '';
      const body = typeof pr.body === 'string' ? pr.body : '';
      if (/验证|test|双端|verification/i.test(body)) {
        verificationSectionCount += 1;
      }
      const count = topicCounters.get('cnb-pr') ?? 0;
      if (count < 4 && title) {
        topicCounters.set('cnb-pr', count + 1);
        rawSnippets.push({
          id: `snip-cnb-pr-${count + 1}`,
          source: 'cnb-cli',
          topic: 'cnb-pr',
          text: `${title}${body ? ` :: ${body.slice(0, 180)}` : ''}`,
        });
      }
    }

    return {
      attempted: true,
      available: true,
      prsScanned: list.length,
      verificationSectionCount,
    };
  } catch {
    return {
      attempted: true,
      available: false,
      prsScanned: 0,
      verificationSectionCount: 0,
      reason: 'cnb CLI returned non-JSON output for PR list.',
    };
  }
}

/**
 * Pure read-only Git history miner (`git log --all` with commit OID deduplication)
 * plus optional read-only `cnb` CLI probe when `includeCnb`/`withCnb` is enabled.
 */
export async function mineGitHistory(
  options: MineGitOptions = {},
): Promise<GitMinerResult> {
  const warnings: string[] = [];
  if (!options.workspaceDir) {
    return emptyGitResult();
  }

  const workspaceDir = path.resolve(options.workspaceDir);
  const maxCommits = Math.max(1, Math.min(options.maxCommits ?? 1500, 10_000));
  const timeoutMs = options.timeoutMs ?? 20_000;

  const checkRes = runReadOnlyCommand(
    'git',
    ['-C', workspaceDir, 'rev-parse', '--is-inside-work-tree'],
    Math.min(timeoutMs, 5_000),
  );
  if (checkRes.error || checkRes.status !== 0 || checkRes.stdout.trim() !== 'true') {
    warnings.push('Workspace is not a Git repository; skipped Git commit mining.');
    return emptyGitResult(warnings);
  }

  // Use unique ASCII separators so commit messages with newlines/pipes never corrupt parsing.
  const format = `${RECORD_SEP}%H${FIELD_SEP}%aI${FIELD_SEP}%s${FIELD_SEP}%b${FIELD_SEP}`;
  const logRes = runReadOnlyCommand(
    'git',
    [
      '-C',
      workspaceDir,
      'log',
      '--all',
      '--no-merges',
      `--max-count=${maxCommits}`,
      `--format=${format}`,
      '--name-only',
    ],
    timeoutMs,
  );

  if (logRes.error || logRes.status !== 0) {
    warnings.push(
      `Read-only git log failed (exit=${logRes.status ?? 'err'}): ${(logRes.stderr || logRes.error?.message || 'unknown error').trim().slice(0, 200)}`,
    );
    return emptyGitResult(warnings);
  }

  const commits = parseGitLogOutput(logRes.stdout);
  const rawSnippets: RawEvidenceSnippet[] = [];
  const topicCounters = new Map<string, number>();

  const addSnippet = (
    topic: string,
    text: string,
    file?: string,
  ): void => {
    const count = topicCounters.get(topic) ?? 0;
    if (count >= MAX_SNIPPETS_PER_TOPIC) return;
    topicCounters.set(topic, count + 1);
    rawSnippets.push({
      id: `snip-git-${topic}-${count + 1}`,
      source: 'git-log',
      topic,
      text: text.slice(0, 280),
      file,
    });
  };

  let fixCommitCount = 0;
  let fixWithTestCount = 0;
  let fixWithRegressionCount = 0;
  let harnessAndRuleCommitCount = 0;
  let revertCommitCount = 0;
  let dualPlatformMentionCount = 0;

  const coAuthoredBy = {
    claude: 0,
    codex: 0,
    gemini: 0,
    antigravity: 0,
    otherAi: 0,
    totalAi: 0,
    multiAgentRatio: 0,
  };
  const commitTypes: Record<string, number> = {};

  for (const commit of commits) {
    const fullText = `${commit.subject}\n${commit.body}`;
    const convMatch = CONVENTIONAL_TYPE_REGEX.exec(commit.subject);
    if (convMatch) {
      const cType = convMatch[1]!.toLowerCase();
      commitTypes[cType] = (commitTypes[cType] ?? 0) + 1;
    } else {
      commitTypes.other = (commitTypes.other ?? 0) + 1;
    }

    // Co-Authored-By multi-agent attribution
    const coAuthorLines = commit.body
      .split(/\r?\n/)
      .filter((line) => /^\s*co-authored-by:/i.test(line));
    let commitHasAi = false;
    for (const line of coAuthorLines) {
      if (/claude/i.test(line)) {
        coAuthoredBy.claude += 1;
        commitHasAi = true;
      } else if (/codex|openai/i.test(line)) {
        coAuthoredBy.codex += 1;
        commitHasAi = true;
      } else if (/antigravity/i.test(line)) {
        coAuthoredBy.antigravity += 1;
        commitHasAi = true;
      } else if (/gemini/i.test(line)) {
        coAuthoredBy.gemini += 1;
        commitHasAi = true;
      } else if (/copilot|cursor|ai|bot/i.test(line)) {
        coAuthoredBy.otherAi += 1;
        commitHasAi = true;
      }
    }
    if (commitHasAi) {
      coAuthoredBy.totalAi += 1;
    }

    if (DUAL_PLATFORM_REGEX.test(fullText)) {
      dualPlatformMentionCount += 1;
    }

    const isFix = /^fix(?:\([^)]*\))?!?:/i.test(commit.subject);
    if (isFix) {
      fixCommitCount += 1;
      const hasRegression = commit.files.some((f) => REGRESSION_TEST_REGEX.test(f));
      const hasAnyTest =
        hasRegression || commit.files.some((f) => ANY_TEST_REGEX.test(f));
      if (hasAnyTest) fixWithTestCount += 1;
      if (hasRegression) {
        fixWithRegressionCount += 1;
        addSnippet(
          'fix-regression',
          `${commit.subject} (files: ${commit.files.filter((f) => REGRESSION_TEST_REGEX.test(f)).slice(0, 2).join(', ')})`,
          commit.files.find((f) => REGRESSION_TEST_REGEX.test(f)),
        );
      }
    }

    const touchesHarness =
      commit.files.some((f) => HARNESS_PATH_REGEX.test(f)) ||
      /^fix\((?:harness|rules|skills|hooks|agents)\)/i.test(commit.subject);
    if (touchesHarness) {
      harnessAndRuleCommitCount += 1;
      addSnippet(
        'harness-evolution',
        commit.subject,
        commit.files.find((f) => HARNESS_PATH_REGEX.test(f)),
      );
    }

    const isRevert = /^revert\b/i.test(commit.subject);
    if (isRevert) {
      revertCommitCount += 1;
      addSnippet('revert-incident', commit.subject);
    }
  }

  const total = commits.length;
  coAuthoredBy.multiAgentRatio =
    total > 0 ? Number((coAuthoredBy.totalAi / total).toFixed(4)) : 0;
  const fixWithRegressionRatio =
    fixCommitCount > 0
      ? Number((fixWithRegressionCount / fixCommitCount).toFixed(4))
      : 0;

  let cnbProbe: CnbProbeSummary | undefined;
  if (options.includeCnb === true || options.withCnb === true) {
    cnbProbe = probeCnbReadOnly(workspaceDir, timeoutMs, rawSnippets, topicCounters);
  }

  return {
    isGitRepo: true,
    gitCommitsScanned: total,
    fixCommitCount,
    fixWithTestCount,
    fixWithRegressionCount,
    fixWithRegressionRatio,
    harnessAndRuleCommitCount,
    revertCommitCount,
    coAuthoredBy,
    commitTypes,
    dualPlatformMentionCount,
    cnbProbe,
    rawSnippets,
    warnings,
  };
}
