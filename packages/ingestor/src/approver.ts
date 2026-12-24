import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { DlpScanResult, IngestCandidate } from '@agentport/core';
import {
  loadDlpPolicy,
  sanitizeDlpResultForOutbound,
  scanVirtualFilesDlp,
} from './clusterer.js';
import type {
  ApproveCandidatesOptions,
  ApproveCandidatesResult,
} from './types.js';
import { parseYamlDocument, stringifyYamlDocument } from './yaml-utils.js';

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

function resolveSafeTargetPath(profileRoot: string, relTargetFile: string): string {
  const normalizedRel = relTargetFile.replace(/\\/g, '/').trim();
  if (
    !normalizedRel ||
    normalizedRel.startsWith('/') ||
    /^[A-Za-z]:/.test(normalizedRel) ||
    normalizedRel.includes('\0')
  ) {
    throw new Error(`Unsafe targetFile path "${relTargetFile}": must be a relative path.`);
  }
  const resolvedRoot = path.resolve(profileRoot);
  const resolvedTarget = path.resolve(resolvedRoot, normalizedRel);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(
      `Path traversal blocked: "${relTargetFile}" escapes profile directory.`,
    );
  }
  return resolvedTarget;
}

function mergeYamlArrayById(
  existingContent: string,
  incomingContent: string,
  rootKey: 'anti_patterns' | 'hooks',
): string {
  const existingParsed =
    parseYamlDocument<Record<string, unknown> | null>(existingContent) ?? {};
  const incomingParsed =
    parseYamlDocument<Record<string, unknown> | null>(incomingContent) ?? {};

  const existingArr = Array.isArray(existingParsed[rootKey])
    ? (existingParsed[rootKey] as Array<Record<string, unknown>>)
    : [];
  const incomingArr = Array.isArray(incomingParsed[rootKey])
    ? (incomingParsed[rootKey] as Array<Record<string, unknown>>)
    : [];

  const mergedById = new Map<string, Record<string, unknown>>();
  const anonItems: Array<Record<string, unknown>> = [];

  for (const item of existingArr) {
    if (item && typeof item === 'object' && typeof item.id === 'string') {
      mergedById.set(item.id, item);
    } else if (item && typeof item === 'object') {
      anonItems.push(item);
    }
  }
  for (const item of incomingArr) {
    if (item && typeof item === 'object' && typeof item.id === 'string') {
      mergedById.set(item.id, item);
    } else if (item && typeof item === 'object') {
      anonItems.push(item);
    }
  }

  return stringifyYamlDocument({
    ...existingParsed,
    [rootKey]: [...mergedById.values(), ...anonItems],
  });
}

function mergeMarkdownSection(
  existingContent: string,
  incomingContent: string,
  candidateId: string,
): string {
  const startMarker = `<!-- agentport:${candidateId}:start -->`;
  const endMarker = `<!-- agentport:${candidateId}:end -->`;
  const block = `${startMarker}\n${incomingContent.trim()}\n${endMarker}`;

  const startIdx = existingContent.indexOf(startMarker);
  const endIdx = existingContent.indexOf(endMarker);
  if (startIdx >= 0 && endIdx > startIdx) {
    const before = existingContent.slice(0, startIdx).trimEnd();
    const after = existingContent.slice(endIdx + endMarker.length).trimStart();
    return `${before ? `${before}\n\n` : ''}${block}${after ? `\n\n${after}` : ''}\n`;
  }

  const trimmedExisting = existingContent.trimEnd();
  return `${trimmedExisting ? `${trimmedExisting}\n\n` : ''}${block}\n`;
}

function computeMergedContent(
  relTargetFile: string,
  existingContent: string | null,
  incomingContent: string,
  candidateId: string,
): string {
  const norm = relTargetFile.replace(/\\/g, '/');
  if (existingContent !== null) {
    if (norm === 'rules/L0-core.md') {
      return mergeMarkdownSection(existingContent, incomingContent, candidateId);
    }
    if (norm === 'rules/anti-patterns.yaml') {
      return mergeYamlArrayById(existingContent, incomingContent, 'anti_patterns');
    }
    if (norm === 'hooks/hooks.yaml') {
      return mergeYamlArrayById(existingContent, incomingContent, 'hooks');
    }
  }
  return incomingContent.endsWith('\n')
    ? incomingContent
    : `${incomingContent}\n`;
}

/**
 * Safely writes user-approved ingest candidates to L1 (`public/`) or L2 (`private/`).
 * Fail-Closed L1 DLP Gate:
 * - Every file targeting L1 is staged and scanned via `@agentport/core` `scanDlp`
 *   (including dynamic `.env.private` values and `dlp-blocklist.local.yaml`)
 *   BEFORE any byte is written to `publicProfileDir`.
 * - If ANY L1 candidate triggers DLP, ZERO L1 files are written and
 *   `blockedByDlp: true` is returned with structured reasons & findings.
 */
export async function approveIngestCandidates(
  options: ApproveCandidatesOptions,
): Promise<ApproveCandidatesResult> {
  const homeDir = path.resolve(options.homeDir ?? os.homedir());
  const publicProfileDir = path.resolve(
    options.publicProfileDir ??
      path.join(homeDir, '.agentport', 'profiles', 'public'),
  );
  const privateProfileDir = path.resolve(
    options.privateProfileDir ??
      path.join(homeDir, '.agentport', 'profiles', 'private'),
  );

  const candidateById = new Map<string, IngestCandidate>();
  for (const c of options.candidates) {
    candidateById.set(c.id, c);
  }

  let rejectedCount = 0;
  const plannedL1 = new Map<
    string,
    { relTarget: string; absTarget: string; content: string; candidateIds: string[] }
  >();
  const plannedL2 = new Map<
    string,
    { relTarget: string; absTarget: string; content: string; candidateIds: string[] }
  >();

  for (const decision of options.decisions) {
    const candidate = candidateById.get(decision.candidateId);
    if (!candidate) {
      throw new Error(`Unknown ingest candidateId: "${decision.candidateId}"`);
    }

    if (decision.action === 'reject') {
      rejectedCount += 1;
      continue;
    }

    const incomingContent = decision.editedContent ?? candidate.draftContent;
    const isL1 = decision.action === 'approve-l1';
    const profileRoot = isL1 ? publicProfileDir : privateProfileDir;
    const planMap = isL1 ? plannedL1 : plannedL2;

    const absTarget = resolveSafeTargetPath(profileRoot, candidate.targetFile);
    const relTarget = candidate.targetFile.replace(/\\/g, '/');

    const prevPlanned = planMap.get(absTarget);
    let baseContent: string | null = prevPlanned ? prevPlanned.content : null;
    if (baseContent === null && (await fileExists(absTarget))) {
      baseContent = await fs.readFile(absTarget, 'utf8');
    }

    const merged = computeMergedContent(
      relTarget,
      baseContent,
      incomingContent,
      candidate.id,
    );

    planMap.set(absTarget, {
      relTarget,
      absTarget,
      content: merged,
      candidateIds: [...(prevPlanned?.candidateIds ?? []), candidate.id],
    });
  }

  // =========================================================================
  // Fail-Closed DLP Gate for all L1 writes
  // =========================================================================
  let l1DlpResult: DlpScanResult | undefined;
  const blockedReasons: string[] = [];

  if (plannedL1.size > 0) {
    const policy = await loadDlpPolicy({
      envPrivatePath: options.envPrivatePath,
      envPrivateValues: options.envPrivateValues,
      blocklistPath: options.blocklistPath,
      blocklist: options.blocklist,
    });

    const stagedL1Files: Record<string, string> = {};
    for (const item of plannedL1.values()) {
      stagedL1Files[item.relTarget] = item.content;
    }

    const rawScan = await scanVirtualFilesDlp(stagedL1Files, policy);
    l1DlpResult = sanitizeDlpResultForOutbound(rawScan, homeDir);

    if (!l1DlpResult.passed) {
      for (const f of l1DlpResult.findings) {
        blockedReasons.push(
          `[${f.ruleId}] ${f.file}${f.line ? `:${f.line}` : ''} — ${f.message} (${f.maskedMatch})`,
        );
      }

      // Fail-Closed: refuse writing ANY L1 file when DLP fails!
      return {
        runId: options.runId,
        appliedCount: 0,
        rejectedCount,
        writtenFiles: [],
        blockedByDlp: true,
        dlpResult: l1DlpResult,
        blockedReasons,
      };
    }
  }

  // =========================================================================
  // Commit verified L1 & L2 files to disk
  // =========================================================================
  const writtenFiles: string[] = [];
  let appliedCount = 0;

  for (const item of [...plannedL1.values(), ...plannedL2.values()]) {
    await fs.mkdir(path.dirname(item.absTarget), { recursive: true });
    await fs.writeFile(item.absTarget, item.content, 'utf8');
    writtenFiles.push(item.absTarget);
    appliedCount += item.candidateIds.length;
  }

  return {
    runId: options.runId,
    appliedCount,
    rejectedCount,
    writtenFiles,
    blockedByDlp: false,
    dlpResult: l1DlpResult,
    blockedReasons: [],
  };
}
