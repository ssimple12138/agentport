import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { EvalRunSummary, RedactOutboundOptions } from '@agentport/core';
import {
  diagnoseEvalRunIssues,
  extractEvalRunSummary,
  generateEvidenceReportHtml,
  type EvidenceAutonomousDecision,
  type EvidenceBeforeAfterParity,
  type EvidenceChangedFile,
  type EvidenceComparisonPair,
  type EvidenceComparisonSide,
  type EvidenceConceptTab,
  type EvidenceCorePainSection,
  type EvidenceCoverageItem,
  type EvidenceDeferredItem,
  type EvidenceIssue,
  type EvidenceKpiCard,
  type EvidencePendingDecision,
  type EvidencePreviousRound,
  type EvidenceScreenshot,
  type EvidenceSummaryBox,
  type EvidenceVerificationItem,
  type EvidenceVideo,
} from '@agentport/eval';

export interface ReportMetaFile {
  title?: string;
  subtitle?: string;
  generatedAt?: string;
  environmentSummary?: string;
  overviewTabLabel?: string;
  detailsTabLabel?: string;
  summaryBox?: EvidenceSummaryBox;
  metadata?: Record<string, string>;
  kpiCards?: EvidenceKpiCard[];
  beforeAfterParity?: EvidenceBeforeAfterParity;
  corePainResults?: EvidenceCorePainSection;
  previousRounds?: EvidencePreviousRound[];
  videos?: EvidenceVideo[];
  comparisons?: EvidenceComparisonPair[];
  pendingDecisions?: EvidencePendingDecision[];
  issues?: EvidenceIssue[];
  autoDiagnose?: boolean;
  coverageBoundaries?: EvidenceCoverageItem[];
  deferredItems?: EvidenceDeferredItem[];
  autonomousDecisions?: EvidenceAutonomousDecision[];
  conceptTab?: EvidenceConceptTab;
  verifications?: EvidenceVerificationItem[];
  screenshots?: EvidenceScreenshot[];
  changedFiles?: EvidenceChangedFile[];
}

export interface RunReportOptions {
  runPath: string;
  outPath: string;
  metaPath?: string;
  title?: string;
  subtitle?: string;
  dlpOptions?: RedactOutboundOptions;
}

export interface RunReportResult {
  runPath: string;
  outPath: string;
  bytes: number;
  runId: string;
  cellCount: number;
  issueCount: number;
  verificationCount: number;
  embeddedScreenshots: number;
  skippedScreenshots: number;
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
};

async function fileExists(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

async function resolveImageDataUri(
  dataUri: string | undefined,
  filePath: string | undefined,
  baseDir: string,
): Promise<string | null> {
  if (dataUri && dataUri.startsWith('data:image/')) {
    return dataUri;
  }
  if (!filePath) return null;
  const absImg = path.isAbsolute(filePath)
    ? filePath
    : path.resolve(baseDir, filePath);
  const ext = path.extname(absImg).toLowerCase();
  const mime = IMAGE_MIME_BY_EXT[ext];
  if (!mime || !(await fileExists(absImg))) {
    return null;
  }
  const bytes = await fs.readFile(absImg);
  return `data:${mime};base64,${bytes.toString('base64')}`;
}

async function resolveScreenshots(
  rawShots: EvidenceScreenshot[] | undefined,
  baseDir: string,
): Promise<{
  resolved: EvidenceScreenshot[];
  embedded: number;
  skipped: number;
}> {
  if (!rawShots || rawShots.length === 0) {
    return { resolved: [], embedded: 0, skipped: 0 };
  }

  const resolved: EvidenceScreenshot[] = [];
  let embedded = 0;
  let skipped = 0;

  for (const shot of rawShots) {
    const dataUri = await resolveImageDataUri(
      shot.dataUri,
      shot.filePath,
      baseDir,
    );
    if (!dataUri) {
      skipped += 1;
      continue;
    }
    resolved.push({
      id: shot.id,
      title: shot.title,
      caption: shot.caption,
      tag: shot.tag,
      tagTone: shot.tagTone,
      dataUri,
    });
    embedded += 1;
  }

  return { resolved, embedded, skipped };
}

async function resolveComparisons(
  rawPairs: EvidenceComparisonPair[] | undefined,
  baseDir: string,
): Promise<{
  resolved: EvidenceComparisonPair[];
  embedded: number;
  skipped: number;
}> {
  if (!rawPairs || rawPairs.length === 0) {
    return { resolved: [], embedded: 0, skipped: 0 };
  }

  const resolved: EvidenceComparisonPair[] = [];
  let embedded = 0;
  let skipped = 0;

  for (const pair of rawPairs) {
    const beforeUri = await resolveImageDataUri(
      pair.before.dataUri,
      pair.before.filePath,
      baseDir,
    );
    const afterUri = await resolveImageDataUri(
      pair.after.dataUri,
      pair.after.filePath,
      baseDir,
    );

    if (!beforeUri || !afterUri) {
      skipped += (beforeUri ? 0 : 1) + (afterUri ? 0 : 1);
      continue;
    }

    const before: EvidenceComparisonSide = {
      label: pair.before.label,
      caption: pair.before.caption,
      dataUri: beforeUri,
    };
    const after: EvidenceComparisonSide = {
      label: pair.after.label,
      caption: pair.after.caption,
      dataUri: afterUri,
    };
    resolved.push({
      id: pair.id,
      title: pair.title,
      summary: pair.summary,
      before,
      after,
    });
    embedded += 2;
  }

  return { resolved, embedded, skipped };
}

export async function runReport(
  options: RunReportOptions,
): Promise<RunReportResult> {
  const absRunPath = path.resolve(options.runPath);
  const absOutPath = path.resolve(options.outPath);

  const rawRunText = (await fs.readFile(absRunPath, 'utf8')).replace(
    /^\uFEFF/,
    '',
  );
  const parsedRunJson: unknown = JSON.parse(rawRunText);
  const runSummary: EvalRunSummary | null = extractEvalRunSummary(parsedRunJson);
  if (!runSummary) {
    throw new Error(
      `Invalid eval run JSON at "${absRunPath}": expected an EvalRunSummary or { summary: EvalRunSummary } object.`,
    );
  }

  let meta: ReportMetaFile = {};
  let metaBaseDir = path.dirname(absRunPath);
  if (options.metaPath) {
    const absMetaPath = path.resolve(options.metaPath);
    metaBaseDir = path.dirname(absMetaPath);
    const rawMetaText = (await fs.readFile(absMetaPath, 'utf8')).replace(
      /^\uFEFF/,
      '',
    );
    meta = JSON.parse(rawMetaText) as ReportMetaFile;
  }

  const shotRes = await resolveScreenshots(meta.screenshots, metaBaseDir);
  const cmpRes = await resolveComparisons(meta.comparisons, metaBaseDir);

  let prevRoundEmbedded = 0;
  let prevRoundSkipped = 0;
  const resolvedPreviousRounds: EvidencePreviousRound[] = [];
  for (const round of meta.previousRounds ?? []) {
    const roundCmp = await resolveComparisons(round.comparisons, metaBaseDir);
    prevRoundEmbedded += roundCmp.embedded;
    prevRoundSkipped += roundCmp.skipped;
    resolvedPreviousRounds.push({
      ...round,
      comparisons: roundCmp.resolved,
    });
  }

  const html = generateEvidenceReportHtml({
    title: options.title ?? meta.title,
    subtitle: options.subtitle ?? meta.subtitle,
    generatedAt: meta.generatedAt,
    environmentSummary: meta.environmentSummary,
    overviewTabLabel: meta.overviewTabLabel,
    detailsTabLabel: meta.detailsTabLabel,
    summaryBox: meta.summaryBox,
    metadata: meta.metadata,
    kpiCards: meta.kpiCards,
    beforeAfterParity: meta.beforeAfterParity,
    corePainResults: meta.corePainResults,
    previousRounds:
      resolvedPreviousRounds.length > 0 ? resolvedPreviousRounds : undefined,
    videos: meta.videos,
    comparisons: cmpRes.resolved,
    pendingDecisions: meta.pendingDecisions,
    run: runSummary,
    issues: meta.issues,
    autoDiagnose: meta.autoDiagnose,
    coverageBoundaries: meta.coverageBoundaries,
    deferredItems: meta.deferredItems,
    autonomousDecisions: meta.autonomousDecisions,
    conceptTab: meta.conceptTab,
    verifications: meta.verifications,
    screenshots: shotRes.resolved,
    changedFiles: meta.changedFiles,
    dlpOptions: {
      homeDir: os.homedir(),
      ...options.dlpOptions,
    },
  });

  await fs.mkdir(path.dirname(absOutPath), { recursive: true });
  await fs.writeFile(absOutPath, html, 'utf8');

  const explicitIssues = meta.issues ?? [];
  const autoDiagnosedCount =
    (meta.autoDiagnose ?? explicitIssues.length === 0)
      ? diagnoseEvalRunIssues(runSummary).length
      : 0;
  const issueCount =
    explicitIssues.length > 0
      ? meta.autoDiagnose
        ? explicitIssues.length + autoDiagnosedCount
        : explicitIssues.length
      : autoDiagnosedCount;

  return {
    runPath: absRunPath,
    outPath: absOutPath,
    bytes: Buffer.byteLength(html, 'utf8'),
    runId: runSummary.runId,
    cellCount: runSummary.cells.length,
    issueCount,
    verificationCount: meta.verifications?.length ?? 0,
    embeddedScreenshots: shotRes.embedded + cmpRes.embedded + prevRoundEmbedded,
    skippedScreenshots: shotRes.skipped + cmpRes.skipped + prevRoundSkipped,
  };
}
